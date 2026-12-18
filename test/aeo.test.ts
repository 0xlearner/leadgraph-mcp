import { beforeEach, describe, expect, it } from "vitest";

import { answerText, namedIn, type AnswerRow } from "../src/aeo/answers.js";
import { matcher, matchNamed, maybeIn, mentionedIn, streetKey } from "../src/aeo/match.js";
import { asksFor, auditCall, reusable } from "../src/aeo/handoff.js";
import { aiRows, groupLocations, leftOutFirst } from "../src/aeo/pitch.js";
import { buildPrompts, countryOf, densestZips } from "../src/aeo/prompts.js";
import { tradeFit } from "../src/aeo/trade.js";
import { strongLeftOut, visibility, wilson } from "../src/aeo/visibility.js";
import { fromPlaces, type Lead } from "../src/leads.js";
import { toCsv } from "../src/export.js";
import { buildSheet, cleanEmail } from "../src/score.js";
import { connect } from "./helpers.js";

// Made-up businesses in the shapes the engines use.
const place = (id: string, name: string, address: string, extra: object = {}) => ({ place_id: id, name, address: `${address}, Springfield, TX 70001, United States`, rating: 4.8, review_count: 300, ...extra });
const PLACES = [
  place("acme", "Acme Roofing LLC", "100 N Main St Ste 5", { phone: "+1 555-010-0001", website: "https://www.acmeroofing.test/", rating: 4.9, review_count: 412 }),
  place("suite", "Zenith Roofing", "100 N Main St Ste 9", { rating: 4.7, review_count: 120 }),
  place("globex1", "Globex Roofing - North", "20 Oak Ave", { website: "https://globex.test/north" }),
  place("globex2", "Globex Roofing - South", "900 Elm St", { website: "https://globex.test/south" }),
  place("generic", "Springfield Family Roofing", "7 Pine Rd"),
  place("hooli", "Hooli Exteriors", "55 Lake Dr", { rating: 4.6, review_count: 88 }),
  place("strong", "Initech Roofing", "8 Hill Rd", { rating: 5, review_count: 900 }),
  place("weak", "Umbrella Roofing", "9 Hill Rd", { rating: 4.1, review_count: 12 }),
];
const leads: Lead[] = fromPlaces(PLACES as any);

