/**
 * Leads: the businesses a job works on, from a Maps search, a placegraph job
 * (with its competitor context) or imported CRM rows. Everything downstream
 * keys on `Lead.id` (the Maps place id, or the CRM row's id).
 */

import type { Place } from "./placegraph/util.js";
import { categoriesOf, isRental, nameTokens, normDomain } from "./placegraph/util.js";

import type { ImportedRow } from "./jobs.js";

export interface Lead {
  id: string;
  name: string;
  website: string | null;
  domain: string | null; // registrable-ish host, no www.
  phone: string | null;
  address: string | null;
  city: string | null;
  category: string | null;
  categories: string[];
  rating: number | null;
  review_count: number | null;
  maps_url: string | null;
  source: "maps" | "placegraph" | "import";
  /** from a placegraph enrich job: competitors' median rating minus the lead's */
  rating_gap?: number | null;
  outreach_score?: number | null;
}

const SLD = new Set(["co", "com", "net", "org", "gov", "edu", "ac", "ltd", "plc"]);

/** example.com from shop.example.com, example.co.uk from www.example.co.uk. */
export function registrable(url: string | null | undefined): string | null {
  const host = normDomain(url);
  if (!host) return null;
  const parts = host.split(".");
  if (parts.length >= 3 && parts.at(-1)!.length === 2 && SLD.has(parts.at(-2)!)) return parts.slice(-3).join(".");
  return parts.slice(-2).join(".");
}

const US_STATE_ZIP = /^[A-Z]{2}(\s+\d{5}(-\d{4})?)?$/;

/**
 * The city of a Maps address ("1500 W 38th St #56, Austin, TX 78731" ->
 * Austin). US and similar "city, REGION zip" formats; elsewhere the part
 * before the last one that holds a postcode or region code.
 */
export function cityOf(address: string | null | undefined): string | null {
  if (!address) return null;
  const parts = address.split(",").map((p) => p.trim()).filter((p) => p && !/^(united states|usa|us)$/i.test(p));
  for (let i = parts.length - 1; i > 0; i--) {
    if (US_STATE_ZIP.test(parts[i]) || /\d{4,}/.test(parts[i])) {
      const city = parts[i - 1].replace(/^\d{4,6}\s+/, "").replace(/\s+\d{4,6}$/, "");
      if (/[a-z]/i.test(city) && !/\d{2,}/.test(city)) return city;
    }
  }
  return parts.length >= 2 && !/\d/.test(parts.at(-1)!) ? parts.at(-1)! : null;
}

export function fromPlace(p: Place, source: Lead["source"] = "maps"): Lead {
  return {
    id: p.place_id,
    name: p.name,
    website: p.website ?? null,
    domain: registrable(p.website),
    phone: p.phone ?? null,
    address: p.address ?? null,
    city: cityOf(p.address),
    category: p.category ?? null,
    categories: categoriesOf(p),
    rating: typeof p.rating === "number" ? p.rating : null,
    review_count: typeof p.review_count === "number" ? p.review_count : null,
    maps_url: p.maps_url ?? null,
    source,
  };
}

export function fromPlaces(rows: Place[], source: Lead["source"] = "maps"): Lead[] {
  const seen = new Set<string>();
  const out: Lead[] = [];
  for (const p of rows) {
    if (!p.place_id || seen.has(p.place_id) || isRental(p)) continue;
    seen.add(p.place_id);
    out.push(fromPlace(p, source));
  }
  return out;
}

function hashId(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return "row-" + (h >>> 0).toString(36);
}

export function fromImported(rows: ImportedRow[]): Lead[] {
  const seen = new Set<string>();
  const out: Lead[] = [];
  rows.forEach((r, i) => {
    const id = r.id?.trim() || hashId(`${r.name ?? ""}|${r.website ?? ""}|${i}`);
    if (seen.has(id) || !(r.name || r.website)) return;
    seen.add(id);
    out.push({
      id,
      name: r.name ?? normDomain(r.website) ?? id,
      website: r.website ?? null,
      domain: registrable(r.website),
      phone: r.phone ?? null,
      address: r.address ?? null,
      city: r.city ?? cityOf(r.address),
      category: r.category ?? null,
      categories: r.category ? [r.category.toLowerCase()] : [],
      rating: null,
      review_count: null,
      maps_url: null,
      source: "import",
    });
  });
  return out;
}

export type LeadPick = "ai_left_out" | "first" | "lowest_rated" | "most_reviewed" | "fewest_reviews";

