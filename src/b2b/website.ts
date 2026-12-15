/**
 * Website signals: pages a company starts linking to from its homepage, plans
 * and prices, and who its team page lists. Pure functions over two readings.
 *
 * A website changes for many reasons that aren't news, so: a page counts once,
 * ever; a link only some visitors get (an A/B test) isn't new; what disappears,
 * and a price that changes, must do so in two checks in a row; and a name gone
 * from a team page is reported as that, never as a departure.
 */

import { sameName, type PresenceRow } from "../people.js";
import type { Strength } from "./signals.js";

export const PAGE_KINDS = ["product", "solution", "integration", "comparison", "pricing", "careers", "security", "partners", "location"] as const;
export type PageKind = (typeof PAGE_KINDS)[number];
const RULES = 1; // raise when the rules below change: pages are then learnt anew

interface Plan {
  name: string;
  price: string;
}
interface Prices {
  url: string;
  prices: string[];
  plans: Plan[];
}
interface Listed {
  name: string;
  role: string | null;
  missing_since?: string;
}

export interface SiteState {
  version: string;
  pages: { page: string; missing_since?: string; gone?: true }[]; // every page of a kind above seen so far
  pricing?: Prices;
  pricing_next?: Prices; // differs from `pricing`; news if the next check agrees
  team?: { url: string; people: Listed[] };
}

export interface SiteChange {
  type: "page_added" | "page_removed" | "pricing_changed" | "team_page_added" | "team_page_removed";
  strength: Strength;
  summary: string;
  url: string;
  detail: Record<string, unknown>;
}

const SKIP = /^(blog|news(room)?|press(-releases?)?|resources?|events?|webinars?|customers?|case-stud(y|ies)|customer-stor(y|ies)|stories|legal|privacy.*|terms.*|login|sign-?(in|up)|docs?|help|support|learn|academy|guides?|templates?|library|changelog|status|community|podcasts?|videos?|reports?|ebooks?|glossary|download.*)$/;
const KINDS: [PageKind, RegExp][] = [
  ["comparison", /^(compare|comparison|comparisons|vs|alternatives?|competitors?)$|(^|-)vs-|-alternatives?$/],
  ["pricing", /^(pricing|prices|plans(-and-pricing|-pricing)?|price-list)$/],
  ["careers", /^(careers?|jobs|join-us|work-with-us|we-are-hiring)$/],
  ["security", /^(security|trust(-center)?|compliance)$/],
  ["partners", /^(partners?|partner-program|partnerships|affiliates?|resellers?)$/],
  ["integration", /^(integrations?|marketplace|app-store|connectors?)$/],
  ["location", /^(locations?|offices?|stores?|clinics?)$/],
  ["solution", /^(solutions?|industry|industries|use-cases?|for|teams|who-we-serve|roles?)$/],
  ["product", /^(products?|platform|features?|services?|tools?|capabilities)$/],
];

/** What a page is, by its address: "acme.com/product/ai-agent" -> product. */
export function pageKind(page: string, domain: string): PageKind | null {
  const [host, ...path] = page.split("/");
  const sub = host === domain ? [] : host.replace(`.${domain}`, "").split(".");
  const parts = [...sub, ...path].filter(Boolean);
  if (!parts.length || parts.length > 4 || SKIP.test(parts[0])) return null;
  for (const [kind, re] of KINDS) if ((kind === "pricing" ? parts.slice(-1) : parts.slice(0, 2)).some((p) => re.test(p))) return kind;
  return null;
}

const last = (page: string) => page.split("/").at(-1)!;
const label = (page: string, text?: string) => (text && text.length <= 60 ? text : last(page).replace(/-/g, " "));
const STRENGTH: Record<PageKind, Strength> = { product: "med", solution: "med", comparison: "med", pricing: "med", partners: "med", security: "low", careers: "low", integration: "low", location: "med" };

const money = (p: string) => /\d/.test(p);
const amount = (p: string) => Number(p.replace(/[^\d.]/g, ""));
const currencies = (p: Prices) => [...new Set([...p.prices, ...p.plans.map((x) => x.price).filter(money)].map((x) => x.replace(/US\$/, "$").replace(/[\d.,\s]/g, "")))].sort().join();
const list = (xs: string[], n = 6) => xs.slice(0, n).join(", ") + (xs.length > n ? ` and ${xs.length - n} more` : "");

