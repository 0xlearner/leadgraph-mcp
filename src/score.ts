/**
 * The lead sheet: one row per business, from the lead, its presence row and
 * its people. Scores are simple, documented weighted sums (README "Scores");
 * the evidence for every part is in the row.
 */

import type { AiRow } from "./aeo/pitch.js";
import type { Lead } from "./leads.js";
import type { Person, PresenceAccount, PresenceRow, Resolved } from "./people.js";

export type Focus = "social_agency" | "web_agency" | "b2b_sales" | "reputation" | "aeo_agency";
export const FOCUSES: Focus[] = ["social_agency", "web_agency", "b2b_sales", "reputation", "aeo_agency"];

const USABLE = new Set(["mutual", "website"]); // accounts that are the business's own
const DEAD = new Set(["not_found", "server_error", "dns_failed", "tls_broken", "timeout", "unreachable", "parked"]);

export interface SheetRow {
  id: string;
  name: string;
  category: string | null;
  city: string | null;
  address: string | null;
  rating: number | null;
  review_count: number | null;
  website: string | null;
  website_status: string | null; // null: not checked yet
  phone: string | null;
  emails: { address: string; kind: string; source: string }[];
  personal_emails_withheld: number;
  accounts: Record<string, { url: string; tier: string | null; followers: number | null; days_since_last_post: number | null; posts_90d: number | null; status: string }>;
  decision_maker: Person | null;
  people: Person[];
  linkedin_companies: { url: string; verified: boolean; size?: string }[];
  presence_score: number | null;
  contactability: number;
  lead_score: number;
  flags: string[];
  checked: { presence: boolean; people: boolean };
  rating_gap?: number | null;
  /** after check_ai_visibility */
  ai?: AiRow;
}

/** Share of businesses in the batch that have a usable account on each platform. */
export function peerUse(rows: PresenceRow[]): Record<string, number> {
  const out: Record<string, number> = {};
  const n = rows.length || 1;
  for (const p of ["instagram", "facebook", "tiktok", "youtube"]) {
    out[p] = rows.filter((r) => (r.accounts ?? []).some((a) => a.platform === p && a.status === "ok" && USABLE.has(a.tier ?? ""))).length / n;
  }
  return out;
}

function activity(a: PresenceAccount): number {
  const d = a.daysSinceLastPost;
  if (a.status !== "ok" || d === null || d === undefined) return 0;
  return d <= 30 ? 1 : d <= 90 ? 0.5 : 0;
}

/**
 * presence_score 0-100: each platform weighted by how many peers in the batch
 * use it (at least 0.1); a platform counts 1 when the business's own account
 * posted in the last 30 days, 0.5 in 90 days, 0 otherwise or when missing.
 */
export function presenceScore(row: PresenceRow, use: Record<string, number>): number {
  let num = 0;
  let den = 0;
  for (const [platform, share] of Object.entries(use)) {
    const w = Math.max(0.1, share);
    den += w;
    const own = (row.accounts ?? []).filter((a) => a.platform === platform && USABLE.has(a.tier ?? ""));
    num += w * Math.max(0, ...own.map(activity));
  }
  return den ? Math.round((100 * num) / den) : 0;
}

const TIER_VALUE: Record<string, number> = { verified: 1, probable: 0.7, possible: 0 };

/** contactability 0-100: a business email (50), a phone (20), a decision-maker (30 x tier). */
/** "mailto:%20info@acme.test" on a site comes as "%20info@acme.test". */
export const cleanEmail = (a: string) => a.replace(/%20/g, " ").trim();

export function contactability(emails: SheetRow["emails"], phone: string | null, dm: Person | null): number {
  return Math.round(50 * (emails.length ? 1 : 0) + 20 * (phone ? 1 : 0) + 30 * (dm ? TIER_VALUE[dm.tier] : 0));
}

/**
 * lead_score 0-100 by focus (the weights are the README's):
 * - social_agency: 55 x (1 - presence/100) + 25 x has email + 20 x decision-maker tier;
 *   businesses with no website and no accounts score 0 (nothing to manage).
 * - web_agency: 60 x website problem (dead/no website 1, unreadable 0.7, no email 0.5)
 *   + 20 x phone + 20 x decision-maker tier.
 * - b2b_sales: 50 x decision-maker tier (x1.2 when a decision-maker role, capped) + 30 x email + 20 x phone.
 * - reputation: 60 x rating gap to competitors (0.5 stars = full; without competitors,
 *   4.7 minus own rating over 0.7) + 20 x email + 20 x decision-maker tier.
 * - aeo_agency: 60 x AI opportunity (left out 1, named less than the most named up to 0.5,
 *   unclear 0; times its rating and reviews against the typical named business)
 *   + 20 x email + 20 x decision-maker tier; 0 without an opportunity.
 */
