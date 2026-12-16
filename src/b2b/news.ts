/**
 * News signals from Google News headlines. Pure functions.
 *
 * A search for a name like "Close" or "Ramp" returns mostly other news, so a
 * headline counts only when the company itself does the thing: its name, then
 * the verb ("Ramp raises $1.85B", not "Boat ramp closes"). That misses some
 * news and almost never picks the wrong company. One event is many articles:
 * it's reported once, with how many wrote about it.
 */

import type { PresenceRow } from "../people.js";
import type { Strength } from "./signals.js";

export type NewsType = "funding" | "acquisition" | "acquired" | "ipo" | "layoffs" | "leadership" | "expansion" | "launch";

interface Article {
  title: string;
  publisher: string | null;
  publishedAt: string | null;
  url: string;
}
export interface NewsEvent {
  type: NewsType;
  date: string; // of the first article seen
  title: string;
  publisher: string | null;
  url: string;
  articles: number;
  words: string[];
}

const MONEY = String.raw`(?:[$€£]\s?\d|\b\d+(?:\.\d+)?\s?(?:million|billion|m|bn|b)\b)`;
const PLACES = "US|U\\.S\\.|UK|EU|Europe|Asia|Africa|Middle East|Latin America|North America|APAC|EMEA|India|Japan|Germany|France|Spain|Italy|Brazil|Mexico|Canada|Australia|Singapore|China|Korea|Ireland|Netherlands|Israel|UAE|Dubai|Saudi Arabia|London|Paris|Berlin|Dublin|Tokyo|Sydney|Toronto|New York|Austin|Bengaluru";
const TITLE = "chief|\\bc[a-z]{1,2}o\\b|president|\\b[se]?vp\\b|vice president|head of|general manager|\\bGM\\b|director|\\bciso\\b";

/** What may follow the company's name. The order decides: the first that fits. */
const AFTER: [NewsType, RegExp][] = [
  ["acquired", /^(?:to be |being |gets |agrees to be )?(?:acquired|bought|snapped up|taken over) by\b|^(?:to be )?sold to\b|^agrees to (?:a )?(?:sale|takeover|buyout)\b/i],
  ["ipo", /^(?:explor|plan|fil|prepar|consider|weigh|target|aim|eye|seek|held|holds?|in talks|takes? |mov|near|confidential|set|ready|price|go(?:es|ing)? public|to go public).*\b(?:IPO|go(?:es|ing)? public|public offering|going public)\b|^(?:prices|launches) (?:its )?IPO\b/i],
  ["funding", new RegExp(`^(?:raises?|raised|secures?|secured|lands?|closes?|closed|nabs?|bags?|banks|scores?|snags?|gets)\\b.*(?:${MONEY}|\\bseries [a-h]\\b|\\bseed\\b|funding|valuation)`, "i")],
  ["funding", /^(?:hits|reaches|tops|valued at)\b.*\b(?:valuation|funding round)\b|^valued at\b/i],
  ["funding", new RegExp(`^(?:raising|eyes|seeks|in talks to raise|announces (?:an )?investment|receives (?:an )?investment)\\b.*(?:${MONEY}|funding|valuation|investment)`, "i")],
  ["acquisition", /^(?:acquires?|acquired|buys|bought|snaps up|scoops up|to acquire|to buy|agrees to (?:acquire|buy)|inks deal to (?:acquire|buy)|completes (?:its |the )?acquisition|merges with|to merge)\b/i],
  ["layoffs", /^(?:lays off|laid off|to lay off|plans to lay off|cuts? (?:\d|jobs|roles|staff|workforce)|cutting \d*%? ?(?:jobs|staff|workforce)|to cut (?:\d|jobs|staff)|slashes (?:jobs|staff|workforce)|announces (?:mass )?(?:layoffs|job cuts)|layoffs)\b/i],
  ["leadership", new RegExp(`^(?:appoints?|appointed|names|named|hires|taps|promotes|welcomes|announces (?:the )?appointment of)\\b.*(?:${TITLE})`, "i")],
  ["expansion", new RegExp(`^(?:opens|to open|expands?|expanding|enters|launches in|sets up|moves)\\b.*(?:\\b(?:offices?|hub|headquarters|hq|data cent(?:er|re))\\b|\\b(?:in|into|to|across) (?:the )?(?:${PLACES})\\b)`, "i")],
  ["launch", /^(?:launches|launched|unveils|introduces|debuts|rolls out|releases|adds|announces (?:new|general availability|the launch))\b/i],
];
/** Words that make it something else: a forecast raised, a seat on the board, a contest that expands. */
const NOT: Partial<Record<NewsType, RegExp>> = {
  funding: /\b(?:guidance|forecast|outlook|estimates|prices|price target|target price|rates|wages|awareness|concerns|questions|stake in)\b|\bARR\b/i,
  leadership: /\bboard of directors\b|\b(?:advisory )?board\b/i,
  expansion: /\b(?:competition|contest|cup|tour|lawsuit|recall)\b/i,
  launch: /\b(?:results|report|survey|study|index|webinar|podcast|campaign|commercials?|buyback|repurchase|dividend|partnership lineup|ETFs?)\b/i,
};

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The name as the press writes it; capitals matter ("Ramp", not "ramp"), except in "monday.com" and "n8n". */
function nameRe(name: string): string {
  const n = name.trim();
  const any = (s: string) => [...s].map((c) => (/[a-z]/i.test(c) ? `[${c.toLowerCase()}${c.toUpperCase()}]` : esc(c))).join("");
  if (/[.\d]/.test(n)) return any(n);
  return n === n.toLowerCase() ? `(?:${esc(n)}|${esc(n[0].toUpperCase() + n.slice(1))})` : esc(n);
}

