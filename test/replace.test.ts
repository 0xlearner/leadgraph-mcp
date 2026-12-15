import { beforeEach, describe, expect, it } from "vitest";

import { importContacts, type ContactRow } from "../src/b2b/contacts.js";
import { compareRoles, findReplacements, parseRole, planReplacements, spellings } from "../src/b2b/replace.js";
import type { LinkedInRow, PresenceRow } from "../src/people.js";
import { connect } from "./helpers.js";

const cmp = (a: string, b: string) => compareRoles(parseRole(a), parseRole(b));

describe("roles", () => {
  it("the same remit in other words, within a level", () => {
    for (const [a, b] of [["VP Sales", "Vice President of Sales"], ["VP Sales", "Head of Sales"], ["CMO", "VP, Marketing"], ["CEO", "Co-Founder & Chief Executive Officer"], ["CFO", "Chief Financial Officer"], ["VP RevOps", "SVP, Revenue Operations"], ["Head of HR", "Chief People Officer"]]) {
      expect([a, b, cmp(a, b)]).toEqual([a, b, "same"]);
    }
  });
  it("a narrower remit or another level is only similar; other work is nothing", () => {
    expect(cmp("VP Sales", "VP Sales, EMEA")).toBe("similar");
    expect(cmp("VP Sales", "Sales Manager")).toBe("similar");
    expect(cmp("VP Sales", "VP Engineering")).toBeNull();
    expect(cmp("CEO", "Chief Financial Officer")).toBeNull();
    expect(cmp("VP Sales", "CEO")).toBeNull();
    expect(cmp("VP Sales", "Sales Associate")).toBeNull();
  });
  it("search spellings", () => {
    expect(spellings("VP Sales | Acme")).toEqual(["VP of Sales", "VP Sales", "Vice President of Sales", "Head of Sales"]);
    expect(spellings("ceo")).toEqual(["CEO", "Chief Executive Officer"]);
    expect(spellings("Office Manager")).toEqual(["Office Manager"]);
  });
});

const contacts = (...rows: ContactRow[]) => importContacts(rows.map((r) => ({ company_name: "Acme", company_domain: "acme.test", ...r }))).contacts;
const li = (name: string, title: string, over: Partial<LinkedInRow> = {}): LinkedInRow => ({ dataType: "profile", url: `https://www.linkedin.com/in/${name.toLowerCase().replace(/\W/g, "")}`, name, current_companies: ["Acme"], search: { title: `${name} - ${title} | LinkedIn`, position: 1 }, ...over });
const site = (over: Partial<PresenceRow> = {}): PresenceRow => ({ businessId: "acme.test", website: { url: "https://acme.test", status: "ok" }, ...over });

