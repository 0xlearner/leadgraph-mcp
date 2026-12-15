/**
 * Contact freshness: does each CRM contact still work at the company the CRM
 * says? Pure functions: read and deduplicate the contacts, plan the LinkedIn
 * lookups, and turn the rows that come back into a verdict with its evidence.
 *
 * What public LinkedIn pages allow (probed 2026-12): most profiles show only
 * the current employer; earlier jobs, titles and dates are masked. So "moved"
 * usually can't rest on an end date. It needs a different current employer
 * AND something that ties this person to the old company: the profile URL came
 * from the CRM, the old job is listed, or their text names the company. That
 * Google returns the profile for "name" "company" is only a hint: in a live
 * test it did so for 5 of 10 made-up pairs (a namesake with a Calendly link,
 * one who plays the gong), so on its own it's "possible", for a human to check.
 */

import { coreName, orderedTokens, registrable } from "../leads.js";
import { companySlug, sameName, titleRole, type LinkedInRow, type PresenceRow } from "../people.js";

export interface ContactRow {
  id?: string;
  full_name?: string;
  company_name?: string;
  company_domain?: string;
  email?: string;
  title?: string;
  linkedin_url?: string;
  country?: string;
}

/** One person, however many CRM rows they have. */
export interface Contact {
  key: string;
  ids: string[]; // the input rows this check answers for
  name: string;
  company: string | null;
  domain: string | null;
  email: string | null;
  title: string | null;
  profile: string | null; // linkedin.com/in/<id>
}

// ---- input ------------------------------------------------------------------------------

const FREEMAIL = /^(gmail|googlemail|yahoo|ymail|hotmail|outlook|live|msn|icloud|me|mac|aol|proton|protonmail|gmx|mail|yandex|zoho|qq|163|126)\./i;

// header spellings of HubSpot, Salesforce, Apollo and plain exports (letters and digits only)
const HEADERS: Record<string, keyof ContactRow | "first_name" | "last_name"> = {
  id: "id", recordid: "id", recordidcontact: "id", contactid: "id", leadid: "id", vid: "id", crmid: "id",
  fullname: "full_name", name: "full_name", contactname: "full_name",
  firstname: "first_name", lastname: "last_name",
  companyname: "company_name", company: "company_name", accountname: "company_name", associatedcompany: "company_name", organization: "company_name",
  companydomain: "company_domain", companydomainname: "company_domain", domain: "company_domain", website: "company_domain", websiteurl: "company_domain", companywebsite: "company_domain",
  email: "email", emailaddress: "email", workemail: "email",
  title: "title", jobtitle: "title",
  linkedinurl: "linkedin_url", linkedin: "linkedin_url", personlinkedinurl: "linkedin_url", linkedinprofile: "linkedin_url", linkedinprofileurl: "linkedin_url",
  country: "country", countryregion: "country", mailingcountry: "country",
};

/** RFC 4180 cells; the delimiter is the header's most frequent of , ; tab. */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const head = src.split(/\r?\n/, 1)[0];
  const sep = [",", ";", "\t"].sort((a, b) => head.split(b).length - head.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') (cell += '"'), i++;
      else quoted = false;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) row.push(cell), (cell = "");
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      rows.push([...row, cell]);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((r) => r.some((x) => x.trim()));
}

export function contactsFromCsv(text: string): ContactRow[] {
  const [header, ...lines] = parseCsv(text);
  if (!header) return [];
  const cols = header.map((h) => HEADERS[h.toLowerCase().replace(/[^a-z0-9]/g, "")]);
  if (!cols.includes("full_name") && !cols.includes("last_name") && !cols.includes("linkedin_url")) {
    throw new Error(`The CSV needs a name column (full_name, or First Name and Last Name) or linkedin_url; found: ${header.join(", ")}`);
  }
  return lines.map((cells) => {
    const r: Record<string, string> = {};
    cols.forEach((c, i) => {
      const v = cells[i]?.trim();
      if (c && v && !r[c]) r[c] = v;
    });
    const { first_name, last_name, ...row } = r;
    row.full_name ||= [first_name, last_name].filter(Boolean).join(" ");
    return row as ContactRow;
  });
}

