/**
 * Decision-makers: plan the LinkedIn run for a set of leads, then resolve the
 * rows it returns into people per lead, each with a tier and the evidence.
 *
 * Routes (measured, see README "How people are matched"):
 * - company pages the business's website links (half of law firms' sites,
 *   few others'), kept only when the page's website is the business's
 *   domain, plus the people the page lists;
 * - one search for the business name (or, for a listing named after a
 *   person, that person's name with the profession and city);
 * - one search per person the business's own team page names, with the city.
 */

import { nameTokens } from "./placegraph/util.js";

import { coreName, namesBusiness, personNamed, professionOf, registrable, type Lead } from "./leads.js";

// ---- rows the actors return (the fields used here) ------------------------------------

export interface PresenceAccount {
  platform: string;
  url: string;
  handle?: string | null;
  status: string;
  tier: string | null;
  evidence?: string[];
  name?: string | null;
  followers?: number | null;
  postsTotal?: number | null;
  daysSinceLastPost?: number | null;
  posts90d?: number | null;
  postsPerMonth90d?: number | null;
  lastPostAt?: string | null;
  linkedByBusinesses?: number;
  category?: string | null;
  isBusiness?: boolean | null;
}

export interface PresenceRow {
  businessId: string;
  name?: string | null;
  website?: { url: string; status: string; domain?: string | null; cms?: string | null; teamPage?: string | null } | null;
  emails?: { address: string; kind: string; source: string; onDomain: string }[];
  personalEmailsWithheld?: number;
  phones?: string[];
  people?: { name: string; role: string | null; credential: string | null; source: string }[];
  accounts?: PresenceAccount[];
  presence?: Record<string, unknown>;
  linkedin?: { companies: string[]; profiles: string[] };
  flags?: string[];
  /** With includeTechStack; null when the site couldn't be read. */
  techStack?: { version: number; complete: boolean; technologies: { name: string; category: string; source: string; evidence: string }[] } | null;
  /** With includeNews: recent headlines that name the company; null when Google refused. */
  news?: { title: string; publisher: string | null; publisherUrl: string | null; publishedAt: string | null; url: string }[] | null;
  /** With includeSiteWatch; null when the homepage couldn't be read twice. */
  siteWatch?: {
    version: number;
    truncated: boolean;
    links: { page: string; text: string; varies: boolean }[];
    pricing: { url: string; status: string; prices: string[]; plans: { name: string; price: string }[] } | null;
  } | null;
}

export interface LinkedInRow {
  dataType: "profile" | "company";
  url: string;
  name?: string;
  headline?: string;
  location?: string;
  company?: string;
  current_companies?: string[];
  experience?: { company?: string; company_url?: string | null; title?: string; start?: string | null; end?: string | null; current?: boolean }[];
  education?: { school?: string; degree?: string }[];
  about?: string;
  websites?: string[];
  hydrated?: boolean;
  search?: { query?: string; title?: string; snippet?: string; position?: number } | null;
  fromCompany?: string | null;
  // company rows
  slug?: string;
  website?: string | null;
  size?: string;
  industry?: string;
  employees?: number | null;
  followers?: number | null;
  scrapedAt?: string;
  people?: { name: string; url: string }[];
}

export const LINKEDIN_FIELDS = [
  "dataType", "url", "name", "headline", "location", "company", "current_companies", "experience",
  "education", "about", "websites", "hydrated", "search", "fromCompany", "slug", "website", "size",
  "industry",
];

// ---- plan ------------------------------------------------------------------------------

export type Method = "both" | "company_pages" | "search";

export interface PlannedQuery {
  query: string; // as the actor reports it back (site: prefix included)
  leadIds: string[];
  kind: "name" | "person_named" | "team_page";
  seed?: { name: string; role: string | null; credential: string | null };
}

export interface PlannedCompany {
  slug: string;
  url: string;
  leadIds: string[];
}

export interface LinkedInPlan {
  queries: PlannedQuery[];
  companies: PlannedCompany[];
}

const SITE = "site:linkedin.com/in";
const DECISION = /owner|founder|ceo|president|principal|managing|partner|proprietor|director/i;

