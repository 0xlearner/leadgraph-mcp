// Vendored from placegraph-mcp (https://github.com/0xlearner/placegraph-mcp, Apache-2.0),
// src/jobs.ts at 8739496dc508d6b2d41d3ed6ee151e1087d0a5c0. Same author and license; copied rather than depended
// on so leadgraph installs from npm alone (a GitHub dependency broke builds
// that can't reach GitHub, e.g. Glama's). Keep in sync by hand.

/**
 * Jobs are stateless: a job id encodes the Apify runs behind it and the tool's
 * parameters, so any server instance can answer for it. Nothing secret goes in.
 */

export type JobKind =
  | "competitor_graph"
  | "territory_leads"
  | "enrich_leads"
  | "site_selection"
  | "walk_times"
  | "review_responses";

export interface JobRun {
  id: string; // Apify run id
  ds: string; // its default dataset id
  role: string; // what the run is for: "seeds", "grid", "leads", "candidate", "route", "places"
  label?: string; // e.g. the candidate address or "origin -> destination"
}

export interface Job {
  v: 1;
  kind: JobKind;
  runs: JobRun[];
  params: Record<string, unknown>;
  createdAt: string;
  /** Jobs this one builds on (enrich_leads on territory_leads, walk_times on site_selection). */
  base?: Job;
}

const PREFIX = "pg1_";

function toBase64Url(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function encodeJob(job: Job): string {
  return PREFIX + toBase64Url(JSON.stringify(job));
}

export class BadJobId extends Error {}

export function decodeJob(id: string): Job {
  if (!id?.startsWith(PREFIX)) throw new BadJobId("Not a placegraph job id (they start with pg1_).");
  try {
    const job = JSON.parse(fromBase64Url(id.slice(PREFIX.length))) as Job;
    if (job.v !== 1 || !Array.isArray(job.runs)) throw new Error("shape");
    return job;
  } catch {
    throw new BadJobId("Malformed job id.");
  }
}

/** Every run of a job, its base jobs' runs included. */
export function allRuns(job: Job): JobRun[] {
  return [...(job.base ? allRuns(job.base) : []), ...job.runs];
}
