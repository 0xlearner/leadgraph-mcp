// Vendored from placegraph-mcp (https://github.com/0xlearner/placegraph-mcp, Apache-2.0),
// src/apify.ts at 8739496dc508d6b2d41d3ed6ee151e1087d0a5c0. Same author and license; copied rather than depended
// on so leadgraph installs from npm alone (a GitHub dependency broke builds
// that can't reach GitHub, e.g. Glama's). Keep in sync by hand.

/** Minimal Apify API client: start the actor, read run status, page through datasets. */

export const ACTOR_ID = "nextgensda~google-maps-full-suite";
const API = "https://api.apify.com/v2";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export interface RunInfo {
  id: string;
  status: string; // READY, RUNNING, SUCCEEDED, FAILED, ABORTING, ABORTED, TIMING-OUT, TIMED-OUT
  datasetId: string;
  startedAt?: string;
  finishedAt?: string | null;
  statusMessage?: string | null;
  chargedEvents: Record<string, number>;
  runtimeSecs?: number;
}

export const TERMINAL = new Set(["SUCCEEDED", "FAILED", "ABORTED", "TIMED-OUT"]);

export class ApifyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ApifyError";
  }
}

export interface StartOptions {
  memoryMb: number;
  maxTotalChargeUsd?: number;
}

export interface ItemsOptions {
  fields?: string[];
  omit?: string[];
  pageSize?: number;
  maxItems?: number;
}

function toRun(d: any): RunInfo {
  return {
    id: d.id,
    status: d.status,
    datasetId: d.defaultDatasetId,
    startedAt: d.startedAt,
    finishedAt: d.finishedAt,
    statusMessage: d.statusMessage,
    chargedEvents: d.chargedEventCounts ?? {},
    runtimeSecs: d.stats?.runTimeSecs,
  };
}

export class Apify {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: FetchLike = (u, i) => fetch(u, i),
    readonly actorId: string = ACTOR_ID,
  ) {
    if (!token) throw new ApifyError(401, "No Apify API token. Set APIFY_TOKEN (console.apify.com/settings/integrations).");
  }

  private async call(path: string, init: RequestInit = {}): Promise<any> {
    const response = await this.fetchImpl(`${API}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", ...(init.headers ?? {}) },
    });
    if (!response.ok) {
      let detail = "";
      try {
        const body: any = await response.json();
        detail = body?.error?.message ?? "";
      } catch {
        // not JSON
      }
      if (response.status === 401) throw new ApifyError(401, "Apify rejected the API token (401).");
      throw new ApifyError(response.status, `Apify API ${response.status}${detail ? `: ${detail}` : ""}`);
    }
    return response.json();
  }

  async start(input: Record<string, unknown>, opts: StartOptions): Promise<RunInfo> {
    const q = new URLSearchParams({ memory: String(opts.memoryMb) });
    if (opts.maxTotalChargeUsd !== undefined) q.set("maxTotalChargeUsd", opts.maxTotalChargeUsd.toFixed(4));
    const body = await this.call(`/acts/${this.actorId}/runs?${q}`, { method: "POST", body: JSON.stringify(input) });
    return toRun(body.data);
  }

  /** Run status; waits up to `waitSecs` (Apify caps it at 60) for it to finish. */
  async run(id: string, waitSecs = 0): Promise<RunInfo> {
    const wait = Math.max(0, Math.min(60, Math.floor(waitSecs)));
    const body = await this.call(`/actor-runs/${encodeURIComponent(id)}${wait ? `?waitForFinish=${wait}` : ""}`);
    return toRun(body.data);
  }

  async items<T = any>(datasetId: string, opts: ItemsOptions = {}): Promise<T[]> {
    const pageSize = opts.pageSize ?? 1000;
    const max = opts.maxItems ?? 100_000;
    const out: T[] = [];
    for (let offset = 0; out.length < max; offset += pageSize) {
      const q = new URLSearchParams({ clean: "1", format: "json", offset: String(offset), limit: String(pageSize) });
      if (opts.fields?.length) q.set("fields", opts.fields.join(","));
      if (opts.omit?.length) q.set("omit", opts.omit.join(","));
      const page: T[] = await this.call(`/datasets/${encodeURIComponent(datasetId)}/items?${q}`);
      out.push(...page);
      if (page.length < pageSize) break;
    }
    return out.slice(0, max);
  }

  /** Username of the token's account. */
  async me(): Promise<string | undefined> {
    const body = await this.call(`/users/me`);
    return body.data?.username;
  }

  /** The actor owner's username. */
  async owner(): Promise<string | undefined> {
    const body = await this.call(`/acts/${this.actorId}`);
    return body.data?.username;
  }

  /** Current pay-per-event prices of the actor (USD per event). */
  async prices(): Promise<Record<string, number>> {
    const body = await this.call(`/acts/${this.actorId}`);
    const infos: any[] = body.data?.pricingInfos ?? [];
    const now = Date.now();
    const current = infos
      .filter((p) => p.pricingModel === "PAY_PER_EVENT" && Date.parse(p.startedAt ?? 0) <= now)
      .at(-1);
    const events = current?.pricingPerEvent?.actorChargeEvents ?? {};
    const out: Record<string, number> = {};
    for (const [name, e] of Object.entries<any>(events)) {
      if (typeof e?.eventPriceUsd === "number") out[name] = e.eventPriceUsd;
    }
    return out;
  }
}
