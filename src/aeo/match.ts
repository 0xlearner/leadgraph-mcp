/**
 * Is the business an answer names the one on the list? The name must fit and
 * so must the place: in one building or one chain, either alone is wrong
 * (Austin dentists, 2026-12: single keys gave 25 matches, 6 of them wrong).
 *
 * - certain: the name fits, and the address, phone, own website or the exact
 *   Google rating and review count agree
 * - probable: the same distinctive name (more than one word, when it's only in the prose), only one such on the list, and nothing
 *   that contradicts it
 * - unclear: it may be this one (a generic name, another branch of the chain).
 *   Never counted as named, and never called left out.
 */

import { coreName, GENERIC, type Lead } from "../leads.js";
import type { Named } from "./answers.js";

export type Tier = "certain" | "probable" | "unclear";

const FILLER = new Set(["the", "and", "of", "at", "in", "for", "by", "a", "llc", "inc", "pllc", "pc", "co", "ltd", "dds", "dmd", "md", "pa"]);
const PLACE_WORDS = new Set(["north", "south", "east", "west", "northwest", "northeast", "southwest", "southeast", "central", "downtown", "midtown", "greater", "metro", "city", "local", "best", "top", "pro", "pros", "quality", "affordable", "emergency", "modern", "professional", "premier", "advanced",
  // what a trade does, in names and in every answer
  "commercial", "residential", "repair", "repairs", "replacement", "installation", "restoration", "remodeling", "renovation", "renovations", "contracting", "systems", "metal", "flat", "home",
  "plumbing", "plumber", "plumbers", "drain", "sewer", "heating", "cooling", "air", "conditioning", "hvac", "electric", "electrical", "electrician", "electricians", "cleaning", "landscaping", "painting", "auto",
  // "Family Medicine", a listing in Houston, was "named" in 20 of 20 answers
  "medicine", "medical", "health", "healthcare", "primary", "doctor", "doctors", "physician", "physicians", "wellness"]);
const DIRECTION = new Set(["n", "s", "e", "w", "ne", "nw", "se", "sw", "north", "south", "east", "west", "interstate", "i", "ih", "hwy", "highway", "us", "ranch", "rd", "county", "cr", "fm", "state", "sr", "the"]);