describe("candidates", () => {
  const gone = contacts({ id: "1", full_name: "Jane Roe", title: "VP Sales" });
  const find = (rows: LinkedInRow[], sites: PresenceRow[] = [], all = gone) => findReplacements(gone, all, { rows, sites }).get(gone[0].key)!;

  it("works there now, in that role: never the person who left", () => {
    const got = find([
      li("Jane Roe", "VP Sales at Acme"),
      li("Sam Lee", "VP of Sales at Acme"),
      li("Ann Poe", "VP Sales, EMEA at Acme"),
      li("Bob Old", "VP Sales at Acme", { current_companies: ["Globex"] }), // Google's copy is old
      li("Cat Ray", "VP Sales at Globex"), // a second job elsewhere
      li("Dan Fox", "Former VP Sales at Acme"),
      li("Eve Kim", "VP Engineering at Acme"),
      li("Gus Orr", "Executive Assistant to the VP Sales at Acme"),
    ]);
    expect(got.map((p) => [p.name, p.title, p.confidence])).toEqual([["Sam Lee", "VP of Sales", "probable"], ["Ann Poe", "VP Sales, EMEA", "possible"]]);
  });

  it("the company's site verifies, or names someone by itself", () => {
    const people = (name: string, role: string) => [{ name, role, credential: null, source: "team_page" }];
    expect(find([li("Sam Lee", "VP of Sales at Acme")], [site({ people: people("Sam Lee", "VP Sales") })])).toMatchObject([{ name: "Sam Lee", confidence: "verified" }]);
    expect(find([], [site({ people: people("Sam Lee", "VP Sales") })])).toMatchObject([{ name: "Sam Lee", confidence: "probable", linkedin_url: null }]);
    expect(find([], [site({ people: people("Jane Roe", "VP Sales") })])).toEqual([]); // an old team page
  });

  it("another company of the same name, a hidden employer, someone already in the CRM", () => {
    const own = site({ linkedin: { companies: ["https://www.linkedin.com/company/acme-hq/"], profiles: [] } });
    const exp = (slug: string) => ({ experience: [{ company: "Acme", company_url: `https://www.linkedin.com/company/${slug}/`, current: true }] });
    expect(find([li("Sam Lee", "VP Sales", exp("acme-bakery"))], [own])).toEqual([]);
    expect(find([li("Sam Lee", "VP Sales", exp("acme-hq"))], [own])).toHaveLength(1);
    expect(find([li("Sam Lee", "VP Sales at Acme", { current_companies: [] })])).toMatchObject([{ confidence: "possible" }]);
    expect(find([li("Sam Lee", "VP Sales", { current_companies: [] })])).toEqual([]);
    const all = [...gone, ...contacts({ id: "2", full_name: "Sam Lee" })];
    expect(find([li("Sam Lee", "VP Sales")], [], all)).toMatchObject([{ in_crm: true }]);
  });

  it("the company's name in the title or a longer employer name", () => {
    expect(find([li("Sam Lee", "VP of Sales, Acme")])).toMatchObject([{ title: "VP of Sales", same_role: true, confidence: "probable" }]);
    const nbc = contacts({ id: "1", full_name: "Jane Roe", title: "CFO", company_name: "NBCUniversal", company_domain: "nbcuniversal.com" });
    expect(findReplacements(nbc, nbc, { rows: [li("Sam Lee", "CFO of NBC Universal", { current_companies: ["NBCUniversal"] })], sites: [] }).get(nbc[0].key)).toMatchObject([{ title: "CFO", confidence: "probable" }]);
    expect(findReplacements(nbc, nbc, { rows: [li("Sam Lee", "CFO, NBCUniversal Global Distribution", { current_companies: ["NBCUniversal"] })], sites: [] }).get(nbc[0].key)).toMatchObject([{ same_role: false, confidence: "possible" }]);
    const chip = contacts({ id: "1", full_name: "Jane Roe", title: "CEO", company_name: "Chipotle", company_domain: "chipotle.test" });
    expect(findReplacements(chip, chip, { rows: [li("Sam Lee", "Chief Executive Officer, Chipotle", { current_companies: ["Chipotle Mexican Grill"] })], sites: [] }).get(chip[0].key)).toMatchObject([{ same_role: true, confidence: "possible" }]);
  });

  it("one search per company and role; no title, no search", () => {
    const two = contacts({ id: "1", full_name: "Jane Roe", title: "VP Sales" }, { id: "2", full_name: "Al Poe", title: "VP Sales" }, { id: "3", full_name: "Di Ray" });
    expect(planReplacements(two)).toMatchObject({ roles: [{ keys: [two[0].key, two[1].key] }], no_title: [two[2].key] });
    expect(planReplacements(two, "CFO").no_title).toEqual([]);
  });
});

