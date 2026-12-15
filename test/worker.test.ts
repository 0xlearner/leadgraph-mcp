/** The Worker's HTTP surface: Streamable HTTP (stateless, JSON), bearer pass-through, CORS. */
import { describe, expect, it } from "vitest";

import { bearer, handle } from "../src/worker.js";
import { fakeApify } from "./helpers.js";

const ORIGIN = "https://leadgraph.example.workers.dev";

function rpc(body: unknown, token?: string) {
  return new Request(`${ORIGIN}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
}

const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "t", version: "0" } } };

describe("worker", () => {
  it("initializes and lists tools without a session", async () => {
    const r1 = await handle(rpc(init));
    expect(r1.status).toBe(200);
    expect(r1.headers.get("access-control-allow-origin")).toBe("*");
    expect((await r1.json()).result.serverInfo.name).toBe("leadgraph-mcp");
    const r2 = await handle(rpc({ jsonrpc: "2.0", id: 2, method: "tools/list" }));
    expect((await r2.json()).result.tools.length).toBe(17);
  });

  it("runs a tool with the caller's own token", async () => {
    const apify = fakeApify();
    const call = { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "find_businesses", arguments: { query: "dentist", location: "Austin, TX", wait_s: 0 } } };
    const ok = await (await handle(rpc(call, "test-token"), {}, apify.fetch)).json();
    expect(ok.result.isError).toBeFalsy();
    expect(JSON.parse(ok.result.content[0].text).job_id).toMatch(/^lg2_/);
    // another caller's token reaches Apify as theirs (the fake API refuses it)
    const other = await (await handle(rpc(call, "someone-else"), {}, apify.fetch)).json();
    expect(other.result.isError).toBe(true);
    expect(apify.started.length).toBe(1);
  });

  it("reads only a well-formed bearer header", () => {
    const req = (v: string) => new Request(ORIGIN, { headers: { authorization: v } });
    expect(bearer(req("Bearer apify_api_x"))).toBe("apify_api_x");
    expect(bearer(req("bearer apify_api_x "))).toBe("apify_api_x");
    expect(bearer(req("Basic abc"))).toBeUndefined();
  });

  it("answers preflight, info, health and unknown paths", async () => {
    expect((await handle(new Request(`${ORIGIN}/mcp`, { method: "OPTIONS" }))).status).toBe(204);
    expect(await (await handle(new Request(`${ORIGIN}/`))).text()).toContain(`${ORIGIN}/mcp`);
    expect(await (await handle(new Request(`${ORIGIN}/health`))).text()).toBe("ok");
    expect((await handle(new Request(`${ORIGIN}/nope`))).status).toBe(404);
    expect((await handle(new Request(`${ORIGIN}/mcp`, { method: "GET" }))).status).toBe(405);
  });
});
