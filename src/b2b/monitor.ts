/**
 * Account monitors: which companies to watch, one snapshot record per check,
 * all in a key-value store on the caller's own Apify account. The server stays
 * stateless: a check's record is written by whoever first reads its finished
 * runs, and reading it again returns the same record.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

import { linkedinEvents, linkedinInput, linkedinMemory, presenceEvents, presenceInput, type LinkedInPlanInput } from "../actors.js";
import { decodeJob, type Job } from "../jobs.js";
import { registrable } from "../leads.js";
import { companySlug, LINKEDIN_FIELDS, type LinkedInRow, type PresenceRow } from "../people.js";
import { TERMINAL } from "../placegraph/apify.js";
import { profileUrl } from "./contacts.js";
import { accountScore, SOURCES, takeSnapshot, type Account, type GlassdoorRow, type IndeedRow, type Rows, type Signal, type Snapshot, type Source, type Strength } from "./signals.js";
import { MONITOR_STORE, Storage } from "./storage.js";
import type { Kit, RunSpec } from "./tools.js";

type Json = Record<string, unknown>;

interface Config {
  name: string;
  accounts: Account[];
  signals: Source[];
  roles: string[];
  keywords: string[];
  technologies?: string[];
  country: string;
  runs: string[]; // record stamps, oldest first
  pending: { job: string; stamp: string } | null;
}

interface Record_ {
  stamp: string;
  at: string;
  failed: string[]; // sources whose run failed
  accounts: Snapshot[];
}

const INDEED_FIELDS = ["id", "url", "title", "company", "company_website", "location", "posted_at"];
const JOBS_PER_ACCOUNT = 100;
const REVIEWS = 10;
const STRENGTH: Record<Strength, number> = { low: 0, med: 1, high: 2 };
const KEEP_RUNS = 60;

const q = (s: string) => `"${s.replace(/"/g, "")}"`;

/** The runs of one check. */
export function monitorSpecs(c: Pick<Config, "accounts" | "signals" | "roles" | "country">, last: Map<string, Snapshot>, now = Date.now()): RunSpec[] {
  const want = new Set(c.signals);
  const specs: RunSpec[] = [];
  const n = c.accounts.length;
  if (want.has("hiring")) {
    specs.push({
      actor: "indeed",
      input: { searches: c.accounts.map((a) => ({ query: `company:${q(a.name)}` })), country: c.country, datePosted: "14", sort: "date", maxItemsPerSearch: JOBS_PER_ACCOUNT, maxItems: n * JOBS_PER_ACCOUNT },
      memoryMb: 512,
      role: "hiring",
      events: { "apify-actor-start": 1, job: n * JOBS_PER_ACCOUNT },
    });
  }
  if (want.has("company") || want.has("leadership")) {
    const titles = c.roles.length ? c.roles.slice(0, 8) : ["VP", "Chief", "Head of", "Director"];
    const li: LinkedInPlanInput = {
      // a guessed page only counts if its website is the account's domain
      companyUrls: [...new Set(c.accounts.map((a) => `https://www.linkedin.com/company/${encodeURIComponent(a.linkedin ?? a.domain.split(".")[0])}/`))],
      profileUrls: want.has("leadership") ? [...new Set(c.accounts.flatMap((a) => (last.get(a.domain)?.leaders ?? []).map((l) => profileUrl(l.id))))] : [],
      queries: want.has("leadership") ? c.accounts.map((a) => `site:linkedin.com/in ${q(a.name)} (${titles.map(q).join(" OR ")})`) : [],
      peoplePerCompany: 0,
      resultsPerQuery: 5,
    };
    specs.push({ actor: "linkedin", input: linkedinInput(li), memoryMb: linkedinMemory(li), role: "linkedin", events: linkedinEvents(li) });
  }
  if (want.has("company") || want.has("leadership") || want.has("tech") || want.has("website") || want.has("news")) {
    // many sites show prices by the visitor's country: always ask from the same one
    const input = { ...presenceInput(c.accounts.map((a) => ({ id: a.domain, website: `https://${a.domain}`, ...(want.has("news") ? { name: a.name } : {}) })), { platforms: [], personalEmails: false, facebookCadence: false }), readContactPage: false, includeTechStack: want.has("tech"), includeSiteWatch: want.has("website"), ...(want.has("website") ? { proxyConfiguration: { useApifyProxy: true, apifyProxyCountry: "US" } } : {}) };
    if (want.has("news")) {
      // back to the last check that read news, with a day to spare; a baseline learns the last month's events
      const reads = c.accounts.map((a) => last.get(a.domain)?.read.news);
      const oldest = reads.every(Boolean) ? Math.min(...reads.map((r) => Date.parse(r!))) : 0;
      Object.assign(input, { includeNews: true, newsDays: Math.max(3, Math.min(30, Math.ceil((now - oldest) / 86_400_000) + 2)) });
    }
    specs.push({ actor: "presence", input, memoryMb: 512, role: "websites", events: presenceEvents(n, 0) });
  }
  if (want.has("employer")) {
    specs.push({
      actor: "glassdoor",
      input: { companies: c.accounts.map((a) => (a.glassdoor ? String(a.glassdoor) : a.name)), includeCompanyProfile: true, includeReviews: true, maxReviewsPerCompany: REVIEWS, reviewsSort: "date", maxItems: n * (REVIEWS + 1) },
      memoryMb: 1024,
      role: "employer",
      events: { "apify-actor-start": 1, "browser-start": 1, company: n, review: n * REVIEWS },
    });
  }
  return specs;
}

