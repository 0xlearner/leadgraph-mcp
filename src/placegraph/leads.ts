// Vendored from placegraph-mcp (https://github.com/0xlearner/placegraph-mcp, Apache-2.0),
// src/leads.ts at 8739496dc508d6b2d41d3ed6ee151e1087d0a5c0. Same author and license; copied rather than depended
// on so leadgraph installs from npm alone (a GitHub dependency broke builds
// that can't reach GitHub, e.g. Glama's). Keep in sync by hand.

/** Territory leads: who is in the area, which leads to enrich, how they compare to their PAS competitors. */

import { categoriesOf, compactPlace, median, round, type Place } from "./util.js";

export type LeadPick = "lowest_rated" | "most_reviewed" | "no_website" | "fewest_reviews";

export function territorySummary(rows: Place[]) {
  const cats = new Map<string, number>();
  for (const r of rows) {
    const c = r.category ?? "unknown";
    cats.set(c, (cats.get(c) ?? 0) + 1);
  }
  const rated = rows.filter((r) => typeof r.rating === "number");
  const bucket = (r: number) => (r < 4 ? "<4.0" : r < 4.5 ? "4.0-4.4" : r < 4.8 ? "4.5-4.7" : "4.8+");
  const ratings: Record<string, number> = { "<4.0": 0, "4.0-4.4": 0, "4.5-4.7": 0, "4.8+": 0 };
  for (const r of rated) ratings[bucket(r.rating!)]++;
  return {
    places: rows.length,
    grid_cells: new Set(rows.map((r) => r.gridCell).filter(Boolean)).size || null,
    top_categories: [...cats.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12)
      .map(([category, count]) => ({ category, count })),
    with_phone: rows.filter((r) => r.phone).length,
    with_website: rows.filter((r) => r.website).length,
    ratings,
    median_rating: round(median(rated.map((r) => r.rating!)), 2),
  };
}

export function pickLeads(
  rows: Place[],
  opts: { pick: LeadPick; n: number; minReviews: number; categories?: string[] },
): Place[] {
  const want = new Set((opts.categories ?? []).map((c) => c.toLowerCase()));
  let pool = rows.filter((r) => !want.size || categoriesOf(r).some((c) => want.has(c)));
  switch (opts.pick) {
    case "lowest_rated":
      pool = pool
        .filter((r) => typeof r.rating === "number" && (r.review_count ?? 0) >= opts.minReviews)
        .sort((a, b) => a.rating! - b.rating! || (b.review_count ?? 0) - (a.review_count ?? 0));
      break;
    case "most_reviewed":
      pool = pool.filter((r) => r.review_count).sort((a, b) => b.review_count! - a.review_count!);
      break;
    case "fewest_reviews":
      pool = pool
        .filter((r) => (r.review_count ?? 0) >= opts.minReviews)
        .sort((a, b) => (a.review_count ?? 0) - (b.review_count ?? 0));
      break;
    case "no_website":
      pool = pool.filter((r) => !r.website).sort((a, b) => (b.review_count ?? 0) - (a.review_count ?? 0));
      break;
  }
  return pool.slice(0, opts.n);
}

export interface ScoredLead {
  lead: Record<string, unknown>;
  competitors: Record<string, unknown>[];
  competitors_in_category: number;
  competitor_median_rating: number | null;
  competitor_median_reviews: number | null;
  rating_gap: number | null; // competitors' median rating minus the lead's (stars; > 0 = lead is behind)
  review_share: number | null; // lead's reviews / competitors' median reviews
  outreach_score: number | null;
}

/**
 * outreach_score (0-100): how far the lead trails the places customers compare
 * it with. 70 points for the rating gap (0.5 stars or more = full), 30 for
 * review volume (half the competitors' median or less = full).
 */
export function scoreLead(lead: Place, leadCategories: Set<string>): ScoredLead {
  const pas = lead.people_also_search ?? [];
  const inCat = pas.filter((p) => p.category && leadCategories.has(p.category.toLowerCase()));
  const basis = inCat.length >= 3 ? inCat : pas;
  const medRating = median(basis.map((p) => p.rating ?? NaN));
  const medReviews = median(basis.map((p) => p.review_count ?? NaN));
  const gap = medRating !== null && typeof lead.rating === "number" ? medRating - lead.rating : null;
  const share = medReviews && lead.review_count != null ? lead.review_count / medReviews : null;
  let score: number | null = null;
  if (gap !== null) {
    const ratingPart = 70 * Math.max(0, Math.min(1, gap / 0.5));
    const reviewPart = share === null ? 0 : 30 * Math.max(0, Math.min(1, (1 - share) / 0.5));
    score = Math.round(ratingPart + reviewPart);
  }
  return {
    lead: compactPlace(lead),
    competitors: pas.map((p) => ({
      ...compactPlace(p),
      in_category: !!(p.category && leadCategories.has(p.category.toLowerCase())),
    })),
    competitors_in_category: inCat.length,
    competitor_median_rating: round(medRating, 2),
    competitor_median_reviews: medReviews,
    rating_gap: round(gap, 2),
    review_share: round(share, 2),
    outreach_score: score,
  };
}