export function leadScore(focus: Focus, r: Omit<SheetRow, "lead_score">): number {
  const dm = r.decision_maker ? TIER_VALUE[r.decision_maker.tier] : 0;
  const email = r.emails.length ? 1 : 0;
  const phone = r.phone ? 1 : 0;
  let s = 0;
  switch (focus) {
    case "social_agency": {
      const nothing = !r.website && !Object.keys(r.accounts).length;
      s = nothing ? 0 : 55 * (1 - (r.presence_score ?? 100) / 100) + 25 * email + 20 * dm;
      break;
    }
    case "web_agency": {
      const st = r.website_status;
      const problem = !r.website || (st && DEAD.has(st)) ? 1 : st === "refused" || st === "challenge" ? 0.7 : st === "ok" && !email ? 0.5 : 0;
      s = 60 * problem + 20 * phone + 20 * dm;
      break;
    }
    case "b2b_sales": {
      const boost = r.decision_maker?.decision_maker === "yes" ? 1.2 : 1;
      s = 50 * Math.min(1, dm * boost) + 30 * email + 20 * phone;
      break;
    }
    case "reputation": {
      const gap = r.rating_gap ?? (r.rating !== null ? 4.7 - r.rating : null);
      const part = gap === null ? 0 : Math.max(0, Math.min(1, gap / (r.rating_gap !== undefined && r.rating_gap !== null ? 0.5 : 0.7)));
      s = 60 * part + 20 * email + 20 * dm;
      break;
    }
    case "aeo_agency": {
      const part = r.ai?.opportunity ?? 0;
      s = part ? 60 * part + 20 * email + 20 * dm : 0;
      break;
    }
  }
  return Math.round(Math.max(0, Math.min(100, s)));
}

const DM_RANK = { yes: 0, likely: 1, unknown: 2, no: 3 };
const TIER_RANK = { verified: 0, probable: 1, possible: 2 };

/**
 * The person to contact: verified or probable, not staff; a confirmed
 * decision-maker role first (an operations director over a "Dr" of unknown
 * standing), then the stronger tier.
 */
export function bestDecisionMaker(people: Person[]): Person | null {
  const pool = people.filter((p) => p.tier !== "possible" && p.decision_maker !== "no");
  pool.sort((a, b) => DM_RANK[a.decision_maker] - DM_RANK[b.decision_maker] || TIER_RANK[a.tier] - TIER_RANK[b.tier]);
  return pool[0] ?? null;
}

export function buildSheet(
  leads: Lead[],
  presence: Map<string, PresenceRow> | null,
  resolved: Resolved | null,
  focus: Focus,
  ai: Map<string, AiRow> | null = null,
): SheetRow[] {
  const use = presence ? peerUse([...presence.values()]) : {};
  return leads.map((lead) => {
    const p = presence?.get(lead.id) ?? null;
    const people = resolved?.people.get(lead.id) ?? [];
    const dm = bestDecisionMaker(people);
    const emails = (p?.emails ?? []).map((e) => ({ address: cleanEmail(e.address), kind: e.kind, source: e.source }));
    const phone = lead.phone ?? p?.phones?.[0] ?? null;
    const accounts: SheetRow["accounts"] = {};
    for (const a of p?.accounts ?? []) {
      accounts[a.platform] = {
        url: a.url,
        tier: a.tier,
        followers: a.followers ?? null,
        days_since_last_post: a.daysSinceLastPost ?? null,
        posts_90d: a.posts90d ?? null,
        status: a.status,
      };
    }
    const flags = [...(p?.flags ?? [])];
    if (resolved && !dm) flags.push("no_decision_maker_found");
    if (typeof lead.rating_gap === "number" && lead.rating_gap >= 0.2) flags.push("rating_below_competitors");
    for (const [platform, share] of Object.entries(use)) {
      if (p && share >= 0.3 && !accounts[platform]) flags.push(`no_${platform}_while_${Math.round(share * 100)}pct_of_peers_have_one`);
    }
    const a = ai?.get(lead.id);
    if (a) flags.push(...a.flags);
    const base: Omit<SheetRow, "lead_score"> = {
      id: lead.id,
      name: lead.name,
      category: lead.category,
      city: lead.city,
      address: lead.address,
      rating: lead.rating,
      review_count: lead.review_count,
      website: lead.website,
      website_status: p ? (p.website?.status ?? (lead.website ? null : "no_website")) : null,
      phone,
      emails,
      personal_emails_withheld: p?.personalEmailsWithheld ?? 0,
      accounts,
      decision_maker: dm,
      people,
      linkedin_companies: resolved?.companies.get(lead.id) ?? [],
      presence_score: p ? presenceScore(p, use) : null,
      contactability: contactability(emails, phone, dm),
      flags,
      checked: { presence: !!p, people: !!resolved },
      ...(lead.rating_gap !== undefined ? { rating_gap: lead.rating_gap } : {}),
      ...(a ? { ai: a } : {}),
    };
    return { ...base, lead_score: leadScore(focus, base) };
  });
}
