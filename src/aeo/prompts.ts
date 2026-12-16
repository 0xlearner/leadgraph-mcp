/** What to ask the engines about a trade in a place. Asked once per city, however long the lead list is. */

import type { Lead } from "../leads.js";

export const AI_ENGINES = ["chatgpt", "google-ai-mode", "google-ai-overview"] as const;
export type AiEngine = (typeof AI_ENGINES)[number];
export const DEFAULT_ENGINES: AiEngine[] = ["chatgpt", "google-ai-mode"];

/** The US ZIP codes most of the businesses are in. */
export function densestZips(leads: Lead[], n: number): string[] {
  const count = new Map<string, number>();
  for (const l of leads) {
    const zip = l.address?.match(/\b[A-Z]{2} (\d{5})(?:-\d{4})?\b/)?.[1];
    if (zip) count.set(zip, (count.get(zip) ?? 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([z]) => z);
}

/**
 * Five questions. No "affordable": it brings nonprofit clinics, not the
 * competition. Two are about a part of town: `areas`, or the
 * ZIP codes most of the businesses are in.
 */
export function buildPrompts(niche: string, place: string, leads: Lead[], areas: string[] = []): string[] {
  const n = niche.trim();
  const p = place.trim();
  const city = p.split(",")[0].trim();
  const near = (areas.length ? areas : densestZips(leads, 2)).slice(0, 3).map((a) => `${n} near ${a}, ${city}`);
  return [...new Set([`best ${n} in ${p}`, `top rated ${n} ${p.replace(/,/g, "")}`, `recommended ${n} in ${p}`, ...near, `trusted ${n} ${city}`, `who is a good ${n} in ${p}?`])].slice(0, Math.max(5, 3 + near.length));
}

const COUNTRIES: Record<string, string> = {
  "united states": "US", usa: "US", "united kingdom": "GB", uk: "GB", canada: "CA", australia: "AU", ireland: "IE", "new zealand": "NZ", germany: "DE", france: "FR",
  spain: "ES", italy: "IT", netherlands: "NL", india: "IN", singapore: "SG", "united arab emirates": "AE", "saudi arabia": "SA", pakistan: "PK", japan: "JP", mexico: "MX", brazil: "BR", "south africa": "ZA",
};

/** The market to ask from: the country most addresses end with, US when they don't say. */
export function countryOf(leads: Lead[]): string {
  const count = new Map<string, number>();
  for (const l of leads) {
    const code = COUNTRIES[l.address?.split(",").at(-1)?.trim().toLowerCase() ?? ""];
    if (code) count.set(code, (count.get(code) ?? 0) + 1);
  }
  return [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "US";
}
