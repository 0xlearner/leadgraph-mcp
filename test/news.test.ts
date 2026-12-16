import { expect, it } from "vitest";

import { compareNews, newsEvents, newsType, type NewsState } from "../src/b2b/news.js";
import type { PresenceRow } from "../src/people.js";
import { connect } from "./helpers.js";

type Article = NonNullable<PresenceRow["news"]>[number];
const art = (title: string, day: string): Article => ({ title, publisher: "Daily", publisherUrl: null, publishedAt: `2026-12-${day}T08:00:00Z`, url: `https://n.test/${encodeURIComponent(title)}` });
const row = (news: Article[] | null): PresenceRow => ({ businessId: "ramp.test", news });

it("the company does it, or it isn't a signal", () => {
  const yes: [string, string, string][] = [
    ["Ramp", "Ramp Raises $1.85B at $60B Valuation", "funding"], ["Ramp", "Fintech startup Ramp hits $60 billion valuation after funding round", "funding"],
    ["Ramp", "Exclusive | Corporate-Card Startup Ramp Raising Funds at $70 Billion Valuation", "funding"], ["Acme", "Maple fund invests $50 million in legal AI firm Acme", "funding"],
    ["Acme", "Acme acquires Globex", "acquisition"], ["Acme", "Acme acquired by Globex for $1B", "acquired"], ["Acme", "Globex to acquire Acme for $1 billion", "acquired"],
    ["Acme", "Acme, Globex Take IPO Steps", "ipo"], ["Acme", "Acme explores potential IPO as early as next year", "ipo"], ["Acme", "Acme plans to lay off 20% of staff", "layoffs"],
    ["Acme", "Acme Names Ann Roe Chief Marketing Officer", "leadership"], ["Acme", "Acme announces layoffs", "layoffs"], ["Acme", "Acme cuts roles in design", "layoffs"], ["Acme", "Acme Announces Appointment of Chief Financial Officer", "leadership"], ["Acme", "Acme Names Ann Roe GM of India", "leadership"], ["Acme", "Acme to Open Boston Office", "expansion"], ["Acme", "Acme unveils AI agents", "launch"],
    ["monday.com", "Monday.com launches Harmony", "launch"], ["notion", "Notion Launches Agents", "launch"],
  ];
  for (const [name, title, type] of yes) expect([title, newsType(name, title)]).toEqual([title, type]);
  const no: [string, string][] = [
    ["Ramp", "Boat Ramp closes for $2 million repairs"], ["Ramp", "US-101 ramp closes $3M project"], ["Front", "Second Front Names TJ Rowe President"], ["Front", "Front Porch Pies Opens in Minneapolis"],
    ["Gong", "Gong cha Launches Tea-ramisu Latte"], ["Clay", "Project Red Clay funding aims to improve systems"], ["Close", "Irish-founded End Close raises $3.5m"], ["Okta", "Cellebrite Appoints Former Okta Executive as EVP"],
    ["Acme", "Acme announces third quarter results"], ["Acme", "Piper raises Acme stock price target to $180"], ["Acme", "Acme Ventures raises $10 million"], ["Acme", "Globex buys stake in Acme"], ["Acme", "Acme vs. Globex: which is a better buy?"],
  ];
  for (const [name, title] of no) expect([title, newsType(name, title)]).toEqual([title, null]);
});

it("many articles are one event; two hires are two", () => {
  const e = newsEvents("Acme", [art("Acme hits $1B valuation", "03"), art("Acme raises $50M in Series B", "02"), art("Acme names Anna Rowe CFO", "02"), art("Acme names Bo Kim CTO", "02"), art("Acme appoints Anna Rowe as finance chief", "09")]);
  expect(e.map((x) => [x.type, x.articles])).toEqual([["funding", 2], ["leadership", 2], ["leadership", 1]]);
});

it("a baseline is silent, an event is news once, and a refusal concludes nothing", () => {
  const at = (d: string) => `2026-12-${d}T00:00:00Z`;
  const run = (prev: NewsState | undefined, since: string | undefined, d: string, news: Article[] | null) => compareNews("Acme", row(news), prev, since, at(d), () => true);
  const base = run(undefined, undefined, "08", [art("Acme raises $50M", "05")]);
  expect(base.fresh).toEqual([]);
  const none = run(base.state, at("08"), "15", null);
  expect(none).toMatchObject({ read: false, state: base.state });
  const next = run(base.state, at("08"), "15", [art("Acme closes $50M funding round", "09"), art("Acme names Ann Roe CFO", "10"), art("Acme acquires Globex", "02")]);
  expect(next.fresh.map((e) => [e.type, e.strength])).toEqual([["leadership", "high"]]); // the round is known, the deal is from before the last look
});

it("a monitor with news searches by name, back to its last check", async () => {
  const t = await connect();
  t.apify.datasets["ds-run1"] = [{ ...row([]), website: { url: "https://ramp.test", status: "ok" } }];
  const r = await t.call("watch_accounts", { monitor: "n", accounts: [{ domain: "ramp.test", name: "Ramp" }], signals: ["news"] });
  expect(t.apify.started[0].input).toMatchObject({ includeNews: true, newsDays: 30, businesses: [{ id: "ramp.test", name: "Ramp" }] });
  expect(r.body.result).toMatchObject({ baselined: 1, signals: 0, not_read: {} });
  await t.call("watch_accounts", { monitor: "n" });
  expect(t.apify.started[1].input).toMatchObject({ newsDays: 3 });
});
