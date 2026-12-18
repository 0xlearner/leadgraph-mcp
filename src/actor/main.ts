/** Entry point on Apify: input, storage, status and charging over its REST API. */

import { InputError, run, type Platform } from "./run.js";

const API = "https://api.apify.com/v2";
const env = (k: string) => process.env[k] ?? "";

async function api(path: string, init: RequestInit = {}): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const last = attempt === 4;
    try {
      const res = await fetch(`${API}${path}`, { ...init, headers: { authorization: `Bearer ${env("APIFY_TOKEN")}`, "content-type": "application/json", ...(init.headers ?? {}) } });
      if (last || (res.status < 500 && res.status !== 429)) return res;
    } catch (err) {
      if (last) throw err;
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
}

async function ok(path: string, init?: RequestInit): Promise<Response> {
  const res = await api(path, init);
  if (!res.ok) throw new Error(`Apify API ${res.status} on ${path.split("?")[0]}`);
  return res;
}

const runId = env("ACTOR_RUN_ID");
const store = `/key-value-stores/${env("ACTOR_DEFAULT_KEY_VALUE_STORE_ID")}/records`;

async function setStatus(message: string, terminal = false): Promise<void> {
  console.log(message);
  await api(`/actor-runs/${runId}`, { method: "PUT", body: JSON.stringify({ runId, statusMessage: message.slice(0, 900), isStatusMessageTerminal: terminal }) }).catch(() => undefined);
}

const platform: Platform = {
  token: env("APIFY_TOKEN"),
  deadline: Date.parse(env("ACTOR_TIMEOUT_AT")) || undefined,
  async get(key) {
    const res = await api(`${store}/${key}`);
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`Apify API ${res.status} reading ${key}`);
    return res.json();
  },
  async set(key, value, contentType = "application/json; charset=utf-8") {
    await ok(`${store}/${key}`, { method: "PUT", headers: { "content-type": contentType }, body: typeof value === "string" ? value : JSON.stringify(value) });
  },
  async push(rows) {
    if (rows.length) await ok(`/datasets/${env("ACTOR_DEFAULT_DATASET_ID")}/items`, { method: "POST", body: JSON.stringify(rows) });
  },
  status: (message) => setStatus(message),
  async charge(event) {
    const { data } = (await (await ok(`/actor-runs/${runId}`)).json()) as any;
    if (!data.pricingInfo?.pricingPerEvent?.actorChargeEvents?.[event]) return;
    const res = await api(`/actor-runs/${runId}/charge`, { method: "POST", headers: { "idempotency-key": `${runId}-${event}` }, body: JSON.stringify({ eventName: event, count: 1 }) });
    if (!res.ok) console.error(`charging ${event} failed: ${res.status}`);
  },
};

try {
  await run(platform);
} catch (err) {
  await setStatus(`${err instanceof InputError ? "Check the input: " : ""}${(err as Error).message}`, true);
  process.exitCode = 1;
}
