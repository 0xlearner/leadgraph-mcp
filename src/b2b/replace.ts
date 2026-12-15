/**
 * Replacement contacts: someone left, so who holds their role at the old
 * company now? Pure functions. A candidate must work there today, by their
 * profile or the company's own team page, in a comparable role. That they took
 * over from this person can't be known, so it's never claimed.
 */

import { orderedTokens } from "../leads.js";
import { companySlug, sameName, titleRole, type LinkedInRow, type PresenceRow } from "../people.js";
import { cleanName, companyLabel, currentJobs, matchCompany, mentions, profileId, type Confidence, type Contact, type Evidence, type Freshness } from "./contacts.js";

export interface Replacement {
  name: string;
  title: string;
  linkedin_url: string | null;
  confidence: Confidence;
  same_role: boolean; // false: the same line of work at another level, or a narrower or wider remit
  in_crm: boolean; // already one of the imported contacts
  evidence: Evidence[];
}

export interface ReplacementPlan {
  /** Contacts of one company and role share a search; `queries` has one per spelling of the title, best first. */
  roles: { queries: string[]; keys: string[] }[];
  no_title: string[]; // keys: the CRM has no title, so there's no role to look for
}

// ---- roles --------------------------------------------------------------------------------

interface Role {
  level: number; // 4 chief, 3 VP or head, 2 director, 1 manager or lead, 0 none said
  subject: Set<string>;
}

const PHRASES: [RegExp, string][] = [
  [/\b(co[- ]?)?founder\b/g, " "],
  [/\bceo\b|\bchief executive( officer)?\b/g, " chief topjob "],
  [/\bcfo\b|\bchief financial\b/g, " chief finance "],
  [/\bcoo\b|\bchief operating\b/g, " chief operations "],
  [/\bcto\b|\bchief (technology|technical)\b/g, " chief technology "],
  [/\bcmo\b/g, " chief marketing "],
  [/\bcro\b/g, " chief revenue "],
  [/\bcpo\b/g, " chief product "],
  [/\bciso\b|\bchief information security\b/g, " chief security "],
  [/\bcio\b/g, " chief information "],
  [/\bchro\b/g, " chief people "],
  [/\b(senior |executive |sr\.? )?vice[- ]president\b|\b[se]vp\b/g, " vp "],
  [/\brev ?ops\b/g, " revenue operations "],
  [/\bhuman resources\b|\bhr\b/g, " people "],
  [/\binformation technology\b/g, " information "],
];
const SAME_WORD: Record<string, string> = { financial: "finance", ops: "operations", eng: "engineering", technical: "technology", tech: "technology", mktg: "marketing", comms: "communications", products: "product" };
const LEVELS: Record<string, number> = { chief: 4, president: 4, vp: 3, head: 3, director: 2, manager: 1, lead: 1 };
const NOISE = new Set(["officer", "of", "the", "and", "for", "a", "in", "senior", "sr", "junior", "jr", "global", "group", "associate", "principal", "interim", "acting"]);
const NOT_THE_JOB = /\b(assistant|chief of staff|advis[eo]r|board|investor|former(ly)?|ex|previous(ly)?|retired|aspiring|intern)\b|\bto the\b/i;

export function parseRole(title: string): Role {
  let s = ` ${title.toLowerCase()} `;
  for (const [re, to] of PHRASES) s = s.replace(re, to);
  const role: Role = { level: 0, subject: new Set() };
  for (const raw of orderedTokens(s)) {
    const w = SAME_WORD[raw] ?? raw;
    if (w in LEVELS) role.level = Math.max(role.level, LEVELS[w]);
    else if (!NOISE.has(w)) role.subject.add(w);
  }
  if (!role.subject.size && role.level === 4) role.subject.add("topjob"); // a plain "President"
  return role;
}

/** "same": the same remit, a level apart at most. "similar": one remit inside the other, or another level. */
export function compareRoles(want: Role, have: Role): "same" | "similar" | null {
  if (!want.subject.size || !have.subject.size) return null;
  const shared = [...want.subject].filter((w) => have.subject.has(w)).length;
  const equal = shared === want.subject.size && shared === have.subject.size;
  const gap = Math.abs(want.level - have.level);
  if (equal && gap <= 1) return "same";
  if (want.subject.has("topjob") || have.subject.has("topjob")) return null;
  return (equal || shared === want.subject.size || shared === have.subject.size) && gap <= 2 ? "similar" : null;
}

/** "Chief Executive Officer, Acme" -> the role alone; "CFO, Acme Distribution" is a division's and stays. */
function withoutCompany(role: string, names: string[]): string {
  const own = new Set(names.map((n) => orderedTokens(n).join("")).filter(Boolean));
  for (const m of role.matchAll(/\s*(?:,|\s[-–—]|\bof\b|\bfor\b)\s+/gi)) {
    const rest = orderedTokens(role.slice(m.index + m[0].length)).join("");
    if (own.has(rest)) return role.slice(0, m.index).trim();
  }
  return role;
}