/** The leads a step works on: with a website (presence needs one), in the categories, picked. */
export function pickLeads(
  leads: Lead[],
  opts: { pick: LeadPick; n: number; categories?: string[]; requireWebsite?: boolean; minReviews?: number },
): Lead[] {
  const want = (opts.categories ?? []).map((c) => c.toLowerCase());
  let pool = leads.filter(
    (l) =>
      (!opts.requireWebsite || l.website) &&
      (!want.length || l.categories.some((c) => want.some((w) => c.includes(w)))),
  );
  const min = opts.minReviews ?? 0;
  switch (opts.pick) {
    case "lowest_rated":
      pool = pool
        .filter((l) => l.rating !== null && (l.review_count ?? 0) >= min)
        .sort((a, b) => a.rating! - b.rating! || (b.review_count ?? 0) - (a.review_count ?? 0));
      break;
    case "most_reviewed":
      pool = [...pool].sort((a, b) => (b.review_count ?? 0) - (a.review_count ?? 0));
      break;
    case "fewest_reviews":
      pool = pool.filter((l) => (l.review_count ?? 0) >= min).sort((a, b) => (a.review_count ?? 0) - (b.review_count ?? 0));
      break;
    case "ai_left_out": // the caller orders them (aeo/pitch.ts)
    case "first":
      break;
  }
  return pool.slice(0, opts.n);
}

// ---- names and professions -----------------------------------------------------------

const LEGAL = /\b(p\.?l\.?l\.?c\.?|l\.?l\.?c\.?|l\.?l\.?p\.?|p\.?c\.?|p\.?a\.?|inc\.?|ltd\.?|chartered|corp\.?|co\.)$/i;
const CREDENTIAL = /,?\s*\b(dds|d\.d\.s\.?|dmd|d\.m\.d\.?|md|m\.d\.|do|dvm|od|dc|esq\.?|jd|j\.d\.|cpa|ms|msd|fagd|phd)\b\.?/gi;

/** The business name as people write it: before "|", ":", ";" or " - ", no legal suffix. */
export function coreName(name: string): string {
  let n = name.split(/\s+[|:–—]\s+|\s+-\s+|;\s+/)[0].trim();
  for (let i = 0; i < 3; i++) n = n.replace(/[,\s]+$/, "").replace(LEGAL, "").trim();
  return n.replace(/[,\s]+$/, "");
}

/**
 * A listing named after a person ("Dr. Jane Q. Roe, DDS", "John Doe DMD PLLC")
 * -> "Jane Roe" (P0: these needed a different LinkedIn query); null otherwise.
 */
