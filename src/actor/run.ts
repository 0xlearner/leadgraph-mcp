/**
 * The Store actor "Local AI Visibility Leads": one form, four steps.
 * It drives leadgraph's own tools in this process, so the matching, scoring and
 * wording are the server's. Every step is a separate actor run on the user's
 * account; its job id is saved as soon as it starts, so a run that Apify moves
 * to another machine picks up where it was instead of paying twice.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { answersEvents, cost, mapsEvents, prices } from "../actors.js";
import { hostOf } from "../aeo/answers.js";
import { AI_ENGINES, DEFAULT_ENGINES, type AiEngine } from "../aeo/prompts.js";
import type { FetchLike } from "../placegraph/apify.js";
import type { SheetRow } from "../score.js";
import { createServer } from "../server.js";
import { renderReport } from "./report.js";

/** What the run needs from Apify (main.ts), or from a test. */
export interface Platform {
  token: string;
  fetch?: FetchLike;
  get(key: string): Promise<unknown>;
  set(key: string, value: unknown, contentType?: string): Promise<void>;
  push(rows: Record<string, unknown>[]): Promise<void>;
  status(message: string): Promise<void>;
  /** Charges one event if the actor has a price for it. */
  charge(event: string): Promise<void>;
  /** When Apify stops this run (ms since 1970). */
  deadline?: number;
  /** Seconds per status check (tests: 0). */
  pollSecs?: number;
}

export class InputError extends Error {}

export interface Config {
  niche: string;
  location: string;
  maxBusinesses: number;
  maxContacts: number;
  decisionMakers: boolean;
  includeGroups: boolean;
  engines: AiEngine[];
  runs: number;
  questions: string[];
  country?: string;
  maxCostUsd: number;
}

/** The weakest case still worth a contact lookup: rated about as well as the named ones, with a sixth of their reviews. Best cases go first. */
export const WORTH = 0.15;
const WRAP_UP_MS = 120_000;

function int(v: unknown, name: string, dflt: number, min: number, max: number): number {
  if (v === undefined || v === null || v === "") return dflt;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new InputError(`${name} must be a whole number from ${min} to ${max}.`);
  return n;
}

function words(v: unknown, name: string, what: string, max: number): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (s.length < 2 || s.length > max) throw new InputError(`${name}: give ${what} (2 to ${max} characters).`);
  return s;
}

export function parseInput(raw: unknown): Config {
  const i = (raw ?? {}) as Record<string, unknown>;
  const engines = Array.isArray(i.engines) && i.engines.length ? [...new Set(i.engines as string[])] : DEFAULT_ENGINES;
  const odd = engines.filter((e) => !(AI_ENGINES as readonly string[]).includes(e));
  if (odd.length) throw new InputError(`Unknown engine: ${odd.join(", ")}. Use ${AI_ENGINES.join(", ")}.`);
  const questions = Array.isArray(i.questions) ? [...new Set(i.questions.map((q) => String(q).trim()).filter(Boolean))] : [];
  if (questions.length > 10 || questions.some((q) => q.length < 5 || q.length > 300)) throw new InputError("questions: at most 10, each 5 to 300 characters.");
  const country = typeof i.country === "string" && i.country.trim() ? i.country.trim().toUpperCase() : undefined;
  if (country && !/^[A-Z]{2}$/.test(country)) throw new InputError("country: a two-letter code such as US or GB.");
  const maxCostUsd = i.maxCostUsd === undefined || i.maxCostUsd === null ? 2 : Number(i.maxCostUsd);
  if (!(maxCostUsd > 0 && maxCostUsd <= 100)) throw new InputError("maxCostUsd must be above 0 and at most 100.");
  return {
    niche: words(i.niche, "niche", "the trade as customers say it, e.g. roofer", 60),
    location: words(i.location, "location", "the place, e.g. Dallas, TX", 80),
    maxBusinesses: int(i.maxBusinesses, "maxBusinesses", 50, 10, 300),
    maxContacts: int(i.maxContacts, "maxContacts", 10, 0, 100),
    decisionMakers: i.decisionMakers !== false,
    includeGroups: i.includeGroups === true,
    engines: engines as AiEngine[],
    runs: int(i.runsPerQuestion, "runsPerQuestion", 2, 1, 5),
    questions,
    country,
    maxCostUsd,
  };
}

