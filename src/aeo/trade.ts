/**
 * Does a business do the trade that was asked about? A Maps search for
 * "family lawyer" also returns criminal defence and injury firms; that AI
 * answers about family lawyers leave them out is no case at all (Phoenix,
 * 2026-12: 9 of the first 15 picked).
 */

import type { Lead } from "../leads.js";
import { normName } from "./match.js";

const SMALL = new Set(["best", "top", "good", "near", "the", "and", "for", "of", "in", "local", "emergency", "affordable", "cheap", "24", "hour"]);
/** Say little about which trade: used only when no other word is in any category. */
const BROAD = new Set(["lawyer", "lawyers", "attorney", "attorneys", "law", "firm", "doctor", "doctors", "contractor", "contractors", "company", "companies", "service", "services", "shop", "store", "clinic", "agency", "specialist", "repair", "office", "studio", "center"]);
const stem = (w: string) => w.slice(0, 4); // roofer, roofing; dentist, dental; plumber, plumbing
const has = (text: string, s: string) => normName(text).split(" ").some((w) => w.startsWith(s));

/**
 * 0-1 for each business. 1: its main Google category or its name says the
 * trade; 0.9: another of its categories does, and its main one is that of
 * businesses the answers named ("Divorce lawyer", "Law firm"); 0.5: only one
 * of the two, so a sideline or can't tell; 0: another trade. Everyone gets 1 when the categories can't tell trades apart.
 */
export function tradeFit(leads: Lead[], niche: string, named: Set<string>): Map<string, number> {
  const words = normName(niche).split(" ").filter((w) => w.length >= 3 && !SMALL.has(w));
  // the word that tells most: "family" in "family lawyer", not "lawyer"
  const rarest = (ws: string[]) => [...new Set(ws.map(stem))]
    .map((s) => ({ s, n: leads.filter((l) => l.categories.some((c) => has(c, s))).length }))
    .filter((x) => x.n > 0)
    .sort((a, b) => a.n - b.n)[0];
  const carried = rarest(words.filter((w) => !BROAD.has(w))) ?? rarest(words);
  if (!carried) return new Map(leads.map((l) => [l.id, 1]));
  const main = new Map<string, number>();
  for (const l of leads) if (named.has(l.id) && l.category) main.set(l.category.toLowerCase(), (main.get(l.category.toLowerCase()) ?? 0) + 1);
  return new Map(
    leads.map((l) => {
      if (!l.categories.length && !l.category) return [l.id, 1]; // nothing to go by
      if (has(l.category ?? "", carried.s) || has(l.name, carried.s)) return [l.id, 1];
      const like = (main.get((l.category ?? "").toLowerCase()) ?? 0) >= 2;
      if (l.categories.some((c) => has(c, carried.s))) return [l.id, like ? 0.9 : 0.5];
      return [l.id, like ? 0.5 : 0];
    }),
  );
}
