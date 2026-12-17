/** To and from CiteScope: answers it already paid for, and the audit it can run for one business. */

import { coreName, type Lead } from "../leads.js";
import type { AnswerRow } from "./answers.js";
import { matcher, mentionedIn, normName } from "./match.js";
import { AI_ENGINES, countryOf } from "./prompts.js";
import type { Report } from "./visibility.js";

export interface StoredRow extends AnswerRow {
  country?: string | null;
}

/** "job-<id>" in the caller's store, or the id of the worker run itself. */
export const CITESCOPE_STORE = "citescope-jobs";
export const isCitescopeJob = (id: string) => /^[0-9a-f]{12}$/.test(id);

const SAME: Record<string, string> = { attorney: "lawyer", attorneys: "lawyer", physician: "doctor", physicians: "doctor" };
const stems = (s: string) => normName(s).split(" ").filter((w) => w.length >= 3).map((w) => (SAME[w] ?? w).slice(0, 4));

/**
 * Is this a customer's question about this trade in this place? One about
 * something else ("is Acme legit?", another trade or city) would make every
 * business on the list look left out.
 */
export function asksFor(prompt: string, niche: string, place: string, leads: Lead[]): boolean {
  const said = new Set(stems(prompt));
  const city = normName(place.split(",")[0]);
  if (!city || !` ${normName(prompt)} `.includes(` ${city} `) || !stems(niche).every((s) => said.has(s))) return false;
  return !mentionedIn(matcher(leads, niche, place), prompt, new Set()).some((m) => m.known.own.size > 0);
}

export interface Reused {
  prompts: string[];
  engines: string[];
  country: string;
  /** times each question was asked, when it's the same for all */
  runs: number | null;
  ignored: string[]; // questions of the job that weren't used
  answers: number;
}

/** What of a finished run's answers can be used; `only`: exactly these questions. */
export function reusable(rows: StoredRow[], leads: Lead[], niche: string, place: string, only?: string[], country?: string): Reused {
  const readable = rows.filter((r) => r.prompt && (AI_ENGINES as readonly string[]).includes(r.engine));
  const asked = [...new Set(readable.map((r) => r.prompt))];
  const prompts = asked.filter((p) => (only ? only.includes(p.trim()) : asksFor(p, niche, place, leads)));
  const market = (country ?? countryOf(leads)).toUpperCase();
  const used = readable.filter((r) => prompts.includes(r.prompt) && (r.country ?? market).toUpperCase() === market);
  const times = new Map<string, Set<number>>();
  for (const r of used) times.set(`${r.engine}|${r.prompt}`, (times.get(`${r.engine}|${r.prompt}`) ?? new Set()).add(r.run ?? 1));
  const engines = [...new Set(used.map((r) => r.engine))];
  const counts = new Set([...times.values()].map((s) => s.size));
  const stillUsed = prompts.filter((p) => used.some((r) => r.prompt === p));
  const even = counts.size === 1 && times.size === engines.length * stillUsed.length;
  return { prompts: stillUsed, engines, country: market, runs: even ? [...counts][0] : null, ignored: asked.filter((p) => !stillUsed.includes(p)), answers: used.filter((r) => r.ok).length };
}

/** The rows a reused job stands for. */
export function onlyUsed(rows: StoredRow[], params: Record<string, unknown>): StoredRow[] {
  const prompts = new Set(params.prompts as string[]);
  const engines = new Set(params.engines as string[]);
  return rows.filter((r) => prompts.has(r.prompt) && engines.has(r.engine) && (r.country ?? params.country) === params.country);
}

const AUDIT_ENGINES = ["chatgpt", "google-ai-mode", "google-ai-overview", "perplexity"];
const USD_PER_QUESTION = 0.055; // one answer from each of the four
const USD_REPORT = 0.05;

/**
 * The CiteScope call that says what this business would have to publish, or be
 * named on, to appear in these answers. Null without a website: the audit
 * compares the cited pages with its own.
 */
export function auditCall(lead: Lead, leads: Lead[], report: Report, params: Record<string, unknown>): Record<string, unknown> | null {
  if (!lead.domain) return null;
  const plain = (s: string) => coreName(s).replace(/[()|]/g, " ").replace(/\s+/g, " ").trim(); // CiteScope reads "Name | alias (site)"
  const own = plain(lead.name);
  const site = (id: string | null) => leads.find((l) => l.id === id && l.domain !== lead.domain)?.domain;
  const rivals = report.winners
    .filter((w) => w.id !== lead.id && w.named_in >= 2 && (w.id === null || w.tier === "certain") && normName(plain(w.name)) !== normName(own))
    .slice(0, 5)
    .map((w) => (site(w.id) ? `${plain(w.name)} (${site(w.id)})` : plain(w.name)));
  const prompts = params.prompts as string[];
  // on Apify CiteScope can read its own jobs, not runs leadgraph started
  const job = params.citescope_job as string | undefined;
  const about = { prompts, brand_name: own, brand_domains: [lead.domain], competitors: rivals, country: params.country ?? "US" };
  return {
    call: "content_gaps",
    server: "CiteScope (https://apify.com/nextgensda/citescope), a separate MCP server",
    why: "which kinds of pages the engines cite for these questions, and where this business's own pages are missing: what to fix, for the pitch",
    arguments: job ? { ...about, reuse: job } : { ...about, engines: AUDIT_ENGINES },
    estimate_usd_about: job ? USD_REPORT : Math.round((prompts.length * USD_PER_QUESTION + USD_REPORT) * 100) / 100,
  };
}