export function companySlug(url: string | null | undefined): string | null {
  const m = /linkedin\.com\/(?:company|school)\/([^/?#]+)/i.exec(url ?? "");
  return m ? decodeURIComponent(m[1]).toLowerCase() : null;
}

function quote(s: string): string {
  return `"${s.replace(/"/g, "")}"`;
}

/** Words of page headings that team pages pass off as people ("Bench Warrant", "Client Testimonials"): no paid search for those. */
const NOT_A_NAME = new Set([
  "client", "clients", "testimonials", "reviews", "magazine", "award", "awards", "county", "deputy", "state", "city", "court", "bench", "warrant", "felony", "forgery", "injury", "injuries",
  "managing", "partner", "attorney", "attorneys", "lawyer", "lawyers", "first", "free", "contact", "our", "team", "meet", "about", "services", "practice", "areas", "office", "law", "firm",
  "dental", "dentistry", "roofing", "insurance", "emergency", "customer", "service",
]);

export function planLinkedIn(
  leads: Lead[],
  presence: Map<string, PresenceRow>,
  opts: { method: Method; seedsPerLead: number },
): LinkedInPlan {
  const queries = new Map<string, PlannedQuery>();
  const companies = new Map<string, PlannedCompany>();
  const addQuery = (q: Omit<PlannedQuery, "leadIds">, leadId: string) => {
    const hit = queries.get(q.query) ?? { ...q, leadIds: [] };
    if (!hit.leadIds.includes(leadId)) hit.leadIds.push(leadId);
    queries.set(q.query, hit);
  };
  for (const lead of leads) {
    const row = presence.get(lead.id);
    let hasCompany = false;
    if (opts.method !== "search") {
      for (const url of (row?.linkedin?.companies ?? []).slice(0, 2)) {
        const slug = companySlug(url);
        if (!slug) continue;
        hasCompany = true;
        const hit = companies.get(slug) ?? { slug, url: `https://www.linkedin.com/company/${slug}/`, leadIds: [] };
        if (!hit.leadIds.includes(lead.id)) hit.leadIds.push(lead.id);
        companies.set(slug, hit);
      }
    }
    if (opts.method === "company_pages") continue;
    const city = lead.city ? ` ${quote(lead.city)}` : "";
    const person = personNamed(lead.name);
    if (person) {
      const prof = professionOf(lead);
      addQuery({ query: `${SITE} ${quote(person)}${prof ? ` ${prof.query}` : ""}${city}`, kind: "person_named", seed: { name: person, role: null, credential: null } }, lead.id);
    } else if (!hasCompany) {
      addQuery({ query: `${SITE} ${quote(coreName(lead.name))}`, kind: "name" }, lead.id);
    }
    const team = [...(row?.people ?? [])].sort(
      (a, b) => Number(DECISION.test(b.role ?? "")) - Number(DECISION.test(a.role ?? "")),
    );
    const place = new Set((lead.city ?? "").toLowerCase().split(/\s+/));
    const named = team.filter((p) => !p.name.toLowerCase().split(/\s+/).some((w) => NOT_A_NAME.has(w) || place.has(w)));
    for (const p of named.slice(0, opts.seedsPerLead)) {
      if (person && sameName(p.name, person)) continue;
      addQuery({ query: `${SITE} ${quote(p.name)}${city}`, kind: "team_page", seed: { name: p.name, role: p.role, credential: p.credential } }, lead.id);
    }
  }
  return { queries: [...queries.values()], companies: [...companies.values()] };
}

// ---- resolve ---------------------------------------------------------------------------

export type Tier = "verified" | "probable" | "possible";

export interface Person {
  name: string;
  url: string;
  location: string | null;
  in_city: boolean | null;
  role: string | null;
  role_source: string | null;
  decision_maker: "yes" | "likely" | "no" | "unknown";
  tier: Tier;
  evidence: string[];
}

const STAFF = /hygienist|assistant|\basst\b|\brda\b|\brdh\b|coordinator|receptionist|front desk|paralegal|intern\b|student|technician|cashier|server\b|host(ess)?\b|scheduler|billing|associate attorney|treatment coordinator/i;
const STAFF_SRC = STAFF.source;
const SCHOOL = /universit|college|school|institute|academy|\bucla\b|\butexas\b/i;
const CRED_IN_NAME = /,?\s*\b(dds|d\.d\.s\.?|dmd|d\.m\.d\.?|md|esq\.?|cpa|dvm|fagd|msd)\b\.?/gi;
const DM = /owner|founder|ceo|chief|president|principal|managing (partner|director|attorney|member)|\bpartner\b|proprietor|general manager|practice (manager|administrator|owner)|office manager|director of operations|operations manager|executive chef|head chef/i;
const PROFESSIONAL = /dentist|orthodontist|periodontist|endodontist|attorney|lawyer|physician|doctor|chiropractor|\bdds\b|\bdmd\b|\bmd\b|\besq|\bcpa\b|\bdvm\b/i;
const DM_SRC = DM.source;
const PROFESSIONAL_SRC = PROFESSIONAL.source;

function tokens(s: string | null | undefined): string[] {
  return [...nameTokens(s)];
}

export function sameName(a: string | null | undefined, b: string | null | undefined): boolean {
  const x = tokens(a);
  const y = new Set(tokens(b));
  return x.length >= 2 && y.has(x[0]) && y.has(x[x.length - 1]);
}

const JOB_WORD = new RegExp(`${DM_SRC}|${STAFF_SRC}|${PROFESSIONAL_SRC}|professor|faculty|lecturer|manager|director`, "i");

/** "The University of Texas at Austin" is where they studied, not a role. */
function schoolOnly(text: string): boolean {
  return SCHOOL.test(text) && !JOB_WORD.test(text);
}

/** "Jane Roe - Owner - Acme Dental | LinkedIn" -> "Owner" */
export function titleRole(title: string | null | undefined, name?: string): string | null {
  if (!title) return null;
  const parts = title.replace(/\s*\|\s*LinkedIn.*$/i, "").split(/\s+[-–—]\s+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return null;
  const role = parts[1];
  if (role.length > 80 || (name && sameName(role, name)) || schoolOnly(role)) return null;
  return role;
}

function decisionMaker(role: string | null, extra: string, professional: boolean): Person["decision_maker"] {
  const text = `${role ?? ""} ${extra}`;
  if (role && DM.test(role)) return "yes";
  if (role && STAFF.test(role)) return "no";
  // small practices: the dentist/attorney (a "Dr" or credential on the site) often owns it
  if (PROFESSIONAL.test(text) || (professional && /^dr\.?$/i.test(role ?? ""))) return "likely";
  return "unknown";
}

/** "Mike Meek, DDS, FAGD" -> "DDS, FAGD" */
function credentialsIn(name: string | undefined): string | null {
  const found = [...(name ?? "").matchAll(CRED_IN_NAME)].map((m) => m[1].toUpperCase().replace(/\./g, ""));
  return found.length ? [...new Set(found)].join(", ") : null;
}

function cityMatch(lead: Lead, location: string | null | undefined): boolean | null {
  if (!lead.city || !location) return null;
  const loc = nameTokens(location);
  return tokens(lead.city).every((w) => loc.has(w));
}

function profileText(r: LinkedInRow): string {
  return [
    r.headline, r.about, r.company, ...(r.current_companies ?? []),
    ...(r.experience ?? []).flatMap((e) => [e.company, e.title]),
    ...(r.education ?? []).flatMap((e) => [e.school, e.degree]),
    r.search?.title, r.search?.snippet, r.name,
  ].filter(Boolean).join(" ");
}

function employerNamesBusiness(lead: Lead, r: LinkedInRow): string | null {
  const current = [...(r.current_companies ?? []), ...(r.experience ?? []).filter((e) => e.current).map((e) => e.company ?? "")];
  for (const c of current) if (namesBusiness(lead, c)) return `works at "${c}"`;
  if (namesBusiness(lead, r.headline)) return "headline names the business";
  const role = r.search?.title?.replace(/\s*\|\s*LinkedIn.*$/i, "");
  if (role && namesBusiness(lead, role.split(/\s+[-–—]\s+/).slice(1).join(" "))) return "Google's result names the business";
  return null;
}

function listsDomain(lead: Lead, r: LinkedInRow): boolean {
  return !!lead.domain && (r.websites ?? []).some((w) => registrable(w) === lead.domain);
}

const TIER_RANK: Record<Tier, number> = { verified: 0, probable: 1, possible: 2 };
const DM_RANK = { yes: 0, likely: 1, unknown: 2, no: 3 };

export interface Resolved {
  people: Map<string, Person[]>;
  companies: Map<string, { url: string; verified: boolean; size?: string; industry?: string }[]>;
}

export function resolvePeople(leads: Lead[], plan: LinkedInPlan, rows: LinkedInRow[]): Resolved {
  const byId = new Map(leads.map((l) => [l.id, l]));
  const queryPlan = new Map(plan.queries.map((q) => [q.query, q]));
  const companyPlan = new Map(plan.companies.map((c) => [c.slug, c]));
  const companies: Resolved["companies"] = new Map();
  const verifiedCompany = new Map<string, Set<string>>(); // slug -> lead ids whose domain it carries
  for (const r of rows) {
    if (r.dataType !== "company") continue;
    const slug = companySlug(r.url);
    const planned = slug ? companyPlan.get(slug) : undefined;
    if (!slug || !planned) continue;
    for (const id of planned.leadIds) {
      const lead = byId.get(id);
      if (!lead) continue;
      const verified = !!lead.domain && registrable(r.website) === lead.domain;
      if (verified) verifiedCompany.set(slug, new Set([...(verifiedCompany.get(slug) ?? []), id]));
      companies.set(id, [...(companies.get(id) ?? []), { url: r.url, verified, size: r.size, industry: r.industry }]);
    }
  }

  const people = new Map<string, Person[]>();
  for (const r of rows) {
    if (r.dataType !== "profile") continue;
    const q = r.search?.query ? queryPlan.get(r.search.query) : undefined;
    const fromSlug = companySlug(r.fromCompany);
    const candidates = new Set<string>([...(q?.leadIds ?? []), ...(fromSlug ? companyPlan.get(fromSlug)?.leadIds ?? [] : [])]);
    let text: string | null = null; // built once per row, if a lead needs it
    for (const id of candidates) {
      const lead = byId.get(id);
      if (!lead) continue;
      const evidence: string[] = [];
      const inCity = cityMatch(lead, r.location);
      const prof = professionOf(lead);
      text ??= profileText(r);
      const professionOk = prof ? prof.pattern.test(text) : null;
      const employer = employerNamesBusiness(lead, r);
      const domain = listsDomain(lead, r);
      const seedHit = q?.seed && sameName(q.seed.name, r.name) ? q.seed : null;
      const fromVerified = !!fromSlug && (verifiedCompany.get(fromSlug)?.has(id) ?? false);

      let tier: Tier | null = null;
      if (domain) {
        tier = "verified";
        evidence.push(`their LinkedIn lists ${lead.domain}`);
      }
      if (seedHit) {
        // a same-name profile elsewhere is someone else (P0/P4: one website name
        // matched people in 4-5 other cities), unless something else ties it
        if (inCity === false && !domain && !employer && !fromSlug) continue;
        evidence.push(q!.kind === "team_page" ? `named on the business's website${seedHit.role ? ` (${seedHit.role})` : ""}` : "the listing carries their name");
        if (inCity !== false && (professionOk === true || (professionOk === null && employer))) tier ??= "verified";
        else tier ??= "possible";
      }
      if (fromVerified) {
        evidence.push("listed on the business's LinkedIn company page");
        if (inCity === true) tier ??= "verified";
        else tier ??= "possible";
      }
      if (employer) {
        evidence.push(employer);
        tier ??= inCity === false ? "possible" : "probable";
      }
      if (!tier) continue; // a search result about someone else
      if (inCity === true) evidence.push(`in ${lead.city}`);
      if (inCity === false) evidence.push(`lives elsewhere (${r.location})`);
      if (professionOk === false) evidence.push(`profile doesn't mention ${prof!.group} work`);

      let role: string | null = null;
      let roleSource: string | null = null;
      const fromSeed = seedHit?.role || (seedHit?.credential ? seedHit.credential : null);
      if (fromSeed) [role, roleSource] = [fromSeed, "business website"];
      else if ((role = titleRole(r.search?.title, r.name))) roleSource = "Google result";
      else if (r.headline && !schoolOnly(r.headline)) [role, roleSource] = [r.headline, "LinkedIn headline"];
      else if ((role = credentialsIn(r.name))) roleSource = "name";
      const person: Person = {
        name: r.name ?? "",
        url: r.url,
        location: r.location ?? null,
        in_city: inCity,
        role,
        role_source: roleSource,
        decision_maker: decisionMaker(role, `${r.name ?? ""} ${seedHit?.credential ?? ""}`, !!prof && ["dental", "medical", "legal"].includes(prof.group)),
        tier,
        evidence,
      };
      const list = people.get(id) ?? [];
      const same = list.findIndex((p) => p.url === person.url);
      if (same < 0) list.push(person);
      else if (TIER_RANK[person.tier] < TIER_RANK[list[same].tier]) list[same] = person;
      people.set(id, list);
    }
  }
  for (const [id, list] of people) {
    list.sort((a, b) => TIER_RANK[a.tier] - TIER_RANK[b.tier] || DM_RANK[a.decision_maker] - DM_RANK[b.decision_maker]);
    people.set(id, list);
  }
  return { people, companies };
}
