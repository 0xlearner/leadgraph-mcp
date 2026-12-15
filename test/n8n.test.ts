import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { connect } from "./helpers.js";

const dir = new URL("../examples/n8n/", import.meta.url);
const files = readdirSync(dir).filter((f) => f.endsWith(".json"));

// the workflows call the tools by name: a renamed tool or argument must not break them unnoticed
describe.each(files)("n8n workflow %s", (file) => {
  const raw = readFileSync(new URL(file, dir), "utf8");
  const w = JSON.parse(raw) as { nodes: { name: string; type: string; parameters: Record<string, any>; credentials?: unknown; retryOnFail?: boolean }[]; connections: Record<string, { main: { node: string }[][] }> };
  const names = new Set(w.nodes.map((n) => n.name));

  it("is connected, and carries no credentials", () => {
    expect(names.size).toBe(w.nodes.length);
    for (const [from, c] of Object.entries(w.connections)) for (const to of c.main.flat()) expect([from, to.node].every((n) => names.has(n))).toBe(true);
    for (const m of raw.matchAll(/\$\('([^']+)'\)/g)) expect(names).toContain(m[1]);
    expect(w.nodes.some((n) => n.credentials)).toBe(false);
    expect(raw).not.toMatch(/apify_api_\w|hooks\.slack\.com\/services\/T/);
    for (const n of w.nodes.filter((x) => x.type.endsWith(".code"))) expect(() => new Function("$input", "$runIndex", n.parameters.jsCode)).not.toThrow();
  });

  it("calls tools that exist, with arguments they take, and never repeats a paid one", async () => {
    const { client } = await connect();
    const tools = new Map((await client.listTools()).tools.map((t) => [t.name, t]));
    const calls = w.nodes.filter((n) => n.name.startsWith("leadgraph:"));
    expect(calls.length).toBeGreaterThan(2);
    for (const n of calls) {
      const m = /name: "(\w+)", arguments: \{(.*)\} \} \}\) \}\}$/.exec(n.parameters.jsonBody)!;
      const tool = tools.get(m[1]);
      expect(tool, m[1]).toBeDefined();
      for (const [, arg] of m[2].matchAll(/(?:^|, | )(\w+): /g)) expect(Object.keys(tool!.inputSchema.properties!), `${m[1]}.${arg}`).toContain(arg);
      if (["watch_accounts", "check_freshness", "find_replacements"].includes(m[1])) expect(n.retryOnFail).toBeUndefined();
    }
  });
});
