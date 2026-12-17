import { beforeEach, describe, expect, it } from "vitest";

import { encodeJob as encodePlacegraph } from "../src/placegraph/jobs.js";

import { connect, fixture } from "./helpers.js";

let t: Awaited<ReturnType<typeof connect>>;

beforeEach(async () => {
  t = await connect();
});

async function pipeline() {
  const b = await t.call("find_businesses", { query: "dentist", location: "Austin, TX", max_places: 20 });
  const p = await t.call("check_presence", { job_id: b.body.job_id, n: 15 });
  const l = await t.call("find_decision_makers", { job_id: p.body.job_id });
  return { b, p, l };
}

describe("tools", () => {
  it("every tool has a title and read/destructive hints", async () => {
    const { tools } = await t.client.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual(
      ["account_signals", "account_timeline", "check_ai_visibility", "check_freshness", "check_presence", "estimate_pipeline", "export_contacts", "export_leads", "find_businesses", "find_decision_makers", "find_replacements", "freshness_sheet", "import_businesses", "import_contacts", "job_status", "lead_profile", "lead_sheet", "watch_accounts"].sort(),
    );
    for (const x of tools) {
      expect(x.annotations?.title, x.name).toBeTruthy();
      expect(typeof x.annotations?.readOnlyHint, x.name).toBe("boolean");
      expect(typeof x.annotations?.destructiveHint, x.name).toBe("boolean");
    }
    const runTools = tools.filter((x) => x.annotations?.readOnlyHint === false).map((x) => x.name).sort();
    expect(runTools).toEqual(["account_signals", "account_timeline", "check_ai_visibility", "check_freshness", "check_presence", "find_businesses", "find_decision_makers", "find_replacements", "import_contacts", "watch_accounts"]);
  });

  it("estimates before spending", async () => {
    const r = await t.call("estimate_pipeline", { businesses: 50 });
    expect(r.body.steps_usd_at_most.check_presence).toBeCloseTo(50 * 0.003 + 200 * 0.004 + 0.001, 4);
    expect(r.body.total_usd_at_most).toBeGreaterThan(0);
    expect(t.apify.started).toHaveLength(0);
  });
});

