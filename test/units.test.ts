import { describe, expect, it } from "vitest";

import { linkedinEvents, linkedinInput, linkedinMemory } from "../src/actors.js";
import { toCsv, toCypher } from "../src/export.js";
import { decodeJob, encodeJob, find, type Job } from "../src/jobs.js";
import { cityOf, coreName, fromPlaces, namesBusiness, personNamed, pickLeads, professionOf, registrable } from "../src/leads.js";
import { planLinkedIn, resolvePeople, titleRole, type LinkedInRow, type PresenceRow } from "../src/people.js";
import { bestDecisionMaker, buildSheet, leadScore, presenceScore } from "../src/score.js";
import { fixture } from "./helpers.js";

const maps = fixture<any[]>("maps_dentists");
const presenceRows = fixture<PresenceRow[]>("presence_dentists");
const liRows = fixture<LinkedInRow[]>("linkedin_dentists");
const leads = fromPlaces(maps);
const selected = pickLeads(leads, { pick: "first", n: 15, requireWebsite: true, minReviews: 10 });
const presence = new Map(presenceRows.map((r) => [r.businessId, r]));

describe("leads", () => {
  it("cities, names, domains", () => {
    expect(cityOf("1500 W 38th St Suite 56, Austin, TX 78731")).toBe("Austin");
    expect(cityOf("12 Main St, Round Rock, TX 78664, United States")).toBe("Round Rock");
    expect(cityOf(null)).toBeNull();
    expect(coreName("Swish Dental | Dentist in Austin")).toBe("Swish Dental");
    expect(coreName("Acme Law Group, PLLC")).toBe("Acme Law Group");
    expect(personNamed("Dr. Jane Q. Roe, DDS")).toBe("Jane Roe");
    expect(personNamed("John Doe DMD PLLC")).toBe("John Doe");
    expect(personNamed("Lucent Dentistry")).toBeNull();
    expect(registrable("https://www.swishsmiles.com/location/downtown")).toBe("swishsmiles.com");
    expect(registrable("http://shop.example.co.uk/x")).toBe("example.co.uk");
  });

  it("a business is named by its distinctive words, not the trade or the city", () => {
    const lead = { name: "Austin Dental Works", city: "Austin" };
    expect(namesBusiness(lead, "Dental Assistant at Austin Dental Works")).toBe(true);
    expect(namesBusiness(lead, "Austin Family Dental")).toBe(false);
    expect(namesBusiness({ name: "Breeze Dental", city: "Austin" }, "Bay Breeze Dental")).toBe(true); // the location check sorts these out
    // nothing distinctive beyond the city and the trade: the same name, no more
    const generic = { name: "Houston Family Practice", city: "Houston" };
    expect(namesBusiness(generic, "Houston Family Practice")).toBe(true);
    expect(namesBusiness(generic, "Houston Family Practice, PA")).toBe(true);
    expect(namesBusiness(generic, "West Houston Family Practice")).toBe(false);
    expect(namesBusiness(generic, "Physician at West Houston Family Practice")).toBe(false);
    expect(namesBusiness(generic, "Physician at Houston Family Practice")).toBe(true);
  });

  it("the fixture's leads, picks and professions", () => {
    expect(leads).toHaveLength(20);
    expect(selected).toHaveLength(15);
    expect(selected.every((l) => l.city === "Austin" && l.domain)).toBe(true);
    expect(professionOf(selected[0])?.group).toBe("dental");
    expect(pickLeads(leads, { pick: "lowest_rated", n: 3, minReviews: 10 }).map((l) => l.rating)).toEqual(
      [...leads].filter((l) => (l.review_count ?? 0) >= 10).map((l) => l.rating!).sort((a, b) => a - b).slice(0, 3),
    );
  });
});

