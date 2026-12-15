import { describe, expect, it } from "vitest";

import { comparePrices, compareSite, pageKind, type SiteState } from "../src/b2b/website.js";
import type { PresenceRow } from "../src/people.js";
import { connect } from "./helpers.js";

type Watch = NonNullable<PresenceRow["siteWatch"]>;
const link = (page: string, over = {}) => ({ page: `acme.test/${page}`, text: "", varies: false, ...over });
const site = (pages: (string | ReturnType<typeof link>)[], over: Partial<Watch> = {}, row: Partial<PresenceRow> = {}): PresenceRow => ({
  businessId: "acme.test", website: { url: "https://acme.test", status: "ok", teamPage: "https://acme.test/team" },
  siteWatch: { version: 1, truncated: false, links: pages.map((p) => (typeof p === "string" ? link(p) : p)), pricing: null, ...over }, ...row,
});
const pricing = (plans: Record<string, string>, extra: string[] = []) => ({ pricing: { url: "https://acme.test/pricing", status: "ok", prices: [...Object.values(plans).filter((p) => /\d/.test(p)), ...extra], plans: Object.entries(plans).map(([name, price]) => ({ name, price })) } });
/** Each row is a check; the changes of each. */
const run = (...rows: (PresenceRow | undefined)[]) => {
  let state: SiteState | undefined;
  return rows.map((r, i) => {
    const out = compareSite("acme.test", r, state, `t${i}`, (role) => /VP|Chief/.test(role));
    state = out.state;
    return out.changes.map((c) => `${c.type} ${c.strength}: ${c.summary}`);
  });
};

describe("pages", () => {
  it("kinds", () => {
    const k = (p: string) => pageKind(p, "acme.test");
    expect(["acme.test/product/ai", "careers.acme.test", "acme.test/solutions/retail", "acme.test/acme-vs-globex", "acme.test/security", "acme.test/plans"].map(k)).toEqual(["product", "careers", "solution", "comparison", "security", "pricing"]);
    expect(["acme.test/blog/product/ai", "docs.acme.test/product", "acme.test/customers/globex", "acme.test/login", "acme.test/about"].map(k)).toEqual([null, null, null, null, null]);
  });

  it("a new page counts once; an A/B link, a moved page and the baseline don't", () => {
    expect(run(site(["product/a"]), site(["product/a", link("product/ai-agent", { text: "AI Agent" })]), site(["product/a"]), site(["product/a", "product/ai-agent"]))).toEqual([[], ["page_added med: homepage now links to a new product page: AI Agent"], [], []]);
    expect(run(site(["product/a"]), site(["product/a", link("product/b", { varies: true })]), site(["product/a", "product/b", "platform/a"]))).toEqual([[], [], []]);
  });

  it("gone after two checks in a row, and not from a cut list", () => {
    const [a, b] = [site(["product/a", "product/b"]), site(["product/a"])];
    expect(run(a, b, b, b)).toEqual([[], [], ["page_removed low: homepage no longer links to b"], []]);
    expect(run(a, b, a, b)).toEqual([[], [], [], []]);
    expect(run(a, site(["product/a"], { truncated: true }), site(["product/a"], { truncated: true }))).toEqual([[], [], []]);
  });

  it("a site not read, or another version of the reader, concludes nothing", () => {
    const a = site(["product/a"]);
    expect(run(a, undefined, { ...a, siteWatch: null }, site(["product/a", "product/b"]))).toEqual([[], [], [], ["page_added med: homepage now links to a new product page: b"]]);
    expect(run(a, site(["product/a", "product/b"], { version: 2 }))).toEqual([[], []]);
  });
});

describe("prices", () => {
  it("reported when the next check agrees", () => {
    const [a, b] = [site([], pricing({ Starter: "$20", Pro: "$50" })), site([], pricing({ Starter: "$25", Pro: "$50", Max: "$90" }))];
    expect(run(a, b, b, b)).toEqual([[], [], ["pricing_changed high: pricing page: Starter $20 -> $25, new: Max $90"], []]);
    expect(run(a, b, a, b)).toEqual([[], [], [], []]);
  });

  it("another country's prices, a page that didn't draw them, a heading paired with another amount", () => {
    const a = site([], pricing({ Starter: "$20" }, ["$50"]));
    const eur = site([], pricing({ Starter: "€22" }));
    const blank = site([], pricing({}));
    const paired = site([], pricing({ Starter: "$50" }, ["$20"]));
    for (const x of [eur, blank, paired]) expect(run(a, x, x, a)).toEqual([[], [], [], []]);
    // an item dropped from the list: its heading now stands before the next one's amount
    const [x, y] = [site([], pricing({ Proxy: "$100", Support: "$150" })), site([], pricing({ Proxy: "$150" }))];
    expect(run(x, y, y)).toEqual([[], [], ["pricing_changed low: amounts on the pricing page changed; gone $100"]]);
    expect(run(site([], pricing({ Basic: "$14" }, ["$15"])), site([], pricing({ Basic: "$15" })), site([], pricing({ Basic: "$15" })))[2][0]).toMatch(/high: pricing page: Basic \$14 -> \$15/);
    const eur2 = site([], pricing({ Starter: "€30" }));
    expect(run(a, eur, eur, eur2, eur2)[4]).toEqual(["pricing_changed high: pricing page: Starter €22 -> €30"]);
    expect(comparePrices({ url: "", prices: ["$20.00"], plans: [] }, { url: "", prices: ["$20"], plans: [] })).toBeNull();
  });
});

describe("team page", () => {
  const team = (...names: string[]) => site([], {}, { people: names.map((n) => ({ name: n, role: n === "Cy Lee" ? "VP Sales" : "Engineer", credential: null, source: "team_page" })) });
  it("who is listed now, and who no longer is", () => {
    const [a, b] = [team("Ann Roe", "Bo Kim", "Di Fox"), team("Ann Roe", "Bo Kim", "Cy Lee")];
    expect(run(a, b, b, b)).toEqual([[], ["team_page_added high: team page now lists Cy Lee (VP Sales)"], ["team_page_removed med: team page no longer lists Di Fox (Engineer)"], []]);
    expect(run(team("Ann Roe", "Bo Kim"), team("Ann Roe", "Bo Kim", "Cy Lee", "Di Fox", "Xi Wu", "Yo Su"))[1]).toEqual([]); // the first read was partial
    expect(run(a, team("Xi Wu", "Yo Su", "Zed Orr"), a)).toEqual([[], [], []]); // a different page's people
  });
});

it("a monitor with website reads only the sites", async () => {
  const t = await connect();
  t.apify.datasets["ds-run1"] = [site(["product/a"], pricing({ Pro: "$50" }))];
  const r = await t.call("watch_accounts", { monitor: "w", accounts: [{ domain: "acme.test" }], signals: ["website"] });
  expect(t.apify.started).toHaveLength(1);
  expect(t.apify.started[0].input).toMatchObject({ includeSiteWatch: true, includeTechStack: false, platforms: [], proxyConfiguration: { useApifyProxy: true, apifyProxyCountry: "US" } });
  expect(r.body.result).toMatchObject({ baselined: 1, signals: 0 });
  expect((await t.call("account_timeline", { monitor: "w", domain: "acme.test" })).body.website).toMatchObject({ pages: 1, pricing: { prices: ["$50"] }, team_page: null });
});
