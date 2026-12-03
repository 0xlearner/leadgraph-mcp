#!/usr/bin/env node
/**
 * Live: the whole pipeline through the stdio server, on the caller's Apify
 * account. APIFY_TOKEN=... node scripts/live-smoke.mjs [query] [location] [n]
 * Prints each step's result; saves the job ids to /tmp/leadgraph-smoke.json.
 * About $0.30-0.60 at n=15 (most of it LinkedIn).
 */
import { writeFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [query = "dentist", location = "Austin, TX", n = "15"] = process.argv.slice(2);
const client = new Client({ name: "smoke", version: "0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["dist/stdio.js"], env: { ...process.env } }));

async function call(name, args) {
  const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 600_000 });
  const body = JSON.parse(res.content[0].text);
  if (res.isError) throw new Error(`${name}: ${JSON.stringify(body)}`);
  return body;
}

async function until(jobId) {
  console.error(`  job ${jobId.slice(0, 40)}... (full id in /tmp/leadgraph-smoke.json)`);
  writeFileSync("/tmp/leadgraph-smoke.json", JSON.stringify({ ...ids, last: jobId }, null, 1));
  for (;;) {
    const s = await call("job_status", { job_id: jobId, wait_s: 60 });
    if (s.status !== "RUNNING") return s;
    console.error(`  ${s.step}: running (${s.runs.map((r) => r.message ?? r.status).join("; ")})`);
  }
}

const ids = {};
const log = (label, x) => console.log(`\n=== ${label}\n${JSON.stringify(x, null, 1).slice(0, 4000)}`);
if (process.env.RESUME_JOB) {
  const s = await until(process.env.RESUME_JOB);
  log(`resumed ${s.step}`, s.result);
  log("lead_sheet b2b_sales", await call("lead_sheet", { job_id: s.job_id, limit: 5 }));
  log("lead_sheet social_agency", await call("lead_sheet", { job_id: s.job_id, focus: "social_agency", limit: 5 }));
  await client.close();
  process.exit(0);
}
log("estimate", await call("estimate_pipeline", { businesses: Number(n) }));
let s = await until((await call("find_businesses", { query, location, max_places: Number(n) + 5, wait_s: 60 })).job_id);
ids.businesses = s.job_id;
log("businesses", s.result);
s = await until((await call("check_presence", { job_id: s.job_id, n: Number(n), wait_s: 60 })).job_id);
ids.presence = s.job_id;
log("presence", s.result);
s = await until((await call("find_decision_makers", { job_id: s.job_id, wait_s: 60 })).job_id);
ids.people = s.job_id;
log("people", s.result);
log("lead_sheet b2b_sales", await call("lead_sheet", { job_id: s.job_id, limit: 5 }));
log("lead_sheet social_agency", await call("lead_sheet", { job_id: s.job_id, focus: "social_agency", limit: 5 }));
writeFileSync("/tmp/leadgraph-smoke.json", JSON.stringify(ids, null, 1));
await client.close();