describe("people", () => {
  const plan = planLinkedIn(selected, presence, { method: "both", seedsPerLead: 2 });
  const resolved = resolvePeople(selected, plan, liRows);

  it("plans what the live run asked (company pages, name searches, team-page names)", () => {
    expect(plan.companies.length).toBe(3);
    const asked = new Set(liRows.map((r) => r.search?.query).filter(Boolean));
    // every query the live run answered was planned the same way
    for (const q of asked) expect(plan.queries.some((p) => p.query === q), q).toBe(true);
    expect(plan.queries.every((q) => q.query.startsWith("site:linkedin.com/in "))).toBe(true);
    const input = linkedinInput({ companyUrls: plan.companies.map((c) => c.url), queries: plan.queries.map((q) => q.query), peoplePerCompany: 4, resultsPerQuery: 3 });
    expect(input).toMatchObject({ maxPagesPerQuery: 1, maxResultsPerQuery: 3, includeCompanyPeople: 4, scrapeDetails: true, strictLocation: false });
    expect(linkedinMemory({ companyUrls: ["x"], queries: [], peoplePerCompany: 4, resultsPerQuery: 3 })).toBe(512);
    expect(linkedinEvents({ companyUrls: ["x"], queries: ["q"], peoplePerCompany: 4, resultsPerQuery: 3 })).toMatchObject({ "search-start": 1, company: 1, profile: 7 });
  });

  it("resolves the live run: decision-makers with tiers and evidence", () => {
    const sheet = buildSheet(selected, presence, resolved, "b2b_sales");
    const tiers = sheet.map((s) => s.decision_maker?.tier ?? "none");
    expect(tiers.filter((t) => t === "verified").length).toBe(6);
    expect(tiers.filter((t) => t === "probable").length).toBe(4);
    for (const s of sheet) {
      for (const p of s.people) {
        expect(p.evidence.length, p.name).toBeGreaterThan(0);
        // a same-name profile in another city, tied by nothing else, is dropped
        if (p.in_city === false) expect(p.evidence.some((e) => /works at|company page|lists/.test(e)), p.name).toBe(true);
      }
    }
  });

  it("staff are listed but never the decision-maker", () => {
    const sheet = buildSheet(selected, presence, resolved, "b2b_sales");
    const works = sheet.find((s) => s.name === "Austin Dental Works")!;
    expect(works.people.length).toBeGreaterThan(0);
    expect(works.decision_maker).toBeNull();
    expect(works.flags).toContain("no_decision_maker_found");
    const tooth = sheet.find((s) => s.name === "Toothbar")!;
    expect(tooth.decision_maker?.decision_maker).toBe("yes"); // an operations director over a "Dr"
  });

  it("roles from Google titles, not schools", () => {
    expect(titleRole("Jane Roe - Office Manager - Acme | LinkedIn", "Jane Roe")).toBe("Office Manager");
    expect(titleRole("Jane Roe - The University of Texas at Austin | LinkedIn", "Jane Roe")).toBeNull();
    expect(titleRole("Jane Roe", "Jane Roe")).toBeNull();
  });

  it("tiers from synthetic rows", () => {
    const lead = { ...selected[0], id: "L", name: "Acme Dental", city: "Austin", domain: "acme-dental.test", category: "Dentist", categories: ["dentist"] };
    const pres = new Map<string, PresenceRow>([["L", { businessId: "L", people: [{ name: "Jane Roe", role: "Owner", credential: "DDS", source: "team_page" }], linkedin: { companies: [], profiles: [] } }]]);
    const p = planLinkedIn([lead], pres, { method: "both", seedsPerLead: 2 });
    const seedQ = p.queries.find((q) => q.kind === "team_page")!.query;
    const nameQ = p.queries.find((q) => q.kind === "name")!.query;
    const rows: LinkedInRow[] = [
      { dataType: "profile", url: "u1", name: "Jane Roe", location: "Austin, Texas", headline: "Dentist", search: { query: seedQ } },
      { dataType: "profile", url: "u2", name: "Jane Roe", location: "Boston, Massachusetts", search: { query: seedQ } },
      { dataType: "profile", url: "u3", name: "Sam Lee", location: "Austin, Texas", current_companies: ["Acme Dental"], search: { query: nameQ, title: "Sam Lee - Hygienist - Acme Dental" } },
      { dataType: "profile", url: "u4", name: "Kim Park", location: "Dallas, Texas", websites: ["https://www.acme-dental.test/"], search: { query: nameQ } },
      { dataType: "profile", url: "u5", name: "Someone Else", location: "Austin, Texas", current_companies: ["Other Co"], search: { query: nameQ } },
    ];
    const got = resolvePeople([lead], p, rows).people.get("L")!;
    const by = Object.fromEntries(got.map((x) => [x.url, x]));
    expect(by.u1.tier).toBe("verified");
    expect(by.u1.decision_maker).toBe("yes"); // Owner, from the website
    expect(by.u2).toBeUndefined(); // namesake elsewhere
    expect(by.u3.tier).toBe("probable");
    expect(by.u3.decision_maker).toBe("no");
    expect(by.u4.tier).toBe("verified"); // lists the domain, even from Dallas
    expect(by.u5).toBeUndefined();
    expect(bestDecisionMaker(got)?.url).toBe("u1");
  });
});

