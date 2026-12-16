/**
 * The businesses an AI answer names, with what it says about where they are.
 * ChatGPT writes headings with an address and phone, and links each business
 * to Google Maps by name and address; Google AI Mode shows cards and tables.
 * Both end with other things (questions back, ads): a name counts only with
 * an address, phone, rating, link or business tag next to it.
 */

export interface Source {
  url: string;
  kind: string; // cited, searched, model-link
  title?: string | null;
  domain?: string | null;
  site?: string | null;
}
export interface AnswerRow {
  prompt: string;
  engine: string;
  run?: number;
  ok: boolean;
  error?: string | null;
  answer?: { text: string | null; shown?: boolean; sources?: Source[]; asked_at?: string | null } | null;
  evidence?: { urls?: Record<string, string> } | null;
}

export interface Named {
  name: string;
  address: string | null;
  phone: string | null;
  rating: number | null;
  reviews: number | null;
  hosts: string[]; // the sites its entry links
}

export function unescapeHtml(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}

/** The answer itself: Google's "Sponsored" block after it names advertisers. */
export function answerText(row: AnswerRow): string {
  const t = unescapeHtml(row.answer?.text ?? "");
  const cut = t.search(/(?:^|\n)Sponsored(?:\n|$)/);
  return cut < 0 ? t : t.slice(0, cut);
}

const PHONE = /(?:\+\d{1,3}[\s.-]?)?\(?\d{3,4}\)?[\s.-]\d{3}[\s.-]\d{3,4}\b/;
const ADDRESS = /(?<![\d$.,])\d{1,5}(?: 1\/2)?[A-Z]? (?:[NSEW]\.? |North |South |East |West )?[A-Z0-9][\w.'-]*(?: [A-Z0-9][\w.'-]*){0,5}/;
const NOT_STREET = /^\d+ (?:reviews?|stars?|AM|PM|Google|Yelp|Best|Top|Dental|Visits?)\b/i;