export const normName = (s: string) =>
  s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/['’]/g, "").replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Number and street: "1500 W 38th St Ste 56" -> "1500 38th"; highways by their number. */
export function streetKey(address: string | null | undefined): string | null {
  const m = address?.match(/(?:^|,\s*|\s)(\d{1,5})[A-Z]?(?: 1\/2)?\s+(.+)$/);
  if (!m) return null;
  const words = m[2].split(",")[0].toLowerCase().replace(/\b(?:i|ih|us)-(\d)/g, "$1").replace(/[^\w\s]/g, " ").split(/\s+/).filter(Boolean);
  const street = words.find((w) => !DIRECTION.has(w));
  return street ? `${Number(m[1])} ${street}` : null;
}

const digits = (p: string | null | undefined) => (p ?? "").replace(/\D/g, "").slice(-9);

export interface Known {
  lead: Lead;
  core: string;
  said: string[]; // its words, as compared with plain(text)
  norm: string; // the core name
  full: string;
  words: Set<string>;
  own: Set<string>; // the words that are its own
  street: string | null;
  phone: string;
  domain: string | null; // only when no other business on the list has it
  twin: boolean; // another one on the list has the same name or site
}

export interface Matcher {
  known: Known[];
  ownWords: (name: string) => { words: Set<string>; own: Set<string> };
}

export function matcher(leads: Lead[], niche: string, place: string): Matcher {
  const common = new Set([...normName(`${niche} ${place}`).split(" "), ...leads.map((l) => normName(l.city ?? "")).join(" ").split(" ")]);
  const ownWords = (name: string) => {
    const words = new Set(normName(name).split(" ").filter((w) => w && !FILLER.has(w)));
    return { words, own: new Set([...words].filter((w) => !GENERIC.has(w) && !GENERIC.has(w.replace(/s$/, "")) && !PLACE_WORDS.has(w) && !common.has(w) && !common.has(w.replace(/s$/, "")))) };
  };
  const names = new Map<string, number>();
  const sites = new Map<string, number>();
  for (const l of leads) {
    const n = normName(coreName(l.name));
    names.set(n, (names.get(n) ?? 0) + 1);
    if (l.domain) sites.set(l.domain, (sites.get(l.domain) ?? 0) + 1);
  }
  const known = leads.map((lead): Known => {
    const norm = normName(coreName(lead.name));
    const shared = !!lead.domain && sites.get(lead.domain)! > 1;
    return { lead, core: coreName(lead.name), said: plain(coreName(lead.name)).toLowerCase().split(" ").filter(Boolean), norm, full: normName(lead.name), ...ownWords(coreName(lead.name)), street: streetKey(lead.address), phone: digits(lead.phone), domain: shared ? null : lead.domain, twin: names.get(norm)! > 1 || shared };
  });
  return { known, ownWords };
}

const subset = (a: Set<string>, b: Set<string>) => a.size > 0 && [...a].every((w) => b.has(w));

/** How well the name fits: "same", "close" (one contains the other's own words), or not. */
function nameFit(k: Known, n: { norm: string; words: Set<string>; own: Set<string> }): "same" | "close" | null {
  if (n.norm === k.norm || n.norm === k.full) return "same";
  if (k.words.size === n.words.size && subset(k.words, n.words)) return "same";
  if (subset(k.own, n.own) || subset(n.own, k.own)) return "close";
  // only common words: all of one in the other ("Emergency Dentist" in "Emergency Dentist of Austin")
  if (!k.own.size && !n.own.size && (subset(k.words, n.words) || subset(n.words, k.words)) && Math.min(k.words.size, n.words.size) >= 2) return "close";
  return null;
}

export interface Match {
  known: Known;
  tier: Tier;
}

/**
 * One shared word and one building aren't enough ("Memorial Medical Group
 * Greater Heights" is not "Greater Heights Family Clinic"): it has to be the first
 * word of their own in both.
 */
const sameStart = (a: Set<string>, b: Set<string>) => Math.min(a.size, b.size) !== 1 || [...a][0] === [...b][0];

/** The businesses on the list this entry can be; at most one certain or probable. */
export function matchNamed(m: Matcher, e: Named): Match[] {
  const n = { norm: normName(coreName(e.name)), ...m.ownWords(coreName(e.name)) };
  const street = streetKey(e.address);
  const phone = digits(e.phone);
  const fits = m.known.map((k) => ({ k, fit: nameFit(k, n) })).filter((x) => x.fit);
  const certain = fits.filter(
    ({ k, fit }) =>
      (street && street === k.street && (fit === "same" || sameStart(k.own, n.own))) ||
      (phone.length >= 8 && phone === k.phone) ||
      (k.domain && e.hosts.some((h) => h === k.domain || h.endsWith(`.${k.domain}`))) ||
      ((e.reviews ?? 0) >= 20 && e.reviews === k.lead.review_count && e.rating === k.lead.rating),
  );
  const best = certain.find((x) => x.fit === "same") ?? certain[0];
  const rest = (skip?: Known): Match[] => fits.filter(({ k, fit }) => k !== skip && (fit === "same" || k.own.size > 0)).map(({ k }) => ({ known: k, tier: "unclear" as const }));
  if (best) return [{ known: best.k, tier: "certain" }, ...rest(best.k).filter((x) => x.known.twin)];
  const same = fits.filter((x) => x.fit === "same");
  const only = same.length === 1 ? same[0].k : null;
  const elsewhere = !!street && !!only?.street && street !== only.street;
  if (only && only.own.size && !only.twin && !elsewhere) return [{ known: only, tier: "probable" }, ...rest(only)];
  return rest();
}

/**
 * Businesses the text mentions outside an entry ("..., while Acme Dental
 * offers ..."). A name inside a longer one ("South Austin Dental" in "South
 * Austin Dental Associates") doesn't count.
 */
export function mentionedIn(m: Matcher, text: string, skip: Set<string>): Match[] {
  const low = text.toLowerCase();
  const out: Match[] = [];
  for (const k of m.known) {
    if (skip.has(k.lead.id)) continue;
    const name = k.core;
    if (name.length < 4 || !k.words.size) continue;
    let at = low.indexOf(name.toLowerCase());
    let tier: Tier | null = null;
    for (; at >= 0 && tier !== "certain" && tier !== "probable"; at = low.indexOf(name.toLowerCase(), at + 1)) {
      const before = text.slice(0, at);
      const after = text.slice(at + name.length);
      if (/[\p{L}\p{N}]$/u.test(before) || /^[\p{L}\p{N}]/u.test(after)) continue;
      const longer = /(?:^|[^.!?:\n] )(?!(?:The|And|While|Include|Including|Like|With|For|Or|By|At|From|Is|Are)\b)[A-Z][\w'’&-]* $/.test(before.slice(-40)) || /^ (?:&|and )?[ ]?[A-Z][a-z]/.test(after);
      const near = after.slice(0, 220);
      const street = [...near.matchAll(/\b\d{1,5} [^\n,;(]{3,40}/g)].some((x) => k.street && streetKey(x[0]) === k.street);
      const phone = k.phone.length >= 8 && near.replace(/\D/g, "").includes(k.phone);
      const reviews = (k.lead.review_count ?? 0) >= 20 && new RegExp(`(?<![\\d,])${k.lead.review_count!.toLocaleString("en-US")}(?![\\d,])`).test(near);
      const word = k.words.size === 1 && !name.includes(" "); // "Commercial" is also just a word
      if (word && text[at] !== name[0]) continue;
      tier = !longer && (street || phone || reviews) ? "certain" : !longer && k.own.size && !k.twin && !word ? "probable" : k.own.size || !word ? "unclear" : null;
    }
    if (tier) out.push({ known: k, tier });
  }
  return out;
}

const plain = (s: string) => s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/['’]/g, "").replace(/&/g, " and ").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Before anyone is told "none named you": is the name there in a shorter or
 * differently written form ("Home Quality Solutions" for "Home Quality
 * Solutions Roofing", "Acme & Sons" for "Acme and Sons")? Written as a name
 * (capitals), it makes the business unclear, not named.
 */
export function maybeIn(m: Matcher, text: string, skip: Set<string>): Known[] {
  const said = ` ${plain(text)} `;
  const low = said.toLowerCase();
  const asName = (words: string[]): boolean => {
    const want = ` ${words.join(" ")} `;
    for (let at = low.indexOf(want); at >= 0; at = low.indexOf(want, at + 1)) {
      if (said.slice(at + 1, at + want.length - 1).split(" ").every((w) => FILLER.has(w.toLowerCase()) || !/^\p{Ll}/u.test(w))) return true;
    }
    return false;
  };
  const initials = (s: string) => s.replace(/(?<= )\p{L} /gu, ""); // "Kristi A. Reardon" is "Kristi Reardon"
  const bare = initials(said);
  const bareLow = bare.toLowerCase();
  return m.known.filter((k) => {
    if (skip.has(k.lead.id)) return false;
    const words = [...k.said];
    if (!words.length || !(low.includes(` ${words[0]}`) || low.includes(` ${words.at(-1)}`))) return false; // quick: most aren't there
    const short = words.filter((w) => w.length > 1);
    if (short.length >= 2 && short.length < words.length && short.some((w) => k.own.has(w)) && bareLow.includes(` ${short.join(" ")} `)) return true;
    // a person's listing: their surname in the name of a firm ("Beeks" in "Del Vecchio & Beeks")
    if (short.length === 2 && short.every((w) => k.own.has(w)) && short[1].length >= 4 && asName([short[1]])) return true;
    while (words.length > 1 && (words.at(-1) === "and" || /^(?:llc|inc|co|company|corp)$/.test(words.at(-1)!))) words.pop();
    for (let n = words.length; n >= 1; n--) {
      const part = words.slice(0, n);
      if (part.at(-1) === "and") continue;
      const last = words[n]; // the word just dropped has to be one that says little
      if (n < words.length && last !== "and" && k.own.has(last)) return false;
      if (n === 1 && !(k.own.has(part[0]) && part[0].length >= 4)) return false;
      if (n >= 2 && !part.some((w) => k.own.has(w)) && n < 3) return false; // "Metal Roofing"
      if (asName(part)) return true;
    }
    return false;
  });
}
