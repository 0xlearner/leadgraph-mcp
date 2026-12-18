import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { esc } from "../src/actor/report.js";
import { InputError, parseInput, run, toPitch, type Platform } from "../src/actor/run.js";
import { fakeApify, fixture } from "./helpers.js";

const schema = JSON.parse(readFileSync(new URL("../.actor/input_schema.json", import.meta.url), "utf8"));
const dataset = JSON.parse(readFileSync(new URL("../.actor/dataset_schema.json", import.meta.url), "utf8"));

// Three of the fixture's list are named, and one made-up business.
const LISTED = ["The Dental Centre", "The Tooth Inc", "Lucent Dentistry"].map((n) => fixture("maps_dentists").find((x: any) => x.name === n));
const ANSWER = `Good options:\n\n${[...LISTED, { name: "Stark <Smiles>", address: "2 Iron Ave, Austin, TX" }].map((b: any, i) => `## ${i + 1}. **${b.name}**\n**Address:** ${b.address}\n`).join("\n")}`;

function setup(input: Record<string, unknown>, answer = ANSWER) {
  const apify = fakeApify();
  const kv: Record<string, any> = { INPUT: input };
  const pushed: Record<string, unknown>[][] = [];
  const charged: string[] = [];
  const statuses: string[] = [];
  const p: Platform = {
    token: "test-token",
    pollSecs: 0,
    fetch: async (url, init) => {
      const res = await apify.fetch(url, init);
      if (init?.method === "POST" && url.includes("citescope-worker")) {
        const { data } = (await res.clone().json()) as any;
        const { tasks } = JSON.parse(String(init.body));
        apify.datasets[data.defaultDatasetId] = tasks.map((t: any) => ({ ...t, ok: true, answer: { text: answer, markdown: answer, sources: [], links: [] }, evidence: { at: "2026-12-16T10:00:00Z" } }));
      }
      return res;
    },
    get: async (k) => kv[k] ?? null,
    set: async (k, v) => void (kv[k] = typeof v === "string" ? v : JSON.parse(JSON.stringify(v))),
    push: async (rows) => void pushed.push(rows),
    status: async (m) => void statuses.push(m),
    charge: async (e) => void charged.push(e),
  };
  return { apify, kv, pushed, charged, statuses, p, actors: () => apify.started.map((s) => s.actor.split("~")[1]) };
}
const INPUT = { niche: "dentist", location: "Austin, TX", maxContacts: 5 };