export function signalsCsv(signals: Signal[]): string {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=@\t\r]|^[+-](?![\d\s(])/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = signals.map((s) => [s.domain, s.company, s.type, s.strength, s.summary, s.evidence_url, s.detected_at]);
  return [["domain", "company", "signal_type", "strength", "summary", "evidence_url", "detected_at"], ...rows].map((r) => r.map(cell).join(",")).join("\n") + "\n";
}

export function registerMonitor(server: McpServer, kit: Kit): { summarize: (job: Job) => Promise<Json> } {
  const { text, fail, guard } = kit;
  const storage = () => new Storage(kit.token(), kit.fetch);
  const maxAccounts = Math.min(200, kit.maxRows);

  async function load(st: Storage, name: string): Promise<Config> {
    const c = await st.read<Config>(`${name}.config`);
    if (!c) throw new Error(`No monitor called "${name}" on this Apify account: create it with watch_accounts(monitor, accounts).`);
    return c;
  }

  const lastRecord = (st: Storage, c: Config) => (c.runs.length ? st.read<Record_>(`${c.name}.${c.runs.at(-1)}`) : Promise.resolve(null));

  /** A finished check's record: read if it was written, else computed and saved. */
  async function finalize(st: Storage, job: Job): Promise<{ config: Config; record: Record_ }> {
    const name = String(job.params.monitor);
    const stamp = String(job.params.stamp);
    const config = await load(st, name);
    const done = await st.read<Record_>(`${name}.${stamp}`);
    if (done) return { config, record: done };

    const states = await Promise.all(job.runs.map((r) => kit.apify().run(r.id, 0)));
    const failed = job.runs.filter((_, i) => states[i].status !== "SUCCEEDED").map((r) => r.role);
    const rowsOf = async <T>(role: string, fields?: string[]): Promise<T[] | null> => {
      const run = job.runs.find((r) => r.role === role);
      return !run || failed.includes(role) ? null : kit.apify().items<T>(run.ds, { fields });
    };
    const [indeed, linkedin, sites, glassdoor, prev] = await Promise.all([
      rowsOf<IndeedRow>("hiring", config.keywords.length ? [...INDEED_FIELDS, "description"] : INDEED_FIELDS),
      rowsOf<LinkedInRow>("linkedin", [...LINKEDIN_FIELDS, "employees", "followers", "scrapedAt"]),
      rowsOf<PresenceRow>("websites", ["businessId", "website", "people", "linkedin", "techStack", "siteWatch", "news"]),
      rowsOf<GlassdoorRow>("employer"),
      lastRecord(st, config),
    ]);
    const rows: Rows = { indeed, linkedin, sites, glassdoor };
    const before = new Map(prev?.accounts.map((s) => [s.domain, s]));
    const at = String(job.params.at);
    // an account given without a name takes its verified LinkedIn page's
    const accounts = config.accounts.map((a) => {
      const page = linkedin?.find((r) => r.dataType === "company" && registrable(r.website) === a.domain);
      return page?.name && a.name.toLowerCase() === a.domain.split(".")[0] ? { ...a, name: page.name } : a;
    });
    const record: Record_ = { stamp, at, failed, accounts: accounts.map((a) => takeSnapshot(a, rows, before.get(a.domain) ?? null, { roles: config.roles, keywords: config.keywords, technologies: config.technologies }, at)) };
    await st.write(`${name}.${stamp}`, record);

    // what this check verified makes the next one exact
    const snaps = new Map(record.accounts.map((s) => [s.domain, s]));
    config.accounts = accounts.map((a) => {
      const s = snaps.get(a.domain);
      const linked = companySlug(sites?.find((x) => x.businessId === a.domain)?.linkedin?.companies[0]);
      return { ...a, linkedin: s?.company?.slug ?? a.linkedin ?? linked ?? undefined, glassdoor: s?.employer?.id ?? a.glassdoor };
    });
    config.runs = [...config.runs, stamp].slice(-KEEP_RUNS);
    config.pending = null;
    await st.write(`${name}.config`, config);
    return { config, record };
  }

  /** The monitor with its last check folded in, if that has finished. */
  async function current(st: Storage, name: string): Promise<{ config: Config; running: boolean }> {
    const config = await load(st, name);
    if (!config.pending) return { config, running: false };
    const job = await decodeJob(config.pending.job);
    const states = await Promise.all(job.runs.map((r) => kit.apify().run(r.id, 0)));
    if (states.some((s) => !TERMINAL.has(s.status))) return { config, running: true };
    return { config: (await finalize(st, job)).config, running: false };
  }

  const ranked = (signals: Signal[]) => [...signals].sort((a, b) => STRENGTH[b.strength] - STRENGTH[a.strength]);

  async function summarize(job: Job): Promise<Json> {
    const { config, record } = await finalize(storage(), job);
    const signals = record.accounts.flatMap((a) => a.signals);
    const missing = (s: Source) => record.accounts.filter((a) => a.read[s] !== record.at).map((a) => a.domain);
    const base = record.accounts.filter((a) => a.baseline).length;
    return {
      monitor: config.name,
      accounts: record.accounts.length,
      baselined: base,
      signals: signals.length,
      top: ranked(signals).slice(0, 15).map((s) => ({ company: s.company, type: s.type, strength: s.strength, summary: s.summary, evidence: s.evidence_url })),
      ...(record.failed.length ? { failed_sources: record.failed } : {}),
      not_read: Object.fromEntries(config.signals.map((s) => [s, missing(s)] as const).filter(([, d]) => d.length)),
      notes: [
        ...(base ? ["a first look is a baseline: it records where each account stands and reports no changes"] : []),
        "not_read: the source had nothing verified for that domain this time; its last known state is kept and nothing is concluded",
      ],
      next_steps: [
        { call: `account_signals(monitor: "${config.name}")`, why: "free: every change with its evidence" },
        { call: `watch_accounts(monitor: "${config.name}")`, why: "the next check, about a week from now (this server doesn't schedule it)" },
      ],
    };
  }

  server.registerTool(
    "watch_accounts",
    {
      title: "Watch accounts",
      description:
        "Create an account monitor, or run its next check (call it with just the monitor's name, about weekly). For each company domain: new job postings, hiring surges and open leadership roles (Indeed), headcount band, followers and leadership changes (LinkedIn), and optionally technologies added to or removed from the website, its new pages, prices and team page, news (funding, acquisitions, executive hires, layoffs), and rating, CEO and layoff mentions (Glassdoor). The first check is a baseline. Snapshots are kept in a key-value store on your own Apify account. Starts actor runs; returns a job_id.",
      inputSchema: {
        monitor: z.string().regex(/^[a-z0-9][a-z0-9-]{0,40}$/).describe("The monitor's name: lower-case letters, digits, dashes."),
        accounts: z
          .array(z.object({ domain: z.string().min(3), name: z.string().optional().describe("The company's name as it's written on LinkedIn and job boards. Recommended: searches use it.") }))
          .min(1)
          .max(200)
          .optional()
          .describe("Companies to watch. Needed the first time; later it replaces the list (accounts that stay keep their history)."),
        signals: z.array(z.enum(SOURCES)).optional().describe("Default hiring, company, leadership. tech: what the website runs on (marketing automation, chat, analytics, shop, payments...), at no extra charge next to company or leadership. website: new product, solution, comparison and other pages, price changes, names on the team page; also at no extra charge. news: funding, acquisitions, IPO plans, layoffs, executive hires, new offices and launches, from Google News headlines (give each account its name as the press writes it); also at no extra charge. employer (Glassdoor) adds about $0.03 a check plus $0.013 an account, and a few minutes."),
        roles_of_interest: z.array(z.string()).max(8).optional().describe("Leadership roles to watch, e.g. 'VP Sales', 'Head of RevOps'. Default: any VP, chief, head or director."),
        job_keywords: z.array(z.string()).max(20).optional().describe("Report postings that mention these, e.g. 'Salesforce admin'."),
        technologies: z.array(z.string()).max(30).optional().describe("With tech: products you sell against or alongside, e.g. 'Intercom', 'Marketo'. One appearing or disappearing is then a high signal."),
        country: z.string().length(2).optional().describe("Indeed's country site, two letters (default US)."),
        max_cost_usd: kit.args.maxCost,
        wait_s: kit.args.wait,
      },
      annotations: { title: "Watch accounts", ...kit.hints.run },
    },
    ({ monitor, accounts, signals, roles_of_interest, job_keywords, technologies, country, max_cost_usd, wait_s }) =>
      guard(async () => {
        const st = storage();
        const saved = await st.read<Config>(`${monitor}.config`);
        if (!saved && !accounts?.length) return fail(`No monitor called "${monitor}" yet: give accounts to create it.`);
        const state = saved ? await current(st, monitor) : null;
        if (state?.running) return fail("This monitor's last check is still running: call job_status until it is SUCCEEDED.", { job_id: state.config.pending!.job });
        const had = state?.config;
        let list = had?.accounts ?? [];
        if (accounts) {
          const byDomain = new Map<string, Account>();
          for (const a of accounts) {
            const domain = registrable(a.domain);
            if (!domain) return fail(`Not a domain: ${a.domain}`);
            const old = had?.accounts.find((x) => x.domain === domain);
            byDomain.set(domain, { ...old, domain, name: a.name?.trim() || old?.name || domain.split(".")[0] });
          }
          list = [...byDomain.values()];
        }
        if (list.length > maxAccounts) return fail(`${list.length} accounts: at most ${maxAccounts} per monitor here (${kit.hostedNote}).`);
        const now = new Date();
        const config: Config = {
          name: monitor,
          accounts: list,
          signals: signals ?? had?.signals ?? ["hiring", "company", "leadership"],
          roles: roles_of_interest ?? had?.roles ?? [],
          keywords: job_keywords ?? had?.keywords ?? [],
          technologies: technologies ?? had?.technologies ?? [],
          country: (country ?? had?.country ?? "US").toUpperCase(),
          runs: had?.runs ?? [],
          pending: null,
        };
        const last = new Map((await lastRecord(st, config))?.accounts.map((s) => [s.domain, s]));
        const stamp = now.toISOString().replace(/\D/g, "").slice(0, 14);
        const started = await kit.startJob("signals", monitorSpecs(config, last), { monitor, stamp, at: now.toISOString() }, max_cost_usd, 0, undefined, async (job) => {
          await st.write(`${monitor}.config`, { ...config, pending: { job, stamp } });
        });
        if (started.isError || wait_s === 0) return started;
        return kit.status(await decodeJob(JSON.parse(started.content[0].text).job_id), wait_s);
      }),
  );

  server.registerTool(
    "account_signals",
    {
      title: "Account signals",
      description: "What changed at a monitor's accounts in its latest check (or the last few): one row per signal with its evidence URL and strength, plus an account_score per company. Free.",
      inputSchema: {
        monitor: z.string(),
        checks: z.number().int().min(1).max(8).optional().describe("How many of the latest checks to cover (default 1)."),
        min_strength: z.enum(["low", "med", "high"]).optional(),
        type: z.string().optional().describe("Only this signal, e.g. leader_left, leadership_opening, hiring_surge, job_keyword, headcount_band, tech_added, tech_removed, page_added, pricing_changed, team_page_added, news_funding, news_acquisition, news_acquired, news_leadership, news_layoffs, layoffs_mentioned."),
        domain: z.string().optional(),
        format: z.enum(["json", "csv"]).optional().describe("csv: one line per signal, for Clay, n8n or a sheet. Default json."),
        limit: z.number().int().min(1).max(500).optional().describe("Default 50."),
      },
      annotations: { title: "Account signals", ...kit.hints.run, openWorldHint: true },
    },
    ({ monitor, checks, min_strength, type, domain, format, limit }) =>
      guard(async () => {
        const st = storage();
        const { config, running } = await current(st, monitor);
        const records = (await Promise.all(config.runs.slice(-(checks ?? 1)).map((s) => st.read<Record_>(`${monitor}.${s}`)))).filter((r): r is Record_ => !!r);
        const only = domain ? registrable(domain) : null;
        const all = records.flatMap((r) => r.accounts.flatMap((a) => a.signals));
        const hits = ranked(all.filter((s) => (!only || s.domain === only) && (!type || s.type === type) && STRENGTH[s.strength] >= STRENGTH[min_strength ?? "low"]));
        const page = hits.slice(0, Math.min(limit ?? 50, kit.maxRows));
        if (format === "csv") return { content: [{ type: "text" as const, text: signalsCsv(page) }] };
        const score = new Map<string, Signal[]>();
        for (const s of all) score.set(s.domain, [...(score.get(s.domain) ?? []), s]);
        return text({
          monitor,
          checks: records.map((r) => ({ at: r.at, baseline_accounts: r.accounts.filter((a) => a.baseline).length })),
          ...(running ? { note: "a newer check is still running" } : {}),
          total: hits.length,
          accounts: [...score].map(([d, s]) => ({ domain: d, account_score: accountScore(s), signals: s.length })).sort((a, b) => b.account_score - a.account_score).slice(0, 50),
          signals: page,
        });
      }),
  );

  server.registerTool(
    "account_timeline",
    {
      title: "Account timeline",
      description: "One watched company: where it stands now (open jobs by function, headcount, known leaders, tech stack, prices, team page, news events, Glassdoor figures) and every signal so far, newest first. Free.",
      inputSchema: { monitor: z.string(), domain: z.string() },
      annotations: { title: "Account timeline", ...kit.hints.run, openWorldHint: true },
    },
    ({ monitor, domain }) =>
      guard(async () => {
        const st = storage();
        const { config } = await current(st, monitor);
        const want = registrable(domain);
        const records = await Promise.all(config.runs.slice(-12).map((s) => st.read<Record_>(`${monitor}.${s}`)));
        const snaps = records.flatMap((r) => r?.accounts.filter((a) => a.domain === want) ?? []);
        const now = snaps.at(-1);
        if (!now) return fail(`${domain} has no finished check in "${monitor}".`);
        const jobs: Record<string, number> = {};
        for (const j of now.jobs ?? []) jobs[j.fn] = (jobs[j.fn] ?? 0) + 1;
        return text({
          domain: now.domain,
          name: now.name,
          as_of: now.read,
          jobs_last_14_days: { total: now.jobs?.length ?? null, by_function: jobs, leadership: (now.jobs ?? []).filter((j) => j.leader).slice(0, 10).map((j) => ({ title: j.title, url: j.url })) },
          company: now.company ?? null,
          leaders: now.leaders ?? null,
          tech_stack: now.tech ? Object.fromEntries([...new Set(now.tech.items.map((t) => t.category))].sort().map((c) => [c, now.tech!.items.filter((t) => t.category === c && !t.missing_since).map((t) => t.name)]).filter(([, n]) => n.length)) : null,
          website: now.site ? { pages: now.site.pages.filter((p) => !p.gone && !p.missing_since).length, pricing: now.site.pricing ?? null, team_page: now.site.team ? { url: now.site.team.url, people: now.site.team.people.filter((p) => !p.missing_since).map(({ name, role }) => ({ name, role })) } : null } : null,
          news: now.news?.events.map(({ words: _, ...e }) => e).reverse() ?? null,
          employer: now.employer ?? null,
          signals: snaps.flatMap((s) => s.signals).reverse(),
          checks: snaps.map((s) => ({ at: s.at, jobs: s.jobs?.length ?? null, employees: s.company?.employees ?? null, followers: s.company?.followers ?? null, rating: s.employer?.rating ?? null })),
          stored_in: `key-value store ${MONITOR_STORE} on your Apify account`,
        });
      }),
  );

  return { summarize };
}
