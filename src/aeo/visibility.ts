/** From the answers to each business's visibility: named in how many, who is named instead, and what the engines read. */

import type { Lead } from "../leads.js";
import { answerText, hostOf, namedIn, type AnswerRow, type Named } from "./answers.js";
import { tradeFit } from "./trade.js";
import { matcher, matchNamed, maybeIn, mentionedIn, normName, streetKey, type Tier } from "./match.js";

/** 95% Wilson interval of k in n. */
export function wilson(k: number, n: number): [number, number] {
  if (!n) return [0, 1];
  const z = 1.96;
  const p = k / n;
  const d = 1 + (z * z) / n;
  const mid = (p + (z * z) / (2 * n)) / d;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, Math.round((mid - half) * 1000) / 1000), Math.min(1, Math.round((mid + half) * 1000) / 1000)];
}

export interface Visibility {
  /** named: in at least one answer; unclear: an answer names something that may be it (a generic name, another branch); left_out: neither */
  status: "named" | "unclear" | "left_out";
  named_in: number;
  answers: number; // the ones that name any business
  ci95: [number, number];
  engines: Record<string, { named: number; answers: number }>;
  tier: Tier | null; // the surest match
  cited_in: number; // answers that cite its own site
  evidence: string[]; // saved answers that name it
}

export interface Winner {
  name: string;
  named_in: number;
  id: string | null; // when it's on the list
  rating: number | null;
  reviews: number | null;
  engines: string[];
  tier: Tier | null; // how sure the match is; null: not on the list, the name is the answer's own
  evidence: string | null; // a saved answer that names it
}

export interface Report {
  asked: number;
  failed: number;
  without_businesses: number; // answered, but naming none (or no Overview shown)
  answers: number;
  by_engine: Record<string, { asked: number; failed: number; answers: number }>;
  businesses: Map<string, Visibility>;
  fit: Map<string, number>; // how surely each business does this trade (trade.ts)
  winners: Winner[];
  sources: { site: string; answers: number; cited: number; example: string; title: string | null }[];
  asked_at: string | null;
}

const shotOf = (row: AnswerRow): string | null => row.evidence?.urls?.image ?? row.evidence?.urls?.html ?? null;

/** The same business in two entries of the answers. */
function sameNamed(a: Named, b: Named): boolean {
  const sa = streetKey(a.address);
  const sb = streetKey(b.address);
  if (normName(a.name) === normName(b.name)) return !sa || !sb || sa === sb;
  const [x, y] = [normName(a.name), normName(b.name)].sort((p, q) => p.length - q.length);
  const first = (s: string) => s.replace(/^(?:dr|the) /, "").split(" ")[0]; // two doctors in one building both start with "Dr."
  return !!sa && sa === sb && (y.includes(x) || first(x) === first(y));
}

