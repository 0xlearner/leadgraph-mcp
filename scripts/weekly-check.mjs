#!/usr/bin/env node
/**
 * Weekly live check: five known businesses through all three steps, from the
 * built stdio server (catches actor input drift, website/social layout changes
 * and LinkedIn changes). About $0.10-0.15 a run on the caller's Apify account.
 * usage: APIFY_TOKEN=... node scripts/weekly-check.mjs
 * Writes a markdown summary to $GITHUB_STEP_SUMMARY when set; exits 1 on a failed step.
 * An empty LinkedIn result is a warning, not a failure: Google limits those
 * searches now and then.
 */
import { appendFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const BUSINESSES = [
  { id: "w1", name: "Mozart's Coffee Roasters", website: "https://mozartscoffee.com/", city: "Austin", category: "Coffee shop" },
  { id: "w2", name: "Forest Family Dentistry", website: "https://www.forestfamily.com/", city: "Austin", category: "Dentist" },
  { id: "w3", name: "Enamel Dentistry", website: "https://www.enameldentistry.com/", city: "Austin", category: "Dentist" },
  { id: "w4", name: "Saper Law Offices", website: "https://www.saperlaw.com/", city: "Chicago", category: "Law firm" },
  { id: "w5", name: "Priority Roofing", website: "https://priorityroofs.com/location/dallas/", city: "Dallas", category: "Roofing contractor" },
];

const client = new Client({ name: "weekly-check", version: "0" });
await client.connect(new StdioClientTransport({ command: "node", args: ["dist/stdio.js"], env: { ...process.env } }));
async function call(name, args) {
  const res = await client.callTool({ name, arguments: args }, undefined, { timeout: 900_000 });
  const body = JSON.parse(res.content[0].text);
  if (res.isError) throw new Error(`${name}: ${JSON.stringify(body).slice(0, 400)}`);
  return body;
}
async function until(jobId) {
  for (let i = 0; i < 30; i++) {
    const s = await call("job_status", { job_id: jobId, wait_s: 60 });
    if (s.status !== "RUNNING") return s;
  }
  throw new Error("timed out after 30 polls");
}

const checks = [];
const check = (name, ok, detail, warn = false) => checks.push({ name, ok, detail, warn });
let failed = false;
try {
  const imp = await call("import_businesses", { rows: BUSINESSES });
  check("import", imp.result.businesses === 5, `${imp.result.businesses} businesses`);
  const pres = await until((await call("check_presence", { job_id: imp.job_id, n: 5, max_cost_usd: 0.2, wait_s: 60 })).job_id);
  const r = pres.result;
  check("websites", (r.websites.ok ?? 0) >= 4, JSON.stringify(r.websites));
  check("business emails", r.with_business_email >= 3, `${r.with_business_email} of 5`);
  check("social accounts", r.social.accounts_read >= 6, `${r.social.accounts_read} read, ${r.social.active_last_30_days} active in 30 days`);
  const people = await until((await call("find_decision_makers", { job_id: pres.job_id, results_per_search: 2, max_cost_usd: 0.4, wait_s: 60 })).job_id);
  const tiers = people.result.decision_makers;
  const found = (tiers.verified ?? 0) + (tiers.probable ?? 0);
  check("decision-makers", found >= 1, JSON.stringify(tiers), found < 1);
  const sheet = await call("lead_sheet", { job_id: people.job_id, limit: 5 });
  check("lead sheet", sheet.total === 5 && sheet.rows.every((x) => typeof x.lead_score === "number"), `${sheet.total} rows`);
  const csv = await client.callTool({ name: "export_leads", arguments: { job_id: people.job_id, format: "csv" } });
  check("csv export", csv.content[0].text.trim().split("\n").length === 6, "header + 5 rows");
} catch (err) {
  check("pipeline", false, err.message);
}
await client.close();

const lines = ["| Check | Result | Detail |", "|---|---|---|"];
for (const c of checks) {
  if (!c.ok && !c.warn) failed = true;
  lines.push(`| ${c.name} | ${c.ok ? "ok" : c.warn ? "warning" : "FAILED"} | ${c.detail} |`);
}
console.log(lines.join("\n"));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## leadgraph weekly check\n\n${lines.join("\n")}\n`);
process.exit(failed ? 1 : 0);