type StepName = "businesses" | "ai" | "presence" | "people";
interface State {
  jobs: Partial<Record<StepName, string>>;
  pushed?: boolean;
  charged?: boolean;
}

export interface Outcome {
  config: Config;
  ai: any; // check_ai_visibility's result
  rows: SheetRow[]; // every business, the ones to pitch first
  leads: SheetRow[]; // the ones worth pitching
  spent: Record<string, number>;
  notes: string[];
}

const worth = (r: SheetRow) => r.ai?.status === "left_out" && r.ai.opportunity >= WORTH && r.rating !== null;

/** The ones worth pitching, one row per company: two offices share a phone or a website. Keeps the first. Branches of a larger group only if asked: nobody there decides. */
export function toPitch(rows: SheetRow[], groups = false): SheetRow[] {
  const seen = new Set<string>();
  return rows.filter((r) => worth(r) && (groups || !r.flags.includes("ai_group_location"))).filter((r) => {
    const keys = [r.phone?.replace(/\D/g, "").slice(-9), hostOf(r.website ?? "")].filter((k): k is string => !!k);
    if (keys.some((k) => seen.has(k))) return false;
    for (const k of keys) seen.add(k);
    return true;
  });
}

export function flat(r: SheetRow, rank: number, pitch: boolean): Record<string, unknown> {
  const dm = r.decision_maker;
  const a = r.ai;
  return {
    rank,
    worthPitching: pitch,
    name: r.name,
    aiStatus: a?.status ?? "unknown",
    namedIn: a?.named_in ?? null,
    answers: a?.answers ?? null,
    pitchLine: a?.pitch_line ?? null,
    score: r.lead_score,
    email: r.emails[0]?.address ?? null,
    phone: r.phone,
    website: r.website,
    decisionMaker: dm?.name ?? null,
    decisionMakerRole: dm?.role ?? null,
    decisionMakerConfidence: dm?.tier ?? null,
    decisionMakerLinkedin: dm?.url ?? null,
    rating: r.rating,
    reviews: r.review_count,
    category: r.category,
    address: r.address,
    city: r.city,
    topCompetitor: a?.top_competitor?.name ?? null,
    topCompetitorNamedIn: a?.top_competitor?.named_in ?? null,
    evidenceUrl: a?.evidence ?? null,
    askedAt: a?.asked_at ?? null,
    contactsChecked: r.checked.presence,
    socialAccounts: Object.fromEntries(Object.entries(r.accounts).map(([p, x]) => [p, x.url])),
    flags: r.flags,
    businessId: r.id,
  };
}