/** The job a title or headline names at this company: "CEO @ Acme | Board member at Other" -> "CEO". */
function rolesIn(text: string, c: Contact, employer?: string): string[] {
  const names = [companyLabel(c), c.company ?? "", employer ?? ""];
  return text
    .split(/\s*[|·•;]\s*/)
    .flatMap((part) => {
      const at = /^(.*?)\s*(?:\bat\b|@)\s*(.*)$/i.exec(part);
      if (at?.[2] && !/^(\.\.\.|…)/.test(at[2]) && mentions(at[2], c) !== "current" && matchCompany(c, at[2]) !== "exact") return []; // a job elsewhere
      const role = withoutCompany((at ? at[1] : part).replace(/\s*(\.\.\.|…)$/, "").trim(), names);
      return [role, ...role.split(/\s*[&/]\s*/)];
    })
    .filter((r) => r.length > 1 && !NOT_THE_JOB.test(r));
}

// ---- plan ---------------------------------------------------------------------------------

const q = (s: string) => `"${s.replace(/"/g, "")}"`;
const SPELLED: [RegExp, string[]][] = [
  [/^(co-?founder (and|&) )?(ceo|chief executive officer)$/i, ["CEO", "Chief Executive Officer"]],
  [/^(cfo|chief financial officer)$/i, ["CFO", "Chief Financial Officer"]],
  [/^(coo|chief operating officer)$/i, ["COO", "Chief Operating Officer"]],
  [/^(cto|chief technology officer)$/i, ["CTO", "Chief Technology Officer"]],
  [/^(cmo|chief marketing officer)$/i, ["CMO", "Chief Marketing Officer"]],
  [/^(cro|chief revenue officer)$/i, ["CRO", "Chief Revenue Officer"]],
  [/^(cpo|chief product officer)$/i, ["CPO", "Chief Product Officer"]],
  [/^(cio|chief information officer)$/i, ["CIO", "Chief Information Officer"]],
];

/**
 * The spellings worth searching, one at a time: on Apify (2026-12) Google ended
 * a session after about two pages of `("VP Sales" OR "Head of Sales")`, and let
 * plain quoted searches run on.
 */
export function spellings(title: string): string[] {
  const t = title.replace(/\s*(\||@|\bat\b).*$/i, "").replace(/\s+/g, " ").trim();
  const known = SPELLED.find(([re]) => re.test(t));
  if (known) return known[1];
  const m = /^((?:senior |sr\.? |executive )?vice president|[se]?vp|head|director)(?:,| of| -)?\s+(.+)$/i.exec(t);
  if (!m) return [t];
  const subject = m[2].trim();
  if (/vice|vp/i.test(m[1])) return [`VP of ${subject}`, `VP ${subject}`, `Vice President of ${subject}`, `Head of ${subject}`];
  return /head/i.test(m[1]) ? [`Head of ${subject}`, `VP of ${subject}`, `Director of ${subject}`] : [`Director of ${subject}`, `${subject} Director`, `Head of ${subject}`];
}

/** Who to look for: the given contacts' roles; `fallback` where the CRM has no title. */
export function planReplacements(contacts: Contact[], fallback?: string): ReplacementPlan {
  const byRole = new Map<string, { queries: string[]; keys: string[] }>();
  const no_title: string[] = [];
  for (const c of contacts) {
    const title = c.title ?? fallback;
    if (!title || !parseRole(title).subject.size) {
      no_title.push(c.key);
      continue;
    }
    const queries = spellings(title).map((s) => `site:linkedin.com/in ${q(companyLabel(c))} ${q(s)}`);
    const had = byRole.get(queries[0].toLowerCase());
    if (had) had.keys.push(c.key);
    else byRole.set(queries[0].toLowerCase(), { queries, keys: [c.key] });
  }
  return { roles: [...byRole.values()], no_title };
}

/** The next search for each role nobody was found for: the first spelling that got no answer yet. */
export function retryQueries(plan: ReplacementPlan, found: Map<string, Replacement[]>, answered: ReadonlySet<string>): string[] {
  return plan.roles.filter((r) => !r.keys.some((k) => found.get(k)?.length)).flatMap((r) => r.queries.find((x) => !answered.has(x)) ?? []);
}

/** The people worth a search: those a check found to have left. */
export function leavers(contacts: Contact[], verdicts: Freshness[], ids?: string[]): Contact[] {
  const gone = new Set(verdicts.filter((v) => v.status === "moved" || v.status === "left_unknown").map((v) => v.key));
  const only = ids?.length ? new Set(ids) : null;
  return contacts.filter((c) => gone.has(c.key) && (!only || c.ids.some((id) => only.has(id))));
}

// ---- candidates ---------------------------------------------------------------------------

const RANK: Record<Confidence, number> = { verified: 0, probable: 1, possible: 2 };
const MAX_EACH = 3;

