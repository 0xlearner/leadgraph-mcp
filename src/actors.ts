/**
 * The Apify actors behind the tools, their run inputs, and cost
 * estimates from their pay-per-event prices (upper bounds). Only the actors'
 * public input fields are used (their input schemas are public on the Store).
 */

import { Apify, type FetchLike } from "./placegraph/apify.js";

export const ACTORS = {
  maps: "nextgensda~google-maps-full-suite",
  presence: "nextgensda~business-presence",
  linkedin: "nextgensda~linkedin-scraper",
  indeed: "nextgensda~indeed-jobs",
  glassdoor: "nextgensda~glassdoor-scraper",
  answers: "nextgensda~citescope-worker",
} as const;

export type ActorKey = keyof typeof ACTORS;

/** Used when an actor's live price list can't be read (USD per event). */
export const FALLBACK_PRICES: Record<ActorKey, Record<string, number>> = {
  maps: {
    "apify-actor-start": 0.001, // per GB of run memory
    place_scraped: 0.002,
    grid_cell_searched: 0.003,
  },
  presence: {
    "apify-actor-start": 0.001,
    "website-scanned": 0.003,
    "social-profile": 0.004,
  },
  linkedin: {
    "apify-actor-start": 0.002, // per GB of run memory
    "search-start": 0.03,
    profile: 0.002,
    "profile-details": 0.002,
    company: 0.0025,
  },
  indeed: {
    "apify-actor-start": 0.001,
    job: 0.0001,
  },
  glassdoor: {
    "apify-actor-start": 0.001,
    "browser-start": 0.03, // once per run that reads company data
    company: 0.003,
    review: 0.001,
  },
  answers: {
    "answer-chatgpt": 0.015,
    "answer-google-ai-mode": 0.02,
    "answer-google-ai-overview": 0.015,
  },
};

export type EventCounts = Record<string, number>;

const cache = new Map<ActorKey, { at: number; prices: Record<string, number> }>();

export async function prices(token: string, actor: ActorKey, fetchImpl?: FetchLike): Promise<Record<string, number>> {
  const hit = cache.get(actor);
  if (hit && Date.now() - hit.at < 3_600_000) return hit.prices;
  try {
    const live = await new Apify(token, fetchImpl, ACTORS[actor]).prices();
    if (Object.keys(live).length) {
      const merged = { ...FALLBACK_PRICES[actor], ...live };
      cache.set(actor, { at: Date.now(), prices: merged });
      return merged;
    }
  } catch {
    // fall back below
  }
  return FALLBACK_PRICES[actor];
}

export function cost(counts: EventCounts, p: Record<string, number>): number {
  let usd = 0;
  for (const [event, n] of Object.entries(counts)) usd += (p[event] ?? 0) * n;
  return Math.round(usd * 10_000) / 10_000;
}

/** Start events for one run of `memoryMb` (charged per GB by Maps and LinkedIn, at least one). */
export function starts(memoryMb: number): number {
  return Math.max(1, Math.ceil(memoryMb / 1024));
}

// ---- run inputs -----------------------------------------------------------------------

export interface MapsSearch {
  query: string;
  location: string;
  maxPlaces: number;
  grid?: { radiusKm: number; cellKm: number; maxCells: number };
  requireWebsite: boolean;
  language?: string;
}

export function mapsInput(s: MapsSearch): Record<string, unknown> {
  const input: Record<string, unknown> = {
    mode: "search",
    searchQuery: s.query,
    location: s.location,
    maxResults: s.maxPlaces,
    scrapePlaceDetails: true,
    requireWebsite: s.requireWebsite,
    language: s.language ?? "en",
  };
  if (s.grid) {
    Object.assign(input, {
      enableGridSearch: true,
      gridSearchRadiusKm: s.grid.radiusKm,
      gridCellSizeKm: s.grid.cellKm,
      gridMaxCells: s.grid.maxCells,
    });
  }
  return input;
}

export function mapsEvents(s: MapsSearch, memoryMb: number): EventCounts {
  return {
    "apify-actor-start": starts(memoryMb),
    place_scraped: s.maxPlaces,
    ...(s.grid ? { grid_cell_searched: s.grid.maxCells } : {}),
  };
}

export interface AnswersPlan {
  prompts: string[];
  engines: string[];
  runs: number;
  country: string;
}

/** One task per prompt, engine and run; a failed answer isn't charged. Screenshots are free. */
export function answersInput(p: AnswersPlan): Record<string, unknown> {
  const tasks = [];
  for (let run = 1; run <= p.runs; run++) for (const engine of p.engines) for (const prompt of p.prompts) tasks.push({ prompt, engine, country: p.country, hl: "en", run });
  return { tasks, evidence: true };
}

export function answersEvents(p: Pick<AnswersPlan, "engines" | "runs"> & { prompts: number }): EventCounts {
  return Object.fromEntries(p.engines.map((e) => [`answer-${e}`, p.prompts * p.runs]));
}

export interface PresenceBusiness {
  id: string;
  name?: string;
  website?: string;
  socials?: string[];
  city?: string;
}

export const PLATFORMS = ["instagram", "facebook", "tiktok", "youtube"] as const;
export type Platform = (typeof PLATFORMS)[number];

export function presenceInput(
  businesses: PresenceBusiness[],
  opts: { platforms: Platform[]; personalEmails: boolean; facebookCadence: boolean },
): Record<string, unknown> {
  return {
    businesses,
    platforms: opts.platforms,
    readContactPage: true,
    readTeamPage: true,
    includePeople: true,
    includePersonalEmails: opts.personalEmails,
    facebookCadence: opts.facebookCadence,
    maxBusinesses: businesses.length,
  };
}

export function presenceEvents(n: number, platforms: number): EventCounts {
  return { "apify-actor-start": 1, "website-scanned": n, "social-profile": n * platforms };
}

export interface LinkedInPlanInput {
  companyUrls: string[];
  profileUrls?: string[];
  queries: string[];
  peoplePerCompany: number;
  resultsPerQuery: number;
}

/** Searches need Chrome (2 GB+); URL-only runs fit in 512 MB. */
export function linkedinMemory(plan: LinkedInPlanInput): number {
  return plan.queries.length ? 4096 : 512;
}

export function linkedinMaxRows(plan: LinkedInPlanInput): number {
  return plan.companyUrls.length * (1 + plan.peoplePerCompany) + (plan.profileUrls?.length ?? 0) + plan.queries.length * plan.resultsPerQuery;
}

export function linkedinInput(plan: LinkedInPlanInput): Record<string, unknown> {
  return {
    startUrls: [...plan.companyUrls, ...(plan.profileUrls ?? [])].map((url) => ({ url })),
    googleQueries: plan.queries,
    includeCompanyPeople: plan.peoplePerCompany,
    maxPagesPerQuery: 1,
    maxResultsPerQuery: plan.resultsPerQuery,
    scrapeDetails: true,
    strictLocation: false,
    maxItems: Math.max(1, linkedinMaxRows(plan)),
  };
}

export function linkedinEvents(plan: LinkedInPlanInput): EventCounts {
  const profiles = plan.companyUrls.length * plan.peoplePerCompany + (plan.profileUrls?.length ?? 0) + plan.queries.length * plan.resultsPerQuery;
  return {
    "apify-actor-start": starts(linkedinMemory(plan)),
    ...(plan.queries.length ? { "search-start": 1 } : {}),
    company: plan.companyUrls.length,
    profile: profiles,
    "profile-details": profiles,
  };
}
