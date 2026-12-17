/**
 * Storage on the caller's own Apify account: imported contacts go in a private
 * unnamed dataset, so a job id carries its id instead of people's details.
 * Apify deletes unnamed storages after the plan's retention period. Account
 * monitors keep their snapshots in one named key-value store.
 */

import { ApifyError, type FetchLike } from "../placegraph/apify.js";

export const MONITOR_STORE = "leadgraph-account-monitors";
const API = "https://api.apify.com/v2";

export class Storage {
  constructor(
    private readonly token: string,
    private readonly fetchImpl: FetchLike,
  ) {
    if (!token) throw new ApifyError(401, "No Apify API token. Set APIFY_TOKEN (console.apify.com/settings/integrations).");
  }

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.fetchImpl(`${API}${path}`, {
      ...init,
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
    });
    if (!res.ok && res.status !== 404) throw new ApifyError(res.status, `Apify storage ${res.status}`);
    return res;
  }

  /** A new private dataset holding `items`; returns its id. */
  async saveItems(items: unknown[]): Promise<string> {
    const made = await this.call("/datasets", { method: "POST" });
    if (!made.ok) throw new ApifyError(made.status, "Apify wouldn't create a dataset.");
    const id = ((await made.json()) as { data: { id: string } }).data.id;
    const put = await this.call(`/datasets/${id}/items`, { method: "POST", body: JSON.stringify(items) });
    if (!put.ok) throw new ApifyError(put.status, "Apify wouldn't store the rows.");
    return id;
  }

  // ---- monitors: one named key-value store, kept until the caller deletes it ----

  private storeId: Promise<string> | null = null;

  private store(): Promise<string> {
    this.storeId ??= this.call(`/key-value-stores?name=${MONITOR_STORE}`, { method: "POST" })
      .then((r) => r.json())
      .then((b: any) => b.data.id as string);
    return this.storeId;
  }

  async read<T>(key: string): Promise<T | null> {
    const res = await this.call(`/key-value-stores/${await this.store()}/records/${key}`);
    return res.status === 404 ? null : ((await res.json()) as T);
  }

  /** Another tool's record in a named store on this account; never creates the store. */
  async readFrom<T>(username: string, store: string, key: string): Promise<T | null> {
    const res = await this.call(`/key-value-stores/${encodeURIComponent(`${username}~${store}`)}/records/${encodeURIComponent(key)}`);
    return res.status === 404 ? null : ((await res.json()) as T);
  }

  async write(key: string, value: unknown): Promise<void> {
    const res = await this.call(`/key-value-stores/${await this.store()}/records/${key}`, { method: "PUT", body: JSON.stringify(value) });
    if (!res.ok) throw new ApifyError(res.status, "Apify wouldn't save the monitor.");
  }
}
