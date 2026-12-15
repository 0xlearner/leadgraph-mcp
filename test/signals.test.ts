import { describe, expect, it } from "vitest";

import { accountJobs, accountScore, isLeadership, jobFunction, startedDaysAgo, takeSnapshot, type Account, type GlassdoorRow, type IndeedRow, type Rows, type Snapshot } from "../src/b2b/signals.js";
import type { LinkedInRow } from "../src/people.js";

const acme: Account = { domain: "acme.test", name: "Acme" };
const T0 = "2026-12-01T08:00:00.000Z";
const T1 = "2026-12-08T08:00:00.000Z";
const none: Rows = { indeed: null, linkedin: null, sites: null, glassdoor: null };
const opts = { roles: [], keywords: [] };

const job = (id: string, title: string, over: Partial<IndeedRow> = {}): IndeedRow => ({ id, url: `https://indeed.test/${id}`, title, company: "Acme", company_website: "https://www.acme.test", posted_at: "2026-12-05T00:00:00Z", ...over });
const page = (over: Partial<LinkedInRow> = {}): LinkedInRow => ({ dataType: "company", url: "https://www.linkedin.com/company/acme/", name: "Acme", website: "https://acme.test", size: "51-200 employees", employees: 150, followers: 1000, ...over });
const person = (id: string, name: string, title: string, over: Partial<LinkedInRow> = {}): LinkedInRow => ({
  dataType: "profile", url: `https://www.linkedin.com/in/${id}`, name, current_companies: ["Acme"],
  experience: [{ company: "Acme", company_url: "https://www.linkedin.com/company/acme/", current: true }], search: { title: `${name} - ${title} - Acme | LinkedIn` }, ...over,
});
const types = (s: Snapshot) => s.signals.map((x) => x.type);
const base = (rows: Partial<Rows>) => takeSnapshot(acme, { ...none, ...rows }, null, opts, T0);
const next = (prev: Snapshot, rows: Partial<Rows>, o = opts) => takeSnapshot(acme, { ...none, ...rows }, prev, o, T1);

describe("jobs", () => {
  it("functions and leadership roles", () => {
    expect(["Enterprise Account Executive", "Senior Data Engineer", "Backend Developer", "Corporate Accountant", "Customer Success Manager", "Chef"].map(jobFunction)).toEqual(["sales", "data", "engineering", "finance", "customer success", "other"]);
    expect(isLeadership("VP of Sales")).toBe(true);
    expect(isLeadership("Head of RevOps")).toBe(true);
    expect(isLeadership("Executive Assistant to the CEO")).toBe(false);
    expect(isLeadership("Sales Associate")).toBe(false);
    expect(isLeadership("Vice President, Enterprise Sales", ["VP Sales"])).toBe(true);
    expect(isLeadership("VP Engineering", ["VP Sales"])).toBe(false);
    expect(isLeadership("Head of Revenue Operations", ["Head of RevOps"])).toBe(true);
  });

  it("only the account's own postings: by website, else by its exact name", () => {
    const rows = [job("1", "AE"), job("2", "AE", { company: "Acme Staffing", company_website: "https://acme-staffing.test" }), job("3", "AE", { company_website: null }), job("4", "AE", { company: "Acme Dental", company_website: null })];
    expect(accountJobs(acme, rows, opts).map((j) => j.id)).toEqual(["1", "3"]);
  });
});