export function profileId(url: string | null | undefined): string | null {
  const m = /linkedin\.com\/(?:in|pub)\/([^/?#\s]+)/i.exec(url ?? "");
  if (!m) return null;
  try {
    return decodeURIComponent(m[1]).toLowerCase();
  } catch {
    return m[1].toLowerCase();
  }
}

const CRED = /,?\s+(?:ph\.?d|mba|md|cpa|esq|pmp|jr|sr|ii|iii)\.?(?=\s|,|$)/gi;

/** "Dr. Jane Q. Roe, MBA" -> "Jane Roe"; "Roe, Jane" -> "Jane Roe". */
export function cleanName(name: string): string {
  let n = name.replace(/^(dr|mr|mrs|ms|prof)\.?\s+/i, "").replace(CRED, "").replace(/\([^)]*\)/g, " ").replace(/[,\s]+$/, "").trim();
  const flipped = /^([^,]+),\s*([^,]+)$/.exec(n);
  if (flipped) n = `${flipped[2]} ${flipped[1]}`;
  return n.replace(/\s+\p{L}\.(?=\s)/gu, "").replace(/\s+/g, " ").trim();
}

export interface Imported {
  contacts: Contact[];
  rows: number;
  duplicates: number; // rows folded into another row's person
  skipped: { row: number; id?: string; why: string }[];
}

/**
 * One contact per person: rows sharing a LinkedIn URL, then a name and company,
 * then an email. Two different LinkedIn URLs never merge.
 */
export function importContacts(rows: ContactRow[], excludeCountries: string[] = []): Imported {
  const skipped: Imported["skipped"] = [];
  const contacts: Contact[] = [];
  const index = new Map<string, Contact>();
  const drop = new Set(excludeCountries.map((c) => c.trim().toLowerCase()));
  let duplicates = 0;
  rows.forEach((r, i) => {
    const id = r.id?.trim() || `row-${i + 1}`;
    const name = cleanName(r.full_name ?? "");
    const profile = profileId(r.linkedin_url);
    const email = r.email?.trim().toLowerCase() || null;
    const mailDomain = email?.split("@")[1] ?? null;
    const domain = registrable(r.company_domain) ?? (mailDomain && !FREEMAIL.test(mailDomain) ? registrable(mailDomain) : null);
    const company = r.company_name?.trim() || null;
    const skip = (why: string) => void skipped.push({ row: i + 1, id: r.id, why });
    if (r.country && drop.has(r.country.trim().toLowerCase())) return skip(`country excluded (${r.country.trim()})`);
    if (!profile && name.split(" ").length < 2) return skip("needs a first and last name, or a linkedin_url");
    if (!company && !domain) return skip("no company to check: give company_name, company_domain or a work email");
    const nameKey = orderedTokens(name).join(" ");
    const keys = [
      ...(profile ? [`in:${profile}`] : []),
      ...(nameKey && domain ? [`nd:${nameKey}|${domain}`] : []),
      ...(nameKey && company ? [`nc:${nameKey}|${squash(company)}`] : []),
      ...(email ? [`em:${email}`] : []),
    ];
    const hit = keys.map((k) => index.get(k)).find((c) => c && !(c.profile && profile && c.profile !== profile));
    if (hit) {
      duplicates++;
      hit.ids.push(id);
      hit.company ??= company;
      hit.domain ??= domain;
      hit.email ??= email;
      hit.title ??= r.title?.trim() || null;
      hit.profile ??= profile;
      hit.name ||= name;
    }
    const c = hit ?? { key: `c${contacts.length + 1}`, ids: [id], name, company, domain, email, title: r.title?.trim() || null, profile };
    if (!hit) contacts.push(c);
    for (const k of keys) if (!index.has(k)) index.set(k, c);
  });
  return { contacts, rows: rows.length, duplicates, skipped };
}

// ---- companies ----------------------------------------------------------------------------

function squash(s: string): string {
  return orderedTokens(s).join("");
}

// words a company's name may carry or drop without being another company
const SUFFIX = new Set([
  "inc", "llc", "ltd", "limited", "corp", "corporation", "co", "company", "plc", "pbc", "gmbh", "ag", "sa", "bv", "ab", "oy", "srl",
  "technologies", "technology", "tech", "labs", "lab", "software", "holdings", "holding", "group", "the", "hq", "ai", "com", "io",
]);

function bare(s: string): string[] {
  const t = orderedTokens(coreName(s));
  const kept = t.filter((w) => !SUFFIX.has(w));
  return kept.length ? kept : t;
}

/** What people call the company: its CRM name, else its domain's label. */
export function companyLabel(c: Pick<Contact, "company" | "domain">): string {
  return c.company ? coreName(c.company) : (c.domain ?? "").split(".")[0];
}

/**
 * Is `employer` the contact's company? "exact": the same name (legal and
 * trade suffixes aside), the domain's label, or the LinkedIn page the
 * company's own website links. "loose": one name starts with the other
 * ("Chipotle" / "Chipotle Mexican Grill").
 */
export function matchCompany(
  c: Pick<Contact, "company" | "domain">,
  employer: string | null | undefined,
  employerUrl?: string | null,
  official?: ReadonlySet<string>,
): "exact" | "loose" | null {
  const slug = companySlug(employerUrl);
  if (slug && official?.has(slug)) return "exact";
  if (!employer) return null;
  const label = (c.domain ?? "").split(".")[0].replace(/[^a-z0-9]/g, "");
  const name = bare(employer);
  const joined = name.join("");
  if (!joined) return null;
  if (label && (joined === label || squash(employer) === label)) return "exact";
  if (!c.company) return null;
  const want = bare(c.company);
  if (joined === want.join("")) return "exact";
  const [short, long] = want.length < name.length ? [want, name] : [name, want];
  return short.length < long.length && short.join("").length >= 4 && short.every((w, i) => long[i] === w) ? "loose" : null;
}

const FORMER_BEFORE = /\b(former(ly)?|ex|previous(ly)?|past|prior|most recently|was|were|until|alum(na|nus|ni)?( of)?|retired|left)\b[^.|;]{0,60}$/i;
const FORMER_AFTER = /^\W{0,3}(alum(na|nus|ni)?|veteran)\b/i;

/** Does free text name the company, and as a former employer? One-word names must be capitalised ("Slack", not "slack"). */
export function mentions(text: string | null | undefined, c: Pick<Contact, "company" | "domain">): "current" | "former" | null {
  const label = companyLabel(c);
  const words = orderedTokens(label);
  if (!text || !words.length) return null;
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{L}\\p{N}]+")}(?![\\p{L}\\p{N}])`, "giu");
  const plain = text.normalize("NFKD").replace(/\p{M}/gu, "");
  let former = false;
  for (const m of plain.matchAll(re)) {
    if (words.length === 1 && !/^[\p{Lu}\p{N}]/u.test(m[0])) continue;
    if (FORMER_BEFORE.test(plain.slice(0, m.index)) || FORMER_AFTER.test(plain.slice(m.index + m[0].length))) former = true;
    else return "current";
  }
  return former ? "former" : null;
}

