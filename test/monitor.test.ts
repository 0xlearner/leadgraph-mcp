import { beforeEach, describe, expect, it, vi } from "vitest";

import { connect } from "./helpers.js";

let t: Awaited<ReturnType<typeof connect>>;
beforeEach(async () => {
  t = await connect();
  return () => vi.useRealTimers();
});

const job = (id: string, title: string, posted_at: string) => ({ id, url: `https://indeed.test/${id}`, title, company: "Acme Robotics", company_website: "https://acme.test", posted_at });
const page = { dataType: "company", url: "https://www.linkedin.com/company/acme/", name: "Acme Robotics", website: "https://acme.test", size: "51-200 employees", followers: 900 };
const jane = { dataType: "profile", url: "https://www.linkedin.com/in/jr", name: "Jane Roe", current_companies: ["Acme Robotics"], experience: [{ company: "Acme Robotics", current: true }], search: { title: "Jane Roe - VP Sales - Acme Robotics" } };

function at(iso: string) {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(iso) });
}

describe("account monitor", () => {
  it("baseline, then only what changed; state lives in the caller's store", async () => {
    at("2026-12-01T08:00:00Z");
    Object.assign(t.apify.datasets, { "ds-run1": [job("1", "Cook", "2026-11-28T00:00:00Z")], "ds-run2": [page, jane], "ds-run3": [{ businessId: "acme.test", people: [] }] });
    const first = await t.call("watch_accounts", { monitor: "q1", accounts: [{ domain: "https://www.acme.test/about" }], job_keywords: ["ROS"] });
    expect(first.body.result).toMatchObject({ monitor: "q1", accounts: 1, baselined: 1, signals: 0 });
    const [indeed, li, site] = t.apify.started;
    expect(indeed.input).toMatchObject({ searches: [{ query: 'company:"acme"' }], country: "US", datePosted: "14" });
    expect(li.input.startUrls).toEqual([{ url: "https://www.linkedin.com/company/acme/" }]);
    expect(li.input.googleQueries).toEqual(['site:linkedin.com/in "acme" ("VP" OR "Chief" OR "Head of" OR "Director")']);
    expect(site.input.businesses).toEqual([{ id: "acme.test", website: "https://acme.test" }]);
    // a name that was only the domain's label is replaced by the verified page's
    expect(t.apify.records["q1.config"]).toMatchObject({ accounts: [{ domain: "acme.test", name: "Acme Robotics", linkedin: "acme" }], pending: null });

    at("2026-12-08T08:00:00Z");
    Object.assign(t.apify.datasets, {
      "ds-run4": [job("1", "Cook", "2026-11-28T00:00:00Z"), job("2", "VP of Sales", "2026-12-05T00:00:00Z")],
      "ds-run5": [page, { ...jane, current_companies: ["Globex"], experience: [{ company: "Globex", current: true }], search: null }],
      "ds-run6": [],
    });
    const second = await t.call("watch_accounts", { monitor: "q1" });
    expect(t.apify.started[3].input.searches).toEqual([{ query: 'company:"Acme Robotics"' }]);
    expect(t.apify.started[4].input.startUrls.map((u: any) => u.url)).toContain("https://www.linkedin.com/in/jr"); // the known leader's own page
    expect(second.body.result.top.map((s: any) => s.type)).toEqual(["leadership_opening", "leader_left", "new_jobs"]);

    const all = await t.call("account_signals", { monitor: "q1" });
    expect(all.body).toMatchObject({ total: 3, accounts: [{ domain: "acme.test", account_score: 85 }] });
    expect((await t.call("account_signals", { monitor: "q1", min_strength: "high", type: "leader_left" })).body.total).toBe(1);
    const csv = await t.call("account_signals", { monitor: "q1", format: "csv" });
    expect(csv.raw.trim().split("\n")).toHaveLength(4);
    const line = await t.call("account_timeline", { monitor: "q1", domain: "acme.test" });
    expect(line.body.checks).toHaveLength(2);
    expect(line.body.signals).toHaveLength(3);
    expect(line.body.leaders).toEqual([]);

    // reading a finished check again gives the same record, not a second diff
    const again = await t.call("job_status", { job_id: second.body.job_id, wait_s: 0 });
    expect(again.body.result.signals).toBe(3);
    expect(t.apify.records["q1.config"].runs).toHaveLength(2);
  });

  it("a check still running blocks the next; a later read folds it in", async () => {
    t.apify.status = "RUNNING";
    const r = await t.call("watch_accounts", { monitor: "q1", accounts: [{ domain: "acme.test" }], signals: ["hiring"] });
    expect(r.body.status).toBe("RUNNING");
    const blocked = await t.call("watch_accounts", { monitor: "q1" });
    expect(blocked.error).toBe(true);
    expect(blocked.body.job_id).toBe(r.body.job_id);
    t.apify.datasets["ds-run1"] = [];
    t.apify.status = "SUCCEEDED";
    expect((await t.call("account_signals", { monitor: "q1" })).body.checks).toHaveLength(1); // nobody called job_status
  });

  it("a failed source is reported, and its baseline waits", async () => {
    t.apify.failed.add("run1");
    Object.assign(t.apify.datasets, { "ds-run2": [page], "ds-run3": [] });
    const r = await t.call("watch_accounts", { monitor: "q1", accounts: [{ domain: "acme.test" }] });
    expect(r.body.result).toMatchObject({ failed_sources: ["hiring"], not_read: { hiring: ["acme.test"] } });
  });

  it("tech alone reads only the websites", async () => {
    const site = (names: string[]) => [{ businessId: "acme.test", website: { url: "https://acme.test", status: "ok" }, techStack: { version: 1, complete: true, technologies: names.map((name) => ({ name, category: "chat and support", source: "page", evidence: "x" })) } }];
    at("2026-12-01T08:00:00Z");
    t.apify.datasets["ds-run1"] = site(["Intercom"]);
    const r = await t.call("watch_accounts", { monitor: "t", accounts: [{ domain: "acme.test" }], signals: ["tech"], technologies: ["zendesk"] });
    expect(r.body.result.not_read).toEqual({});
    expect(t.apify.started).toHaveLength(1);
    expect(t.apify.started[0].input.includeTechStack).toBe(true);
    at("2026-12-08T08:00:00Z");
    t.apify.datasets["ds-run2"] = site(["Intercom", "Zendesk"]);
    const n = await t.call("watch_accounts", { monitor: "t" });
    expect(n.body.result.top).toMatchObject([{ type: "tech_added", strength: "high" }]);
    expect((await t.call("account_timeline", { monitor: "t", domain: "acme.test" })).body.tech_stack).toEqual({ "chat and support": ["Intercom", "Zendesk"] });
  });

  it("needs accounts the first time, and respects the cost limit", async () => {
    expect((await t.call("watch_accounts", { monitor: "none" })).body.error).toMatch(/give accounts/);
    expect((await t.call("account_signals", { monitor: "none" })).body.error).toMatch(/No monitor/);
    const r = await t.call("watch_accounts", { monitor: "big", accounts: [{ domain: "acme.test" }], signals: ["employer"], max_cost_usd: 0.01 });
    expect(r.error).toBe(true);
    expect(t.apify.records["big.config"]).toBeUndefined();
    expect(t.apify.started).toHaveLength(0);
  });
});