describe("hiring signals", () => {
  it("a baseline reports nothing; then only postings since the last look", () => {
    const b = base({ indeed: [job("1", "Backend Developer", { posted_at: "2026-11-25T00:00:00Z" })] });
    expect(b).toMatchObject({ baseline: true, signals: [] });
    const n = next(b, { indeed: [job("1", "Backend Developer"), job("2", "VP of Sales"), job("old", "Nurse", { posted_at: "2026-11-20T00:00:00Z" })] });
    expect(types(n)).toEqual(["new_jobs", "leadership_opening"]);
    expect(n.signals[0].summary).toBe("1 new job posting: 1 sales");
    expect(n.signals.every((s) => s.evidence_url)).toBe(true);
    expect(types(next(n, { indeed: [job("1", "Backend Developer")] }))).toEqual([]); // seen before: not news again
  });

  it("surge, keywords", () => {
    const b = base({ indeed: [job("1", "Cook", { posted_at: "2026-11-25T00:00:00Z" })] });
    const many = Array.from({ length: 6 }, (_, i) => job(`n${i}`, "Account Executive", { description: i === 0 ? "You are a Salesforce admin" : "salesforces" }));
    const n = next(b, { indeed: many }, { roles: [], keywords: ["salesforce admin"] });
    expect(types(n)).toEqual(["hiring_surge", "job_keyword"]);
    expect(accountScore(n.signals)).toBe(40);
  });

  it("a failed run concludes nothing and keeps the last state", () => {
    const b = base({ indeed: [job("1", "Cook")] });
    const n = next(b, {});
    expect(n.signals).toEqual([]);
    expect(n.jobs).toEqual(b.jobs);
    expect(n.read.hiring).toBe(T0);
  });

  it("a source first read later starts with its own baseline", () => {
    expect(next(base({}), { indeed: [job("1", "VP of Sales")] }).signals).toEqual([]);
  });
});

describe("company page", () => {
  it("headcount band and follower growth; another company's page is ignored", () => {
    const b = base({ linkedin: [page()] });
    expect(types(next(b, { linkedin: [page({ size: "201-500 employees", followers: 1200 })] }))).toEqual(["headcount_band", "follower_growth"]);
    expect(types(next(b, { linkedin: [page({ followers: 1050 })] }))).toEqual([]);
    const wrong = next(b, { linkedin: [page({ website: "https://acme-dental.test", size: "1-10 employees" })] });
    expect(wrong.signals).toEqual([]);
    expect(wrong.company?.size).toBe("51-200 employees");
  });
});

describe("leadership", () => {
  const b = base({ linkedin: [page(), person("jr", "Jane Roe", "VP Sales"), person("sl", "Sam Lee", "Account Executive")] });

  it("keeps the leaders, not everyone", () => {
    expect(b.leaders).toEqual([{ id: "jr", name: "Jane Roe", role: "VP Sales", start: null }]);
  });

  it("left: only their own profile proves it", () => {
    expect(next(b, { linkedin: [page()] }).signals).toEqual([]); // missing from a search isn't gone
    const gone = next(b, { linkedin: [page(), person("jr", "Jane Roe", "CRO", { current_companies: ["Globex"], experience: [{ company: "Globex", current: true }], search: null })] });
    expect(gone.signals).toHaveLength(1);
    expect(gone.signals[0]).toMatchObject({ type: "leader_left", strength: "high", summary: "Jane Roe (VP Sales) left for Globex", evidence_url: "https://www.linkedin.com/in/jr" });
    expect(gone.leaders).toEqual([]);
  });

  it("joined: needs a recent start date; someone newly found is only remembered", () => {
    const found = next(b, { linkedin: [page(), person("kp", "Kim Park", "Head of Product")] });
    expect(found.signals).toEqual([]);
    expect(found.leaders?.map((l) => l.id)).toEqual(["jr", "kp"]);
    const recent = person("kp", "Kim Park", "Head of Product", { experience: [{ company: "Acme", title: "Head of Product", start: "Nov 2026", current: true }] });
    expect(next(b, { linkedin: [page(), recent] }).signals[0]).toMatchObject({ type: "leader_joined", summary: "Kim Park joined as Head of Product (Nov 2026)" });
    expect(startedDaysAgo("2026", T1)).toBeNull();
    expect(startedDaysAgo("září 2019", T1)).toBeNull();
  });

  it("a company of the same name isn't the account", () => {
    const other = person("xx", "Max Moe", "CEO", { experience: [{ company: "Acme", company_url: "https://www.linkedin.com/company/acme-bakery/", current: true }] });
    expect(base({ linkedin: [page(), other] }).leaders).toEqual([]);
  });
});

