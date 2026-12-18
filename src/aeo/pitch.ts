/** Who to pitch AI visibility to: each business's standing, the competitor named instead, and one honest sentence. */

import { coreName, type Lead } from "../leads.js";
import { hostOf } from "./answers.js";
import { normName } from "./match.js";
import { MIN_ANSWERS } from "./report.js";
import { strongLeftOut, type Report, type Visibility, type Winner } from "./visibility.js";

export interface AiRow {
  /** unknown: too few answers named any business */
  status: Visibility["status"] | "unknown";
  named_in: number;
  answers: number;
  ci95: [number, number];
  engines: string[]; // the ones that name it
  match: Visibility["tier"];
  cited_in: number;
  /** 1 does this trade, 0.9 very likely, 0.5 a sideline or can't tell, 0 another trade */
  trade_fit: number;
  /** 0-1: how much of a case there is (does this trade, left out or rarely named, though as strong as the ones named) */
  opportunity: number;
  top_competitor: { name: string; named_in: number; rating: number | null; reviews: number | null } | null;
  /** on the list (its figures are Google's, not the answer's), named at least twice, with a lower or equal rating and at least a fifth fewer reviews than this business */
  weaker_competitor: { name: string; named_in: number; rating: number; reviews: number } | null;
  sites_to_be_on: string[];
  evidence: string | null; // a saved answer: one that names it, or else the competitor
  asked_at: string | null;
  pitch_line: string | null;
  flags: string[];
}

const ENGINE_NAMES: Record<string, string> = { chatgpt: "ChatGPT", "google-ai-mode": "Google AI Mode", "google-ai-overview": "Google AI Overviews" };

