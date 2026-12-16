/**
 * Account signals: what changed at a company since the last look. Pure
 * functions: build one snapshot per account from the actors' rows, and compare
 * it with the previous one. The first snapshot is a baseline: no signals.
 *
 * Two rules keep noise out. A source that failed, or whose page doesn't carry
 * the account's domain, is missing, not empty: its last known state is carried
 * forward and nothing is concluded from it. And a list that Google or a site
 * returns in part (leaders, team pages) never proves someone left; only that
 * person's own profile does.
 */

import { orderedTokens, registrable } from "../leads.js";
import { companySlug, sameName, titleRole, type LinkedInRow, type PresenceRow } from "../people.js";
import { checkContacts, cleanName, matchCompany, profileId, type Contact } from "./contacts.js";
import { compareNews, type NewsState } from "./news.js";
import { compareSite, type SiteState } from "./website.js";

export const SOURCES = ["hiring", "company", "leadership", "tech", "website", "news", "employer"] as const;
export type Source = (typeof SOURCES)[number];
export type Strength = "low" | "med" | "high";

export interface Account {
  domain: string;
  name: string;
  linkedin?: string; // company page slug, once verified
  glassdoor?: number; // employer id, once verified
}

export interface IndeedRow {
  id: string;
  url: string;
  title: string;
  company?: string | null;
  company_website?: string | null;
  location?: string | null;
  posted_at?: string | null;
  description?: string | null;
  searchQuery?: string | null;
}

export interface GlassdoorRow {
  dataType: string;
  employerId: number;
  name?: string | null;
  url?: string | null;
  website?: string | null;
  size?: string | null;
  revenue?: string | null;
  industry?: string | null;
  overallRating?: number | null;
  ceoApproval?: number | null;
  ceoName?: string | null;
  businessOutlook?: number | null;
  reviewCount?: number | null;
  companyInput?: string | null;
  // reviews
  employerUrl?: string | null;
  date?: string | null;
  title?: string | null;
  pros?: string | null;
  cons?: string | null;
  advice?: string | null;
}

export interface Job {
  id: string;
  title: string;
  url: string;
  fn: string;
  posted: string | null;
  leader?: boolean;
  keywords?: string[];
}

export interface Leader {
  id: string; // linkedin.com/in/<id>
  name: string;
  role: string | null;
  start?: string | null;
}

export interface TechItem {
  name: string;
  category: string;
  source: string; // page, header or tag_manager
  evidence: string;
  since?: string; // when a later check first saw it; absent: there at the baseline
  missing_since?: string; // not seen at the last check: gone only if the next one agrees
}

export interface Snapshot {
  domain: string;
  name: string;
  at: string;
  baseline: boolean;
  /** When each source was last read well; absent: never. */
  read: Partial<Record<Source, string>>;
  jobs?: Job[]; // open postings from the last two weeks
  seen_jobs?: string[]; // ids of earlier postings, so a repost isn't news
  company?: { slug: string; url: string; size: string | null; employees: number | null; followers: number | null };
  leaders?: Leader[];
  tech?: { version: number; complete: boolean; items: TechItem[] };
  site?: SiteState;
  news?: NewsState;
  employer?: { id: number; url: string | null; rating: number | null; ceo: string | null; ceo_approval: number | null; outlook: number | null; reviews: number | null; size: string | null; revenue: string | null; industry: string | null; last_review: string | null };
  signals: Signal[];
}

export interface Signal {
  domain: string;
  company: string;
  type: string;
  summary: string;
  detail: Record<string, unknown>;
  evidence_url: string | null;
  strength: Strength;
  detected_at: string;
}

// ---- jobs ----------------------------------------------------------------------------------