// ---- plan ---------------------------------------------------------------------------------

export interface FreshnessPlan {
  profileUrls: string[];
  queries: { query: string; key: string; pass: 1 | 2 }[];
  sites: { id: string; website: string }[]; // companies whose team page may name the contacts
}

const q = (s: string) => `"${s.replace(/"/g, "")}"`;

export function planFreshness(contacts: Contact[], opts: { companySites: boolean }): FreshnessPlan {
  const domains = new Set(contacts.map((c) => c.domain).filter((d): d is string => !!d));
  return {
    profileUrls: [...new Set(contacts.filter((c) => c.profile).map((c) => profileUrl(c.profile!)))],
    queries: contacts
      .filter((c) => !c.profile)
      .map((c) => ({ key: c.key, pass: 1 as const, query: `site:linkedin.com/in ${q(c.name)} ${q(companyLabel(c))}` })),
    sites: opts.companySites ? [...domains].map((d) => ({ id: d, website: `https://${d}` })) : [],
  };
}

/** Second pass, for contacts the first couldn't place: the name with the CRM title, else alone. */
export function planRetry(contacts: Contact[], verdicts: Freshness[]): FreshnessPlan {
  const open = new Set(verdicts.filter((v) => v.status === "unverified").map((v) => v.key));
  return {
    profileUrls: [],
    queries: contacts
      .filter((c) => open.has(c.key) && c.name)
      .map((c) => ({ key: c.key, pass: 2 as const, query: `site:linkedin.com/in ${q(c.name)} ${companyLabel(c)}` })),
    sites: [],
  };
}