const CHAT = `Here are good options in **Springfield**:

## 1. **Acme Roofing** — best overall
**Phone:** (555) 010-0001
**Address:** 100 N Main St, Suite 5, Springfield, TX
★ 4.9/5 · 843 reviews. [Website](https://www.acmeroofing.test/about)

**4.9/5 · 843 reviews**

## 2. **Globex Roofing**
20 Oak Avenue, Springfield. (555) 010-0777

### What to ask
**Are they insured?**
**Get three quotes**
If you like, I can compare prices.`;
const dir = (dest: string) => ({ url: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(dest)}`, kind: "model-link" });
const CARDS = `Top roofers:
Hooli Exteriors
4.6
(88)
Roofing contractor
Open · 55 Lake Dr
Call
Wayne Roofing
5.0
(1.2K)
Roofing contractor
Closed · 1 Bat Rd
Call
Business\tRating\tReviews\tAddress
Wayne Roofing\t5.0\t1,204\t1 Bat Rd
Sponsored
Umbrella Roofing
4.1
(12)
Roofing contractor
Open · 9 Hill Rd
Call
`;
const row = (engine: string, text: string, sources: any[] = [], extra: object = {}): AnswerRow => ({ prompt: "best roofer in Springfield, TX", engine, run: 1, ok: true, answer: { text, sources, shown: true, asked_at: "2026-12-16T10:00:00Z" }, ...extra });

describe("what an answer names", () => {
  it("ChatGPT: headings with a place, and Maps links; not its advice or rating lines", () => {
    const got = namedIn(row("chatgpt", CHAT, [dir("Acme Roofing, 100 N Main St Ste 5, Springfield, TX 70001")]));
    expect(got.map((e) => e.name)).toEqual(["Acme Roofing", "Globex Roofing", "Acme Roofing"]);
    expect(got[0]).toMatchObject({ phone: "(555) 010-0001", rating: 4.9, reviews: 843, hosts: ["acmeroofing.test"] });
    expect(streetKey(got[0].address)).toBe("100 main");
  });

  it("AI Mode: cards and tables, without the sponsored block", () => {
    const r = row("google-ai-mode", CARDS);
    expect(answerText(r)).not.toContain("Umbrella");
    expect(namedIn(r).map((e) => [e.name, e.rating, e.reviews])).toEqual([["Hooli Exteriors", 4.6, 88], ["Wayne Roofing", 5, 1200], ["Wayne Roofing", 5, 1204]]);
  });
});

describe("matching", () => {
  const m = matcher(leads, "roofer", "Springfield, TX");
  const e = (name: string, extra: object = {}) => ({ name, address: null, phone: null, rating: null, reviews: null, hosts: [], ...extra });
  const ids = (x: any) => matchNamed(m, x).map((r) => [r.known.lead.id, r.tier]);

  it("needs the name and the place: same building isn't the same business", () => {
    expect(ids(e("Acme Roofing", { address: "100 N. Main Street" }))).toEqual([["acme", "certain"]]);
    expect(ids(e("Stark Roofing", { address: "100 N Main St" }))).toEqual([]);
    expect(ids(e("Acme Roofing"))).toEqual([["acme", "probable"]]);
    expect(ids(e("Acme Roofing", { address: "777 Far Blvd" }))).toEqual([["acme", "unclear"]]);
  });

  it("a chain needs the branch, and the other branch stays unclear", () => {
    expect(ids(e("Globex Roofing", { address: "20 Oak Ave" }))).toEqual([["globex1", "certain"], ["globex2", "unclear"]]);
    expect(ids(e("Globex Roofing", { hosts: ["globex.test"] }))).toEqual([["globex1", "unclear"], ["globex2", "unclear"]]);
  });

  it("a generic name never matches by itself", () => {
    expect(ids(e("Springfield Family Roofing")).every(([, t]) => t === "unclear")).toBe(true);
    expect(ids(e("Springfield Family Roofing", { address: "7 Pine Rd" }))[0]).toEqual(["generic", "certain"]);
  });

  it("a listing named with an ordinary word isn't named by every answer that uses it", () => {
    const w = matcher(fromPlaces([place("word", "Commercial", "3 Low Rd"), place("brand", "Roofio", "4 Low Rd")] as any), "roofer", "Springfield, TX");
    const said = (text: string) => mentionedIn(w, text, new Set()).map((r) => [r.known.lead.id, r.tier]);
    expect(said("Residential and commercial roofing. Commercial work too.")).toEqual([]);
    expect(said("Also try Roofio for repairs.")).toEqual([["brand", "unclear"]]);
    expect(said("Also try Roofio, 4 Low Rd, Springfield.")).toEqual([["brand", "certain"]]);
  });

  it("the exact Google rating and review count are a place too", () => {
    expect(ids(e("Hooli", { rating: 4.6, reviews: 88 }))).toEqual([["hooli", "certain"]]);
  });
});

describe("visibility", () => {
  it("counts answers that name a business; who is named instead; strong ones left out", () => {
    const src = [{ url: "https://bestroofers.test/springfield", kind: "cited", site: "bestroofers.test", domain: "bestroofers.test", title: "Best roofers" }];
    const rows = [row("chatgpt", CHAT, src), row("google-ai-mode", CARDS, src), row("google-ai-mode", "Ask neighbours for advice."), row("chatgpt", "", [], { ok: false, answer: null })];
    const r = visibility(leads, rows, "roofer", "Springfield, TX");
    expect(r).toMatchObject({ asked: 4, failed: 1, without_businesses: 1, answers: 2 });
    expect(r.businesses.get("acme")).toMatchObject({ status: "named", named_in: 1, answers: 2, tier: "certain" });
    expect(r.businesses.get("globex2")!.status).toBe("unclear");
    expect(r.businesses.get("weak")!.status).toBe("left_out"); // only in the ads
    expect(r.winners.find((w) => w.name === "Wayne Roofing")).toMatchObject({ id: null, named_in: 1, rating: 5 });
    expect(r.sources).toEqual([expect.objectContaining({ site: "bestroofers.test", answers: 2, cited: 2 })]);
    expect(strongLeftOut(leads, r)).toMatchObject({ bar: { rating: 4.8, reviews: 300 }, leads: [{ id: "strong" }, { id: "generic" }] });
  });

  it("the interval is honest about few answers", () => {
    expect(wilson(0, 10)).toEqual([0, 0.278]);
    expect(wilson(0, 0)).toEqual([0, 1]);
  });
});

describe("who to pitch", () => {
  const rows = [1, 2, 3, 4].flatMap((run) => [row("chatgpt", CHAT, [], { run, evidence: { urls: { html: `https://shots.test/${run}` } } }), row("google-ai-mode", CARDS, [], { run })]);
  const report = visibility(leads, rows, "roofer", "Springfield, TX");
  const ai = aiRows(leads, report, { prompts: ["best roofer in Springfield, TX", "top rated roofer Springfield TX"], runs: 4 });

  it("ranks by how unfair it is, and names a weaker competitor", () => {
    expect(leftOutFirst(leads, ai).map((l) => l.id)).toEqual(["strong", "generic", "suite", "weak"]);
    expect(ai.get("strong")).toMatchObject({ status: "left_out", opportunity: 1, flags: ["ai_left_out_but_strong", "ai_names_a_weaker_competitor"], weaker_competitor: { name: "Acme Roofing LLC", reviews: 412 } });
    expect(ai.get("globex2")).toMatchObject({ status: "unclear", opportunity: 0, pitch_line: null, flags: ["ai_match_unclear"] });
    const sheet = buildSheet(leads, null, null, "aeo_agency", ai);
    expect(sheet.find((r) => r.id === "strong")!.lead_score).toBe(60);
    expect(sheet.find((r) => r.id === "globex2")!.lead_score).toBe(0);
  });

  it("the pitch says counts, engines and the date", () => {
    expect(ai.get("strong")!.pitch_line).toBe(
      'On December 16, 2026 we asked ChatGPT and Google AI Mode 2 questions like "best roofer in Springfield, TX", 4 times each. Of the 8 answers that named businesses, none named Initech Roofing; at least 4 named Acme Roofing (4.9 stars from 412 Google reviews; Initech Roofing has 5.0 stars from 900).',
    );
    expect(ai.get("strong")!.evidence).toBe("https://shots.test/1"); // the answer that names the competitor
  });

  it("too few answers: no status, no pitch", () => {
    const few = aiRows(leads, visibility(leads, rows.slice(0, 2), "roofer", "Springfield, TX"), {});
    expect(few.get("strong")).toMatchObject({ status: "unknown", opportunity: 0, pitch_line: null, flags: [] });
    expect(few.get("acme")).toMatchObject({ status: "named", pitch_line: null });
  });

  it("a shorter form of the name makes it unclear, never left out", () => {
    const m = matcher(fromPlaces([place("h", "Home Quality Solutions Roofing", "1 A St"), place("e", "Vandelay Roofing & Siding", "2 A St"), place("t", "Metal Roofing Springfield", "3 A St")] as any), "roofer", "Springfield, TX");
    const said = (t: string) => maybeIn(m, t, new Set()).map((k) => k.lead.id);
    expect(said("A+ firms like Home Quality Solutions, Vandelay Roofing and others")).toEqual(["h", "e"]);
    expect(said("for home quality solutions, ask about metal roofing")).toEqual([]);
  });

  it("people: initials, and a surname in a firm's name", () => {
    const m = matcher(fromPlaces([place("k", "Kramer B. Newmark", "1 A St"), place("d", "Elaine Peterman", "2 A St"), place("o", "Jackie Chiles", "3 A St")] as any), "family lawyer", "Springfield, TX");
    expect(maybeIn(m, "such as Kramer Newmark, and Pitt & Peterman for appeals", new Set()).map((k) => k.lead.id)).toEqual(["k", "d"]);
  });

  it("two businesses in one building stay two", () => {
    const docs = fromPlaces([place("gh", "Lakeside Heights Family Clinic", "1 Oak St", { phone: "+1 555-010-0301" })] as any);
    const m = matcher(docs, "family doctor", "Springfield, TX");
    const e = (name: string, phone: string | null = null) => ({ name, address: "1 Oak St", phone, rating: null, reviews: null, hosts: [] });
    expect(matchNamed(m, e("Memorial Medical Group Lakeside")).filter((x) => x.tier !== "unclear")).toEqual([]);
    expect(matchNamed(m, e("Lakeside Heights Clinic"))[0].tier).toBe("certain");
    const two = "## 1. **Dr. Jane Roe, MD**\n5 Elm St\n**Phone:** (555) 010-0401\n\n## 2. **Dr. Max Poe, MD**\n5 Elm St\n**Phone:** (555) 010-0402";
    const v = visibility(docs, [row("chatgpt", two)], "family doctor", "Springfield, TX");
    expect(v.winners.map((w) => w.name)).toEqual(["Dr. Jane Roe, MD", "Dr. Max Poe, MD"]);
  });

  it("a listing called just \"Family Medicine\" isn't named by every answer about family medicine", () => {
    const docs = fromPlaces([place("fm", "Family Medicine", "1 Oak St"), place("roe", "Jane Roe MD", "2 Oak St")] as any);
    const m = matcher(docs, "family doctor", "Springfield, TX");
    expect(mentionedIn(m, "Several Family Medicine doctors are near you.", new Set()).filter((x) => x.tier !== "unclear")).toEqual([]);
  });

  it("compares figures only with businesses on the list: the answers' own numbers disagree", () => {
    const off = aiRows(leads, visibility(leads, Array.from({ length: 8 }, () => row("chatgpt", "## 1. **Vandelay Roofing**\n**Phone:** (555) 010-0099\n★ 4.0/5 · 25 reviews")), "roofer", "Springfield, TX"), { prompts: ["x"], runs: 1 }).get("strong")!;
    expect(off.top_competitor?.name).toBe("Vandelay Roofing");
    expect(off.weaker_competitor).toBeNull();
    expect(off.pitch_line).not.toMatch(/Google reviews/);
  });

  it("an answer that names an unsure branch still counts as naming a business", () => {
    const v = visibility(leads, [row("google-ai-mode", "Several roofers work here, including Globex Roofing, which is open on Monday."), row("google-ai-mode", "It depends on your needs.")], "roofer", "Springfield, TX");
    expect(v).toMatchObject({ answers: 1, without_businesses: 1 });
  });

  it("a stray %20 in a site's mail link isn't part of the address", () => expect(cleanEmail("%20info@acme.test")).toBe("info@acme.test"));

  it("a page of a bigger site is likely a group's branch", () => {
    const g = fromPlaces([place("a", "North Clinic", "1 A St", { website: "https://bighealth.test/locations/north" }), place("b", "Jane Roe MD", "2 A St", { website: "https://janeroe.test/contact" }), place("c", "Own Site", "3 A St", { website: "https://own.test/" })] as any);
    expect([...groupLocations(g)]).toEqual(["a"]);
    const site = (website: string) => groupLocations(fromPlaces([place("p", "P", "1 P St", { website })] as any)).size;
    expect(["https://h.test/ourdoctors/15-jane", "https://h.test/primary-care-locations/az/north", "https://h.test/our-locations/", "https://h.test/our-doctors"].map(site)).toEqual([1, 1, 0, 0]);
    const desk = fromPlaces(["x", "y", "z"].map((id) => place(id, `Dr. ${id}`, `${id} St`, { phone: id === "x" ? "(555) 010-0009" : "+1 555-010-0009" })) as any);
    expect(groupLocations(desk).size).toBe(3); // one front desk for three listings
  });

  it("another trade is no case, and two offices of a firm are one", () => {
    const law = (id: string, name: string, category: string, types: string[] = [], extra: object = {}) => place(id, name, `${id.length} B St`, { category, categories: types, ...extra });
    const firms = fromPlaces([
      law("fam", "Costanza Legal", "Family law attorney"),
      law("side", "Vandelay Legal", "Criminal justice attorney", ["Family law attorney"], { phone: "555-010-0009" }),
      law("side2", "Vandelay Legal South", "Criminal justice attorney", ["Family law attorney"], { phone: "555-010-0009" }),
      law("crim", "Kruger Defense", "Criminal justice attorney"),
      law("gen", "Pendant Associates", "Law firm"),
    ] as any);
    expect([...tradeFit(firms, "family lawyer", new Set()).values()]).toEqual([1, 0.5, 0.5, 0, 0]);
    expect(tradeFit(firms, "divorce lawyer", new Set()).size).toBe(5);
    const named = fromPlaces([law("n1", "N One", "Law firm", ["Family law attorney"]), law("n2", "N Two", "Law firm")] as any);
    expect([...tradeFit([...named, ...firms], "family lawyer", new Set(["n1", "n2"])).values()]).toEqual([0.9, 0.5, 1, 0.5, 0.5, 0, 0.5]);
    expect(tradeFit(leads, "roofer", new Set()).get("hooli")).toBe(1); // no categories to go by
    const r = visibility(firms, rows, "family lawyer", "Springfield, TX");
    const a = aiRows(firms, r, { prompts: ["best family lawyer"], runs: 1 });
    expect(a.get("crim")).toMatchObject({ opportunity: 0, pitch_line: null, flags: ["ai_other_trade"] });
    expect(leftOutFirst(firms, a).map((l) => l.id)).toEqual(["fam", "side"]);
  });

  it("export: AI columns only after the check", () => {
    const head = (a: any) => toCsv(buildSheet(leads, null, null, "aeo_agency", a)).split("\n")[0];
    expect(head(ai)).toContain("ai_status,ai_named_in,ai_answers");
    expect(head(null)).not.toContain("ai_");
  });
});

