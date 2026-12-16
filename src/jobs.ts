/**
 * Jobs are stateless: a job id encodes its Apify runs, the step's parameters
 * and the job it builds on, so any server instance (any Worker isolate) can
 * answer for it. Nothing secret goes in. Each pipeline step is its own job:
 * businesses (-> ai_visibility) -> presence -> people, and contacts -> freshness (-> freshness_retry)
 * (-> replacements).
 */

import type { ActorKey } from "./actors.js";

export type JobKind = "businesses" | "presence" | "people" | "ai_visibility" | "contacts" | "freshness" | "freshness_retry" | "replacements" | "signals";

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
  /** contacts jobs only: the dataset (on the caller's account) holding the contacts */
  contacts?: string;
}

// lg2_: deflate-raw + base64url (100 imported rows: 21 KB as lg1_, 6.8 KB as
// lg2_; a three-step chain 915 -> 495 chars). lg1_ (plain JSON) still decodes.
const PLAIN = "lg1_";
const PACKED = "lg2_";

function toBase64Url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4);
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

async function pipe(bytes: Uint8Array<ArrayBuffer>, stream: CompressionStream | DecompressionStream): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
}

export async function encodeJob(job: Job): Promise<string> {
  const json = new TextEncoder().encode(JSON.stringify(job));
  return PACKED + toBase64Url(await pipe(json, new CompressionStream("deflate-raw")));
}

export class BadJobId extends Error {}

export async function decodeJob(id: string): Promise<Job> {
  const packed = id?.startsWith(PACKED);
  if (!packed && !id?.startsWith(PLAIN)) throw new BadJobId("Not a leadgraph job id (they start with lg2_ or lg1_).");
  try {
    let bytes = fromBase64Url(id.slice(4));
    if (packed) bytes = await pipe(bytes, new DecompressionStream("deflate-raw"));
    const job = JSON.parse(new TextDecoder().decode(bytes)) as Job;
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