export function profileUrl(id: string): string {
  return `https://www.linkedin.com/in/${encodeURIComponent(id)}`;
}

// ---- verdicts ------------------------------------------------------------------------------

export type Status = "still_there" | "moved" | "left_unknown" | "unverified";
export type Confidence = "verified" | "probable" | "possible";
export type Action = "keep" | "update_company" | "re-find_contact" | "review";

export interface Evidence {
  source: "linkedin_profile" | "google_result" | "company_website";
  url: string | null;
  says: string;
}

export interface Freshness {
  key: string;
  input_row_ids: string[];
  name: string;
  crm_company: string | null;
  crm_title: string | null;
  status: Status;
  confidence: Confidence | null; // null when unverified
  current_company: string | null;
  current_company_linkedin: string | null;
  current_title: string | null;
  moved_on: string | null; // as LinkedIn shows it ("May 2026"), when it isn't masked
  seen_on_company_site: boolean | null; // null: the site wasn't read
  profile_url: string | null;
  recommended_action: Action;
  evidence: Evidence[];
  checked_at: string | null;
}

const STATUS_RANK: Record<Status, number> = { still_there: 0, moved: 1, left_unknown: 2, unverified: 3 };
const CONF_RANK: Record<Confidence, number> = { verified: 0, probable: 1, possible: 2 };

type Verdict = Pick<Freshness, "status" | "confidence" | "current_company" | "current_company_linkedin" | "moved_on"> & { evidence: Evidence[]; tied: boolean };

interface Job {
  company: string;
  url: string | null;
}

/** The employers a profile shows as current. */
export function currentJobs(r: LinkedInRow): Job[] {
  const out: Job[] = [];
  const add = (company: string | undefined, url: string | null) => {
    if (company && !out.some((j) => squash(j.company) === squash(company))) out.push({ company, url });
  };
  const exp = r.experience ?? [];
  for (const e of exp) if (e.current) add(e.company, e.company_url ?? null);
  for (const c of r.current_companies ?? []) add(c, exp.find((e) => e.company === c)?.company_url ?? null);
  // the member's headline employer first
  const lead = squash(r.current_companies?.[0] ?? "");
  return out.sort((a, b) => Number(squash(b.company) === lead) - Number(squash(a.company) === lead));
}