describe("questions", () => {
  it("five, two of them about the busiest ZIPs or the given areas", () => {
    expect(densestZips(leads, 2)).toEqual(["70001"]);
    const p = buildPrompts("roofer", "Springfield, TX", leads, ["Old Town", "Riverside"]);
    expect(p).toHaveLength(5);
    expect(p).toContain("roofer near Old Town, Springfield");
    expect(buildPrompts("roofer", "Springfield, TX", [])).toHaveLength(5);
    expect(countryOf(leads)).toBe("US");
  });
});

describe("check_ai_visibility", () => {
  let t: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => {
    t = await connect();
  });

  it("asks 5 questions x 2 engines x 2 runs, and the chain goes on after it", async () => {
    const b = await t.call("find_businesses", { query: "dentist", location: "Austin, TX" });
    t.apify.datasets["ds-run2"] = [];
    const v = await t.call("check_ai_visibility", { job_id: b.body.job_id });
    const run = t.apify.started[1];
    expect(run.actor).toBe("nextgensda~citescope-worker");
    expect(run.query.get("memory")).toBe("4096");
    expect(run.input.tasks).toHaveLength(20);
    expect(run.input.tasks[0]).toMatchObject({ prompt: "best dentist in Austin, TX", engine: "chatgpt", country: "US", run: 1 });
    expect(v.body.estimate_usd).toBeCloseTo(0.35, 4);
    // no answers: nobody is called left out
    expect(v.body.result).toMatchObject({ named: 0, left_out: null, strong_but_left_out: [] });
    const p = await t.call("check_presence", { job_id: v.body.job_id, n: 15 });
    expect(p.error).toBe(false);
    expect((await t.call("find_decision_makers", { job_id: p.body.job_id })).error).toBe(false);
    expect((await t.call("check_ai_visibility", { job_id: p.body.job_id })).body.error).toMatch(/already/);
  });

  it("pick ai_left_out and focus aeo_agency need the check first", async () => {
    const b = await t.call("find_businesses", { query: "dentist", location: "Austin, TX" });
    expect((await t.call("check_presence", { job_id: b.body.job_id, pick: "ai_left_out" })).body.error).toMatch(/check_ai_visibility/);
    expect((await t.call("lead_sheet", { job_id: b.body.job_id, focus: "aeo_agency" })).body.error).toMatch(/check_ai_visibility/);
    const card = (run: number) => ({ ...row("google-ai-mode", CARDS), run });
    t.apify.datasets["ds-run2"] = [1, 2, 3, 4, 5, 6, 7, 8].map(card);
    const v = await t.call("check_ai_visibility", { job_id: b.body.job_id });
    const p = await t.call("check_presence", { job_id: v.body.job_id, pick: "ai_left_out", n: 3 });
    expect(t.apify.started[2].input.businesses).toHaveLength(3);
    // the sheet has what the run checked
    const picked = t.apify.started[2].input.businesses.map((x: any) => x.id);
    t.apify.datasets["ds-run3"] = picked.slice(0, 2).map((businessId: string) => ({ businessId, website: { status: "ok" } }));
    const s = await t.call("lead_sheet", { job_id: p.body.job_id, focus: "aeo_agency" });
    expect(s.body.rows.map((r: any) => r.id).sort()).toEqual(picked.slice(0, 2).sort());
    expect(s.body.rows[0].ai).toMatchObject({ status: "left_out", named_in: "0 of 8" });
    // or exactly the ones someone chose
    const two = picked.slice(1, 3).reverse();
    const q = await t.call("check_presence", { job_id: v.body.job_id, business_ids: two });
    expect(t.apify.started[3].input.businesses.map((x: any) => x.id)).toEqual(two);
    t.apify.datasets["ds-run4"] = two.map((businessId: string) => ({ businessId, website: { status: "ok" } }));
    const o = await t.call("lead_sheet", { job_id: q.body.job_id, focus: "aeo_agency" });
    expect(o.body.rows.map((r: any) => r.id).sort()).toEqual([...two].sort());
    expect((await t.call("check_presence", { job_id: v.body.job_id, business_ids: ["nope"] })).body.error).toMatch(/Not in this job: nope/);
  });

  it("reuses answers already paid for: a worker run, or a CiteScope job", async () => {
    const b = await t.call("find_businesses", { query: "dentist", location: "Austin, TX" });
    const q = (prompt: string, run: number, country = "US") => ({ ...row("google-ai-mode", CARDS), prompt, run, country });
    const good = "best dentist in Austin, TX";
    t.apify.datasets["ds-abcdefghij1234567"] = [...[1, 2, 3, 4, 5, 6, 7, 8].map((n) => q(good, n)), q(good, 1, "GB"), q("best plumber in Austin", 1), { ...q(good, 1), engine: "perplexity" }];
    t.apify.records["someone~citescope-jobs/job-0123456789ab"] = { id: "0123456789ab", run_id: "abcdefghij1234567" };
    t.apify.records["someone~citescope-jobs/job-aaaaaaaaaaaa"] = { id: "aaaaaaaaaaaa", run_id: null };
    for (const reuse of ["abcdefghij1234567", "0123456789ab"]) {
      const v = await t.call("check_ai_visibility", { job_id: b.body.job_id, reuse });
      expect(v.body).toMatchObject({ status: "SUCCEEDED", charged_usd: 0, reused: { answers: 8, questions: [good], questions_not_used: ["best plumber in Austin"] } });
      expect(v.body.result.asked.engines).toEqual({ "google-ai-mode": { asked: 8, failed: 0, answers: 8 } });
    }
    expect(t.apify.started).toHaveLength(1); // only the Maps search
    expect((await t.call("check_ai_visibility", { job_id: b.body.job_id, reuse: "aaaaaaaaaaaa" })).body.error).toMatch(/only Perplexity/);
    expect((await t.call("check_ai_visibility", { job_id: b.body.job_id, reuse: "bbbbbbbbbbbb" })).body.error).toMatch(/No CiteScope job/);
    const other = await t.call("check_ai_visibility", { job_id: b.body.job_id, reuse: "abcdefghij1234567", location: "Dallas, TX" });
    expect(other.body.error).toMatch(/no ChatGPT or Google answers to questions about "dentist" in Dallas/);
    const v = await t.call("check_ai_visibility", { job_id: b.body.job_id, reuse: "abcdefghij1234567" });
    const s = await t.call("lead_sheet", { job_id: v.body.job_id, limit: 50 });
    const site = s.body.rows.find((r: any) => r.website);
    const audit = (await t.call("lead_profile", { job_id: v.body.job_id, business_id: site.id })).body.next_steps[0];
    expect(audit).toMatchObject({ call: "content_gaps", arguments: { prompts: [good], country: "US" }, estimate_usd_about: 0.11 });
    expect(audit.arguments.brand_domains).toHaveLength(1);
    expect(audit.arguments.reuse).toBeUndefined(); // CiteScope can't read another actor's run
    // answers from a CiteScope job: the audit works on the same ones
    const w = await t.call("check_ai_visibility", { job_id: b.body.job_id, reuse: "0123456789ab" });
    const cheap = (await t.call("lead_profile", { job_id: w.body.job_id, business_id: site.id })).body.next_steps[0];
    expect(cheap).toMatchObject({ arguments: { prompts: [good], reuse: "0123456789ab", country: "US" }, estimate_usd_about: 0.05 });
    expect(cheap.arguments.engines).toBeUndefined();
  });

  it("which stored questions count: this trade, this place, about no one business", () => {
    const ok = (p: string, niche = "roofer") => asksFor(p, niche, "Springfield, TX", leads);
    expect(ok("who is a good roofer near 70001, Springfield?")).toBe(true);
    expect(ok("best roofing companies in Springfield")).toBe(true);
    expect(ok("best roofer in Shelbyville")).toBe(false);
    expect(ok("best plumber in Springfield")).toBe(false);
    expect(ok("is Acme Roofing a good roofer in Springfield?")).toBe(false);
    expect(ok("best family attorney in Springfield", "family lawyer")).toBe(true);
    expect(ok("best family dentist in Springfield", "family lawyer")).toBe(false);
    const rows = [row("chatgpt", CHAT), { ...row("chatgpt", CHAT), run: 2 }, row("google-ai-mode", CARDS)];
    expect(reusable(rows, leads, "roofer", "Springfield, TX").runs).toBeNull(); // not each "twice"
  });

  it("the audit names rivals the way CiteScope reads them", () => {
    const r = visibility(leads, Array.from({ length: 8 }, (_, i) => ({ ...row("chatgpt", CHAT), run: i + 1 })), "roofer", "Springfield, TX");
    expect(auditCall(leads.find((l) => l.id === "strong")!, leads, r, { prompts: ["x"] })).toBeNull(); // no website
    const a: any = auditCall(leads.find((l) => l.id === "globex1")!, leads, r, { prompts: ["x"], country: "US" });
    expect(a.arguments.competitors).toContain("Acme Roofing (acmeroofing.test)");
    expect(a.arguments.brand_domains).toEqual(["globex.test"]);
  });

  it("imported rows need the trade and place; the cost cap holds", async () => {
    const b = await t.call("import_businesses", { rows: [{ name: "Acme Roofing", city: "Springfield" }] });
    expect((await t.call("check_ai_visibility", { job_id: b.body.job_id })).body.error).toMatch(/niche and location/);
    const r = await t.call("check_ai_visibility", { job_id: b.body.job_id, niche: "roofer", location: "Springfield, TX", max_cost_usd: 0.1 });
    expect(r.body.error).toMatch(/above max_cost_usd/);
    expect(t.apify.started).toHaveLength(0);
  });
});
