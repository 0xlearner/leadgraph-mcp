/**
 * leadgraph-mcp: local lead generation over three Apify actors. Each step is a
 * tool that starts actor runs (with its cost estimate and a cap) and returns a
 * job id; job_status gives the step's result and the exact next step. The
 * read tools (lead_sheet, lead_profile, export_leads) are free: they join
 * what the finished runs collected. Runs bill the caller's Apify account.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Apify, TERMINAL, type FetchLike, type RunInfo } from "./placegraph/apify.js";
import { allRuns as pgRuns, decodeJob as decodePlacegraph } from "./placegraph/jobs.js";
import { scoreLead } from "./placegraph/leads.js";
import { categoriesOf, PLACE_FIELDS, type Place } from "./placegraph/util.js";
import { z } from "zod";

import { aiRows, leftOutFirst, type AiRow } from "./aeo/pitch.js";
import { answersOf, reportFor, summarizeAi } from "./aeo/report.js";
import { AI_ENGINES, buildPrompts, countryOf, DEFAULT_ENGINES, type AiEngine } from "./aeo/prompts.js";
import { auditCall, CITESCOPE_STORE, isCitescopeJob, onlyUsed, reusable, type StoredRow } from "./aeo/handoff.js";
import type { AnswerRow } from "./aeo/answers.js";
import { Storage } from "./b2b/storage.js";
import type { Report } from "./aeo/visibility.js";
import {
  ACTORS,
  answersEvents,
  answersInput,
  cost,
  linkedinEvents,
  linkedinInput,
  linkedinMemory,
  mapsEvents,
  mapsInput,
  PLATFORMS,
  presenceEvents,
  presenceInput,
  prices,
  type ActorKey,
  type LinkedInPlanInput,
  type MapsSearch,
  type Platform,
} from "./actors.js";
import { isB2b, registerB2b, type RunSpec } from "./b2b/tools.js";
import { exportSheet, type ExportFormat } from "./export.js";
import { allRuns, decodeJob, encodeJob, find, type ImportedRow, type Job, type JobKind, type JobRun } from "./jobs.js";
import { fromImported, fromPlaces, pickLeads, type Lead, type LeadPick } from "./leads.js";
import {
  LINKEDIN_FIELDS,
  planLinkedIn,
  resolvePeople,
  type LinkedInPlan,
  type LinkedInRow,
  type Method,
  type PresenceRow,
  type Resolved,
} from "./people.js";
import { buildSheet, FOCUSES, leadScore, type Focus, type SheetRow } from "./score.js";

export const VERSION = "0.8.1";

/** Per-call state: on the Worker one server object serves many calls in turn. */
export interface CallContext {
  token?: string;
  fetch?: FetchLike;
  used: number; // outgoing requests in this call
}

export interface ServerOptions {
  /** The Apify token for this session (stdio: APIFY_TOKEN; HTTP: the bearer token). */
  token: () => string | undefined;
  fetch?: FetchLike;
  /** Seconds a run-starting tool waits for its runs before returning a job id. */
  defaultWaitSecs?: number;
  /** Per-call limits for a constrained host (the free Cloudflare Worker); none for stdio. */
  limits?: Limits;
  /** Per-call state (token, request count) when one server serves many calls. */
  context?: () => CallContext;
}

export interface Limits {
  /** Outgoing requests per call (Workers free plan: 50). */
  subrequests?: number;
  /** Rows per lead_sheet / export call. */
  sheetRows?: number;
}

export const HOSTED_NOTE =
  "on the hosted server (Cloudflare free plan) each call has a small request budget; the local server (npx -y github:0xlearner/leadgraph-mcp) has none";

const INSTRUCTIONS = `leadgraph finds local businesses and turns them into qualified leads, in three steps, each one actor run on the user's Apify account (pay per result):

1. find_businesses (Google Maps search; or import_businesses from a placegraph job or your own rows)
2. check_presence: each business's website (business emails, phones, the people it names) and its Instagram, Facebook, TikTok and YouTube accounts: are they the business's own, and when did they last post?
3. find_decision_makers: the people who run each business on LinkedIn, each with a tier (verified / probable / possible) and the evidence.

Every step shows its cost estimate first and refuses to start above max_cost_usd. Steps take minutes: they return a job_id; call job_status(job_id) until it is SUCCEEDED; its result names the next step with its estimate. Pass the latest job_id to the next step.

Free once a step finished: lead_sheet (the joined, scored list, filter and sort by focus: social_agency, web_agency, b2b_sales, reputation), lead_profile (one business, every field and its evidence), export_leads (CSV for a CRM, JSON, Cypher for Neo4j).

Optional, any time after step 1: check_ai_visibility asks ChatGPT and Google AI Mode for this trade in this place and shows which of the businesses they name and who is named instead. Most businesses are left out, so that alone is no pitch: lead with the ones in strong_but_left_out (check_presence with pick ai_left_out takes those first; focus aeo_agency ranks them; pitch_line is one honest sentence each). Never tell a business it "isn't in ChatGPT": say in how many of how many answers it was named, and when.

For B2B contacts you already have (a CRM list), a separate chain: import_contacts (rows or CSV) -> check_freshness: does each person still work there? -> freshness_sheet / export_contacts. find_replacements then looks for who holds the role of those who left. unverified means nothing could be tied to the contact, never that they left; show confidence "possible" rows as needing a human check.

Emails are the business's own inboxes (info@, office@...) unless personal_emails is turned on. Use the data lawfully (GDPR, CAN-SPAM, PECR) when contacting people.`;

type Json = Record<string, unknown>;

function text(obj: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(obj, null, 1) }] };
}

function fail(message: string, extra: Json = {}) {
  return { content: [{ type: "text" as const, text: JSON.stringify({ error: message, ...extra }, null, 1) }], isError: true };
}

const RUN_TOOL = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true };
const READ_TOOL = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