function judge(c: Contact, r: LinkedInRow, query: FreshnessPlan["queries"][number] | undefined, namesakes: number, official: ReadonlySet<string>): Verdict {
  const given = !!c.profile && profileId(r.url) === c.profile;
  const label = companyLabel(c);
  const ev: Evidence[] = [];
  const onProfile = (says: string) => ev.push({ source: "linkedin_profile", url: r.url, says });
  const result = (extra: Omit<Verdict, "evidence" | "tied">, tied = true): Verdict => ({ ...extra, evidence: ev, tied });

  const jobs = currentJobs(r);
  const here = jobs.map((j) => ({ j, m: matchCompany(c, j.company, j.url, official) })).filter((x) => x.m);
  if (here.length) {
    const best = here.find((x) => x.m === "exact") ?? here[0];
    onProfile(`current employer: ${best.j.company}`);
    return result({ status: "still_there", confidence: best.m === "exact" ? "verified" : "probable", current_company: best.j.company, current_company_linkedin: best.j.url, moved_on: null });
  }

  const other = jobs[0] ?? null;
  const headline = [r.headline, r.search?.title?.replace(/\s*[|–-]\s*LinkedIn.*$/i, "")].filter(Boolean).join(" | ");
  const inHeadline = mentions(headline, c);
  if (inHeadline === "current") {
    // a second role, or Google's copy is older than the page: not a move we can assert
    ev.push({ source: r.headline ? "linkedin_profile" : "google_result", url: r.url, says: `headline: ${headline}` });
    if (other) onProfile(`current employer shown: ${other.company}`);
    return result({ status: "still_there", confidence: other ? "possible" : "probable", current_company: label, current_company_linkedin: null, moved_on: null });
  }

  const past = (r.experience ?? []).find((e) => !e.current && e.end && matchCompany(c, e.company, e.company_url, official));
  const text = inHeadline ?? mentions(r.about, c) ?? mentions(r.search?.snippet, c);
  // how is this person tied to the CRM's company?
  if (past) onProfile(`${past.company} ended ${past.end}`);
  else if (given) onProfile("the CRM's own LinkedIn URL");
  else if (text) ev.push({ source: "google_result", url: r.url, says: `their profile text names ${label}` });
  const found = !past && !given && !text && query?.pass === 1 && query.key === c.key && (r.search?.position ?? 99) <= 3;
  if (found) ev.push({ source: "google_result", url: r.url, says: `Google finds "${label}" on this profile` });
  const tied = !!past || given || !!text || found;
  const sameRole = found && rolesAgree(c.title, `${headline} ${r.about ?? ""}`);
  if (sameRole) ev.push({ source: "linkedin_profile", url: r.url, says: `same line of work as the CRM title (${c.title})` });

  if (other) {
    onProfile(`current employer: ${other.company}`);
    const strong = !!past || given;
    return result(
      {
        status: tied ? "moved" : "unverified",
        confidence: !tied ? null : strong ? "verified" : text || (sameRole && namesakes === 1) ? "probable" : "possible",
        current_company: other.company,
        current_company_linkedin: other.url,
        moved_on: past?.end ?? null,
      },
      tied,
    );
  }
  if (past) return result({ status: "left_unknown", confidence: "probable", current_company: null, current_company_linkedin: null, moved_on: past.end ?? null });
  return result({ status: "unverified", confidence: null, current_company: null, current_company_linkedin: null, moved_on: null }, tied);
}

const SHORT_NAMES = [
  "alexander alexandra alex", "andrew andy drew", "anthony tony", "benjamin ben", "catherine katherine kate cathy kathy katie", "charles charlie chuck", "christopher christine christina chris", "daniel dan danny", "david dave", "edward ed eddie ted",
  "elizabeth liz beth", "frederick fred", "gregory greg", "jacob jake", "james jim jimmy", "jeffrey jeff", "jennifer jen jenny", "jonathan jon", "joseph joe", "joshua josh", "kenneth ken", "lawrence larry", "margaret maggie peggy", "matthew matt",
  "michael mike", "nathaniel nathan nate", "nicholas nick", "patricia pat patty", "patrick pat", "peter pete", "philip phillip phil", "rebecca becky", "richard rich rick dick", "robert rob bob bobby", "ronald ron", "samuel samantha sam", "stephen steven steve",
  "susan sue", "theodore ted theo", "thomas tom", "timothy tim", "tobias tobi toby", "victoria vicky", "vincent vince", "william will bill", "zachary zach zack",
].map((g) => new Set(g.split(" ")));

/** The same surname, and first names that are the long and short form of one name. */
function shortNameOf(a: string, b: string): boolean {
  const [x, y] = [orderedTokens(a), orderedTokens(b)];
  return x.length > 1 && y.length > 1 && x.at(-1) === y.at(-1) && x[0] !== y[0] && SHORT_NAMES.some((g) => g.has(x[0]) && g.has(y[0]));
}