/** Plans whose own price changed, that came or went, and the other amounts; null when nothing did. */
export function comparePrices(was: Prices, now: Prices) {
  const a = new Map(was.plans.map((p) => [p.name.toLowerCase(), p]));
  const b = new Map(now.plans.map((p) => [p.name.toLowerCase(), p]));
  const before = new Set(was.prices.map(amount));
  const after = new Set(now.prices.map(amount));
  // the reading may pair a heading with its neighbour's amount: the new one must be new on the page,
  // or the old one gone and the new one not that of a plan that disappeared
  const orphan = (n: number) => was.plans.some((p) => !b.has(p.name.toLowerCase()) && money(p.price) && amount(p.price) === n);
  const moved = [...b].flatMap(([k, p]) => {
    const old = a.get(k);
    if (!old || old.price === p.price || (money(old.price) && money(p.price) && amount(old.price) === amount(p.price))) return [];
    const gone = money(old.price) && !after.has(amount(old.price));
    const real = money(p.price) ? !before.has(amount(p.price)) || (gone && !orphan(amount(p.price))) : gone;
    return real ? [{ plan: p.name, from: old.price, to: p.price }] : [];
  });
  const added = [...b].filter(([k, p]) => !a.has(k) && money(p.price) && !before.has(amount(p.price))).map(([, p]) => p);
  const removed = [...a].filter(([k, p]) => !b.has(k) && money(p.price) && !after.has(amount(p.price))).map(([, p]) => p);
  const amounts = { added: now.prices.filter((p) => !before.has(amount(p))), removed: was.prices.filter((p) => !after.has(amount(p))) };
  return moved.length || added.length || removed.length || amounts.added.length || amounts.removed.length ? { moved, added, removed, amounts } : null;
}