describe("employer (Glassdoor)", () => {
  const co = (over: Partial<GlassdoorRow> = {}): GlassdoorRow => ({ dataType: "company", employerId: 7, name: "Acme", url: "https://glassdoor.test/7", website: "https://www.acme.test", overallRating: 4, ceoApproval: 0.9, ceoName: "A B", reviewCount: 200, ...over });
  const review = (date: string, cons: string): GlassdoorRow => ({ dataType: "review", employerId: 7, date, cons, title: "t", employerUrl: "https://glassdoor.test/r" });
  const b = base({ glassdoor: [co(), review("2026-11-30T00:00:00", "layoffs last year")] });

  it("rating, CEO and layoffs in reviews since the last look", () => {
    expect(b.signals).toEqual([]);
    const n = next(b, { glassdoor: [co({ overallRating: 3.8, ceoName: "C D" }), review("2026-12-05T00:00:00", "Two rounds of layoffs"), review("2026-12-04T00:00:00", "Half the team was laid off"), review("2026-11-30T00:00:00", "layoffs last year")] });
    expect(types(n)).toEqual(["employer_rating", "ceo_change", "layoffs_mentioned"]);
    expect(n.signals[2]).toMatchObject({ strength: "high", summary: "2 of 2 new Glassdoor reviews mention layoffs" });
  });

  it("the best match for a name may be another company: its website decides", () => {
    expect(base({ glassdoor: [co({ website: "https://acme-foods.test" })] }).employer).toBeUndefined();
    expect(next(b, { glassdoor: [co({ overallRating: null, reviewCount: null })] }).employer).toMatchObject({ rating: 4, reviews: 200 }); // a blocked page has no ratings
  });
});

describe("tech signals", () => {
  const CAT: Record<string, string> = { Intercom: "chat and support", Zendesk: "chat and support", Cloudflare: "hosting and CDN" };
  const site = (names: string[], over = {}) => ({ sites: [{ businessId: "acme.test", techStack: { version: 1, complete: true, technologies: names.map((name) => ({ name, category: CAT[name], source: "page", evidence: name })), ...over } }] });

  it("removed only after two misses, with what replaced it", () => {
    const b = base(site(["Intercom", "Cloudflare"]));
    expect(b.signals).toEqual([]);
    const one = next(b, site(["Zendesk", "Cloudflare"]));
    expect(one.signals).toMatchObject([{ type: "tech_added", strength: "med", summary: "added Zendesk (chat and support)" }]);
    const two = next(one, site(["Zendesk", "Cloudflare"]), { ...opts, technologies: ["intercom"] } as typeof opts);
    expect(two.signals).toMatchObject([{ type: "tech_removed", strength: "high", summary: "no longer loads Intercom (chat and support); added Zendesk" }]);
    expect(types(next(two, site(["Zendesk", "Cloudflare"])))).toEqual([]); // said once
  });

  it("a blip, a partial read, an unread site and a new detector say nothing", () => {
    const b = base(site(["Intercom", "Cloudflare"]));
    const blip = next(b, site(["Cloudflare"]));
    expect(types(blip)).toEqual([]);
    expect(types(next(blip, site(["Intercom", "Cloudflare"])))).toEqual([]);
    const partial = next(next(b, site(["Cloudflare"], { complete: false })), site(["Cloudflare"], { complete: false }));
    expect(types(partial)).toEqual([]);
    expect(types(next(partial, site(["Intercom", "Zendesk", "Cloudflare"])))).toEqual([]); // may have been there all along
    expect(next(b, { sites: [{ businessId: "acme.test", techStack: null }] }).tech).toEqual(b.tech);
    expect(types(next(b, site(["Zendesk"], { version: 2 })))).toEqual([]);
  });
});