const ROLE_NOISE = new Set(["senior", "sr", "junior", "jr", "lead", "head", "chief", "vp", "svp", "evp", "vice", "president", "director", "manager", "officer", "executive", "associate", "principal", "global", "regional", "of", "the", "and", "at", "for", "to", "in", "founder", "co", "ceo"]);

/** The CRM title's subject words ("VP Revenue Operations" -> revenue, operations) all appear in the profile's text. */
function rolesAgree(title: string | null, text: string): boolean {
  const want = orderedTokens(title ?? "").filter((w) => !ROLE_NOISE.has(w));
  const have = new Set(orderedTokens(text));
  return want.length > 0 && want.every((w) => have.has(w));
}

export interface FreshnessData {
  plan: FreshnessPlan[]; // the first pass, then the second if it ran
  rows: LinkedInRow[];
  sites: PresenceRow[]; // businessId = domain
}

export function checkContacts(contacts: Contact[], d: FreshnessData): Freshness[] {
  const queries = new Map(d.plan.flatMap((p) => p.queries).map((x) => [x.query, x]));
  const sites = new Map(d.sites.map((s) => [s.businessId, s]));
  // the actor delivers a person once, for whichever search found them first: match by name, not by search
  // (the first pass's row stays: its quoted search says more than the second's)
  const rows = [...new Map(d.rows.filter((r) => r.dataType === "profile").reverse().map((r) => [profileId(r.url) ?? r.url, r])).values()].reverse();
  const asked = new Set(d.rows.map((r) => r.search?.query).filter(Boolean));
  return contacts.map((c) => {
    const site = c.domain ? sites.get(c.domain) : undefined;
    const readSite = site?.website?.status === "ok" && !!site.people?.length;
    const onSite = site?.people?.find((p) => sameName(p.name, c.name));
    const official = new Set((site?.linkedin?.companies ?? []).map(companySlug).filter((s): s is string => !!s));
    const mine = rows.filter((r) => (c.profile && profileId(r.url) === c.profile) || (!!c.name && sameName(c.name, cleanName(r.name ?? ""))));
    // "Zach" in the CRM, "Zachary" on LinkedIn: only for someone who works at that very company now
    if (!mine.length && c.name) mine.push(...rows.filter((r) => shortNameOf(c.name, cleanName(r.name ?? "")) && currentJobs(r).some((j) => matchCompany(c, j.company, j.url, official) === "exact")));
    const pool = c.profile && mine.some((r) => profileId(r.url) === c.profile) ? mine.filter((r) => profileId(r.url) === c.profile) : mine;
    const judged = pool
      .map((r) => ({ r, v: judge(c, r, queries.get(r.search?.query ?? ""), pool.length, official) }))
      .sort((a, b) => STATUS_RANK[a.v.status] - STATUS_RANK[b.v.status] || CONF_RANK[a.v.confidence ?? "possible"] - CONF_RANK[b.v.confidence ?? "possible"] || (a.r.search?.position ?? 99) - (b.r.search?.position ?? 99));
    const best = judged[0];
    let v: Verdict = best?.v ?? { status: "unverified", confidence: null, current_company: null, current_company_linkedin: null, moved_on: null, evidence: [], tied: false };
    let { status, confidence } = v;
    let shown: typeof best | undefined = best; // the profile the row links to
    const evidence = [...v.evidence];

    // namesakes who each look like they left can't all be the contact
    const movers = judged.filter((j) => j.v.status === "moved" && j.v.confidence === confidence);
    if (status === "moved" && confidence !== "verified" && movers.length > 1) confidence = "possible";
    if (onSite) {
      evidence.push({ source: "company_website", url: site?.website?.url ?? null, says: `the company's site names them${onSite.role ? ` (${onSite.role})` : ""}` });
      if (status === "still_there") confidence = confidence === "possible" ? "probable" : "verified";
      else if (status === "moved" && v.confidence === "possible") {
        // only a search hint says they moved, the company itself that they didn't: a namesake, or an old team page
        [status, confidence] = ["still_there", "possible"];
        v = { ...v, current_company: null, current_company_linkedin: null };
        shown = undefined;
      } else if (status === "moved" && confidence !== "verified") confidence = "possible"; // the two sources disagree
      else if (status !== "moved") [status, confidence] = ["still_there", "probable"];
    }
    if (status === "unverified" && !best) {
      const answered = !!c.profile || [...queries.values()].some((x) => x.key === c.key && asked.has(x.query));
      evidence.push({ source: c.profile ? "linkedin_profile" : "google_result", url: null, says: c.profile ? "the profile couldn't be read (removed, or not public)" : answered ? "no public profile with this name came back" : "the search returned nothing: nobody found, or Google limited it (check again later)" });
    }
    else if (status === "unverified" && !v.tied) evidence.push({ source: "linkedin_profile", url: best.r.url, says: "same name, but nothing ties this profile to the company" });

    const known = status !== "unverified";
    return {
      key: c.key,
      input_row_ids: c.ids,
      name: c.name || best?.r.name || "",
      crm_company: c.company ?? c.domain,
      crm_title: c.title,
      status,
      confidence,
      current_company: known ? (v.current_company ?? (status === "still_there" ? companyLabel(c) : null)) : null,
      current_company_linkedin: known ? v.current_company_linkedin : null,
      current_title: known && shown ? currentTitle(shown.r, v.current_company) : null,
      moved_on: v.moved_on,
      seen_on_company_site: onSite ? true : readSite ? false : null,
      profile_url: known && shown ? shown.r.url : null,
      recommended_action: action(status, confidence),
      evidence,
      checked_at: best?.r.scrapedAt ?? null,
    };
  });
}