describe("the pipeline on the live job's data", () => {
  it("find_businesses -> check_presence -> find_decision_makers", async () => {
    const { b, p, l } = await pipeline();
    expect(b.error).toBe(false);
    expect(b.body.result.businesses).toBe(20);
    expect(b.body.result.next_steps[0].call).toMatch(/^check_presence/);

    const [maps, presence, linkedin] = t.apify.started;
    expect(maps.actor).toBe("nextgensda~google-maps-full-suite");
    expect(maps.input).toMatchObject({ mode: "search", searchQuery: "dentist", scrapePlaceDetails: true, requireWebsite: true });
    expect(maps.query.get("memory")).toBe("512");
    expect(maps.query.get("maxTotalChargeUsd")).toBeTruthy(); // not the owner: capped

    expect(presence.actor).toBe("nextgensda~business-presence");
    expect(presence.input.businesses).toHaveLength(15);
    expect(presence.input.includePersonalEmails).toBe(false);
    expect(presence.input.businesses[0].id).toMatch(/^0x/);
    expect(p.body.result.websites).toEqual({ ok: 15 });
    expect(p.body.result.next_steps[0].call).toBe("find_decision_makers(job_id)");

    expect(linkedin.actor).toBe("nextgensda~linkedin-scraper");
    expect(linkedin.query.get("memory")).toBe("4096");
    expect(linkedin.input.startUrls).toHaveLength(3);
    expect(linkedin.input.googleQueries.length).toBeGreaterThan(10);
    const answered = new Set(fixture<any[]>("linkedin_dentists").map((r) => r.search?.query).filter(Boolean));
    for (const q of answered) expect(linkedin.input.googleQueries).toContain(q);
    expect(l.body.result.decision_makers).toEqual({ verified: 6, probable: 4, none: 5 });
  });

  it("refuses above max_cost_usd and starts nothing", async () => {
    const r = await t.call("find_businesses", { query: "dentist", location: "Austin, TX", max_places: 1000, max_cost_usd: 0.5 });
    expect(r.error).toBe(true);
    expect(r.body.estimate_usd).toBeGreaterThan(0.5);
    expect(t.apify.started).toHaveLength(0);
  });

  it("a running step answers with its job id; job_status finishes it", async () => {
    t.apify.status = "RUNNING";
    const b = await t.call("find_businesses", { query: "dentist", location: "Austin, TX" });
    expect(b.body.status).toBe("RUNNING");
    t.apify.status = "SUCCEEDED";
    const s = await t.call("job_status", { job_id: b.body.job_id, wait_s: 0 });
    expect(s.body.status).toBe("SUCCEEDED");
    expect(s.body.result.businesses).toBe(20);
  });

  it("steps take the right job", async () => {
    const { b, p } = await pipeline();
    expect((await t.call("check_presence", { job_id: p.body.job_id })).body.error).toMatch(/businesses job/);
    expect((await t.call("find_decision_makers", { job_id: b.body.job_id })).body.error).toMatch(/check_presence/);
  });

  it("lead_sheet: scored, filtered, paged", async () => {
    const { l } = await pipeline();
    const all = await t.call("lead_sheet", { job_id: l.body.job_id, limit: 50 });
    expect(all.body.total).toBe(15);
    const scores = all.body.rows.map((r: any) => r.lead_score);
    expect(scores).toEqual([...scores].sort((a: number, b: number) => b - a));
    const dm = await t.call("lead_sheet", { job_id: l.body.job_id, has_decision_maker: true, limit: 50 });
    expect(dm.body.total).toBe(10);
    const quiet = await t.call("lead_sheet", { job_id: l.body.job_id, focus: "social_agency", inactive_on: "facebook", limit: 50 });
    expect(quiet.body.rows.every((r: any) => r.accounts.facebook.days_since_last_post > 90)).toBe(true);
    const page = await t.call("lead_sheet", { job_id: l.body.job_id, limit: 5 });
    expect(page.body.rows).toHaveLength(5);
    expect(page.body.next_offset).toBe(5);
  });

  it("lead_profile and exports", async () => {
    const { l } = await pipeline();
    const sheet = await t.call("lead_sheet", { job_id: l.body.job_id, limit: 1 });
    const prof = await t.call("lead_profile", { job_id: l.body.job_id, business_id: sheet.body.rows[0].id });
    expect(prof.body.people.length).toBeGreaterThan(0);
    expect(Object.keys(prof.body.lead_score_by_focus)).toEqual(["social_agency", "web_agency", "b2b_sales", "reputation"]);
    const csv = await t.call("export_leads", { job_id: l.body.job_id, format: "csv" });
    expect(csv.raw.trim().split("\n")).toHaveLength(16);
    const cy = await t.call("export_leads", { job_id: l.body.job_id, format: "cypher" });
    expect(cy.raw).toMatch(/MERGE \(p:Person/);
    expect((await t.call("lead_profile", { job_id: l.body.job_id, business_id: "nope" })).error).toBe(true);
  });

  it("an occasional Apify 502 is retried", async () => {
    const b = await t.call("find_businesses", { query: "dentist", location: "Austin, TX" });
    t.apify.failNext = { status: 502, n: 1 };
    const s = await t.call("job_status", { job_id: b.body.job_id, wait_s: 0 });
    expect(s.body.status).toBe("SUCCEEDED");
  });

  it("the actors' owner runs uncapped", async () => {
    t.apify.me = "nextgensda";
    await t.call("find_businesses", { query: "dentist", location: "Austin, TX" });
    expect(t.apify.started[0].query.get("maxTotalChargeUsd")).toBeNull();
  });
});

describe("imports", () => {
  it("your own rows", async () => {
    const r = await t.call("import_businesses", {
      rows: [
        { id: "crm-1", name: "Acme Dental", website: "https://acme-dental.test/", city: "Austin" },
        { id: "crm-2", name: "No Site Co" },
      ],
    });
    expect(r.body.result.businesses).toBe(2);
    expect(r.body.result.with_website).toBe(1);
    const p = await t.call("check_presence", { job_id: r.body.job_id });
    expect(t.apify.started[0].input.businesses).toEqual([{ id: "crm-1", name: "Acme Dental", website: "https://acme-dental.test/", city: "Austin" }]);
    expect(p.body.job_id).toMatch(/^lg2_/);
  });

  it("a placegraph job, with its competitor context", async () => {
    const places = fixture<any[]>("maps_dentists").slice(0, 5);
    places[0] = { ...places[0], rating: 4.2, people_also_search: [1, 2, 3].map((i) => ({ place_id: `c${i}`, name: `C${i}`, rating: 4.9, review_count: 300, category: "Dentist" })) };
    t.apify.datasets["ds-pgrun1"] = places;
    const pg = encodePlacegraph({ v: 1, kind: "territory_leads", runs: [{ id: "pgrun1", ds: "ds-pgrun1", role: "grid" }], params: {}, createdAt: "t" } as any);
    const r = await t.call("import_businesses", { placegraph_job_id: pg });
    expect(r.error).toBe(false);
    expect(r.body.result.businesses).toBe(5);
    const sheet = await t.call("lead_sheet", { job_id: r.body.job_id, focus: "reputation", limit: 5 });
    expect(sheet.body.rows[0].name).toBe(places[0].name); // trails its competitors by 0.7 stars
    expect(sheet.body.rows[0].flags).toContain("rating_below_competitors");
  });
});

describe("hosted limits", () => {
  it("sheet rows are capped per call", async () => {
    t = await connect({ limits: { subrequests: 45, sheetRows: 4 } });
    const { l } = await pipeline();
    const page = await t.call("lead_sheet", { job_id: l.body.job_id, limit: 50 });
    expect(page.body.rows).toHaveLength(4);
    expect(page.body.next_offset).toBe(4);
  });
});