const waitArg = z.number().int().min(0).max(120).optional().describe("Seconds to wait for the runs before returning a job id (default 45).");
const maxCostArg = z.number().positive().max(100).optional().describe("Refuse to start if the estimated cost is above this (USD). Default 5.");
const jobArg = z.string().describe("A job id from an earlier step (lg2_...).");
const pickArg = z.enum(["first", "lowest_rated", "most_reviewed", "fewest_reviews", "ai_left_out"]).optional().describe("Which businesses to take: ai_left_out (after check_ai_visibility: the ones AI answers leave out, the strongest first), first (search order), lowest_rated (with min_reviews), most_reviewed, fewest_reviews.");
const focusArg = z.enum(FOCUSES as [Focus, ...Focus[]]).optional().describe("What lead_score ranks for: social_agency (quiet or missing social accounts), web_agency (dead or weak websites), b2b_sales (a reachable decision-maker), reputation (rating below competitors), aeo_agency (after check_ai_visibility: left out of AI answers though as strong as the ones named). Default b2b_sales.");

const ANSWER_FIELDS = ["prompt", "engine", "country", "run", "ok", "error", "answer", "evidence"];
const PRESENCE_FIELDS = ["businessId", "name", "website", "emails", "personalEmailsWithheld", "phones", "people", "accounts", "presence", "linkedin", "flags"];