/** contact key -> up to three people in that role at the company now, best first. */
export function findReplacements(gone: Contact[], all: Contact[], d: { rows: LinkedInRow[]; sites: PresenceRow[] }, fallback?: string): Map<string, Replacement[]> {
  const sites = new Map(d.sites.map((s) => [s.businessId, s]));
  const people = [...new Map(d.rows.filter((r) => r.dataType === "profile").map((r) => [profileId(r.url) ?? r.url, r])).values()];
  const left = (c: Contact) => gone.filter((g) => companyLabel(g).toLowerCase() === companyLabel(c).toLowerCase());
  const out = new Map<string, Replacement[]>();

  for (const c of gone) {
    const title = c.title ?? fallback;
    if (!title) continue;
    const want = parseRole(title);
    const site = c.domain ? sites.get(c.domain) : undefined;
    const official = new Set((site?.linkedin?.companies ?? []).map(companySlug).filter((s): s is string => !!s));
    const exLeft = left(c);
    const isGone = (name: string, url: string | null) => exLeft.some((g) => (g.profile && g.profile === profileId(url ?? "")) || sameName(g.name, name));
    const inCrm = (name: string, url: string | null) => all.some((x) => (x.profile && x.profile === profileId(url ?? "")) || (sameName(x.name, name) && companyLabel(x).toLowerCase() === companyLabel(c).toLowerCase()));
    const best = (roles: string[]): { title: string; fit: "same" | "similar" } | null => {
      const fits = roles.map((t) => ({ title: t, fit: compareRoles(want, parseRole(t)) })).filter((x): x is { title: string; fit: "same" | "similar" } => !!x.fit);
      return fits.find((x) => x.fit === "same") ?? fits[0] ?? null;
    };
    const found: (Replacement & { position: number })[] = [];

    for (const r of people) {
      const name = cleanName(r.name ?? "");
      if (!name || isGone(name, r.url)) continue;
      const jobs = currentJobs(r).map((j) => ({ ...j, match: matchCompany(c, j.company, j.url, official) }));
      // "Chipotle Mexican Grill" for Chipotle: perhaps another company, so only "possible"
      const job = jobs.find((j) => j.match === "exact") ?? jobs.find((j) => j.match === "loose");
      // another company of the same name has another LinkedIn page
      const page = companySlug(job?.url);
      if (job && page && official.size && !official.has(page)) continue;
      const google = r.search?.title?.replace(/\s*[|–-]\s*LinkedIn.*$/i, "") ?? null;
      const saysSo = mentions([r.headline, google].filter(Boolean).join(" | "), c) === "current";
      // the page shows another employer: whatever Google remembers is old
      if (!job && (jobs.length || !saysSo)) continue;
      const listed = (r.experience ?? []).filter((e) => e.current && e.title && matchCompany(c, e.company, e.company_url, official) === "exact").map((e) => e.title!);
      const fit = best([...listed.filter((t) => !NOT_THE_JOB.test(t)), ...[r.headline, titleRole(google, r.name)].flatMap((t) => (t ? rolesIn(t, c, job?.company) : []))]);
      if (!fit) continue;
      const evidence: Evidence[] = [];
      if (job) evidence.push({ source: "linkedin_profile", url: r.url, says: `current employer: ${job.company}` });
      evidence.push({ source: listed.includes(fit.title) || r.headline?.includes(fit.title) ? "linkedin_profile" : "google_result", url: r.url, says: `title: ${fit.title}` });
      found.push({ name, title: fit.title, linkedin_url: r.url, confidence: job?.match === "exact" && fit.fit === "same" ? "probable" : "possible", same_role: fit.fit === "same", in_crm: inCrm(name, r.url), evidence, position: r.search?.position ?? 99 });
    }

    for (const p of site?.people ?? []) {
      if (!p.role || isGone(p.name, null) || NOT_THE_JOB.test(p.role)) continue;
      const fit = best([p.role, ...p.role.split(/\s*[&/|]\s*/)]);
      if (!fit) continue;
      const says: Evidence = { source: "company_website", url: site?.website?.url ?? null, says: `the company's site: ${p.name}, ${p.role}` };
      const known = found.find((f) => sameName(f.name, p.name));
      if (known) {
        known.evidence.push(says);
        known.same_role ||= fit.fit === "same";
        if (fit.fit === "same") [known.title, known.confidence] = [p.role, "verified"];
      } else {
        // a team page can be out of date, so alone it's "probable" at best
        found.push({ name: p.name, title: p.role, linkedin_url: null, confidence: fit.fit === "same" ? "probable" : "possible", same_role: fit.fit === "same", in_crm: inCrm(p.name, null), evidence: [says], position: 50 });
      }
    }

    found.sort((a, b) => RANK[a.confidence] - RANK[b.confidence] || Number(b.same_role) - Number(a.same_role) || a.position - b.position);
    out.set(c.key, found.slice(0, MAX_EACH).map(({ position: _, ...r }) => r));
  }
  return out;
}