const list = (xs: string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

function day(iso: string | null): string | null {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" }) : null;
}

const LOCATION_PAGE = /\/(?:(?:[\w-]+-)?locations?|find-a-[\w-]+|service-areas?|clinics?|venues?|our-providers|providers?|physicians?|(?:our-?)?doctors?|pcg|branch(?:es)?|stores?)\/[^/?#]/i;

/**
 * Likely a branch of a larger group, where nobody local decides: its website is
 * one page of a bigger site, or three listings or more share that site or a phone
 * number (a health system's doctors, each listed with the same front desk). A hint only.
 */
export function groupLocations(leads: Lead[]): Set<string> {
  const n = new Map<string, number>();
  const keys = (l: Lead) => [l.domain, l.phone?.replace(/\D/g, "").slice(-9)].filter((k): k is string => !!k);
  for (const l of leads) for (const k of keys(l)) n.set(k, (n.get(k) ?? 0) + 1);
  return new Set(leads.filter((l) => LOCATION_PAGE.test(l.website ?? "") || keys(l).some((k) => n.get(k)! >= 3)).map((l) => l.id));
}

/** 0-1: rating and reviews against the typical named business (both at least as good = 1). */
export function strength(l: Lead, bar: { rating: number; reviews: number } | null): number {
  if (!bar || l.rating === null || l.review_count === null) return 0.3; // unknown: no case, no rejection
  const rating = Math.max(0, 1 - Math.max(0, bar.rating - l.rating) / 0.5);
  const reviews = bar.reviews ? Math.min(1, l.review_count / bar.reviews) : 1;
  return rating * reviews;
}

export function aiRows(leads: Lead[], r: Report, params: Record<string, unknown>): Map<string, AiRow> {
  const enough = r.answers >= MIN_ANSWERS;
  const { bar } = strongLeftOut(leads, r);
  // a pitch names a competitor only when it's sure who that is
  const sure = r.winners.filter((w) => w.named_in >= 2 && (w.id === null || w.tier === "certain"));
  const sites = r.sources.filter((s) => s.answers >= 2).slice(0, 5).map((s) => s.site);
  const on = day(r.asked_at);
  const top = r.winners[0]?.named_in ?? 0;
  const groups = groupLocations(leads);
  const out = new Map<string, AiRow>();
  for (const l of leads) {
    const v = r.businesses.get(l.id)!;
    const name = normName(coreName(l.name));
    const others = sure.filter((w) => w.id !== l.id && normName(coreName(w.name)) !== name);
    const best = others[0] ?? null;
    const weaker = others.find((w) => w.id !== null && w.rating !== null && w.reviews !== null && l.rating !== null && l.review_count !== null && w.rating <= l.rating && w.reviews <= 0.8 * l.review_count) ?? null;
    const status = enough || v.status === "named" ? v.status : "unknown";
    const gap = !enough || status === "unclear" ? 0 : status === "left_out" ? 1 : Math.max(0, 1 - v.named_in / Math.max(top, 1)) / 2;
    const fit = r.fit.get(l.id) ?? 1;
    const s = strength(l, bar);
    const flags: string[] = [];
    if (fit === 0 && status !== "named") flags.push("ai_other_trade");
    else if (enough && status === "left_out") {
      if (bar && l.rating !== null && s >= 1 && fit >= 0.7) flags.push("ai_left_out_but_strong");
      if (weaker) flags.push("ai_names_a_weaker_competitor");
      if (v.cited_in) flags.push("ai_cites_but_does_not_name");
    }
    if (status === "unclear") flags.push("ai_match_unclear");
    if (groups.has(l.id)) flags.push("ai_group_location");
    out.set(l.id, {
      status,
      named_in: v.named_in,
      answers: v.answers,
      ci95: v.ci95,
      engines: Object.entries(v.engines).filter(([, c]) => c.named).map(([e]) => e),
      match: v.tier,
      cited_in: v.cited_in,
      trade_fit: fit,
      opportunity: Math.round(gap * s * (v.named_in ? 1 : fit) * 100) / 100,
      top_competitor: best && { name: best.name, named_in: best.named_in, rating: best.rating, reviews: best.reviews },
      weaker_competitor: weaker && { name: weaker.name, named_in: weaker.named_in, rating: weaker.rating!, reviews: weaker.reviews! },
      sites_to_be_on: sites,
      evidence: v.evidence[0] ?? (status === "left_out" ? (weaker ?? best)?.evidence : null) ?? null,
      asked_at: r.asked_at,
      pitch_line: enough && status !== "unclear" && status !== "unknown" && (fit > 0 || v.named_in) ? pitchLine(l, v, r, params, weaker ?? best, weaker !== null, on) : null,
      flags,
    });
  }
  return out;
}

/** Counts ("at least": a name dropped in passing may not be counted), date and engines only: never "you're not in ChatGPT". */
function pitchLine(l: Lead, v: Visibility, r: Report, params: Record<string, unknown>, rival: Winner | null, weaker: boolean, on: string | null): string {
  const prompts = (params.prompts as string[]) ?? [];
  const runs = Number(params.runs ?? 1);
  const engines = list(Object.entries(r.by_engine).filter(([, c]) => c.answers).map(([e]) => ENGINE_NAMES[e] ?? e));
  const asked = `${on ? `On ${on} we` : "We"} asked ${engines} ${prompts.length === 1 ? `"${prompts[0]}"` : `${prompts.length} questions like "${prompts[0]}"`}${runs > 1 ? `, ${runs === 2 ? "twice" : `${runs} times`} each` : ""}.`;
  const of = `Of the ${r.answers} answers that named businesses, `;
  const reviews = (w: { rating: number | null; reviews: number | null }) => `${w.rating!.toFixed(1)} stars from ${w.reviews!.toLocaleString("en-US")}`;
  const them = rival ? `at least ${rival.named_in} named ${coreName(rival.name)}${weaker ? ` (${reviews(rival)} Google reviews; ${coreName(l.name)} has ${reviews({ rating: l.rating, reviews: l.review_count })})` : ""}` : "";
  const you = v.named_in ? `at least ${v.named_in} named ${coreName(l.name)}` : `none named ${coreName(l.name)}`;
  return `${asked} ${of}${you}${them ? `${v.named_in ? " and" : ";"} ${them}` : ""}.`;
}

/** Left out of answers about their own trade, the best case first, one per company: what `pick: ai_left_out` takes. */
export function leftOutFirst(leads: Lead[], rows: Map<string, AiRow>): Lead[] {
  const seen = new Set<string>(); // two offices of one firm: same phone or same website host
  return leads
    .filter((l) => rows.get(l.id)?.status === "left_out" && rows.get(l.id)!.trade_fit > 0)
    .sort((a, b) => rows.get(b.id)!.opportunity - rows.get(a.id)!.opportunity || (b.review_count ?? 0) - (a.review_count ?? 0))
    .filter((l) => {
      const keys = [l.phone?.replace(/\D/g, "").slice(-9), hostOf(l.website ?? "")].filter((k): k is string => !!k);
      if (keys.some((k) => seen.has(k))) return false;
      for (const k of keys) seen.add(k);
      return true;
    });
}