export function createServer(opts: ServerOptions): McpServer {
  const server = new McpServer({ name: "leadgraph-mcp", version: VERSION }, { instructions: INSTRUCTIONS });
  const limits = opts.limits ?? {};
  const own: CallContext = { used: 0 }; // stdio and tests: one context for the server's life
  const ctx = (): CallContext => opts.context?.() ?? own;
  const left = () => (limits.subrequests ?? Infinity) - ctx().used;
  const baseFetch: FetchLike = (url, init) => (ctx().fetch ?? opts.fetch ?? fetch)(url, init);
  const counted: FetchLike = async (url, init) => {
    ctx().used++;
    const res = await baseFetch(url, init);
    // Apify's API answers an occasional 502/503/504 (seen while polling a run):
    // one retry, if this call's request budget allows it
    if ([502, 503, 504].includes(res.status) && left() > 2) {
      ctx().used++;
      await new Promise((r) => setTimeout(r, 1500));
      return baseFetch(url, init);
    }
    return res;
  };
  const token = () => (opts.context ? ctx().token : opts.token()) ?? "";
  const apify = (actor: ActorKey = "maps") => new Apify(token(), counted, ACTORS[actor]);
  const priceOf = (actor: ActorKey) => prices(token(), actor, counted);
  const defaultWait = opts.defaultWaitSecs ?? 45;

  // The actors' owner isn't billed per event; Apify then applies a run's
  // maxTotalChargeUsd to platform usage instead, so owner runs go uncapped.
  const owners = new Map<string, Promise<boolean>>(); // per token: a pooled server serves many callers
  const ownsActors = () => {
    const key = token();
    if (!owners.has(key)) {
      owners.set(
        key,
        Promise.all([apify().me(), apify().owner()])
          .then(([me, own]) => !!me && me === own)
          .catch(() => false),
      );
      if (owners.size > 100) owners.delete(owners.keys().next().value!);
    }
    return owners.get(key)!;
  };

  async function estimate(specs: RunSpec[]): Promise<number> {
    let usd = 0;
    for (const s of specs) usd += cost(s.events, await priceOf(s.actor));
    return Math.round(usd * 10_000) / 10_000;
  }

  // ---- job lifecycle ------------------------------------------------------------------

  async function startJob(kind: JobKind, specs: RunSpec[], params: Json, maxCost: number | undefined, waitSecs: number | undefined, base?: Job, onStarted?: (jobId: string) => Promise<void>) {
    const est = await estimate(specs);
    const limit = maxCost ?? 5;
    if (est > limit) {
      return fail(`Estimated cost $${est} is above max_cost_usd ($${limit}). Take fewer businesses or raise max_cost_usd.`, { estimate_usd: est });
    }
    if (2 * specs.length + 8 > left()) {
      return fail(`This needs ${specs.length} actor runs, more than one call can start (${HOSTED_NOTE}).`);
    }
    const capRuns = !(await ownsActors());
    const runs: JobRun[] = [];
    for (const s of specs) {
      const p = await priceOf(s.actor);
      const runCap = Math.max(0.5, Math.ceil(cost(s.events, p) * 100) / 100 + 0.01);
      const r = await apify(s.actor).start(s.input, { memoryMb: s.memoryMb, maxTotalChargeUsd: capRuns ? runCap : undefined });
      runs.push({ id: r.id, ds: r.datasetId, actor: s.actor, role: s.role });
    }
    const job: Job = { v: 1, kind, runs, params, createdAt: new Date().toISOString(), base };
    await onStarted?.(await encodeJob(job));
    return status(job, waitSecs ?? defaultWait, { estimate_usd: est });
  }

  async function runStates(runs: JobRun[], waitSecs: number): Promise<RunInfo[]> {
    const client = apify();
    const deadline = Date.now() + waitSecs * 1000;
    let states = await Promise.all(runs.map((r) => client.run(r.id, 0)));
    while (states.some((s) => !TERMINAL.has(s.status)) && Date.now() < deadline && left() > runs.length + 12) {
      const secs = Math.min(60, Math.ceil((deadline - Date.now()) / 1000));
      states = await Promise.all(runs.map((r, i) => (TERMINAL.has(states[i].status) ? states[i] : client.run(r.id, secs))));
    }
    return states;
  }

  async function charged(job: Job, states: RunInfo[]): Promise<number> {
    let usd = 0;
    if (job.params.reused) return 0; // paid for by the run that asked
    for (let i = 0; i < job.runs.length; i++) usd += cost(states[i].chargedEvents, await priceOf(job.runs[i].actor));
    return Math.round(usd * 10_000) / 10_000;
  }

  async function status(job: Job, waitSecs: number, extra: Json = {}) {
    const states = await runStates(job.runs, waitSecs);
    const runs = states.map((s, i) => ({ step: job.runs[i].role, status: s.status, seconds: s.runtimeSecs ?? null, message: s.statusMessage ?? null }));
    const jobId = await encodeJob(job);
    const spent = await charged(job, states);
    if (states.some((s) => !TERMINAL.has(s.status))) {
      return text({ job_id: jobId, step: job.kind, status: "RUNNING", runs, charged_so_far_usd: spent, poll_after_s: 30, ...extra });
    }
    if (!states.some((s) => s.status === "SUCCEEDED") && job.runs.length) {
      return fail("The actor run failed.", { job_id: jobId, step: job.kind, runs, charged_usd: spent });
    }
    try {
      const result = isB2b(job.kind) ? await b2b.summarize(job) : await summarize(job, await collect(job));
      return text({ job_id: jobId, step: job.kind, status: "SUCCEEDED", charged_usd: spent, ...extra, result });
    } catch (err) {
      return fail(`The runs finished, but reading their data failed: ${(err as Error).message}`, { job_id: jobId, runs });
    }
  }

  async function requireFinished(job: Job): Promise<void> {
    const runs = allRuns(job);
    const states = await Promise.all(runs.map((r) => apify().run(r.id, 0)));
    if (states.some((s) => !TERMINAL.has(s.status))) {
      throw new Error("This job is still running: call job_status(job_id) until it is SUCCEEDED.");
    }
  }

  // ---- data -----------------------------------------------------------------------------

  interface Data {
    leads: Lead[]; // every business of the businesses step
    selected: Lead[]; // the ones the presence step covers (all leads before it)
    presence: Map<string, PresenceRow> | null;
    plan: LinkedInPlan | null;
    resolved: Resolved | null;
    ai: { report: Report; rows: Map<string, AiRow> } | null; // after check_ai_visibility
  }

  async function aiFor(job: Job, leads: Lead[]): Promise<Data["ai"]> {
    const aj = find(job, "ai_visibility");
    if (!aj) return null;
    const { niche, location } = aj.params as { niche: string; location: string };
    const report = reportFor(leads, await loadAnswers(aj), niche, location);
    return { report, rows: aiRows(leads, report, aj.params) };
  }

  async function loadLeads(bj: Job): Promise<Lead[]> {
    if (bj.rows) return fromImported(bj.rows);
    if (bj.placegraph) {
      const pg = decodePlacegraph(bj.placegraph);
      const rows = (
        await Promise.all(pgRuns(pg).map((r) => apify().items<Place>(r.ds, { fields: [...PLACE_FIELDS, "people_also_search"] })))
      ).flat();
      const byId = new Map<string, Place>();
      for (const r of rows) {
        if (!r.place_id) continue;
        const had = byId.get(r.place_id);
        if (!had || (r.people_also_search?.length && !had.people_also_search?.length)) byId.set(r.place_id, r);
      }
      const places = [...byId.values()];
      const leads = fromPlaces(places, "placegraph");
      const scored = new Map(places.filter((p) => p.people_also_search?.length).map((p) => [p.place_id, scoreLead(p, new Set(categoriesOf(p)))]));
      for (const l of leads) {
        const s = scored.get(l.id);
        if (s) {
          l.rating_gap = s.rating_gap;
          l.outreach_score = s.outreach_score;
        }
      }
      return leads;
    }
    const rows = (await Promise.all(bj.runs.map((r) => apify().items<Place>(r.ds, { fields: PLACE_FIELDS })))).flat();
    return fromPlaces(rows);
  }

  function selectFor(pj: Job, leads: Lead[], ai: Data["ai"]): Lead[] {
    const p = pj.params;
    if (p.ids) {
      const byId = new Map(leads.map((l) => [l.id, l]));
      return (p.ids as string[]).map((id) => byId.get(id)!).filter((l) => l?.website);
    }
    return pickLeads(p.pick === "ai_left_out" ? leftOutFirst(leads, ai?.rows ?? new Map()) : leads, {
      pick: (p.pick as LeadPick) ?? "first",
      n: Number(p.n ?? 25),
      categories: p.categories as string[] | undefined,
      requireWebsite: true,
      minReviews: Number(p.min_reviews ?? 10),
    });
  }

  async function collect(job: Job): Promise<Data> {
    const bj = find(job, "businesses");
    if (!bj) throw new Error("no businesses step in this job");
    const leads = await loadLeads(bj);
    const ai = await aiFor(job, leads);
    const pj = find(job, "presence");
    if (!pj) return { leads, selected: leads, presence: null, plan: null, resolved: null, ai };
    let selected = selectFor(pj, leads, ai);
    const rows = (await Promise.all(pj.runs.map((r) => apify().items<PresenceRow>(r.ds, { fields: PRESENCE_FIELDS })))).flat();
    const presence = new Map(rows.map((r) => [r.businessId, r]));
    if (pj.params.pick === "ai_left_out" && !pj.params.ids) {
      // what the run checked, not what today's rules would pick: job ids outlive releases
      const checked = new Map([...presence.keys()].map((id, i) => [id, i]));
      selected = leads.filter((l) => checked.has(l.id)).sort((a, b) => checked.get(a.id)! - checked.get(b.id)!);
    }
    const people = find(job, "people");
    if (!people) return { leads, selected, presence, plan: null, resolved: null, ai };
    const plan = planFor(people, selected, presence);
    const liRows = (await Promise.all(people.runs.map((r) => apify().items<LinkedInRow>(r.ds, { fields: LINKEDIN_FIELDS })))).flat();
    return { leads, selected, presence, plan, resolved: resolvePeople(selected, plan, liRows), ai };
  }

  function planFor(people: Job, selected: Lead[], presence: Map<string, PresenceRow>): LinkedInPlan {
    return planLinkedIn(selected, presence, {
      method: (people.params.method as Method) ?? "both",
      seedsPerLead: Number(people.params.seeds_per_business ?? 2),
    });
  }

  function planInput(plan: LinkedInPlan, peoplePerCompany: number, resultsPerQuery: number): LinkedInPlanInput {
    return { companyUrls: plan.companies.map((c) => c.url), queries: plan.queries.map((q) => q.query), peoplePerCompany, resultsPerQuery };
  }

  async function loadAnswers(job: Job): Promise<AnswerRow[]> {
    const rows = (await Promise.all(job.runs.map((r) => apify().items<StoredRow>(r.ds, { fields: ANSWER_FIELDS })))).flat();
    return answersOf(job.params.reused ? onlyUsed(rows, job.params) : rows);
  }

  /** The answers of a CiteScope job or a worker run on the caller's account. */
  async function storedAnswers(id: string): Promise<{ run: RunInfo; rows: StoredRow[] }> {
    let runId = id;
    if (isCitescopeJob(id)) {
      const saved = await new Storage(token(), counted).readFrom<{ run_id?: string | null }>((await apify().me()) ?? "", CITESCOPE_STORE, `job-${id}`);
      if (!saved) throw new Error(`No CiteScope job ${id} on this Apify account.`);
      if (!saved.run_id) throw new Error(`CiteScope job ${id} asked only Perplexity: no ChatGPT or Google answers to use.`);
      runId = saved.run_id;
    }
    const run = await apify().run(runId);
    if (!TERMINAL.has(run.status)) throw new Error("That run is still asking: try again when it has finished.");
    return { run, rows: await apify().items<StoredRow>(run.datasetId, { fields: ["prompt", "engine", "country", "run", "ok"] }) };
  }

  async function summarize(job: Job, d: Data): Promise<Json> {
    if (job.kind === "ai_visibility") {
      const presence = find(job, "presence");
      const worth = [...d.ai!.rows.values()].filter((a) => a.opportunity > 0.5).length;
      const n = Math.max(1, Math.min(25, worth, leftOutFirst(d.leads, d.ai!.rows).filter((l) => l.website).length));
      return {
        ...summarizeAi(d.leads, d.ai!.report, job.params),
        next_steps: [
          presence
            ? { call: "find_decision_makers(job_id)", why: "who to contact at each business" }
            : worth
              ? { call: `check_presence(job_id, pick: ai_left_out, n: ${n})`, why: "contacts only for the businesses worth pitching: left out, and close to the named ones in rating and reviews", estimate_usd_about: cost(presenceEvents(n, 2.5), await priceOf("presence")) }
              : { call: "check_presence(job_id)", why: "websites, business emails and social accounts", estimate_usd_about: cost(presenceEvents(Math.min(25, d.leads.filter((l) => l.website).length), 2.5), await priceOf("presence")) },
          { call: "lead_sheet(job_id, focus: aeo_agency)", why: "free: who to pitch, with one sentence each" },
        ],
      };
    }
    if (job.kind === "businesses") {
      const withSite = d.leads.filter((l) => l.website).length;
      const cats = new Map<string, number>();
      for (const l of d.leads) cats.set(l.category ?? "unknown", (cats.get(l.category ?? "unknown") ?? 0) + 1);
      const n = Math.min(25, withSite);
      const est = cost(presenceEvents(n, 2.5), await priceOf("presence"));
      return {
        businesses: d.leads.length,
        with_website: withSite,
        top_categories: [...cats.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([category, count]) => ({ category, count })),
        preview: d.leads.slice(0, 10).map((l) => ({ id: l.id, name: l.name, category: l.category, rating: l.rating, reviews: l.review_count, website: l.website, city: l.city })),
        next_steps: [
          { call: `check_presence(job_id, n: ${n})`, why: "websites, business emails, team, and the social accounts' activity", estimate_usd_about: est },
          { call: "check_ai_visibility(job_id)", why: "optional: which of them ChatGPT and Google AI Mode name, and who is named instead (one price however long the list)", estimate_usd_at_most: cost(answersEvents({ engines: DEFAULT_ENGINES, runs: 2, prompts: 5 }), await priceOf("answers")) },
          { call: "lead_sheet(job_id)", why: "free: the businesses so far, as a list" },
        ],
      };
    }
    const sheet = buildSheet(d.selected, d.presence, d.resolved, "b2b_sales", d.ai?.rows);
    if (job.kind === "presence") {
      const rows = [...(d.presence?.values() ?? [])];
      const plan = planLinkedIn(d.selected, d.presence!, { method: "both", seedsPerLead: 2 });
      const li = planInput(plan, 4, 3);
      const est = cost(linkedinEvents(li), await priceOf("linkedin"));
      return {
        businesses: d.selected.length,
        websites: countBy(rows.map((r) => r.website?.status ?? "no_website")),
        with_business_email: sheet.filter((s) => s.emails.length).length,
        with_people_on_site: rows.filter((r) => r.people?.length).length,
        social: {
          accounts_read: rows.reduce((n, r) => n + (r.accounts ?? []).filter((a) => a.status === "ok").length, 0),
          active_last_30_days: rows.filter((r) => ((r.presence?.activeLast30Days as string[]) ?? []).length).length,
          silent_over_180_days: rows.filter((r) => ((r.presence?.inactiveOver180Days as string[]) ?? []).length).length,
          without_accounts: rows.filter((r) => !(r.accounts ?? []).length).length,
        },
        flags: countBy(sheet.flatMap((s) => s.flags)),
        next_steps: [
          {
            call: "find_decision_makers(job_id)",
            why: `LinkedIn: ${plan.companies.length} company pages, ${plan.queries.length} searches (business names and the people their websites name)`,
            estimate_usd_at_most: est,
          },
          { call: "lead_sheet(job_id, focus: social_agency | web_agency)", why: "free: scored list now" },
        ],
      };
    }
    const tiers = countBy(sheet.map((s) => s.decision_maker?.tier ?? "none"));
    return {
      businesses: d.selected.length,
      decision_makers: tiers,
      notes: [
        "verified = their LinkedIn lists the business's domain, or the business's own website names them (city and profession match), or its domain-verified LinkedIn page lists them in the city; probable = their employer names the business, in the city; possible = weaker, not scored",
        "LinkedIn searches can come back empty when Google limits them: run find_decision_makers again later for the businesses without one",
      ],
      top: sheet
        .filter((s) => s.decision_maker)
        .slice(0, 10)
        .map((s) => ({ business: s.name, person: s.decision_maker!.name, role: s.decision_maker!.role, tier: s.decision_maker!.tier, linkedin: s.decision_maker!.url })),
      next_steps: [
        { call: "lead_sheet(job_id, focus: b2b_sales)", why: "free: the joined, scored list" },
        { call: "export_leads(job_id, format: csv)", why: "free: a CRM import file" },
      ],
    };
  }

  function countBy(xs: string[]): Record<string, number> {
    const out: Record<string, number> = {};
    for (const x of xs) out[x] = (out[x] ?? 0) + 1;
    return out;
  }

  async function sheetFor(jobId: string, focus: Focus): Promise<{ job: Job; rows: SheetRow[]; data: Data }> {
    const job = await decodeJob(jobId);
    await requireFinished(job);
    const d = await collect(job);
    if (focus === "aeo_agency" && !d.ai) throw new Error("focus aeo_agency needs check_ai_visibility first.");
    const rows = buildSheet(d.selected, d.presence, d.resolved, focus, d.ai?.rows);
    rows.sort((a, b) => b.lead_score - a.lead_score);
    return { job, rows, data: d };
  }

  const guard = async (fn: () => Promise<any>) => {
    try {
      return await fn();
    } catch (err) {
      return fail((err as Error).message);
    }
  };

  // ---- tools ---------------------------------------------------------------------------

  server.registerTool(
    "estimate_pipeline",
    {
      title: "Estimate the pipeline's cost",
      description: "Upper-bound cost of each step for N businesses, before spending anything. Free.",
      inputSchema: {
        businesses: z.number().int().min(1).max(1000).describe("How many businesses."),
        platforms: z.array(z.enum(PLATFORMS)).optional().describe("Social platforms to check (default all four)."),
        grid: z.boolean().optional().describe("A grid search (past Google's ~120 per search) for the businesses step."),
      },
      annotations: { title: "Estimate the pipeline's cost", ...READ_TOOL, openWorldHint: false },
    },
    ({ businesses, platforms, grid }) =>
      guard(async () => {
        const n = businesses;
        const maps = cost(mapsEvents({ query: "", location: "", maxPlaces: n, requireWebsite: true, grid: grid ? { radiusKm: 10, cellKm: 2, maxCells: 25 } : undefined }, grid ? 1024 : 512), await priceOf("maps"));
        const presence = cost(presenceEvents(n, (platforms ?? PLATFORMS).length), await priceOf("presence"));
        const li = cost(linkedinEvents({ companyUrls: Array(Math.ceil(n * 0.2)).fill(""), queries: Array(Math.ceil(n * 2)).fill(""), peoplePerCompany: 4, resultsPerQuery: 3 }), await priceOf("linkedin"));
        const ai = cost(answersEvents({ engines: DEFAULT_ENGINES, runs: 2, prompts: 5 }), await priceOf("answers"));
        return text({
          businesses: n,
          steps_usd_at_most: { find_businesses: maps, check_presence: presence, find_decision_makers: li },
          optional_usd_at_most: { check_ai_visibility: ai },
          total_usd_at_most: Math.round((maps + presence + li) * 100) / 100,
          notes: [
            "upper bounds: each step is capped on Apify at its estimate; actual costs are usually lower (most businesses link 1-3 social accounts, LinkedIn searches return 0-3 people)",
            "find_decision_makers assumes ~20% of sites link a LinkedIn company page and 2 searches per business",
          ],
        });
      }),
  );

  server.registerTool(
    "find_businesses",
    {
      title: "Find businesses (Google Maps)",
      description: "Search Google Maps for a kind of business in an area: name, category, address, phone, website, rating. Optional grid search past Google's ~120 results per search. Starts an actor run; returns a job_id.",
      inputSchema: {
        query: z.string().min(2).describe("What to search, e.g. 'dentist', 'roofing contractor'."),
        location: z.string().min(2).describe("Area, e.g. 'Austin, TX'."),
        max_places: z.number().int().min(1).max(1000).optional().describe("Default 50."),
        grid_radius_km: z.number().min(1).max(50).optional().describe("Grid search: cover this radius around the location (more businesses, more cost)."),
        require_website: z.boolean().optional().describe("Only businesses with a website (default true: the next steps need one)."),
        max_cost_usd: maxCostArg,
        wait_s: waitArg,
      },
      annotations: { title: "Find businesses (Google Maps)", ...RUN_TOOL },
    },
    ({ query, location, max_places, grid_radius_km, require_website, max_cost_usd, wait_s }) =>
      guard(async () => {
        const s: MapsSearch = {
          query,
          location,
          maxPlaces: max_places ?? 50,
          requireWebsite: require_website ?? true,
          grid: grid_radius_km ? { radiusKm: grid_radius_km, cellKm: 2, maxCells: Math.min(100, Math.ceil((grid_radius_km / 2) ** 2 * 0.8) + 1) } : undefined,
        };
        const memoryMb = s.grid ? 1024 : 512;
        return startJob("businesses", [{ actor: "maps", input: mapsInput(s), memoryMb, role: "search", events: mapsEvents(s, memoryMb) }], { query, location }, max_cost_usd, wait_s);
      }),
  );

  server.registerTool(
    "import_businesses",
    {
      title: "Import businesses",
      description: "Start from your own list (CRM rows: name, website, phone, address or city, your id) or from a placegraph job (territory_leads / enrich_leads: its competitor context comes along). Free; returns a job_id for check_presence.",
      inputSchema: {
        placegraph_job_id: z.string().optional().describe("A placegraph-mcp job id (pg1_...)."),
        rows: z
          .array(z.object({ id: z.string().optional(), name: z.string().optional(), website: z.string().optional(), phone: z.string().optional(), address: z.string().optional(), city: z.string().optional(), category: z.string().optional() }))
          .max(100)
          .optional()
          .describe("Up to 100 businesses (they travel inside the job id)."),
      },
      annotations: { title: "Import businesses", ...READ_TOOL },
    },
    ({ placegraph_job_id, rows }) =>
      guard(async () => {
        if (!placegraph_job_id && !rows?.length) return fail("Give placegraph_job_id or rows.");
        const job: Job = { v: 1, kind: "businesses", runs: [], params: {}, createdAt: new Date().toISOString() };
        if (placegraph_job_id) {
          const pg = decodePlacegraph(placegraph_job_id);
          const states = await Promise.all(pgRuns(pg).map((r) => apify().run(r.id, 0)));
          if (states.some((s) => !TERMINAL.has(s.status))) return fail("That placegraph job is still running: wait until its job_status is SUCCEEDED.");
          job.placegraph = placegraph_job_id;
        } else {
          job.rows = rows as ImportedRow[];
        }
        const d = await collect(job);
        return text({ job_id: await encodeJob(job), step: "businesses", status: "SUCCEEDED", result: await summarize(job, d) });
      }),
  );

  server.registerTool(
    "check_presence",
    {
      title: "Check websites and social presence",
      description: "For each business (with a website) of a job: website status, business email inboxes, phones, the people its site names, and its Instagram, Facebook, TikTok and YouTube accounts (matched to the business, followers, last post, posts in 90 days). Starts an actor run; returns a job_id.",
      inputSchema: {
        job_id: jobArg,
        n: z.number().int().min(1).max(500).optional().describe("How many businesses (default 25)."),
        pick: pickArg,
        business_ids: z.array(z.string()).min(1).max(100).optional().describe("Exactly these businesses (ids from lead_sheet) instead of pick and n: use it when you have judged who fits, e.g. independents only."),
        min_reviews: z.number().int().min(0).optional().describe("For lowest_rated / fewest_reviews: only businesses with at least this many reviews (default 10)."),
        categories: z.array(z.string()).optional().describe("Only these categories (substring match, e.g. 'dentist')."),
        platforms: z.array(z.enum(PLATFORMS)).optional().describe("Default all four."),
        personal_emails: z.boolean().optional().describe("Also return staff members' own addresses (default false: business inboxes only)."),
        facebook_cadence: z.boolean().optional().describe("Facebook posts per month too (slower; the last post date is always there)."),
        max_cost_usd: maxCostArg,
        wait_s: waitArg,
      },
      annotations: { title: "Check websites and social presence", ...RUN_TOOL },
    },
    ({ job_id, n, pick, business_ids, min_reviews, categories, platforms, personal_emails, facebook_cadence, max_cost_usd, wait_s }) =>
      guard(async () => {
        const base = await decodeJob(job_id);
        if (!find(base, "businesses") || find(base, "presence")) return fail("check_presence takes a businesses job (from find_businesses or import_businesses).");
        await requireFinished(base);
        const params: Json = { n: n ?? 25, pick: pick ?? "first", min_reviews: min_reviews ?? 10, categories, ...(business_ids && { ids: [...new Set(business_ids)] }) };
        const leads = await loadLeads(find(base, "businesses")!);
        const unknown = business_ids?.filter((id) => !leads.some((l) => l.id === id)) ?? [];
        if (unknown.length) return fail(`Not in this job: ${unknown.slice(0, 5).join(", ")}.`);
        const pj: Job = { v: 1, kind: "presence", runs: [], params, createdAt: "", base };
        if (pick === "ai_left_out" && !find(base, "ai_visibility")) return fail("pick ai_left_out needs a job from check_ai_visibility.");
        const selected = selectFor(pj, leads, pick === "ai_left_out" ? await aiFor(base, leads) : null);
        if (!selected.length) return fail("No businesses with a website match these options.");
        const plats = (platforms ?? [...PLATFORMS]) as Platform[];
        const input = presenceInput(
          selected.map((l) => ({ id: l.id, name: l.name, website: l.website ?? undefined, city: l.city ?? undefined })),
          { platforms: plats, personalEmails: personal_emails ?? false, facebookCadence: facebook_cadence ?? false },
        );
        return startJob("presence", [{ actor: "presence", input, memoryMb: 512, role: "presence", events: presenceEvents(selected.length, plats.length) }], params, max_cost_usd, wait_s, base);
      }),
  );

  server.registerTool(
    "check_ai_visibility",
    {
      title: "Check AI visibility (ChatGPT, Google AI)",
      description:
        "Which businesses of a job ChatGPT and Google AI Mode name when people ask for this trade in this place, who is named instead, and the sites the engines read. Asks 5 questions twice per engine (20 answers); the price is the same however many businesses the job has. Starts an actor run; returns a job_id.",
      inputSchema: {
        job_id: z.string().describe("A job id with a businesses step (find_businesses, import_businesses, check_presence...)."),
        niche: z.string().min(2).max(60).optional().describe("The trade as customers say it, e.g. 'roofer' (default: the find_businesses query)."),
        location: z.string().min(2).max(80).optional().describe("The place asked about, e.g. 'Dallas, TX' (default: the find_businesses location)."),
        areas: z.array(z.string().min(2).max(60)).max(3).optional().describe("Neighbourhoods to ask about (default: the two ZIP codes most of the businesses are in)."),
        prompts: z.array(z.string().min(5).max(300)).min(1).max(10).optional().describe("Your own questions instead of the five built ones."),
        engines: z.array(z.enum(AI_ENGINES)).min(1).optional().describe("Default chatgpt and google-ai-mode."),
        runs: z.number().int().min(1).max(5).optional().describe("Times each question is asked (default 2: answers differ from one time to the next)."),
        reuse: z.string().regex(/^[A-Za-z0-9]{12,20}$/).optional().describe("Free: use answers already paid for instead of asking. A CiteScope job_id, or a citescope-worker run id. Only its questions about this trade and place count (or the ones in prompts)."),
        country: z.string().regex(/^[A-Za-z]{2}$/).optional().describe("Country to ask from, e.g. US (default: from the addresses)."),
        max_cost_usd: maxCostArg,
        wait_s: waitArg,
      },
      annotations: { title: "Check AI visibility (ChatGPT, Google AI)", ...RUN_TOOL },
    },
    ({ job_id, niche, location, areas, prompts, engines, runs, reuse, country, max_cost_usd, wait_s }) =>
      guard(async () => {
        const base = await decodeJob(job_id);
        const bj = find(base, "businesses");
        if (!bj) return fail("check_ai_visibility needs a job with businesses (from find_businesses or import_businesses).");
        if (find(base, "ai_visibility")) return fail("This job already has AI visibility: use the job id from before it to ask again.");
        await requireFinished(base);
        const leads = await loadLeads(bj);
        if (!leads.length) return fail("This job has no businesses.");
        const trade = niche ?? (bj.params.query as string | undefined);
        const place = location ?? (bj.params.location as string | undefined);
        if (!trade || !place) return fail("Give niche and location, e.g. niche: 'roofer', location: 'Dallas, TX'.");
        if (reuse) {
          const { run, rows } = await storedAnswers(reuse);
          const use = reusable(rows, leads, trade, place, prompts?.map((p) => p.trim()), country);
          if (!use.answers) return fail(`That run has no ChatGPT or Google answers to questions about "${trade}" in ${place} (country ${use.country}). To use others, pass them as prompts. It asked: ${use.ignored.slice(0, 5).map((p) => `"${p}"`).join(", ") || "nothing readable"}.`);
          const { ignored, answers, ...params } = use;
          const job: Job = { v: 1, kind: "ai_visibility", runs: [{ id: run.id, ds: run.datasetId, actor: "answers", role: "answers" }], params: { niche: trade, location: place, ...params, reused: true, ...(isCitescopeJob(reuse) && { citescope_job: reuse }) }, createdAt: new Date().toISOString(), base };
          return status(job, 0, { estimate_usd: 0, reused: { answers, questions: params.prompts, questions_not_used: ignored.slice(0, 10) } });
        }
        const plan = {
          prompts: prompts ? [...new Set(prompts.map((p) => p.trim()))] : buildPrompts(trade, place, leads, areas),
          engines: [...new Set(engines ?? DEFAULT_ENGINES)] as AiEngine[],
          runs: runs ?? 2,
          country: (country ?? countryOf(leads)).toUpperCase(),
        };
        return startJob("ai_visibility", [{ actor: "answers", input: answersInput(plan), memoryMb: 4096, role: "answers", events: answersEvents({ ...plan, prompts: plan.prompts.length }) }], { niche: trade, location: place, ...plan }, max_cost_usd, wait_s, base);
      }),
  );

  server.registerTool(
    "find_decision_makers",
    {
      title: "Find decision-makers (LinkedIn)",
      description: "The people who run each business of a check_presence job: LinkedIn company pages the websites link (and the people they list), a search for the business name, and searches for the people its website names. Each person gets a tier (verified / probable / possible) with evidence. Starts an actor run; returns a job_id.",
      inputSchema: {
        job_id: z.string().describe("A job id from check_presence."),
        method: z.enum(["both", "company_pages", "search"]).optional().describe("company_pages: only company pages the websites link (cheap, no search); search: only searches; both (default)."),
        people_per_company: z.number().int().min(0).max(25).optional().describe("People read from each company page (default 4)."),
        results_per_search: z.number().int().min(1).max(10).optional().describe("Results kept per search (default 3)."),
        seeds_per_business: z.number().int().min(0).max(5).optional().describe("Searches for people the website names, per business (default 2)."),
        max_cost_usd: maxCostArg,
        wait_s: waitArg,
      },
      annotations: { title: "Find decision-makers (LinkedIn)", ...RUN_TOOL },
    },
    ({ job_id, method, people_per_company, results_per_search, seeds_per_business, max_cost_usd, wait_s }) =>
      guard(async () => {
        const base = await decodeJob(job_id);
        if (!find(base, "presence") || find(base, "people")) return fail("find_decision_makers takes the job id check_presence returned.");
        await requireFinished(base);
        const d = await collect(base);
        const params: Json = { method: method ?? "both", seeds_per_business: seeds_per_business ?? 2 };
        const pj: Job = { v: 1, kind: "people", runs: [], params, createdAt: "", base };
        const plan = planFor(pj, d.selected, d.presence!);
        const li = planInput(plan, people_per_company ?? 4, results_per_search ?? 3);
        if (!li.companyUrls.length && !li.queries.length) return fail("Nothing to look up: no company pages linked and no searches for these options.");
        return startJob("people", [{ actor: "linkedin", input: linkedinInput(li), memoryMb: linkedinMemory(li), role: "linkedin", events: linkedinEvents(li) }], { ...params, people_per_company: li.peoplePerCompany, results_per_search: li.resultsPerQuery }, max_cost_usd, wait_s, base);
      }),
  );

  server.registerTool(
    "job_status",
    {
      title: "Job status",
      description: "A job's status; once its run finished, the step's result and the next step with its cost estimate.",
      inputSchema: { job_id: jobArg, wait_s: waitArg },
      annotations: { title: "Job status", ...READ_TOOL },
    },
    ({ job_id, wait_s }) => guard(async () => status(await decodeJob(job_id), wait_s ?? Math.min(defaultWait, 20))),
  );

  server.registerTool(
    "lead_sheet",
    {
      title: "Lead sheet",
      description: "The joined list for a finished job: one row per business with contacts, the best decision-maker, social accounts, presence_score, contactability and lead_score (by focus), sorted best first. Filters are optional. Free.",
      inputSchema: {
        job_id: jobArg,
        focus: focusArg,
        has_email: z.boolean().optional(),
        has_decision_maker: z.boolean().optional().describe("Only businesses with a verified or probable decision-maker."),
        inactive_on: z.enum(PLATFORMS).optional().describe("Only businesses whose own account on this platform hasn't posted in 90 days."),
        flag: z.string().optional().describe("Only rows with this flag, e.g. website_dead, no_public_email, facebook_link_broken."),
        min_score: z.number().min(0).max(100).optional(),
        limit: z.number().int().min(1).max(200).optional().describe("Default 25."),
        offset: z.number().int().min(0).optional(),
      },
      annotations: { title: "Lead sheet", ...READ_TOOL },
    },
    ({ job_id, focus, has_email, has_decision_maker, inactive_on, flag, min_score, limit, offset }) =>
      guard(async () => {
        const { rows } = await sheetFor(job_id, focus ?? "b2b_sales");
        let out = rows;
        if (has_email !== undefined) out = out.filter((r) => !!r.emails.length === has_email);
        if (has_decision_maker !== undefined) out = out.filter((r) => !!r.decision_maker === has_decision_maker);
        if (inactive_on) out = out.filter((r) => (r.accounts[inactive_on]?.days_since_last_post ?? -1) > 90);
        if (flag) out = out.filter((r) => r.flags.includes(flag));
        if (min_score !== undefined) out = out.filter((r) => r.lead_score >= min_score);
        const cap = Math.min(limit ?? 25, limits.sheetRows ?? 200);
        const page = out.slice(offset ?? 0, (offset ?? 0) + cap);
        return text({
          focus: focus ?? "b2b_sales",
          total: out.length,
          rows: page.map(compactRow),
          ...(out.length > (offset ?? 0) + cap ? { next_offset: (offset ?? 0) + cap } : {}),
          scores: "lead_score 0-100 by focus (formulas in the README); presence_score: own accounts active in 30/90 days, platforms weighted by how many peers use them; contactability: email 50, phone 20, decision-maker 30",
        });
      }),
  );

  server.registerTool(
    "lead_profile",
    {
      title: "Lead profile",
      description: "Everything about one business of a finished job: contacts, every person found with tier and evidence, every social account, LinkedIn company pages, scores and flags; after check_ai_visibility also the CiteScope call for a full audit. Free.",
      inputSchema: { job_id: jobArg, business_id: z.string().describe("The row's id from lead_sheet.") },
      annotations: { title: "Lead profile", ...READ_TOOL },
    },
    ({ job_id, business_id }) =>
      guard(async () => {
        const { job, rows, data } = await sheetFor(job_id, "b2b_sales");
        const row = rows.find((r) => r.id === business_id);
        if (!row) return fail("No business with that id in this job.");
        const scores = Object.fromEntries(FOCUSES.filter((f) => f !== "aeo_agency" || row.ai).map((f) => [f, buildSheetScore(row, f)]));
        const lead = data.leads.find((l) => l.id === business_id);
        const audit = lead && data.ai && row.ai?.trade_fit !== 0 ? auditCall(lead, data.leads, data.ai.report, find(job, "ai_visibility")!.params) : null;
        return text({ ...row, lead_score_by_focus: scores, ...(audit && { next_steps: [audit] }) });
      }),
  );

  server.registerTool(
    "export_leads",
    {
      title: "Export leads",
      description: "A finished job's lead sheet as CSV (CRM import: one row per business), JSON, or Cypher (Neo4j: Business, Account, Person nodes). Free.",
      inputSchema: {
        job_id: jobArg,
        format: z.enum(["csv", "json", "cypher"]).describe("csv, json or cypher."),
        focus: focusArg,
      },
      annotations: { title: "Export leads", ...READ_TOOL },
    },
    ({ job_id, format, focus }) =>
      guard(async () => {
        const { rows } = await sheetFor(job_id, focus ?? "b2b_sales");
        const cap = limits.sheetRows ?? Infinity;
        const out = exportSheet(rows.slice(0, cap), format as ExportFormat);
        const note = rows.length > cap ? `\n# ${rows.length - cap} more rows: ${HOSTED_NOTE}\n` : "";
        return { content: [{ type: "text" as const, text: out + note }] };
      }),
  );

  const b2b = registerB2b(server, {
    apify,
    fetch: counted,
    token,
    priceOf,
    startJob,
    status: (job, waitSecs) => status(job, waitSecs ?? defaultWait),
    requireFinished,
    text,
    fail,
    guard,
    maxRows: limits.sheetRows ?? 1000,
    hostedNote: HOSTED_NOTE,
    args: { job: jobArg, wait: waitArg, maxCost: maxCostArg },
    hints: { run: RUN_TOOL, read: READ_TOOL },
  });

  return server;
}

function buildSheetScore(row: SheetRow, focus: Focus): number {
  // re-score one row for another focus without re-reading the data
  return leadScore(focus, row);
}

function compactRow(r: SheetRow): Json {
  const dm = r.decision_maker;
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    rating: r.rating,
    website: r.website,
    website_status: r.website_status,
    email: r.emails[0]?.address ?? null,
    phone: r.phone,
    decision_maker: dm ? { name: dm.name, role: dm.role, tier: dm.tier, linkedin: dm.url } : null,
    accounts: Object.fromEntries(Object.entries(r.accounts).map(([p, a]) => [p, a.status === "ok" ? { followers: a.followers, days_since_last_post: a.days_since_last_post } : a.status])),
    presence_score: r.presence_score,
    contactability: r.contactability,
    lead_score: r.lead_score,
    flags: r.flags,
    ...(r.ai ? { ai: { status: r.ai.status, named_in: `${r.ai.named_in} of ${r.ai.answers}`, pitch_line: r.ai.pitch_line, evidence: r.ai.evidence } } : {}),
  };
}