describe("store actor", () => {
  it("runs the four steps and writes the report, the rows and the summary", async () => {
    const t = setup(INPUT);
    const out = await run(t.p);
    expect(t.actors()).toEqual(["google-maps-full-suite", "citescope-worker", "business-presence", "linkedin-scraper"]);
    expect(t.apify.started[2].input.businesses).toHaveLength(5);
    expect(out.notes).toEqual([]);
    expect(t.pushed).toHaveLength(1);
    const rows = t.pushed[0];
    expect(rows.map((r) => r.rank)).toEqual(rows.map((_, i) => i + 1));
    expect(rows).toHaveLength(new Set(fixture("maps_dentists").map((x: any) => x.place_id)).size);
    expect(rows.filter((r) => r.aiStatus === "named").map((r) => r.name).sort()).toEqual(["Lucent Dentistry", "The Dental Centre", "The Tooth Inc"]);
    expect(rows[0]).toMatchObject({ worthPitching: true, aiStatus: "left_out", namedIn: 0, contactsChecked: true });
    expect(rows.filter((r) => r.contactsChecked).length).toBeGreaterThan(0);
    for (const v of Object.values<any>(dataset.views)) for (const f of v.transformation.fields) expect(rows[0]).toHaveProperty(f);
    expect(t.kv.OUTPUT).toMatchObject({ niche: "dentist", businesses: rows.length, notes: [] });
    expect(t.kv["REPORT.html"]).toContain("Who to pitch");
    expect(t.kv["REPORT.html"]).not.toContain("<Smiles>");
    expect(t.charged).toEqual(["lead-report"]);
  });

  it("counts charges that are booked after a step ends", async () => {
    const t = setup(INPUT);
    const plain = t.p.fetch!;
    let reads = 0;
    t.p.fetch = async (url, init) => {
      const res = await plain(url, init);
      if (!url.includes("/actor-runs/run2")) return res;
      const body = (await res.json()) as any;
      body.data.chargedEventCounts = { "answer-chatgpt": ++reads > 2 ? 10 : 0 };
      return new Response(JSON.stringify(body));
    };
    expect((await run(t.p)).spent.ai).toBe(0.15);
  });

  it("a restarted run starts nothing twice, adds no rows twice and charges once", async () => {
    const t = setup(INPUT);
    await run(t.p);
    await run(t.p);
    expect(t.apify.started).toHaveLength(4);
    expect(t.pushed).toHaveLength(1);
    expect(t.charged).toEqual(["lead-report"]);
  });

  it("refuses before spending when the first steps don't fit the maximum cost", async () => {
    const t = setup({ ...INPUT, maxCostUsd: 0.2 });
    await expect(run(t.p)).rejects.toThrow(/Nothing was started/);
    expect(t.apify.started).toHaveLength(0);
  });

  it("without budget for contacts, the rest still comes out, with a note", async () => {
    const t = setup({ ...INPUT, maxCostUsd: 0.5, maxBusinesses: 50 });
    const plain = t.p.fetch!;
    t.p.fetch = async (url, init) => {
      const res = await plain(url, init);
      if (!url.includes("/actor-runs/run2")) return res;
      const body = (await res.json()) as any;
      body.data.chargedEventCounts = { "answer-chatgpt": 10, "answer-google-ai-mode": 15 }; // $0.45 of the $0.50
      return new Response(JSON.stringify(body));
    };
    const out = await run(t.p);
    expect(t.actors()).not.toContain("linkedin-scraper");
    expect(out.notes[0]).toMatch(/missing: this step could cost up to/);
    expect(t.pushed[0].length).toBeGreaterThan(0);
  });

  it("answers that name nobody: no leads, no contact lookups, no charge", async () => {
    const t = setup(INPUT, "Ask friends for a recommendation.");
    const out = await run(t.p);
    expect(t.actors()).toHaveLength(2);
    expect(out.leads).toEqual([]);
    expect(t.charged).toEqual([]);
    expect(t.statuses.at(-1)).toMatch(/too few/);
    expect(t.kv["REPORT.html"]).not.toContain("Who to pitch");
  });

  it("too few of the list named: nothing to compare with, and it says that", async () => {
    const out = await run(setup(INPUT, ANSWER.split("## 2")[0]).p);
    expect(out.notes).toEqual([expect.stringMatching(/fewer than 3/)]);
  });

  it("a failed step says so", async () => {
    const t = setup(INPUT);
    t.apify.failed.add("run1");
    await expect(run(t.p)).rejects.toThrow(/failed/);
  });

  it("input: the form's defaults are the code's, and bad values are refused", () => {
    const d = parseInput({ niche: "x1", location: "y1" }) as any;
    const names: Record<string, string> = { runsPerQuestion: "runs" };
    for (const [k, v] of Object.entries<any>(schema.properties)) if ("default" in v) expect(d[names[k] ?? k]).toEqual(v.default);
    for (const bad of [{}, { niche: "a" }, { ...INPUT, engines: ["bard"] }, { ...INPUT, maxBusinesses: 5000 }, { ...INPUT, country: "USA" }, { ...INPUT, maxCostUsd: 0 }]) expect(() => parseInput(bad)).toThrow(InputError);
  });

  it("two offices of one company are one lead", () => {
    const row = (id: string, phone: string, website: string) => ({ id, phone, website, rating: 4.8, flags: id === "g" ? ["ai_group_location"] : [], ai: { status: "left_out", opportunity: 1 } }) as any;
    expect(toPitch([{ ...row("u", "+1 512-555-0133", "https://u.test"), rating: null }])).toEqual([]); // nothing to compare
    const branch = [row("g", "+1 512-555-0122", "https://big.test/locations/x")];
    expect([toPitch(branch).length, toPitch(branch, true).length]).toEqual([0, 1]);
    expect(toPitch([row("a", "+1 512-555-0100", "https://www.acme.test/a"), row("b", "+1 512-555-0199", "https://acme.test/b"), row("c", "(512) 555-0100", "https://other.test"), row("d", "+1 512-555-0111", "https://d.test")]).map((r) => r.id)).toEqual(["a", "d"]);
  });

  it("escapes what comes from outside", () => expect(esc(`<a b="c">'&`)).toBe("&#60;a b=&#34;c&#34;&#62;&#39;&#38;"));
});