const FUNCTIONS: [string, RegExp][] = [
  ["customer success", /customer (success|support|experience|service)|implementation|onboarding specialist|technical support/i],
  ["marketing", /market|brand|content|growth|\bseo\b|communications|demand gen/i],
  ["sales", /sales|account (executive|manager|director)|business development|\b(bdr|sdr|ae)\b|revenue|partner(ship)?s?\b|solutions? (engineer|consultant|architect)/i],
  ["data", /\bdata\b|analytics|machine learning|\b(ml|ai)\b|scientist/i],
  ["security and it", /security|\bit\b|systems? admin|network engineer/i],
  ["engineering", /engineer|developer|devops|\bsre\b|architect|\bqa\b|software/i],
  ["product", /product (manager|owner|lead|director|operations)|\bproduct\b/i],
  ["design", /design|\bux\b|\bui\b/i],
  ["finance", /financ|account(ant|ing)|tax|treasury|payroll|controller|corporate development/i],
  ["people", /recruit|talent|human resources|\bhr\b|people (ops|operations|partner)/i],
  ["legal", /counsel|legal|compliance|paralegal|privacy/i],
  ["operations", /operations|supply chain|logistics|project manager|program manager|warehouse|manufactur/i],
];

export function jobFunction(title: string): string {
  return FUNCTIONS.find(([, re]) => re.test(title))?.[0] ?? "other";
}