/** The title Google shows; null when it's just the employer's name. */
function currentTitle(r: LinkedInRow, employer: string | null): string | null {
  const t = titleRole(r.search?.title, r.name)?.replace(/\s*(\.\.\.|…)$/, "").trim();
  return t && squash(t) !== squash(employer ?? "") ? t : null;
}

function action(status: Status, confidence: Confidence | null): Action {
  if (confidence === "possible" || status === "unverified") return "review";
  return status === "still_there" ? "keep" : status === "moved" ? "update_company" : "re-find_contact";
}

// ---- export --------------------------------------------------------------------------------

/** A cell for a spreadsheet: quoted when needed; text that would run as a formula is neutralised. */
function cell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=@\t\r]|^[+-](?![\d\s(])/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * One line per CRM row (duplicates included), keyed by the CRM's id, for
 * re-import. With `replacements` (by contact key), the best one's columns too.
 */
export function freshnessCsv(rows: Freshness[], replacements?: Map<string, { name: string; title: string; linkedin_url: string | null; confidence: string }[]>): string {
  const head = [
    "id", "full_name", "crm_company", "status", "confidence", "recommended_action", "current_company", "current_title", "moved_on",
    "seen_on_company_site", "linkedin_url", "current_company_linkedin", "evidence", "checked_at",
    ...(replacements ? ["replacement_name", "replacement_title", "replacement_linkedin_url", "replacement_confidence"] : []),
  ];
  const now = (r: Freshness) => {
    const p = replacements?.get(r.key)?.[0];
    return replacements ? [p?.name, p?.title, p?.linkedin_url, p?.confidence] : [];
  };
  const lines = rows.flatMap((r) =>
    r.input_row_ids.map((id) =>
      [
        id, r.name, r.crm_company, r.status, r.confidence, r.recommended_action, r.current_company, r.current_title, r.moved_on,
        r.seen_on_company_site, r.profile_url, r.current_company_linkedin, r.evidence.map((e) => e.says).join("; "), r.checked_at, ...now(r),
      ].map(cell).join(","),
    ),
  );
  return [head.join(","), ...lines].join("\n") + "\n";
}