export function hostOf(url: string): string | null {
  return url.match(/^https?:\/\/(?:www\.)?([^/:?#]+)/i)?.[1].toLowerCase() ?? null;
}

const count = (s: string | undefined): number | null => {
  const m = s?.match(/([\d.,]+)\s*([KkMm])?/);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) ? Math.round(m[2] ? n * (/k/i.test(m[2]) ? 1e3 : 1e6) : n) : null;
};

/** Address, phone, rating and links of one entry. */
function facts(name: string, block: string): Named {
  const links = [...block.matchAll(/\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => hostOf(m[1])).filter((h): h is string => !!h && !/(^|\.)google\./.test(h));
  const plain = block.replace(/\]\(https?:[^)]*\)/g, "] ");
  const phone = plain.match(PHONE)?.[0] ?? null;
  const address = (phone ? plain.replace(phone, " ") : plain).split("\n").map((l) => l.match(ADDRESS)?.[0]).find((a) => a && !NOT_STREET.test(a)) ?? null;
  const rating = plain.match(/(?<![\d.])([1-5]\.\d)(?:\s*(?:\/\s*5|★|stars?|out of 5|\(|\n|·))/i)?.[1];
  const reviews = plain.match(/reviews:\s*([\d,]+)/i)?.[1] ?? plain.match(/(\d[\d,]*(?:\.\d+[Kk]|[Kk])?)\+?\s+(?:Google |patient )?reviews/i)?.[1] ?? plain.match(/[1-5]\.\d(?:\/5)?\s*\(([\d.,]+[Kk]?)/)?.[1];
  return { name: name.trim(), address, phone, rating: rating ? Number(rating) : null, reviews: count(reviews), hosts: [...new Set(links)] };
}

const tagged = /\["local_business","([^"]+)"[^\]\n]*\]/;
const clean = (s: string) => s.replace(tagged, "$1").replace(/\{"(?:query|entity_refs|map_widget)[^\n]*\}/g, "").replace(/[*_#`]/g, "").replace(/^\s*\d+[.)]\s*/, "").replace(/\s+/g, " ").trim();

/** A bold line about the entry above it, not a new one. */
const DETAIL = /^(?:phone|tel|call|address|location|website|rating|ratings|reviews?|hours|services|specialt(?:y|ies)|best for|good for|why|pros|cons|known for|highlights?|notes?|price|pricing|google rating)\b[^:]*:?$|:$|^[\d.,/]+\s*(?:stars?|reviews|·|★|\(|$)|^[+(]?\d[\d\s().-]{7,}$|^★/i;

function chatgpt(text: string, sources: Source[]): Named[] {
  const out: Named[] = [];
  const lines = text.split("\n");
  const starts: { at: number; name: string; tag: boolean }[] = [];
  lines.forEach((l, i) => {
    const tag = tagged.test(l);
    const head = l.match(/^\s*(?:#{2,4}\s*)?(?:[-*]\s+|\d+[.)]\s*)?\*\*(.+?)\*\*/) ?? l.match(/^\s*#{2,4}\s+(\d+[.)]\s.+)$/);
    const name = tag || head ? clean(tag ? l.match(tagged)![1] : head![1]) : "";
    if (!tag && head && DETAIL.test(name)) return; // "**Phone:** ...", "**4.9/5 · 843 reviews**": the entry goes on
    if (tag || head) starts.push({ at: i, name, tag });
    else if (/^\s*(?:#{1,4}\s|---)/.test(l)) starts.push({ at: i, name: "", tag: false });
  });
  starts.forEach((s, k) => {
    if (!s.name || s.name.length > 80 || /[?:]$/.test(s.name) || !/[A-Za-z]/.test(s.name)) return;
    const own = lines[s.at].replace(/\*\*(.+?)\*\*/, " ").replace(tagged, " ");
    const end = starts[k + 1]?.at ?? lines.length;
    const f = facts(s.name, [own, ...lines.slice(s.at + 1, end)].join("\n"));
    if (s.tag || f.phone || f.rating || (f.address && f.hosts.length) || (f.address && /\b(?:St|Ave|Blvd|Dr|Rd|Ln|Pkwy|Hwy|Expy|Way|Ct|Pl|Suite|Ste|Interstate|Street|Road|Avenue)\b/.test(f.address))) out.push(f);
  });
  // "Directions" links: https://www.google.com/maps/dir/?api=1&destination=<name>, <address>
  for (const s of sources) {
    if (!/google\.[a-z.]+\/maps\/dir/.test(s.url)) continue;
    let dest: string | null = null;
    try {
      dest = new URL(s.url).searchParams.get("destination");
    } catch {
      continue;
    }
    const m = dest?.match(/^(.*?), (\d.*)$/);
    if (m) out.push({ name: m[1], address: m[2], phone: null, rating: null, reviews: null, hosts: [] });
  }
  return out;
}

function aiMode(text: string): Named[] {
  const out: Named[] = [];
  // cards: name, rating, (reviews), category, hours and area, Call
  const cards = [...text.matchAll(/(?:^|\n)(?![(\d][\d.,KkMm]*\)?\n)([^\n]{3,90})\n(?:([1-5]\.\d)\n\(([\d.,]+[KkMm]?)\)\n)?[^\n]{3,45}\n(?:(?:Open|Closed|Opens|Temporarily)([^\n]*)|[^\n]{2,45})\nCall(?=\n|$)/g)];
  cards.forEach((m, i) => {
    // the sentence under the card often gives the address and phone
    const under = facts("", text.slice(m.index + m[0].length, Math.min(m.index + m[0].length + 350, cards[i + 1]?.index ?? Infinity)));
    const where = (m[4] ?? "").match(ADDRESS)?.[0] ?? null;
    out.push({ name: m[1].trim(), rating: m[2] ? Number(m[2]) : null, reviews: count(m[3]), address: where && !NOT_STREET.test(where) && !/^\d+ [AP]M/.test(where) ? where : under.address, phone: under.phone, hosts: [] });
  });
  for (const line of text.split("\n")) {
    const cells = line.split("\t");
    if (cells.length < 3 || cells[0].length > 90 || !/[A-Za-z]/.test(cells[0])) continue;
    const rest = cells.slice(1).join("\n");
    const f = facts(cells[0], rest);
    const r = rest.match(/(?<![\d.])([1-5]\.\d)(?![\d.])/);
    const n = r ? (rest.match(/([\d,]{2,7}|[\d.]+K)\+?\s*reviews/) ?? rest.match(/\(([\d,]{2,7}|[\d.]+K)\)/) ?? rest.match(/\n([\d,]{2,7})(?:\n|$)/)) : null;
    f.rating ??= r ? Number(r[1]) : null;
    f.reviews ??= count(n?.[1]);
    if (f.rating || f.phone || f.address) out.push(f);
  }
  return out;
}

/** Overviews come as one line: "Acme Plumbing 4.8 (1.6K) Plumber Chicago, IL ...". */
function overview(text: string): Named[] {
  const out: Named[] = [];
  for (const m of text.matchAll(/((?:(?:[A-Z0-9][\w.'’-]*|&|and|of|the|\|),? ){1,8})([1-5]\.\d) \(([\d.,]+K?)\)/g)) {
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 320).split(/ [1-5]\.\d \(/)[0];
    out.push({ ...facts(m[1].trim(), after), rating: Number(m[2]), reviews: count(m[3]) });
  }
  return out;
}

export function namedIn(row: AnswerRow): Named[] {
  const text = answerText(row);
  if (!text) return [];
  if (row.engine === "chatgpt") return chatgpt(text, row.answer?.sources ?? []);
  return row.engine === "google-ai-mode" ? aiMode(text) : overview(text);
}