const LEADER_ROLE = /\b(chief [a-z ]+ officer|c[efmoprt]o|cro|ciso|vp|svp|evp|vice president|president|head of|general manager|(co-?)?founder)\b|\bdirector\b(?!'s)/i;

/** A leadership role, or one of the roles the monitor watches ("VP Sales" matches "VP of Enterprise Sales"). */
export function isLeadership(title: string, roles: string[] = []): boolean {
  if (/\b(assistant|executive assistant|chief of staff) to\b|\bassistant\b/i.test(title)) return false;
  if (!roles.length) return LEADER_ROLE.test(title);
  const words = new Set(normRole(title));
  return roles.some((r) => {
    const want = normRole(r);
    return want.length > 0 && want.every((w) => words.has(w));
  });
}

function normRole(s: string): string[] {
  return orderedTokens(s.replace(/vice president/gi, "vp").replace(/\brev ?ops\b/gi, "revenue operations")).filter((w) => !["of", "the", "and", "for"].includes(w));
}

function hasPhrase(text: string, phrase: string): boolean {
  return new RegExp(`(?<![\\p{L}\\p{N}])${phrase.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(text);
}

/** Postings by the account itself: its website is the domain, or (when the row has none) its exact name. */
export function accountJobs(a: Account, rows: IndeedRow[], opts: { roles: string[]; keywords: string[] }): Job[] {
  const out = new Map<string, Job>();
  for (const r of rows) {
    const site = registrable(r.company_website);
    if (site ? site !== a.domain : matchCompany({ company: a.name, domain: a.domain }, r.company) !== "exact") continue;
    const text = `${r.title}\n${r.description ?? ""}`;
    const keywords = opts.keywords.filter((k) => hasPhrase(text, k));
    out.set(r.id, {
      id: r.id, title: r.title, url: r.url, fn: jobFunction(r.title), posted: r.posted_at ?? null,
      ...(isLeadership(r.title, opts.roles) ? { leader: true } : {}),
      ...(keywords.length ? { keywords } : {}),
    });
  }
  return [...out.values()];
}

// ---- snapshot ------------------------------------------------------------------------------

export interface Rows {
  indeed: IndeedRow[] | null; // null: the run failed or wasn't asked for
  linkedin: LinkedInRow[] | null;
  sites: PresenceRow[] | null;
  glassdoor: GlassdoorRow[] | null;
}

export interface Options {
  roles: string[];
  keywords: string[];
  technologies?: string[]; // the ones the user sells against or alongside
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** "Nov 2026" or "2026-11" -> days before `now`; null for a bare year or another language. */
export function startedDaysAgo(start: string | null | undefined, now: string): number | null {
  const iso = /^(\d{4})-(\d{2})/.exec(start ?? "");
  const word = /^([a-z]{3})[a-z]*\.? (\d{4})$/i.exec(start ?? "");
  const [y, m] = iso ? [Number(iso[1]), Number(iso[2]) - 1] : word ? [Number(word[2]), MONTHS.indexOf(word[1].toLowerCase())] : [0, -1];
  return m < 0 ? null : Math.round((Date.parse(now) - Date.UTC(y, m, 1)) / 86_400_000);
}

export function takeSnapshot(a: Account, rows: Rows, prev: Snapshot | null, opts: Options, at: string): Snapshot {
  const snap: Snapshot = { domain: a.domain, name: a.name, at, baseline: !prev, read: { ...(prev?.read ?? {}) }, signals: [] };
  const emit = (type: string, strength: Strength, summary: string, evidence_url: string | null, detail: Record<string, unknown> = {}) =>
    void snap.signals.push({ domain: a.domain, company: a.name, type, summary, detail, evidence_url, strength, detected_at: at });

  hiring(a, rows.indeed, prev, opts, snap, emit);
  company(a, rows.linkedin, prev, snap, emit);
  leadership(a, rows, prev, opts, snap, emit);
  tech(a, rows.sites, prev, opts, snap, emit);
  website(a, rows.sites, prev, opts, snap, emit);
  news(a, rows.sites, prev, opts, snap, emit);
  employer(a, rows.glassdoor, prev, snap, emit);
  return snap;
}

type Emit = (type: string, strength: Strength, summary: string, evidence: string | null, detail?: Record<string, unknown>) => void;

function hiring(a: Account, rows: IndeedRow[] | null, prev: Snapshot | null, opts: Options, snap: Snapshot, emit: Emit): void {
  if (!rows) {
    if (prev?.jobs) [snap.jobs, snap.seen_jobs] = [prev.jobs, prev.seen_jobs];
    return;
  }
  const jobs = accountJobs(a, rows, opts);
  snap.jobs = jobs;
  snap.read.hiring = snap.at;
  const before = new Set([...(prev?.seen_jobs ?? []), ...(prev?.jobs ?? []).map((j) => j.id)]);
  snap.seen_jobs = [...before].slice(-500);
  const since = prev?.read.hiring;
  if (!since) return; // the first time hiring is read
  // posted since the last look (a day's slack: Indeed dates some postings late)
  const floor = Date.parse(since) - 86_400_000;
  const fresh = jobs.filter((j) => !before.has(j.id) && (!j.posted || Date.parse(j.posted) >= floor));
  if (!fresh.length) return;
  const byFn: Record<string, number> = {};
  for (const j of fresh) byFn[j.fn] = (byFn[j.fn] ?? 0) + 1;
  const mix = Object.entries(byFn).sort((x, y) => y[1] - x[1]).map(([f, n]) => `${n} ${f}`).join(", ");
  const list = fresh.slice(0, 10).map((j) => ({ title: j.title, url: j.url, posted: j.posted }));
  const had = prev!.jobs?.length ?? 0;
  const surge = fresh.length >= 5 && fresh.length >= 2 * Math.max(1, had / 2); // a fortnight's postings / 2 = a usual week
  emit(surge ? "hiring_surge" : "new_jobs", surge ? "med" : "low", `${fresh.length} new job posting${fresh.length > 1 ? "s" : ""}: ${mix}`, fresh[0].url, { by_function: byFn, jobs: list });
  for (const j of fresh.filter((x) => x.leader).slice(0, 5)) emit("leadership_opening", "high", `hiring a ${j.title}`, j.url, { posted: j.posted });
  for (const k of opts.keywords) {
    const hit = fresh.filter((j) => j.keywords?.includes(k));
    if (hit.length) emit("job_keyword", "med", `${hit.length} new posting${hit.length > 1 ? "s" : ""} mention "${k}": ${hit[0].title}`, hit[0].url, { keyword: k, jobs: hit.slice(0, 10).map((j) => ({ title: j.title, url: j.url })) });
  }
}

const band = (size: string | null) => Number((size ?? "").replace(/,/g, "").match(/\d+/)?.[0] ?? NaN);

function company(a: Account, rows: LinkedInRow[] | null, prev: Snapshot | null, snap: Snapshot, emit: Emit): void {
  const row = rows?.find((r) => r.dataType === "company" && registrable(r.website) === a.domain);
  if (!row) {
    if (prev?.company) snap.company = prev.company;
    return;
  }
  const now = { slug: companySlug(row.url) ?? "", url: row.url, size: row.size || null, employees: row.employees ?? null, followers: row.followers ?? null };
  const was = prev?.company;
  snap.company = now;
  snap.read.company = snap.at;
  if (!was || was.slug !== now.slug) return;
  const [x, y] = [band(was.size), band(now.size)];
  if (x && y && x !== y) emit("headcount_band", "med", `headcount band ${y > x ? "up" : "down"}: ${was.size} -> ${now.size}`, now.url, { from: was.size, to: now.size });
  const growth = was.followers && now.followers ? now.followers / was.followers - 1 : 0;
  if (Math.abs(growth) >= 0.1 && Math.abs(now.followers! - was.followers!) >= 100) {
    emit("follower_growth", "low", `LinkedIn followers ${growth > 0 ? "+" : ""}${Math.round(100 * growth)}% (${was.followers} -> ${now.followers})`, now.url, { from: was.followers, to: now.followers });
  }
}

function leadership(a: Account, rows: Rows, prev: Snapshot | null, opts: Options, snap: Snapshot, emit: Emit): void {
  if (!rows.linkedin) {
    if (prev?.leaders) snap.leaders = prev.leaders;
    return;
  }
  snap.read.leadership = snap.at;
  const known = new Map((prev?.leaders ?? []).map((l) => [l.id, l]));
  const people = rows.linkedin.filter((r) => r.dataType === "profile");

  // known leaders: their own profile says whether they're still here
  const contacts: Contact[] = [...known.values()].map((l) => ({ key: l.id, ids: [l.id], name: l.name, company: a.name, domain: a.domain, email: null, title: l.role, profile: l.id }));
  const checks = checkContacts(contacts, { plan: [], rows: people, sites: rows.sites ?? [] });
  for (const c of checks) {
    if ((c.status === "moved" && c.confidence === "verified") || c.status === "left_unknown") {
      const l = known.get(c.key)!;
      known.delete(c.key);
      emit("leader_left", "high", `${l.name}${l.role ? ` (${l.role})` : ""} left${c.current_company ? ` for ${c.current_company}` : ""}`, c.profile_url, { person: l.name, role: l.role, new_company: c.current_company, left_on: c.moved_on });
    }
  }

  // people Google finds at the company in a leadership role
  const site = rows.sites?.find((s) => s.businessId === a.domain);
  for (const r of people) {
    const id = profileId(r.url);
    if (!id || known.has(id) || contacts.some((c) => c.key === id)) continue;
    const here = (r.experience ?? []).find((e) => e.current && matchCompany({ company: a.name, domain: a.domain }, e.company, e.company_url) === "exact");
    // another company of the same name ("Clay", "Linear") has another LinkedIn page
    const page = companySlug(here?.company_url);
    if (page && snap.company && page !== snap.company.slug) continue;
    const listed = here || (r.current_companies ?? []).some((c) => matchCompany({ company: a.name, domain: a.domain }, c) === "exact");
    if (!listed) continue;
    const onSite = site?.people?.find((p) => sameName(p.name, r.name));
    const role = here?.title || onSite?.role || titleRole(r.search?.title, r.name) || r.headline || null;
    if (!role || !isLeadership(role, opts.roles)) continue;
    const leader: Leader = { id, name: cleanName(r.name ?? ""), role, start: here?.start ?? null };
    known.set(id, leader);
    // newly found isn't newly hired: only a recent start date makes it news
    const days = startedDaysAgo(leader.start, snap.at);
    if (prev?.read.leadership && days !== null && days <= 120) {
      emit("leader_joined", "high", `${leader.name} joined as ${role} (${leader.start})`, r.url, { person: leader.name, role, started: leader.start });
    }
  }
  snap.leaders = [...known.values()].slice(0, 25);
}

// what a company buys from a vendor with a sales team; the rest (hosting, pixels, consent) is low
const BOUGHT = new Set(["marketing automation", "sales and scheduling", "chat and support", "testing and personalization", "ecommerce", "payments", "recruiting", "cms"]);

/**
 * Technologies added or removed. A site's tags come and go between two loads,
 * so one is only "removed" when two checks in a row miss it, and nothing is
 * concluded from a partial read, or when the detector itself has changed.
 */
function tech(a: Account, rows: PresenceRow[] | null, prev: Snapshot | null, opts: Options, snap: Snapshot, emit: Emit): void {
  const now = rows?.find((r) => r.businessId === a.domain)?.techStack;
  const was = prev?.tech;
  if (!now) {
    if (was) snap.tech = was;
    return;
  }
  snap.read.tech = snap.at;
  const seen = new Map(now.technologies.map((t) => [t.name, t]));
  if (!was || was.version !== now.version) {
    snap.tech = { version: now.version, complete: now.complete, items: [...seen.values()] };
    return;
  }
  const before = new Map(was.items.map((t) => [t.name, t]));
  const url = `https://${a.domain}`;
  const watched = (name: string) => (opts.technologies ?? []).some((t) => t.toLowerCase() === name.toLowerCase());
  const strength = (t: { name: string; category: string }): Strength => (watched(t.name) ? "high" : BOUGHT.has(t.category) ? "med" : "low");

  const items: TechItem[] = [];
  const added: TechItem[] = [];
  for (const t of seen.values()) {
    const old = before.get(t.name);
    const isNew = !old && was.complete; // after a partial read it may have been there all along
    const item: TechItem = { ...t, ...(old?.since ? { since: old.since } : isNew ? { since: snap.at } : {}) };
    items.push(item);
    if (isNew) added.push(item);
  }
  const gone: TechItem[] = [];
  for (const t of was.items) {
    if (seen.has(t.name)) continue;
    if (!now.complete) items.push(t);
    else if (t.missing_since) gone.push(t);
    else items.push({ ...t, missing_since: snap.at });
  }
  snap.tech = { version: now.version, complete: now.complete, items };

  for (const t of added) emit("tech_added", strength(t), `added ${t.name} (${t.category})`, url, { technology: t.name, category: t.category, seen_in: t.source, evidence: t.evidence });
  for (const t of gone) {
    // what came in its place, as far as the same checks show
    const instead = items.filter((x) => x.category === t.category && x.since && x.since >= t.missing_since! && BOUGHT.has(x.category)).map((x) => x.name);
    emit("tech_removed", strength(t), `no longer loads ${t.name} (${t.category})${instead.length ? `; added ${instead.join(", ")}` : ""}`, url, { technology: t.name, category: t.category, last_evidence: t.evidence, missing_since: t.missing_since, added_instead: instead });
  }
}

function website(a: Account, rows: PresenceRow[] | null, prev: Snapshot | null, opts: Options, snap: Snapshot, emit: Emit): void {
  const r = compareSite(a.domain, rows?.find((x) => x.businessId === a.domain), prev?.site, snap.at, (role) => isLeadership(role, opts.roles));
  if (r.state) snap.site = r.state;
  if (r.read) snap.read.website = snap.at;
  for (const c of r.changes) emit(c.type, c.strength, c.summary, c.url, c.detail);
}

function news(a: Account, rows: PresenceRow[] | null, prev: Snapshot | null, opts: Options, snap: Snapshot, emit: Emit): void {
  const r = compareNews(a.name, rows?.find((x) => x.businessId === a.domain), prev?.news, prev?.read.news, snap.at, (title) => opts.roles.length > 0 && isLeadership(title, opts.roles));
  if (r.state) snap.news = r.state;
  if (r.read) snap.read.news = snap.at;
  for (const e of r.fresh) {
    const more = e.articles > 1 ? `, and ${e.articles - 1} more article${e.articles > 2 ? "s" : ""}` : "";
    emit(`news_${e.type}`, e.strength, `"${e.title}" (${[e.publisher, e.date.slice(0, 10)].filter(Boolean).join(", ")}${more})`, e.url, { event: e.type, published: e.date, publisher: e.publisher, articles: e.articles, note: "from headlines only" });
  }
}

const LAYOFF = /\blay-?offs?\b|\blaid off\b|\breduction in force\b|\bRIFs?\b|\bmass (firing|termination)s?\b/i;

function employer(a: Account, rows: GlassdoorRow[] | null, prev: Snapshot | null, snap: Snapshot, emit: Emit): void {
  const row = rows?.find((r) => r.dataType === "company" && (a.glassdoor ? r.employerId === a.glassdoor : registrable(r.website) === a.domain));
  if (!row) {
    if (prev?.employer) snap.employer = prev.employer;
    return;
  }
  const reviews = rows!.filter((r) => r.dataType === "review" && r.employerId === row.employerId && r.date).sort((x, y) => y.date!.localeCompare(x.date!));
  const was = prev?.employer;
  const url = row.url ?? reviews[0]?.employerUrl ?? null;
  const now = {
    id: row.employerId, url, rating: row.overallRating ?? was?.rating ?? null, ceo: row.ceoName ?? was?.ceo ?? null,
    ceo_approval: row.ceoApproval ?? was?.ceo_approval ?? null, outlook: row.businessOutlook ?? was?.outlook ?? null,
    reviews: row.reviewCount ?? was?.reviews ?? null, size: row.size ?? was?.size ?? null, revenue: row.revenue ?? was?.revenue ?? null,
    industry: row.industry ?? was?.industry ?? null, last_review: reviews[0]?.date ?? was?.last_review ?? null,
  };
  snap.employer = now;
  snap.read.employer = snap.at;
  if (!was) return;
  const fresh = reviews.filter((r) => was.last_review && r.date! > was.last_review);
  const moved = (x: number | null, y: number | null, by: number) => x !== null && y !== null && Math.abs(y - x) >= by - 1e-9;
  if (moved(was.rating, now.rating, 0.2)) emit("employer_rating", "med", `Glassdoor rating ${was.rating} -> ${now.rating}`, url, { from: was.rating, to: now.rating });
  if (was.ceo && now.ceo && was.ceo !== now.ceo) emit("ceo_change", "high", `Glassdoor lists ${now.ceo} as CEO (was ${was.ceo})`, url, { from: was.ceo, to: now.ceo });
  else if (moved(was.ceo_approval, now.ceo_approval, 0.1) && (now.reviews ?? 0) >= 50) emit("ceo_approval", "low", `CEO approval ${Math.round(100 * was.ceo_approval!)}% -> ${Math.round(100 * now.ceo_approval!)}%`, url, { from: was.ceo_approval, to: now.ceo_approval });
  const layoffs = fresh.filter((r) => LAYOFF.test([r.title, r.pros, r.cons, r.advice].filter(Boolean).join(" ")));
  if (layoffs.length) emit("layoffs_mentioned", layoffs.length >= 2 ? "high" : "med", `${layoffs.length} of ${fresh.length} new Glassdoor reviews mention layoffs`, layoffs[0].employerUrl ?? url, { reviews: layoffs.slice(0, 3).map((r) => ({ date: r.date, title: r.title })) });
}

// ---- scoring -------------------------------------------------------------------------------

const WEIGHT: Record<Strength, number> = { high: 40, med: 20, low: 5 };

/** account_score 0-100: this run's signals, high 40, med 20, low 5. */
export function accountScore(signals: Signal[]): number {
  return Math.min(100, signals.reduce((n, s) => n + WEIGHT[s.strength], 0));
}