export function personNamed(name: string): string | null {
  const core = coreName(name);
  const hasCred = CREDENTIAL.test(core) || /^dr\.?\s/i.test(core);
  CREDENTIAL.lastIndex = 0;
  if (!hasCred) return null;
  const bare = core.replace(/^dr\.?\s+/i, "").replace(CREDENTIAL, "").replace(/\s+[A-Z]\.?(?=\s)/g, "").replace(/[,\s]+$/, "").trim();
  const words = bare.split(/\s+/);
  if (words.length < 2 || words.length > 4 || words.some((w) => !/^[A-Z][\p{L}'-]+$/u.test(w))) return null;
  return `${words[0]} ${words.at(-1)}`;
}

/** Name words that identify a business (generic trade words dropped). */
export const GENERIC = new Set([
  "dental", "dentistry", "dentist", "dentists", "family", "smile", "smiles", "care", "center", "centre",
  "group", "associates", "studio", "office", "offices", "orthodontics", "pediatric", "cosmetic", "general",
  "implant", "implants", "clinic", "practice", "oral", "surgery", "dr", "law", "firm", "attorneys",
  "attorney", "lawyers", "lawyer", "legal", "injury", "personal", "roofing", "roof", "roofers",
  "construction", "contractors", "contractor", "exteriors", "restaurant", "kitchen", "bar", "grill",
  "cafe", "coffee", "salon", "hair", "spa", "beauty", "barber", "barbershop", "company", "services",
  "service", "solutions", "llc", "inc", "pllc", "pc", "the", "and", "of", "co",
]);

export function nameKey(name: string, city?: string | null): Set<string> {
  const cityWords = nameTokens(city ?? "");
  const words = [...nameTokens(coreName(name))].filter((w) => !GENERIC.has(w) && w.length > 1);
  const distinctive = words.filter((w) => !cityWords.has(w));
  return new Set(distinctive.length ? distinctive : words);
}

// a lead's key is asked for every LinkedIn row that may be about it: computed once
interface NameMatch {
  key: Set<string>; // words that must all appear
  phrase: string[] | null; // a generic name ("Houston Family Practice"): the whole name as a phrase
}

/** Name words in order (nameTokens' normalization, duplicates kept). */
export function orderedTokens(text: string): string[] {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .split(" ")
    .filter(Boolean);
}

// what may stand right before a generic name ("Physician at Houston Family Practice")
const BEFORE_OK = new Set(["at", "of", "for", "with", "the", "in", "from", "by", "and", "to"]);

// a lead's key is asked for every LinkedIn row that may be about it: computed once
const keyCache = new WeakMap<object, NameMatch>();

function cachedKey(lead: Pick2<Lead, "name" | "city">): NameMatch {
  let m = keyCache.get(lead);
  if (!m) {
    const cityWords = nameTokens(lead.city ?? "");
    const words = [...nameTokens(coreName(lead.name))].filter((w) => !GENERIC.has(w) && w.length > 1);
    const distinctive = words.some((w) => !cityWords.has(w));
    m = { key: nameKey(lead.name, lead.city), phrase: distinctive ? null : orderedTokens(coreName(lead.name)) };
    keyCache.set(lead, m);
  }
  return m;
}

/**
 * Does `text` name the business: every distinctive word of its name appears.
 * A name made only of the city and trade words ("Houston Family Practice")
 * has nothing distinctive, so the text must be that name and no more: in a
 * live run "West Houston Family Practice", another clinic, matched it.
 */
export function namesBusiness(lead: Pick2<Lead, "name" | "city">, text: string | null | undefined): boolean {
  const { key, phrase } = cachedKey(lead);
  if (!key.size || !text) return false;
  if (phrase) {
    const t = orderedTokens(text);
    for (let i = 0; i + phrase.length <= t.length; i++) {
      if (phrase.every((w, k) => t[i + k] === w) && (i === 0 || BEFORE_OK.has(t[i - 1]))) return true;
    }
    return false;
  }
  const words = nameTokens(text);
  for (const w of key) if (!words.has(w)) return false;
  return true;
}

type Pick2<T, K extends keyof T> = { [P in K]: T[P] };

export interface Profession {
  group: string;
  query: string; // OR-group for person-named listings' LinkedIn query
  pattern: RegExp; // the profession in a profile's headline, experience, education
}

const PROFESSIONS: { match: RegExp; prof: Profession }[] = [
  {
    match: /dent|orthodont|endodont|periodont|oral surg/,
    prof: { group: "dental", query: "(dentist OR DDS OR DMD)", pattern: /dent|\bdds\b|\bdmd\b|orthodont|periodont|endodont|prosthodont|oral surg/i },
  },
  {
    match: /law|attorney|lawyer|legal/,
    prof: { group: "legal", query: "(attorney OR lawyer)", pattern: /\blaw\b|attorney|lawyer|\bj\.?d\b|counsel|legal|litigat|\besq|partner/i },
  },
  {
    match: /roof|contractor|construction|remodel|plumb|electric|hvac/,
    prof: { group: "trades", query: "(owner OR founder)", pattern: /roof|contract|construct|remodel|plumb|electric|hvac|exterior|builder|renovat/i },
  },
  {
    match: /restaurant|cafe|coffee|bar|bakery|food|grill|pizz|bistro/,
    prof: { group: "food", query: "(owner OR chef)", pattern: /restaurant|chef|culinary|hospitality|food|cafe|coffee|bakery|bar\b|kitchen|catering/i },
  },
  {
    match: /salon|hair|beauty|barber|spa|nail/,
    prof: { group: "beauty", query: "(owner OR stylist)", pattern: /salon|hair|stylist|beauty|barber|cosmet|spa\b|colorist|esthetic/i },
  },
  {
    match: /doctor|physician|medical|clinic|chiropract|physical therap/,
    prof: { group: "medical", query: "(doctor OR MD)", pattern: /\bmd\b|physician|medical|clinic|chiropract|therap|nurse|health/i },
  },
  {
    match: /account|cpa|tax|bookkeep/,
    prof: { group: "accounting", query: "(CPA OR accountant)", pattern: /\bcpa\b|account|tax|bookkeep|audit/i },
  },
  {
    match: /real estate|realtor|property/,
    prof: { group: "real_estate", query: "(realtor OR broker)", pattern: /real estate|realtor|broker|property/i },
  },
];

const profCache = new WeakMap<object, Profession | null>();

export function professionOf(lead: Pick2<Lead, "category" | "categories">): Profession | null {
  if (profCache.has(lead)) return profCache.get(lead)!;
  const cats = [lead.category ?? "", ...lead.categories].join(" ").toLowerCase();
  const prof = PROFESSIONS.find((p) => p.match.test(cats))?.prof ?? null;
  profCache.set(lead, prof);
  return prof;
}
