/**
 * Jobs are stateless: a job id encodes its Apify runs, the step's parameters
 * and the job it builds on, so any server instance (any Worker isolate) can
 * answer for it. Nothing secret goes in. Each pipeline step is its own job:
 * businesses -> presence -> people.
 */

import type { ActorKey } from "./actors.js";

export type JobKind = "businesses" | "presence" | "people";

export interface JobRun {
  id: string; // Apify run id
  ds: string; // its default dataset id
  actor: ActorKey;
  role: string; // "search", "presence", "linkedin"
}

/** CRM rows imported with import_businesses (kept small: the id carries them). */
export interface ImportedRow {
  id?: string;
  name?: string;
  website?: string;
  phone?: string;
  address?: string;
  city?: string;
  category?: string;
}

export interface Job {
  v: 1;
  kind: JobKind;
  runs: JobRun[];
  params: Record<string, unknown>;
  createdAt: string;
  base?: Job;
  /** businesses jobs only: a placegraph job id, or imported rows */
  placegraph?: string;
  rows?: ImportedRow[];
}

const PREFIX = "lg1_";

function toBase64Url(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): string {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  const bin = atob(b64);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function encodeJob(job: Job): string {
  return PREFIX + toBase64Url(JSON.stringify(job));
}

export class BadJobId extends Error {}

export function decodeJob(id: string): Job {
  if (!id?.startsWith(PREFIX)) throw new BadJobId("Not a leadgraph job id (they start with lg1_).");
  try {
    const job = JSON.parse(fromBase64Url(id.slice(PREFIX.length))) as Job;
    if (job.v !== 1 || !Array.isArray(job.runs)) throw new Error("shape");
    return job;
  } catch {
    throw new BadJobId("Malformed job id.");
  }
}

/** The job of `kind` in this job's chain (itself or a base), if any. */
export function find(job: Job, kind: JobKind): Job | undefined {
  for (let j: Job | undefined = job; j; j = j.base) if (j.kind === kind) return j;
  return undefined;
}

export function allRuns(job: Job): JobRun[] {
  return [...(job.base ? allRuns(job.base) : []), ...job.runs];
}
