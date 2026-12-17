import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { createServer, type Limits } from "../src/server.js";

export function fixture<T = any[]>(name: string): T {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`./fixtures/${name}.json`, import.meta.url)), "utf8"));
}

// One live job (Austin dentists, 2026-12-03): Maps search -> presence (15) ->
// LinkedIn; people pseudonymized.
const DATASETS: Record<string, string> = {
  "nextgensda~google-maps-full-suite": "maps_dentists",
  "nextgensda~business-presence": "presence_dentists",
  "nextgensda~linkedin-scraper": "linkedin_dentists",
};

export interface FakeApify {
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  started: { actor: string; input: any; query: URLSearchParams }[];
  status: string; // what runs report (RUNNING to test polling)
  me: string;
  requests: number;
  /** Key-value store records by key (one store). */
  records: Record<string, any>;
  /** Runs (by id) that end FAILED. */
  failed: Set<string>;
  /** Extra datasets by id (placegraph runs). */
  datasets: Record<string, any[]>;
  /** Fail the next n requests with this status. */
  failNext: { status: number; n: number };
}

export function fakeApify(): FakeApify {
  const runs = new Map<string, { actor: string; ds: string }>();
  const state: FakeApify = {
    started: [],
    status: "SUCCEEDED",
    me: "someone",
    requests: 0,
    datasets: {},
    records: {},
    failed: new Set(),
    failNext: { status: 0, n: 0 },
    fetch: async (url, init) => {
      state.requests++;
      const u = new URL(url);
      const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      if (state.failNext.n > 0) {
        state.failNext.n--;
        return json({ error: { message: "upstream" } }, state.failNext.status);
      }
      if (!String((init?.headers as any)?.authorization ?? "").startsWith("Bearer test-token")) return json({ error: { message: "bad token" } }, 401);
      let m: RegExpMatchArray | null;
      if (init?.method === "POST" && (m = u.pathname.match(/^\/v2\/acts\/([^/]+)\/runs$/))) {
        const actor = decodeURIComponent(m[1]);
        const id = `run${runs.size + 1}`;
        runs.set(id, { actor, ds: DATASETS[actor] });
        state.started.push({ actor, input: JSON.parse(String(init.body)), query: u.searchParams });
        return json({ data: { id, status: "READY", defaultDatasetId: `ds-${id}` } }, 201);
      }
      if ((m = u.pathname.match(/^\/v2\/actor-runs\/([^/]+)$/))) {
        const id = m[1];
        const known = runs.get(id) ?? (state.datasets[`ds-${id}`] ? { actor: "pg", ds: "" } : undefined);
        if (!known) return json({ error: { message: "not found" } }, 404);
        return json({ data: { id, status: state.failed.has(id) ? "FAILED" : state.status, defaultDatasetId: `ds-${id}`, chargedEventCounts: { "apify-actor-start": 1 }, stats: { runTimeSecs: 30 } } });
      }
      if (init?.method === "POST" && u.pathname === "/v2/key-value-stores") return json({ data: { id: "kv1", name: u.searchParams.get("name") } }, 201);
      if ((m = u.pathname.match(/^\/v2\/key-value-stores\/kv1\/records\/(.+)$/))) {
        if (init?.method === "PUT") {
          state.records[m[1]] = JSON.parse(String(init.body));
          return new Response(null, { status: 201 });
        }
        return m[1] in state.records ? json(state.records[m[1]]) : json({ error: { message: "no record" } }, 404);
      }
      if ((m = u.pathname.match(/^\/v2\/key-value-stores\/([^/]+~[^/]+)\/records\/(.+)$/))) {
        const key = `${decodeURIComponent(m[1])}/${m[2]}`;
        return key in state.records ? json(state.records[key]) : json({ error: { message: "no record" } }, 404);
      }
      if (init?.method === "POST" && u.pathname === "/v2/datasets") {
        const id = `stored${Object.keys(state.datasets).length + 1}`;
        state.datasets[id] = [];
        return json({ data: { id } }, 201);
      }
      if ((m = u.pathname.match(/^\/v2\/datasets\/([^/]+)\/items$/))) {
        const ds = m[1];
        if (init?.method === "POST") {
          state.datasets[ds].push(...JSON.parse(String(init.body)));
          return json({}, 201);
        }
        const run = runs.get(ds.replace(/^ds-/, ""));
        const rows = state.datasets[ds] ?? (run ? run.ds ? fixture(run.ds) : [] : []);
        const offset = Number(u.searchParams.get("offset") ?? 0);
        const limit = Number(u.searchParams.get("limit") ?? 1000);
        return json(rows.slice(offset, offset + limit));
      }
      if (u.pathname === "/v2/users/me") return json({ data: { username: state.me } });
      if ((m = u.pathname.match(/^\/v2\/acts\/([^/]+)$/))) {
        return json({ data: { username: "nextgensda", pricingInfos: [] } });
      }
      return json({ error: { message: `unhandled ${u.pathname}` } }, 404);
    },
  };
  return state;
}

export async function connect(opts: { limits?: Limits } = {}) {
  const apify = fakeApify();
  const server = createServer({ token: () => "test-token", fetch: apify.fetch, defaultWaitSecs: 0, limits: opts.limits });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  async function call(name: string, args: Record<string, unknown>) {
    const res: any = await client.callTool({ name, arguments: args });
    const raw = res.content[0].text as string;
    let body: any;
    try {
      body = JSON.parse(raw);
    } catch {
      body = raw;
    }
    return { error: !!res.isError, body, raw };
  }
  return { apify, client, call };
}