describe("scores and exports", () => {
  const plan = planLinkedIn(selected, presence, { method: "both", seedsPerLead: 2 });
  const resolved = resolvePeople(selected, plan, liRows);

  it("presence and lead scores follow the documented formulas", () => {
    const use = { instagram: 1, facebook: 1, tiktok: 0, youtube: 0 };
    const row: PresenceRow = {
      businessId: "x",
      accounts: [
        { platform: "instagram", url: "i", status: "ok", tier: "mutual", daysSinceLastPost: 5 },
        { platform: "facebook", url: "f", status: "ok", tier: "website", daysSinceLastPost: 60 },
        { platform: "youtube", url: "y", status: "ok", tier: "name", daysSinceLastPost: 1 }, // not theirs: ignored
      ],
    };
    // (1*1 + 1*0.5 + 0.1*0 + 0.1*0) / 2.2
    expect(presenceScore(row, use)).toBe(Math.round((100 * 1.5) / 2.2));
    const sheet = buildSheet(selected, presence, resolved, "social_agency");
    for (const s of sheet) expect(s.lead_score).toBe(leadScore("social_agency", s));
    const quiet = sheet.find((s) => s.name === "Austin Dental Works")!;
    expect(quiet.presence_score).toBe(0);
    expect(quiet.lead_score).toBeGreaterThan(70);
  });

  it("CSV and Cypher escape what they carry", () => {
    const sheet = buildSheet(selected, presence, resolved, "b2b_sales");
    const csv = toCsv(sheet);
    const lines = csv.trim().split("\n");
    expect(lines).toHaveLength(16);
    expect(lines[0].split(",")).toContain("decision_maker_tier");
    expect(csv).toContain('"Elite Dentistry Cosmetic & Implant Center of ATX"'.replace(/"/g, "")); // no comma: unquoted
    const odd = { ...sheet[0], name: 'Smith, "Jr" & Co', people: [] };
    expect(toCsv([odd])).toContain('"Smith, ""Jr"" & Co"');
    expect(toCypher([{ ...odd, name: "O'Brien\\Dental" }])).toContain("b.name = 'O\\'Brien\\\\Dental'");
  });
});

describe("jobs", () => {
  it("round-trips (compressed) and finds steps in the chain", async () => {
    const b: Job = { v: 1, kind: "businesses", runs: [{ id: "r1", ds: "d1", actor: "maps", role: "search" }], params: {}, createdAt: "t" };
    const p: Job = { v: 1, kind: "presence", runs: [], params: { n: 5 }, createdAt: "t", base: b };
    const id = await encodeJob(p);
    expect(id.startsWith("lg2_")).toBe(true);
    expect(find(await decodeJob(id), "businesses")?.runs[0].id).toBe("r1");
    // plain lg1_ ids (earlier builds) still decode
    const plain = "lg1_" + btoa(JSON.stringify(p)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    expect((await decodeJob(plain)).params.n).toBe(5);
    await expect(decodeJob("pg1_x")).rejects.toThrow(/lg2_/);
    await expect(decodeJob("lg2_!!!")).rejects.toThrow(/Malformed/);
  });
});
