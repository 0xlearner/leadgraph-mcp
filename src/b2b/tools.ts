/** The B2B tools: the freshness of CRM contacts here, account monitors in monitor.ts. */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { cost, linkedinEvents, linkedinInput, linkedinMemory, presenceEvents, presenceInput, type ActorKey, type EventCounts, type LinkedInPlanInput } from "../actors.js";
import { decodeJob, encodeJob, find, type Job, type JobKind } from "../jobs.js";
import { LINKEDIN_FIELDS, type LinkedInRow, type PresenceRow } from "../people.js";
import type { Apify, FetchLike } from "../placegraph/apify.js";
import {
  checkContacts,
  contactsFromCsv,
  freshnessCsv,
  importContacts,
  planFreshness,
  planRetry,
  type Contact,
  type ContactRow,
  type Freshness,
  type FreshnessPlan,
} from "./contacts.js";
import { findReplacements, leavers, planReplacements, retryQueries, type Replacement, type ReplacementPlan } from "./replace.js";
import { registerMonitor } from "./monitor.js";
import { Storage } from "./storage.js";

type Json = Record<string, unknown>;

export interface RunSpec {
  actor: ActorKey;
  input: Json;
  memoryMb: number;
  role: string;
  events: EventCounts; // upper-bound estimate
}

/** What the server's job lifecycle offers the tools. */
export interface Kit {
  apify: () => Apify;
  fetch: FetchLike;
  token: () => string;
  priceOf: (actor: ActorKey) => Promise<Record<string, number>>;
  startJob: (kind: JobKind, specs: RunSpec[], params: Json, maxCost: number | undefined, waitSecs: number | undefined, base?: Job, onStarted?: (jobId: string) => Promise<void>) => Promise<any>;
  status: (job: Job, waitSecs?: number) => Promise<any>;
  requireFinished: (job: Job) => Promise<void>;
  text: (obj: unknown) => any;
  fail: (message: string, extra?: Json) => any;
  guard: (fn: () => Promise<any>) => Promise<any>;
  maxRows: number;
  hostedNote: string;
  args: { job: z.ZodType<string>; wait: z.ZodType<number | undefined>; maxCost: z.ZodType<number | undefined> };
  hints: { run: Json; read: Json };
}

const FIELDS = [...LINKEDIN_FIELDS, "scrapedAt"];
const SITE_FIELDS = ["businessId", "website", "people", "linkedin"];
const MAX_ROWS = 1000;
// one search takes about 9 s in the LinkedIn actor, whose runs stop after an hour
const SECS_PER_SEARCH = 9;
const MAX_SEARCHES = 300;
const PER_ROLE = 4; // profiles read per role search
const STATUSES = ["still_there", "moved", "left_unknown", "unverified"] as const;

export function isB2b(kind: JobKind): boolean {
  return kind === "contacts" || kind === "freshness" || kind === "freshness_retry" || kind === "replacements" || kind === "signals";
}

function countBy(xs: (string | null)[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const x of xs) out[x ?? "none"] = (out[x ?? "none"] ?? 0) + 1;
  return out;
}