export function compareSite(domain: string, row: PresenceRow | undefined, prev: SiteState | undefined, at: string, isLeader: (role: string) => boolean): { state: SiteState | undefined; changes: SiteChange[]; read: boolean } {
  const seen = row?.siteWatch;
  if (!seen) return { state: prev, changes: [], read: false };
  const version = `${seen.version}.${RULES}`;
  const was = prev?.version === version ? prev : undefined;
  const changes: SiteChange[] = [];
  const state: SiteState = { version, pages: [] };

  // pages
  const here = new Map(seen.links.filter((l) => pageKind(l.page, domain)).map((l) => [l.page, l]));
  const known = new Map((was?.pages ?? []).map((p) => [p.page, p]));
  const slugs = new Set([...known.keys()].map(last));
  const fresh = was ? [...here.values()].filter((l) => !known.has(l.page) && !l.varies && !slugs.has(last(l.page))) : []; // the same last part: moved, not new
  state.pages = [...here.keys()].map((page) => ({ page }));
  const nowSlugs = new Set([...here.keys()].map(last));
  const dropped: string[] = [];
  for (const p of known.values()) {
    if (here.has(p.page)) continue;
    if (p.gone || seen.truncated) state.pages.push(p);
    else if (!p.missing_since) state.pages.push({ ...p, missing_since: at });
    else {
      state.pages.push({ page: p.page, gone: true });
      if (!nowSlugs.has(last(p.page))) dropped.push(p.page);
    }
  }
  const byKind = new Map<PageKind, typeof fresh>();
  for (const l of fresh) {
    const k = pageKind(l.page, domain)!;
    byKind.set(k, [...(byKind.get(k) ?? []), l]);
  }
  for (const [kind, ls] of byKind) {
    changes.push({
      type: "page_added", strength: ls.length > 8 ? "low" : STRENGTH[kind], // that many at once is a redesign
      summary: `homepage now links to ${ls.length > 1 ? `${ls.length} more ${kind} pages` : kind === "product" || kind === "solution" || kind === "comparison" ? `a new ${kind} page` : `its ${kind} page`}: ${list(ls.map((l) => label(l.page, l.text)))}`,
      url: `https://${ls[0].page}`, detail: { kind, pages: ls.slice(0, 20).map((l) => ({ url: `https://${l.page}`, text: l.text })) },
    });
  }
  const worth = dropped.filter((p) => ["product", "pricing"].includes(pageKind(p, domain)!));
  if (worth.length) {
    changes.push({ type: "page_removed", strength: worth.some((p) => pageKind(p, domain) === "pricing") ? "med" : "low", summary: `homepage no longer links to ${list(worth.map((p) => label(p)))}`, url: `https://${domain}`, detail: { pages: worth.slice(0, 20).map((p) => `https://${p}`) } });
  }

  // prices
  const p = seen.pricing;
  const now: Prices | undefined = p?.status === "ok" && p.prices.length ? { url: p.url, prices: p.prices, plans: p.plans } : undefined;
  if (!now || !was?.pricing) state.pricing = now ?? was?.pricing;
  else if (currencies(now) !== currencies(was.pricing)) {
    // another country's prices: no news, but twice in a row they're what to compare with from here on
    if (was.pricing_next && currencies(was.pricing_next) === currencies(now)) state.pricing = now;
    else [state.pricing, state.pricing_next] = [was.pricing, now];
  }
  else {
    const diff = comparePrices(was.pricing, now);
    if (!diff) state.pricing = now;
    else if (!was.pricing_next || comparePrices(was.pricing_next, now)) [state.pricing, state.pricing_next] = [was.pricing, now];
    else {
      state.pricing = now;
      const say = [
        ...diff.moved.map((m) => `${m.plan} ${m.from} -> ${m.to}`),
        ...(diff.added.length ? [`new: ${list(diff.added.map((x) => `${x.name} ${x.price}`))}`] : []),
        ...(diff.removed.length ? [`gone: ${list(diff.removed.map((x) => `${x.name} ${x.price}`))}`] : []),
      ];
      changes.push({
        type: "pricing_changed", strength: diff.moved.some((m) => money(m.from) && money(m.to)) ? "high" : say.length ? "med" : "low",
        summary: say.length ? `pricing page: ${list(say)}` : `amounts on the pricing page changed${diff.amounts.added.length ? `; new ${list(diff.amounts.added)}` : ""}${diff.amounts.removed.length ? `; gone ${list(diff.amounts.removed)}` : ""}`,
        url: now.url, detail: { plans_changed: diff.moved, plans_added: diff.added, plans_removed: diff.removed, amounts_added: diff.amounts.added, amounts_removed: diff.amounts.removed },
      });
    }
  }

  // team page
  const url = row.website?.teamPage;
  const people = (row.people ?? []).filter((x) => x.source === "team_page");
  const team = was?.team;
  if (!url || !people.length) state.team = team;
  else {
    const stay = team?.people.filter((x) => people.some((y) => sameName(x.name, y.name))) ?? [];
    const listed: Listed[] = people.map((x) => ({ name: x.name, role: x.role ?? null }));
    // another page, mostly other people, or far more than before (that read was partial): a new start, not news
    if (!team || team.url !== url || stay.length < Math.max(2, team.people.length / 2) || people.length > Math.max(team.people.length + 3, 1.5 * team.people.length)) state.team = { url, people: listed };
    else {
      const joined = listed.filter((x) => !team.people.some((y) => sameName(x.name, y.name)));
      const gone: Listed[] = [];
      for (const x of team.people) {
        if (stay.includes(x)) continue;
        if (x.missing_since) gone.push(x);
        else listed.push({ ...x, missing_since: at });
      }
      state.team = { url, people: listed };
      const who = (x: Listed) => `${x.name}${x.role ? ` (${x.role})` : ""}`;
      const rank = (xs: Listed[]): Strength => (xs.some((x) => x.role && isLeader(x.role)) ? "high" : "med");
      if (joined.length) changes.push({ type: "team_page_added", strength: rank(joined), summary: `team page now lists ${list(joined.map(who))}`, url, detail: { people: joined } });
      if (gone.length) changes.push({ type: "team_page_removed", strength: rank(gone), summary: `team page no longer lists ${list(gone.map(who))}`, url, detail: { people: gone.map(({ name, role }) => ({ name, role })), note: "not proof that they left" } });
    }
  }
  return { state, changes, read: true };
}
