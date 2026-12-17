/** The result of check_ai_visibility: what job_status shows. */

import type { Lead } from "../leads.js";
import type { AnswerRow } from "./answers.js";
import { strongLeftOut, visibility, type Report } from "./visibility.js";

/** Under this many answers that name businesses, nobody is called left out. */
export const MIN_ANSWERS = 8;

/** One row per question, engine and run (a resumed run can write one twice). */
export function answersOf(rows: AnswerRow[]): AnswerRow[] {
  const by = new Map<string, AnswerRow>();
  for (const r of rows) {
    const key = `${r.engine}|${r.run}|${r.prompt}`;
    if (!by.get(key)?.ok) by.set(key, r);
  }
  return [...by.values()];
}

export const reportFor = visibility;

export function summarizeAi(leads: Lead[], r: Report, params: Record<string, unknown>): Record<string, unknown> {
  const of = (s: string) => leads.filter((l) => r.businesses.get(l.id)!.status === s);
  const named = of("named").sort((a, b) => r.businesses.get(b.id)!.named_in - r.businesses.get(a.id)!.named_in);
  const enough = r.answers >= MIN_ANSWERS;
  const strong = strongLeftOut(leads, r);
  const brief = (l: Lead) => ({ id: l.id, name: l.name, rating: l.rating, reviews: l.review_count });
  return {
    asked: { questions: params.prompts, engines: r.by_engine, country: params.country, at: r.asked_at },
    answers_that_name_businesses: r.answers,
    businesses: leads.length,
    named: named.length,
    unclear: of("unclear").length,
    left_out: enough ? of("left_out").length : null,
    named_businesses: named.slice(0, 25).map((l) => {
      const v = r.businesses.get(l.id)!;
      return { ...brief(l), named_in: `${v.named_in} of ${v.answers}`, ci95: v.ci95, match: v.tier, evidence: v.evidence[0] ?? null };
    }),
    strong_but_left_out: enough ? strong.leads.slice(0, 15).map(brief) : [],
    typical_named_business: strong.bar,
    most_named: r.winners.slice(0, 10).map((w) => ({ name: w.name, named_in: `${w.named_in} of ${r.answers}`, rating: w.rating, reviews: w.reviews, in_this_job: !!w.id, engines: w.engines })),
    sites_the_engines_read: r.sources.slice(0, 10),
    notes: [
      ...(enough ? [] : [`only ${r.answers} answers name any business: too few to call anyone left out; ask again with more runs, or a trade and place people search for`]),
      "named needs the name and the place to agree (address, phone, own website or exact Google rating and reviews), or a distinctive name only one business here has (match: probable)",
      "unclear: an answer names something that may be it, e.g. another branch or a generic name. Check it before saying anything about it",
      "ci95: the range the true share of answers is likely in. Answers change from day to day: always give the count and the date",
      "strong_but_left_out: do this trade (by their Google categories), and are rated and reviewed at least like the typical named business here",
    ],
  };
}