export async function run(p: Platform): Promise<Outcome> {
  const config = parseInput(await p.get("INPUT"));
  const state: State = ((await p.get("STATE")) as State | null) ?? { jobs: {} };
  const spent: Record<string, number> = {};
  const notes: string[] = [];
  const total = () => Object.values(spent).reduce((a, b) => a + b, 0);

  const server = createServer({ token: () => p.token, fetch: p.fetch, defaultWaitSecs: 0 });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "local-ai-visibility-leads", version: "1" });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown>): Promise<{ error: boolean; body: any }> => {
    const res: any = await client.callTool({ name, arguments: args }, undefined, { timeout: 600_000 });
    const raw = res.content[0].text as string;
    try {
      return { error: !!res.isError, body: JSON.parse(raw) };
    } catch {
      return { error: !!res.isError, body: res.isError ? { error: raw } : raw };
    }
  };

  /** Starts a step (or finds the one already started) and waits for it. */
  async function step(name: StepName, tool: string, args: Record<string, unknown>, message: string): Promise<{ job: string; result: any }> {
    await p.status(message);
    if (!state.jobs[name]) {
      const left = Math.round((config.maxCostUsd - total()) * 10_000) / 10_000;
      if (left <= 0) throw new Error("the maximum cost is used up");
      const r = await call(tool, { ...args, max_cost_usd: left, wait_s: 0 });
      if (!r.body.job_id) throw new Error(r.body.estimate_usd ? `this step could cost up to $${r.body.estimate_usd.toFixed(2)}, and $${left.toFixed(2)} of the maximum cost is left` : r.body.error);
      state.jobs[name] = r.body.job_id;
      await p.set("STATE", state);
    }
    const job = state.jobs[name]!;
    let misses = 0;
    for (;;) {
      const r = await call("job_status", { job_id: job, wait_s: p.pollSecs ?? 50 });
      if (r.body.charged_usd !== undefined) spent[name] = r.body.charged_usd;
      if (!r.error && r.body.status === "SUCCEEDED") return { job, result: r.body.result };
      if (r.error) {
        // a run that ended badly, or Apify's API not answering for a moment
        if (r.body.runs || ++misses >= 5) throw new Error([r.body.error, r.body.runs?.[0]?.message].filter(Boolean).join(" "));
        await new Promise((s) => setTimeout(s, (p.pollSecs ?? 10) * 1000));
        continue;
      }
      misses = 0;
      spent[name] = r.body.charged_so_far_usd ?? 0;
      if (p.deadline && Date.now() > p.deadline - WRAP_UP_MS) throw new Error("this run's time limit was close. Resurrect the run to go on where it stopped, without paying again");
    }
  }

  const sheet = async (job: string): Promise<SheetRow[]> => {
    const r = await call("export_leads", { job_id: job, format: "json", focus: "aeo_agency" });
    if (r.error) throw new Error(r.body.error);
    return r.body;
  };

  // refuse before anything is spent, not halfway
  if (!state.jobs.businesses) {
    const maps = cost(mapsEvents({ query: "", location: "", maxPlaces: config.maxBusinesses, requireWebsite: true }, 512), await prices(p.token, "maps", p.fetch));
    const ask = cost(answersEvents({ engines: config.engines, runs: config.runs, prompts: config.questions.length || 5 }), await prices(p.token, "answers", p.fetch));
    if (maps + ask > config.maxCostUsd) {
      throw new InputError(`Finding ${config.maxBusinesses} businesses and asking the AI engines can cost up to $${(maps + ask).toFixed(2)}, above your maximum of $${config.maxCostUsd.toFixed(2)}. Nothing was started. Raise maxCostUsd, or lower maxBusinesses or runsPerQuestion.`);
    }
  }

  const found = await step("businesses", "find_businesses", { query: config.niche, location: config.location, max_places: config.maxBusinesses, require_website: true }, `Finding ${config.niche} businesses in ${config.location} on Google Maps`);
  if (!found.result.businesses) throw new InputError(`Google Maps returned no businesses for "${config.niche}" in ${config.location}. Check the spelling, or try a larger place.`);

  const asked = await step(
    "ai",
    "check_ai_visibility",
    { job_id: found.job, engines: config.engines, runs: config.runs, ...(config.questions.length && { prompts: config.questions }), ...(config.country && { country: config.country }) },
    `${found.result.businesses} businesses found. Asking the AI engines (this is the slow part, often 5 to 20 minutes)`,
  );
  const all = await sheet(asked.job);
  const enough = asked.result.left_out !== null;
  if (!enough) notes.push(`Only ${asked.result.answers_that_name_businesses} answers named any business: too few to call anyone left out. Try more runs per question, or a trade and place people search for.`);

  // contacts only for the ones worth pitching
  let checked: SheetRow[] = [];
  const comparable = enough && !!asked.result.typical_named_business; // else nobody can be called as good as the named ones
  const cases = (comparable ? toPitch(all, config.includeGroups) : []).filter((r) => r.website); // best first: the sheet is sorted by score
  const picked = cases.slice(0, config.maxContacts).map((r) => r.id);
  if (enough && !cases.length) {
    notes.push(
      asked.result.typical_named_business
        ? "No independent business was both left out and rated about as well as the ones the answers name, so no contacts were looked up."
        : "The answers name fewer than 3 of these businesses, too few to compare the others with, so no contacts were looked up. Compare more businesses, or ask about a larger place.",
    );
  }
  if (picked.length) {
    try {
      const presence = await step("presence", "check_presence", { job_id: asked.job, business_ids: picked }, `Reading the websites of ${picked.length} business${picked.length > 1 ? "es" : ""} AI leaves out`);
      checked = await sheet(presence.job);
      if (config.decisionMakers) {
        const people = await step("people", "find_decision_makers", { job_id: presence.job }, "Looking for who runs them");
        checked = await sheet(people.job);
      }
    } catch (err) {
      notes.push(`${checked.length ? "Decision-makers are" : "Contacts are"} missing: ${(err as Error).message.replace(/\.$/, "")}.`);
    }
  }

  // Apify books a run's last charges a little after it ends: read them again
  await new Promise((s) => setTimeout(s, (p.pollSecs ?? 15) * 1000));
  await Promise.all(
    Object.entries(state.jobs).map(async ([name, job]) => {
      const usd = (await call("job_status", { job_id: job, wait_s: 0 })).body.charged_usd;
      if (usd !== undefined) spent[name] = usd;
    }),
  );

  const byId = new Map(checked.map((r) => [r.id, r]));
  const merged = all.map((r) => byId.get(r.id) ?? r).sort((x, y) => Number(y.checked.presence) - Number(x.checked.presence) || y.lead_score - x.lead_score);
  const leads = comparable ? toPitch(merged, config.includeGroups) : [];
  const pitch = new Set(leads.map((r) => r.id));
  const rows = merged.sort((x, y) => Number(pitch.has(y.id)) - Number(pitch.has(x.id)) || Number(y.checked.presence) - Number(x.checked.presence) || y.lead_score - x.lead_score || (y.ai?.named_in ?? 0) - (x.ai?.named_in ?? 0));
  const out: Outcome = { config, ai: asked.result, rows, leads, spent, notes };

  await p.set("REPORT.html", renderReport(out), "text/html; charset=utf-8");
  await p.set("OUTPUT", {
    niche: config.niche,
    location: config.location,
    businesses: rows.length,
    named: out.ai.named,
    unclear: out.ai.unclear,
    leftOut: out.ai.left_out,
    worthPitching: out.leads.length,
    asked: out.ai.asked,
    mostNamed: out.ai.most_named,
    sitesTheEnginesRead: out.ai.sites_the_engines_read,
    costUsd: { ...spent, total: Math.round(total() * 10_000) / 10_000 },
    notes,
    leadgraphJobId: state.jobs.people ?? state.jobs.presence ?? state.jobs.ai, // goes on in the leadgraph MCP server
  });
  if (!state.pushed) {
    await p.push(rows.map((r, i) => flat(r, i + 1, pitch.has(r.id))));
    state.pushed = true;
    await p.set("STATE", state);
  }
  if (enough && !state.charged) {
    await p.charge("lead-report");
    state.charged = true; // Apify's idempotency key only holds for 3 minutes; a run can be resurrected days later
    await p.set("STATE", state);
  }
  await p.status(
    enough
      ? `${rows.length} businesses: AI names ${out.ai.named}, ${out.leads.length} worth pitching, contacts checked for ${checked.length}. Open REPORT.html${notes.length ? ` (${notes.length} note${notes.length > 1 ? "s" : ""})` : ""}`
      : notes[0],
  );
  return out;
}