describe("find_replacements", () => {
  let t: Awaited<ReturnType<typeof connect>>;
  beforeEach(async () => void (t = await connect()));

  it("import, check, replace, export", async () => {
    const url = "https://www.linkedin.com/in/jane-roe";
    const imp = await t.call("import_contacts", { rows: [{ id: "1", full_name: "Jane Roe", company_name: "Acme", company_domain: "acme.test", title: "VP Sales", linkedin_url: url }, { id: "2", full_name: "Sam Poe", company_name: "Acme", linkedin_url: "https://www.linkedin.com/in/sampoe" }] });
    t.apify.datasets["ds-run1"] = [{ dataType: "profile", url, name: "Jane Roe", current_companies: ["Globex"] }, li("Sam Poe", "Engineer")];
    t.apify.datasets["ds-run2"] = [site()];
    const chk = await t.call("check_freshness", { job_id: imp.body.job_id });
    expect(chk.body.result.next_steps.map((s: any) => s.call)).toContain("find_replacements(job_id)");
    expect((await t.call("find_replacements", { job_id: imp.body.job_id })).error).toBe(true);
    expect((await t.call("find_replacements", { job_id: chk.body.job_id, contact_ids: ["2"] })).body.error).toMatch(/None of these/);

    const query = planReplacements(contacts({ full_name: "X Y", title: "VP Sales" })).roles[0].queries[0];
    t.apify.datasets["ds-run3"] = [li("Ann Lee", "VP of Sales at Acme", { search: { title: "Ann Lee - VP of Sales at Acme", position: 1, query } })];
    const rep = await t.call("find_replacements", { job_id: chk.body.job_id });
    expect(t.apify.started[2].input.googleQueries).toEqual(['site:linkedin.com/in "Acme" "VP of Sales"']);
    expect(rep.body.result).toMatchObject({ people_who_left: 1, top: [{ left: "Jane Roe", now: "Ann Lee", confidence: "probable" }] });
    const sheet = await t.call("freshness_sheet", { job_id: rep.body.job_id, status: "moved" });
    expect(sheet.body.rows[0].replacements).toMatchObject([{ name: "Ann Lee" }]);
    const csv = (await t.call("export_contacts", { job_id: rep.body.job_id })).raw.split("\n");
    expect(csv[0]).toMatch(/replacement_name,replacement_title,replacement_linkedin_url,replacement_confidence$/);
    expect(csv[1]).toMatch(/Ann Lee,VP of Sales,https:\/\/www\.linkedin\.com\/in\/annlee,probable$/);
    expect(csv[2]).toMatch(/,,,$/); // still there: nobody to replace
    expect((await t.call("export_contacts", { job_id: chk.body.job_id })).raw).not.toContain("replacement_name");
    expect((await t.call("find_replacements", { job_id: rep.body.job_id })).body.error).toMatch(/Nothing left/);
  });

  it("a role the run never got to is said, and searched on a second call", async () => {
    const left = (id: string, title: string) => ({ id, full_name: `Jane R${id}`, company_name: "Acme", title, linkedin_url: `https://www.linkedin.com/in/j${id}` });
    const imp = await t.call("import_contacts", { rows: [left("a", "VP Sales"), left("b", "CFO")] });
    t.apify.datasets["ds-run1"] = ["a", "b"].map((i) => ({ dataType: "profile", url: `https://www.linkedin.com/in/j${i}`, name: `Jane R${i}`, current_companies: ["Globex"] }));
    const chk = await t.call("check_freshness", { job_id: imp.body.job_id });
    const ask = (title: string) => planReplacements(contacts({ full_name: "X Y", title })).roles[0].queries[0];
    const hit = (name: string, title: string) => li(name, title, { search: { title: `${name} - ${title} at Acme`, position: 1, query: ask(title) } });
    t.apify.datasets["ds-run2"] = [hit("Ann Lee", "VP Sales")];
    const one = await t.call("find_replacements", { job_id: chk.body.job_id });
    expect(one.body.result).toMatchObject({ roles: 2, roles_without_an_answer: 1, best_candidate: { probable: 1, none: 1 } });
    expect(one.body.result.next_steps[0].call).toBe("find_replacements(job_id)");
    t.apify.datasets["ds-run3"] = [hit("Di Fox", "CFO at Globex | Investor")]; // answered, but nobody who fits
    t.apify.datasets["ds-run3"][0].search.query = ask("CFO");
    const two = await t.call("find_replacements", { job_id: one.body.job_id });
    expect(t.apify.started.at(-1)!.input.googleQueries).toEqual([ask("CFO")]);
    expect(two.body.result.roles_without_an_answer).toBeUndefined();
    t.apify.datasets["ds-run4"] = [hit("Bo Kim", "CFO")];
    const three = await t.call("find_replacements", { job_id: two.body.job_id });
    expect(t.apify.started.at(-1)!.input.googleQueries).toEqual(['site:linkedin.com/in "Acme" "Chief Financial Officer"']);
    expect(three.body.result).toMatchObject({ best_candidate: { probable: 2 } });
  });
});
