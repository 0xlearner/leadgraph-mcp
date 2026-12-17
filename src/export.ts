/** Exports of a lead sheet: CSV (CRM import), JSON, Cypher (Neo4j). */

import type { SheetRow } from "./score.js";

export type ExportFormat = "csv" | "json" | "cypher";

const PLATFORM_COLS = ["instagram", "facebook", "tiktok", "youtube"];

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

const AI_COLS = [
  "ai_status", "ai_named_in", "ai_answers", "ai_named_rate", "ai_named_low", "ai_named_high", "ai_engines", "ai_cited_in",
  "ai_top_competitor", "ai_top_competitor_named_in", "ai_sites_to_be_on", "ai_evidence_url", "ai_asked_at", "ai_pitch_line",
];

function aiCells(r: SheetRow): unknown[] {
  const a = r.ai;
  if (!a) return AI_COLS.map(() => null);
  return [
    a.status, a.named_in, a.answers, a.answers ? Math.round((1000 * a.named_in) / a.answers) / 1000 : null, a.ci95[0], a.ci95[1], a.engines.join(" "), a.cited_in,
    a.top_competitor?.name, a.top_competitor?.named_in, a.sites_to_be_on.join(" "), a.evidence, a.asked_at, a.pitch_line,
  ];
}

export function toCsv(rows: SheetRow[]): string {
  const ai = rows.some((r) => r.ai); // the columns come only after check_ai_visibility
  const header = [
    "business_id", "name", "category", "address", "city", "phone", "website", "website_status",
    "email", "other_emails", "decision_maker", "decision_maker_role", "decision_maker_tier",
    "decision_maker_linkedin", "rating", "review_count",
    ...PLATFORM_COLS.flatMap((p) => [p, `${p}_followers`, `${p}_days_since_last_post`]),
    "presence_score", "contactability", "lead_score", "flags",
    ...(ai ? AI_COLS : []),
  ];
  const lines = [header.join(",")];
  for (const r of rows) {
    const dm = r.decision_maker;
    const cells = [
      r.id, r.name, r.category, r.address, r.city, r.phone, r.website, r.website_status,
      r.emails[0]?.address, r.emails.slice(1).map((e) => e.address).join(" "),
      dm?.name, dm?.role, dm?.tier, dm?.url, r.rating, r.review_count,
      ...PLATFORM_COLS.flatMap((p) => {
        const a = r.accounts[p];
        return [a?.url, a?.followers, a?.days_since_last_post];
      }),
      r.presence_score, r.contactability, r.lead_score, r.flags.join(" "),
      ...(ai ? aiCells(r) : []),
    ];
    lines.push(cells.map(csvCell).join(","));
  }
  return lines.join("\n") + "\n";
}

function cy(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return `'${String(v).replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/**
 * (:Business)-[:HAS_ACCOUNT]->(:Account), (:Person)-[:WORKS_AT {tier}]->(:Business).
 * MERGE on ids/URLs, so re-running an export updates the graph.
 */
export function toCypher(rows: SheetRow[]): string {
  const out: string[] = [];
  for (const r of rows) {
    out.push(
      `MERGE (b:Business {id: ${cy(r.id)}}) SET b.name = ${cy(r.name)}, b.category = ${cy(r.category)}, b.city = ${cy(r.city)}, ` +
        `b.website = ${cy(r.website)}, b.website_status = ${cy(r.website_status)}, b.rating = ${cy(r.rating)}, ` +
        `b.presence_score = ${cy(r.presence_score)}, b.lead_score = ${cy(r.lead_score)}${r.ai ? `, b.ai_status = ${cy(r.ai.status)}, b.ai_named_in = ${cy(r.ai.named_in)}, b.ai_answers = ${cy(r.ai.answers)}` : ""};`,
    );
    for (const [platform, a] of Object.entries(r.accounts)) {
      out.push(
        `MERGE (a:Account {url: ${cy(a.url)}}) SET a.platform = ${cy(platform)}, a.followers = ${cy(a.followers)}, ` +
          `a.days_since_last_post = ${cy(a.days_since_last_post)} WITH a MATCH (b:Business {id: ${cy(r.id)}}) ` +
          `MERGE (b)-[:HAS_ACCOUNT {tier: ${cy(a.tier)}}]->(a);`,
      );
    }
    for (const p of r.people) {
      out.push(
        `MERGE (p:Person {url: ${cy(p.url)}}) SET p.name = ${cy(p.name)}, p.location = ${cy(p.location)} WITH p ` +
          `MATCH (b:Business {id: ${cy(r.id)}}) MERGE (p)-[w:WORKS_AT]->(b) SET w.tier = ${cy(p.tier)}, w.role = ${cy(p.role)};`,
      );
    }
  }
  return out.join("\n") + "\n";
}

export function exportSheet(rows: SheetRow[], format: ExportFormat): string {
  if (format === "csv") return toCsv(rows);
  if (format === "cypher") return toCypher(rows);
  return JSON.stringify(rows, null, 1);
}