export function newsType(name: string, title: string): NewsType | null {
  if (!name.trim()) return null;
  const t = title.replace(/[’‘]/g, "'").replace(/^(?:exclusive|breaking|report|update|news|press release)\s*[|:–-]\s*/i, "");
  const N = nameRe(name);
  // "Fintech startup Ramp" is still Ramp; "Boat Ramp" isn't
  const before = "(?:[\\w$.,&' -]{0,45}?(?:[Ss]tartup|[Cc]ompany|[Cc]o\\.|[Ff]irm|[Pp]latform|[Mm]aker|[Uu]nicorn|[Ff]intech|[Pp]rovider|[Gg]iant|[Vv]endor|[Aa]pp)\\s+)?";
  const subject = new RegExp(`^${before}${N}(?:,? Inc\\.?)?(?:\\s*\\([A-Z:. ]+\\))?(?:,? (?:and |& )?[A-Z]\\w+(?= [Tt]ake))?\\s+(?:(?:just|reportedly|officially|quietly|has|also|now|is|was)\\s+)*`).exec(t);
  if (subject) {
    const rest = t.slice(subject[0].length);
    for (const [type, re] of AFTER) if (re.test(rest)) return NOT[type]?.test(rest) ? null : type;
  }
  const end = "(?=$|[,.:;]|\\s+(?:for|in|to|as|from|at|amid|after)\\b)";
  if (new RegExp(`\\b(?:[Aa]cquires|[Bb]uys|[Tt]o [Aa]cquire|[Tt]o [Bb]uy|[Aa]cquisition [Oo]f|[Ss]naps [Uu]p|[Aa]cquiring)\\s+(?:(?![Ss]take|[Ff]ormer|[Ff]rom)[\\w-]+\\s+){0,3}?${N}${end}`).test(t)) return "acquired";
  if (new RegExp(`\\b(?:[Ii]nvests?|[Ii]nvests? ${MONEY}[\\w ]*) in (?:(?![Ff]ormer)[\\w-]+ ){0,3}?${N}${end}`).test(t)) return "funding";
  return null;
}

const DAY = 86_400_000;
const ONE_AT_A_TIME = new Set<NewsType>(["funding", "acquisition", "acquired", "ipo", "layoffs"]);
const words = (name: string, title: string) => {
  const own = new Set(name.toLowerCase().split(/\W+/));
  return [...new Set(title.toLowerCase().split(/[^\p{L}\p{N}$.]+/u).map((w) => w.replace(/\.+$/, "")).filter((w) => (w.length > 3 || /\d/.test(w)) && !own.has(w)))];
};

/** The same event: for a round or a deal, the same kind within ten days; else three weeks and two shared words. */
function same(a: NewsEvent, b: NewsEvent): boolean {
  if (a.type !== b.type) return false;
  const days = Math.abs(Date.parse(a.date) - Date.parse(b.date)) / DAY;
  const shared = b.words.filter((w) => a.words.includes(w)).length;
  return (days <= 10 && ONE_AT_A_TIME.has(a.type)) || (days <= 21 && shared >= 2);
}

/** The events a company's headlines tell of, oldest first. */
export function newsEvents(name: string, articles: Article[]): NewsEvent[] {
  const out: NewsEvent[] = [];
  for (const a of articles.filter((x) => x.publishedAt).sort((x, y) => x.publishedAt!.localeCompare(y.publishedAt!))) {
    const type = newsType(name, a.title);
    if (!type) continue;
    const e: NewsEvent = { type, date: a.publishedAt!, title: a.title, publisher: a.publisher, url: a.url, articles: 1, words: words(name, a.title) };
    const known = out.find((o) => same(o, e));
    if (!known) out.push(e);
    else {
      known.articles++;
      known.words = [...new Set([...known.words, ...e.words])].slice(0, 60);
    }
  }
  return out;
}

const STRENGTH: Record<NewsType, Strength> = { funding: "high", acquisition: "high", acquired: "high", layoffs: "high", leadership: "med", ipo: "med", expansion: "med", launch: "low" };
const KEEP_DAYS = 60;

export interface NewsState {
  events: NewsEvent[]; // the last two months', so an event isn't news twice
}

/** This check's events, and the ones not known before; `since`: the last time news was read (absent: a baseline). */
export function compareNews(name: string, row: PresenceRow | undefined, prev: NewsState | undefined, since: string | undefined, at: string, wanted: (title: string) => boolean): { state: NewsState | undefined; fresh: (NewsEvent & { strength: Strength })[]; read: boolean } {
  if (!row?.news) return { state: prev, fresh: [], read: false };
  const known = (prev?.events ?? []).filter((e) => Date.parse(at) - Date.parse(e.date) < KEEP_DAYS * DAY);
  const found = newsEvents(name, row.news);
  const fresh = found.filter((e) => !known.some((k) => same(k, e)));
  // a day's slack: Google lists some articles late
  const floor = since ? Date.parse(since) - DAY : Infinity;
  return {
    state: { events: [...known, ...fresh] },
    fresh: fresh.filter((e) => Date.parse(e.date) >= floor).map((e) => ({ ...e, strength: e.type === "leadership" && wanted(e.title) ? "high" : STRENGTH[e.type] })),
    read: true,
  };
}