export function registerB2b(server: McpServer, kit: Kit): { summarize: (job: Job) => Promise<Json> } {
  const { text, fail, guard } = kit;

  async function contactsOf(job: Job): Promise<Contact[]> {
    const cj = find(job, "contacts");
    if (!cj?.contacts) throw new Error("Not a contacts job: start with import_contacts.");
    const contacts = await kit.apify().items<Contact>(cj.contacts);
    if (!contacts.length) throw new Error("The imported contacts are gone (Apify deletes unnamed datasets after your plan's retention): import them again.");
    return contacts;
  }

  const linkedinRows = async (job: Job) =>
    (await Promise.all(job.runs.filter((r) => r.actor === "linkedin").map((r) => kit.apify().items<LinkedInRow>(r.ds, { fields: FIELDS })))).flat();

  async function check(job: Job): Promise<{ contacts: Contact[]; rows: Freshness[]; sites: PresenceRow[] }> {
    const contacts = await contactsOf(job);
    const first = find(job, "freshness");
    if (!first) throw new Error("These contacts aren't checked yet: call check_freshness(job_id).");
    const plan = planFreshness(contacts, { companySites: first.params.company_sites !== false });
    const [rows, sites] = await Promise.all([
      linkedinRows(first),
      Promise.all(first.runs.filter((r) => r.actor === "presence").map((r) => kit.apify().items<PresenceRow>(r.ds, { fields: SITE_FIELDS }))).then((x) => x.flat()),
    ]);
    const once = checkContacts(contacts, { plan: [plan], rows, sites });
    const second = find(job, "freshness_retry");
    if (!second) return { contacts, rows: once, sites };
    const again = await linkedinRows(second);
    return { contacts, rows: checkContacts(contacts, { plan: [plan, planRetry(contacts, once)], rows: [...rows, ...again], sites }), sites };
  }

  /** With a finished find_replacements in the chain: contact key -> candidates. */
  async function replacementsOf(job: Job, checked: Awaited<ReturnType<typeof check>>): Promise<{ gone: Contact[]; plan: ReplacementPlan; found: Map<string, Replacement[]>; unanswered: number; retry: string[] } | null> {
    const rj = find(job, "replacements");
    if (!rj) return null;
    const rows: LinkedInRow[] = []; // a second call continues the first
    for (let j: Job | undefined = rj; j?.kind === "replacements"; j = j.base) rows.push(...(await linkedinRows(j)));
    const role = rj.params.role as string | undefined;
    const gone = leavers(checked.contacts, checked.rows, rj.params.ids as string[] | undefined);
    const plan = planReplacements(gone, role);
    const answered = new Set(rows.map((r) => r.search?.query ?? ""));
    const found = findReplacements(gone, checked.contacts, { rows, sites: checked.sites }, role);
    return { gone, plan, found, unanswered: plan.roles.filter((r) => !r.queries.some((x) => answered.has(x))).length, retry: retryQueries(plan, found, answered) };
  }

  function replacementSpecs(queries: string[]): RunSpec[] {
    const li: LinkedInPlanInput = { companyUrls: [], queries, peoplePerCompany: 0, resultsPerQuery: PER_ROLE };
    return queries.length ? [{ actor: "linkedin", input: linkedinInput(li), memoryMb: linkedinMemory(li), role: "linkedin", events: linkedinEvents(li) }] : [];
  }

  function lookups(plan: FreshnessPlan, resultsPerQuery: number): LinkedInPlanInput {
    return { companyUrls: [], profileUrls: plan.profileUrls, queries: plan.queries.map((q) => q.query), peoplePerCompany: 0, resultsPerQuery };
  }

  function specs(plan: FreshnessPlan, resultsPerQuery: number): RunSpec[] {
    const li = lookups(plan, resultsPerQuery);
    const out: RunSpec[] = [];
    if (li.queries.length || li.profileUrls?.length) {
      out.push({ actor: "linkedin", input: linkedinInput(li), memoryMb: linkedinMemory(li), role: "linkedin", events: linkedinEvents(li) });
    }
    if (plan.sites.length) {
      const input = { ...presenceInput(plan.sites, { platforms: [], personalEmails: false, facebookCadence: false }), readContactPage: false };
      out.push({ actor: "presence", input, memoryMb: 512, role: "company_sites", events: presenceEvents(plan.sites.length, 0) });
    }
    return out;
  }

  const minutes = (plan: FreshnessPlan) => Math.ceil((60 + plan.queries.length * SECS_PER_SEARCH + plan.profileUrls.length * 0.5) / 60);

  const searchMinutes = (n: number) => Math.ceil((60 + n * SECS_PER_SEARCH) / 60);

  async function estimate(list: RunSpec[]): Promise<number> {
    let usd = 0;
    for (const s of list) usd += cost(s.events, await kit.priceOf(s.actor));
    return Math.round(usd * 10_000) / 10_000;
  }

  async function summarizeReplacements({ gone, plan, found, unanswered, retry }: NonNullable<Awaited<ReturnType<typeof replacementsOf>>>, rows: Freshness[]): Promise<Json> {
    const by = new Map(rows.map((r) => [r.key, r]));
    const best = gone.map((c) => ({ c, r: found.get(c.key)?.[0] }));
    return {
      people_who_left: gone.length,
      best_candidate: countBy(best.map((b) => b.r?.confidence ?? null)),
      roles: plan.roles.length,
      ...(unanswered ? { roles_without_an_answer: unanswered } : {}),
      ...(plan.no_title.length ? { without_a_title: plan.no_title.length } : {}),
      top: best.filter((b) => b.r).sort((a, b) => Number(b.r!.same_role) - Number(a.r!.same_role)).slice(0, 15).map(({ c, r }) => ({ left: c.name, departure: by.get(c.key)?.confidence, company: c.company ?? c.domain, role: c.title, now: r!.name, title: r!.title, linkedin_url: r!.linkedin_url, confidence: r!.confidence })),
      notes: [
        "these people hold the role now, as far as their profile or the company's site shows; that they replaced the contact isn't known",
        "people write their own titles, and a large company's divisions have their own CFOs and VPs: look at the profile before you write",
        "departure possible: check that the contact really left before writing to the new person",
        ...(unanswered ? ["roles_without_an_answer: the search returned nobody, or Google cut the run short before it got there; that doesn't mean nobody holds the role"] : []),
        ...(plan.no_title.length ? ["without_a_title: the CRM has no title for them; give role to search for one anyway"] : []),
      ],
      next_steps: [
        ...(retry.length ? [{ call: "find_replacements(job_id)", why: `search again for the ${retry.length} roles without a candidate, under another spelling of the title`, estimate_usd_at_most: await estimate(replacementSpecs(retry)), minutes_about: searchMinutes(retry.length) }] : []),
        { call: "freshness_sheet(job_id, status: moved)", why: "free: each person who left with up to three candidates and the evidence" },
        { call: "export_contacts(job_id)", why: "free: CSV with the best candidate's name, title and LinkedIn URL" },
      ],
    };
  }

  async function summarize(job: Job): Promise<Json> {
    const checked = await check(job);
    const { contacts, rows } = checked;
    const rep = await replacementsOf(job, checked);
    if (rep) return summarizeReplacements(rep, rows);
    const open = rows.filter((r) => r.status === "unverified").length;
    const retry = planRetry(contacts, rows);
    const steps: Json[] = [
      { call: "freshness_sheet(job_id, status: moved)", why: "free: who left, where they are now, and the evidence" },
      { call: "export_contacts(job_id)", why: "free: CSV keyed by your CRM ids" },
    ];
    if (open && job.kind === "freshness" && retry.queries.length) {
      steps.push({ call: "check_freshness(job_id)", why: `a second, broader search for the ${retry.queries.length} unverified`, estimate_usd_at_most: await estimate(specs(retry, 2)), minutes_about: minutes(retry) });
    }
    const gone = leavers(contacts, rows);
    const roles = planReplacements(gone);
    if (roles.roles.length) {
      steps.push({ call: "find_replacements(job_id)", why: `who holds the role now at the companies ${gone.length - roles.no_title.length} people left`, estimate_usd_at_most: await estimate(replacementSpecs(roles.roles.map((r) => r.queries[0]))), minutes_about: searchMinutes(roles.roles.length) });
    }
    return {
      contacts: rows.length,
      crm_rows: rows.reduce((n, r) => n + r.input_row_ids.length, 0),
      status: countBy(rows.map((r) => r.status)),
      recommended_action: countBy(rows.map((r) => r.recommended_action)),
      moved: rows.filter((r) => r.status === "moved" && r.confidence !== "possible").slice(0, 10).map((r) => ({ name: r.name, from: r.crm_company, to: r.current_company, confidence: r.confidence })),
      notes: ["unverified is not 'left': no public profile could be tied to the contact", "confidence possible: check by hand before changing the CRM"],
      next_steps: steps,
    };
  }

  server.registerTool(
    "import_contacts",
    {
      title: "Import CRM contacts",
      description:
        "Start a freshness check from CRM contacts: rows, or the text of a CSV export (HubSpot, Salesforce and similar headers are recognised). Cleans and deduplicates them, so a person in several rows is checked once. Free. The rows are saved in a private dataset on your own Apify account; returns a job_id for check_freshness.",
      inputSchema: {
        rows: z
          .array(
            z.object({
              id: z.string().optional().describe("Your CRM record id; comes back in every export."),
              full_name: z.string().optional(),
              company_name: z.string().optional(),
              company_domain: z.string().optional(),
              email: z.string().optional(),
              title: z.string().optional(),
              linkedin_url: z.string().optional().describe("Best input: no search needed, and the identity is certain."),
              country: z.string().optional(),
            }),
          )
          .max(MAX_ROWS)
          .optional(),
        csv: z.string().max(2_000_000).optional().describe("CSV text with a header row, instead of rows."),
        exclude_countries: z.array(z.string()).optional().describe("Leave out contacts whose country column is one of these (as your CRM writes them)."),
      },
      annotations: { title: "Import CRM contacts", ...kit.hints.run },
    },
    ({ rows, csv, exclude_countries }) =>
      guard(async () => {
        const input: ContactRow[] = rows?.length ? rows : csv ? contactsFromCsv(csv) : [];
        if (!input.length) return fail("Give rows or csv.");
        if (input.length > MAX_ROWS) return fail(`${input.length} rows: at most ${MAX_ROWS} per import. Split the list.`);
        const got = importContacts(input, exclude_countries);
        if (!got.contacts.length) return fail("No contact can be checked.", { skipped: got.skipped.slice(0, 20) });
        const ds = await new Storage(kit.token(), kit.fetch).saveItems(got.contacts);
        const job: Job = { v: 1, kind: "contacts", runs: [], params: {}, createdAt: new Date().toISOString(), contacts: ds };
        const plan = planFreshness(got.contacts, { companySites: true });
        return text({
          job_id: await encodeJob(job),
          step: "contacts",
          status: "SUCCEEDED",
          result: {
            rows: got.rows,
            contacts: got.contacts.length,
            duplicates_merged: got.duplicates,
            skipped: got.skipped.length,
            skipped_rows: got.skipped.slice(0, 20),
            with_linkedin_url: plan.profileUrls.length,
            next_steps: [{ call: "check_freshness(job_id)", why: `${plan.profileUrls.length} profiles to read, ${plan.queries.length} to search, ${plan.sites.length} company websites`, estimate_usd_at_most: await estimate(specs(plan, 2)), minutes_about: minutes(plan) }],
          },
        });
      }),
  );

  server.registerTool(
    "check_freshness",
    {
      title: "Check who still works there",
      description:
        "For each imported contact: still_there, moved (with the new employer), left_unknown or unverified, with a confidence and evidence from their public LinkedIn profile and the company's own team page. Given a finished check's job_id, it searches again, more broadly, for the unverified ones only. Starts actor runs; returns a job_id.",
      inputSchema: {
        job_id: kit.args.job,
        company_sites: z.boolean().optional().describe("Also read each company's team page as a second source (default true; about $0.003 a company)."),
        results_per_search: z.number().int().min(1).max(5).optional().describe("Profiles kept per name search (default 2)."),
        max_cost_usd: kit.args.maxCost,
        wait_s: kit.args.wait,
      },
      annotations: { title: "Check who still works there", ...kit.hints.run },
    },
    ({ job_id, company_sites, results_per_search, max_cost_usd, wait_s }) =>
      guard(async () => {
        const base = await decodeJob(job_id);
        const n = results_per_search ?? 2;
        if (base.kind === "contacts") {
          const sites = company_sites ?? true;
          const plan = planFreshness(await contactsOf(base), { companySites: sites });
          if (plan.queries.length > MAX_SEARCHES) return fail(`${plan.queries.length} contacts have no LinkedIn URL and need a search each; at most ${MAX_SEARCHES} fit in one check. Import them in smaller lists, or with linkedin_url (no search).`);
          return kit.startJob("freshness", specs(plan, n), { company_sites: sites }, max_cost_usd, wait_s, base);
        }
        if (base.kind !== "freshness") return fail("check_freshness takes the job id of import_contacts, or of a first check to retry its unverified contacts once.");
        await kit.requireFinished(base);
        const { contacts, rows } = await check(base);
        const plan = planRetry(contacts, rows);
        if (!plan.queries.length) return fail("Nothing to retry: no contact is unverified.");
        return kit.startJob("freshness_retry", specs(plan, n), {}, max_cost_usd, wait_s, base);
      }),
  );

  server.registerTool(
    "find_replacements",
    {
      title: "Find replacement contacts",
      description:
        "For contacts a finished freshness check found to have left: who holds their role at the old company now? Searches LinkedIn by company and CRM title, and uses the team page the check already read. Returns up to three people each with a confidence and evidence; freshness_sheet and export_contacts then include them. Called again with its own job_id, it searches only the roles still without a candidate, under another spelling of the title. Starts an actor run; returns a job_id.",
      inputSchema: {
        job_id: kit.args.job,
        contact_ids: z.array(z.string()).max(100).optional().describe("Only these contacts, by your CRM record id, e.g. the ones you confirmed have left. Default: everyone moved or left_unknown."),
        role: z.string().min(2).max(80).optional().describe("The role to look for where the CRM has no title, e.g. 'VP Sales'."),
        max_cost_usd: kit.args.maxCost,
        wait_s: kit.args.wait,
      },
      annotations: { title: "Find replacement contacts", ...kit.hints.run },
    },
    ({ job_id, contact_ids, role, max_cost_usd, wait_s }) =>
      guard(async () => {
        let base = await decodeJob(job_id);
        if (base.kind === "replacements" && !contact_ids?.length && !role) {
          await kit.requireFinished(base);
          const rep = (await replacementsOf(base, await check(base)))!;
          if (!rep.retry.length) return fail("Nothing left to search: every role has a candidate, or was tried under every usual spelling. See freshness_sheet.");
          return kit.startJob("replacements", replacementSpecs(rep.retry), base.params, max_cost_usd, wait_s, base);
        }
        while (base.kind === "replacements" && base.base) base = base.base; // another role, or other people
        if (base.kind !== "freshness" && base.kind !== "freshness_retry") return fail("find_replacements takes the job id of a finished check_freshness.");
        await kit.requireFinished(base);
        const { contacts, rows } = await check(base);
        const gone = leavers(contacts, rows, contact_ids);
        if (!gone.length) return fail(contact_ids?.length ? "None of these contacts was found to have left." : "Nobody was found to have left.");
        const plan = planReplacements(gone, role);
        if (!plan.roles.length) return fail("The CRM has no job title for these contacts: give role, e.g. 'VP Sales'.");
        if (plan.roles.length > MAX_SEARCHES) return fail(`${plan.roles.length} roles to search; at most ${MAX_SEARCHES} fit in one run. Give contact_ids.`);
        return kit.startJob("replacements", replacementSpecs(plan.roles.map((r) => r.queries[0])), { ...(contact_ids?.length ? { ids: contact_ids } : {}), ...(role ? { role } : {}) }, max_cost_usd, wait_s, base);
      }),
  );

  server.registerTool(
    "freshness_sheet",
    {
      title: "Freshness sheet",
      description: "A finished freshness check, one row per person: status, confidence, current employer, evidence and the recommended CRM action. Changes first. Free.",
      inputSchema: {
        job_id: kit.args.job,
        status: z.enum(STATUSES).optional(),
        action: z.enum(["keep", "update_company", "re-find_contact", "review"]).optional(),
        limit: z.number().int().min(1).max(200).optional().describe("Default 25."),
        offset: z.number().int().min(0).optional(),
      },
      annotations: { title: "Freshness sheet", ...kit.hints.read },
    },
    ({ job_id, status, action, limit, offset }) =>
      guard(async () => {
        const job = await decodeJob(job_id);
        await kit.requireFinished(job);
        const order = ["moved", "left_unknown", "still_there", "unverified"];
        const checked = await check(job);
        const rep = await replacementsOf(job, checked);
        const rows = checked.rows
          .filter((r) => (!status || r.status === status) && (!action || r.recommended_action === action))
          .sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status));
        const from = offset ?? 0;
        const cap = Math.min(limit ?? 25, kit.maxRows);
        return text({ total: rows.length, rows: rows.slice(from, from + cap).map((r) => (rep?.found.has(r.key) ? { ...r, replacements: rep.found.get(r.key) } : r)), ...(rows.length > from + cap ? { next_offset: from + cap } : {}) });
      }),
  );

  server.registerTool(
    "export_contacts",
    {
      title: "Export checked contacts",
      description: "A finished freshness check as CSV (one line per CRM row, with your record id, ready to re-import) or JSON. changes_only leaves out contacts to keep and to review, so an import touches only what changed. Free.",
      inputSchema: { job_id: kit.args.job, format: z.enum(["csv", "json"]).optional().describe("Default csv."), changes_only: z.boolean().optional().describe("Only moved and left_unknown contacts that don't need a review (default false).") },
      annotations: { title: "Export checked contacts", ...kit.hints.read },
    },
    ({ job_id, format, changes_only }) =>
      guard(async () => {
        const job = await decodeJob(job_id);
        await kit.requireFinished(job);
        const checked = await check(job);
        const rep = await replacementsOf(job, checked);
        const all = checked.rows.filter((r) => !changes_only || r.recommended_action === "update_company" || r.recommended_action === "re-find_contact");
        const rows = all.slice(0, kit.maxRows);
        const out = format === "json" ? JSON.stringify(rep ? rows.map((r) => ({ ...r, replacements: rep.found.get(r.key) ?? [] })) : rows, null, 1) : freshnessCsv(rows, rep?.found);
        const content = [{ type: "text" as const, text: out }];
        if (all.length > rows.length) content.push({ type: "text", text: `${all.length - rows.length} more contacts: ${kit.hostedNote}` });
        return { content };
      }),
  );

  const monitor = registerMonitor(server, kit);
  return { summarize: (job) => (job.kind === "signals" ? monitor.summarize(job) : summarize(job)) };
}