export function visibility(leads: Lead[], rows: AnswerRow[], niche: string, place: string): Report {
  const m = matcher(leads, niche, place);
  const businesses = new Map<string, Visibility>(leads.map((l) => [l.id, { status: "left_out", named_in: 0, answers: 0, ci95: [0, 1], engines: {}, tier: null, cited_in: 0, evidence: [] }]));
  const byEngine: Report["by_engine"] = {};
  const winners: { entry: Named; id: string | null; n: number; engines: Set<string>; name: string; tier: Tier | null; evidence: string | null }[] = [];
  const sources = new Map<string, { answers: number; cited: number; example: string; title: string | null }>();
  const winnerHosts = new Set<string>();
  const leadSites = new Set(leads.map((l) => l.domain).filter(Boolean) as string[]);
  const byId = new Map(leads.map((l) => [l.id, l]));
  let failed = 0;
  let without = 0;
  let answers = 0;

  for (const row of rows) {
    const eng = (byEngine[row.engine] ??= { asked: 0, failed: 0, answers: 0 });
    eng.asked++;
    if (!row.ok || !row.answer) {
      failed++;
      eng.failed++;
      continue;
    }
    const entries = namedIn(row);
    const tiers = new Map<string, Tier>();
    const better = (id: string, t: Tier) => {
      const order: Tier[] = ["certain", "probable", "unclear"];
      const had = tiers.get(id);
      if (!had || order.indexOf(t) < order.indexOf(had)) tiers.set(id, t);
    };
    const here: { entry: Named; id: string | null }[] = [];
    let branch = false; // names a business, only not surely which one on the list
    for (const e of entries) {
      const found = matchNamed(m, e);
      for (const f of found) better(f.known.lead.id, f.tier);
      const hit = found.find((f) => f.tier !== "unclear");
      const dup = here.find((h) => (hit ? h.id === hit.known.lead.id : sameNamed(h.entry, e)));
      if (dup) {
        dup.id ??= hit?.known.lead.id ?? null;
        dup.entry = { ...e, ...Object.fromEntries(Object.entries(dup.entry).filter(([, v]) => v !== null)), hosts: [...new Set([...dup.entry.hosts, ...e.hosts])] } as Named;
      } else here.push({ entry: e, id: hit?.known.lead.id ?? null });
    }
    const sure = new Set([...tiers].filter(([, t]) => t !== "unclear").map(([id]) => id));
    for (const f of mentionedIn(m, answerText(row), sure)) {
      better(f.known.lead.id, f.tier);
      if (f.tier === "unclear" && f.known.own.size) branch = true;
      if (f.tier !== "unclear") here.push({ entry: { name: f.known.lead.name, address: null, phone: null, rating: null, reviews: null, hosts: [] }, id: f.known.lead.id });
    }
    for (const k of maybeIn(m, answerText(row), new Set(tiers.keys()))) better(k.lead.id, "unclear");
    if (!here.length && !branch) {
      without++;
      continue;
    }
    answers++;
    eng.answers++;
    for (const [id, t] of tiers) {
      const v = businesses.get(id)!;
      if (t === "unclear") {
        if (v.status === "left_out") v.status = "unclear";
        continue;
      }
      v.status = "named";
      v.named_in++;
      (v.engines[row.engine] ??= { named: 0, answers: 0 }).named++;
      if (v.tier !== "certain") v.tier = t;
      const shot = shotOf(row);
      if (shot && v.evidence.length < 3) v.evidence.push(shot);
    }
    for (const h of here) {
      const tier = h.id ? (tiers.get(h.id) ?? null) : null;
      const w = winners.find((x) => (h.id || x.id ? x.id === h.id : sameNamed(x.entry, h.entry)));
      for (const x of h.entry.hosts) winnerHosts.add(x);
      if (w) {
        w.n++;
        w.engines.add(row.engine);
        if (tier === "certain") w.tier = tier;
        w.evidence ??= shotOf(row);
        for (const k of ["address", "phone", "rating", "reviews"] as const) (w.entry as any)[k] ??= h.entry[k];
      } else winners.push({ entry: { ...h.entry }, id: h.id, n: 1, engines: new Set([row.engine]), name: h.id ? byId.get(h.id)!.name : h.entry.name, tier, evidence: shotOf(row) });
    }
    const seen = new Map<string, boolean>();
    for (const s of row.answer.sources ?? []) {
      const host = s.domain ?? hostOf(s.url);
      const site = s.site ?? host;
      if (!site || /(^|\.)google\.[a-z.]+$/.test(site)) continue;
      const cited = s.kind === "cited";
      for (const l of m.known) if (cited && l.domain && !seen.has(site) && (host === l.domain || host?.endsWith(`.${l.domain}`))) businesses.get(l.lead.id)!.cited_in++;
      const had = sources.get(site) ?? { answers: 0, cited: 0, example: s.url, title: s.title ?? null };
      if (!seen.has(site)) had.answers++;
      if (cited && !seen.get(site)) had.cited++;
      had.title ??= s.title ?? null;
      seen.set(site, seen.get(site) || cited);
      sources.set(site, had);
    }
  }

  for (const v of businesses.values()) {
    v.answers = answers;
    v.ci95 = wilson(v.named_in, answers);
    for (const [e, c] of Object.entries(byEngine)) (v.engines[e] ??= { named: 0, answers: 0 }).answers = c.answers;
  }
  // a site that names its own business only isn't a source to pitch
  const ownSite = (site: string) => leadSites.has(site) || [...winnerHosts].some((h) => h === site || h.endsWith(`.${site}`)) || winners.some((w) => {
    const bare = site.split(".")[0].replace(/[^a-z0-9]/g, "");
    const name = normName(w.name).replace(/ /g, "");
    return bare.length >= 6 && (name.includes(bare) || bare.includes(name));
  });
  return {
    asked: rows.length,
    failed,
    without_businesses: without,
    answers,
    by_engine: byEngine,
    businesses,
    fit: tradeFit(leads, niche, new Set([...businesses].filter(([, v]) => v.status === "named").map(([id]) => id))),
    winners: winners
      .sort((a, b) => b.n - a.n || (b.entry.reviews ?? 0) - (a.entry.reviews ?? 0))
      .map((w) => {
        const l = w.id ? byId.get(w.id)! : null;
        return { name: w.name, named_in: w.n, id: w.id, rating: l?.rating ?? w.entry.rating, reviews: l?.review_count ?? w.entry.reviews, engines: [...w.engines], tier: w.tier, evidence: w.evidence };
      }),
    sources: [...sources.entries()].filter(([site]) => !ownSite(site)).map(([site, s]) => ({ site, ...s })).sort((a, b) => b.answers - a.answers || b.cited - a.cited),
    asked_at: rows.map((r) => r.answer?.asked_at).filter(Boolean).sort()[0] ?? null,
  };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[Math.floor((s.length - 1) / 2)] + s[Math.ceil((s.length - 1) / 2)]) / 2 : null;
};

/**
 * The strongest pitch: left out, though rated and reviewed at least like the
 * typical business the engines name (both medians, from Google Maps). Being
 * left out alone says little: most businesses are. Only those that do this trade.
 */
export function strongLeftOut(leads: Lead[], r: Report): { bar: { rating: number; reviews: number } | null; leads: Lead[] } {
  const named = leads.filter((l) => r.businesses.get(l.id)?.status === "named" && l.rating !== null && l.review_count !== null);
  if (named.length < 3) return { bar: null, leads: [] };
  const bar = { rating: median(named.map((l) => l.rating!))!, reviews: median(named.map((l) => l.review_count!))! };
  return {
    bar,
    leads: leads
      .filter((l) => r.businesses.get(l.id)?.status === "left_out" && r.fit.get(l.id)! >= 0.7 && (l.rating ?? 0) >= bar.rating && (l.review_count ?? 0) >= bar.reviews)
      .sort((a, b) => b.review_count! - a.review_count!),
  };
}
