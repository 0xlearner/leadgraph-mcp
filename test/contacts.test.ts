import { describe, expect, it } from "vitest";

import { checkContacts, cleanName, contactsFromCsv, freshnessCsv, importContacts, matchCompany, mentions, parseCsv, planFreshness, planRetry, type ContactRow } from "../src/b2b/contacts.js";
import type { LinkedInRow, PresenceRow } from "../src/people.js";
import { connect } from "./helpers.js";

const acme = { company: "Acme Robotics, Inc.", domain: "acmerobotics.test" };

describe("reading CRM exports", () => {
  it("HubSpot and Salesforce headers, quoting, delimiters", () => {
    const hub = contactsFromCsv('﻿"Record ID","First Name","Last Name","Company name",Email,"Job Title"\r\n101,Jane,Roe,"Acme, Inc.",jane@acme.test,"VP ""Ops"""\r\n\r\n');
    expect(hub).toEqual([{ id: "101", full_name: "Jane Roe", company_name: "Acme, Inc.", email: "jane@acme.test", title: 'VP "Ops"' }]);
    const sf = contactsFromCsv("Contact ID;Name;Account Name;Website\n003x;Sam Lee;Globex;www.globex.test\n");
    expect(sf[0]).toEqual({ id: "003x", full_name: "Sam Lee", company_name: "Globex", company_domain: "www.globex.test" });
    expect(() => contactsFromCsv("foo,bar\n1,2")).toThrow(/name column/);
    expect(parseCsv('a,b\n"x\ny",2')).toEqual([["a", "b"], ["x\ny", "2"]]);
  });

  it("names", () => {
    expect(cleanName("Dr. Jane Q. Roe, MBA")).toBe("Jane Roe");
    expect(cleanName("Roe, Jane")).toBe("Jane Roe");
    expect(cleanName("Jane Roe (she/her)")).toBe("Jane Roe");
  });

  it("one person is checked once, and every row keeps its id", () => {
    const rows: ContactRow[] = [
      { id: "1", full_name: "Jane Roe", company_domain: "acme.test" },
      { id: "2", full_name: "Roe, Jane", email: "jane@acme.test", linkedin_url: "https://uk.linkedin.com/in/Jane-Roe/?x=1" },
      { id: "3", full_name: "J. Roe", email: "jane@acme.test", company_name: "Acme" },
      { id: "4", full_name: "Jane Roe", company_domain: "acme.test", linkedin_url: "https://linkedin.com/in/another-jane" }, // someone else
      { id: "5", full_name: "Sam Lee", email: "sam@gmail.com" }, // freemail: no company
      { id: "6", full_name: "Cher", company_name: "Acme" },
      { id: "7", full_name: "Ann Poe", company_name: "Acme", country: "Germany" },
    ];
    const got = importContacts(rows, ["germany"]);
    expect(got.contacts.map((c) => c.ids)).toEqual([["1", "2", "3"], ["4"]]);
    expect(got.contacts[0]).toMatchObject({ profile: "jane-roe", email: "jane@acme.test", domain: "acme.test" });
    expect(got.duplicates).toBe(2);
    expect(got.skipped.map((s) => s.id)).toEqual(["5", "6", "7"]);
  });
});

describe("is it the same company", () => {
  it("names, domains, LinkedIn pages", () => {
    expect(matchCompany(acme, "Acme Robotics")).toBe("exact");
    expect(matchCompany(acme, "AcmeRobotics")).toBe("exact");
    expect(matchCompany({ company: "Chipotle", domain: null }, "Chipotle Mexican Grill")).toBe("loose");
    expect(matchCompany({ company: "Planet Labs PBC", domain: "planet.test" }, "Planet")).toBe("exact");
    expect(matchCompany(acme, "Acme Dental")).toBeNull();
    expect(matchCompany(acme, "Robotics")).toBeNull();
    expect(matchCompany(acme, "Newname", "https://www.linkedin.com/company/acme-hq/", new Set(["acme-hq"]))).toBe("exact"); // renamed
    expect(matchCompany(acme, null)).toBeNull();
  });

  it("text: current, former, or just a word", () => {
    const slack = { company: "Slack", domain: "slack.test" };
    expect(mentions("VP Sales at Slack", slack)).toBe("current");
    expect(mentions("Building things. Formerly VP Sales at Slack", slack)).toBe("former");
    expect(mentions("Ex-Slack, now founder", slack)).toBe("former");
    expect(mentions("Slack alum", slack)).toBe("former");
    expect(mentions("I cut slack for nobody", slack)).toBeNull();
    expect(mentions("Slackline coach", slack)).toBeNull();
  });
});

describe("verdicts", () => {
  const one = (over: Partial<ContactRow> = {}) => importContacts([{ id: "x", full_name: "Jane Roe", company_name: "Acme Robotics", company_domain: "acmerobotics.test", ...over }]).contacts;
  const run = (rows: Partial<LinkedInRow>[], opts: { contact?: Partial<ContactRow>; site?: Partial<PresenceRow> } = {}) => {
    const contacts = one(opts.contact);
    const plan = planFreshness(contacts, { companySites: true });
    const query = plan.queries[0]?.query;
    const li = rows.map((r, i) => ({ dataType: "profile", url: `https://www.linkedin.com/in/p${i}`, name: "Jane Roe", search: query ? { query, position: i + 1 } : null, ...r }) as LinkedInRow);
    const sites = opts.site ? [{ businessId: "acmerobotics.test", website: { url: "https://acmerobotics.test", status: "ok" }, ...opts.site } as PresenceRow] : [];
    return checkContacts(contacts, { plan: [plan], rows: li, sites })[0];
  };

  it("short first names match only someone who works at that company", () => {
    const contact = { full_name: "Zach Roe" };
    expect(run([{ name: "Zachary Roe", current_companies: ["Acme Robotics"] }], { contact })).toMatchObject({ status: "still_there", confidence: "verified" });
    expect(run([{ name: "Zachary Roe", current_companies: ["Globex"] }], { contact }).status).toBe("unverified");
    expect(run([{ name: "Zoe Roe", current_companies: ["Acme Robotics"] }], { contact }).status).toBe("unverified");
  });

  it("still there: current employer, raised by the company's site", () => {
    expect(run([{ current_companies: ["Acme Robotics"] }])).toMatchObject({ status: "still_there", confidence: "verified", recommended_action: "keep" });
    const site = { people: [{ name: "Jane Roe", role: "COO", credential: null, source: "team" }] };
    expect(run([], { site })).toMatchObject({ status: "still_there", confidence: "probable", seen_on_company_site: true });
  });

  it("moved: dated history or the CRM's own URL is verified; a search hit alone needs a review", () => {
    const dated = run([{ current_companies: ["Globex"], experience: [{ company: "Globex", current: true, company_url: "https://www.linkedin.com/company/globex/" }, { company: "Acme Robotics", end: "May 2026", current: false }] }]);
    expect(dated).toMatchObject({ status: "moved", confidence: "verified", current_company: "Globex", moved_on: "May 2026", recommended_action: "update_company", current_company_linkedin: "https://www.linkedin.com/company/globex/" });
    const url = run([{ url: "https://www.linkedin.com/in/jane-roe", current_companies: ["Globex"], search: null }], { contact: { linkedin_url: "https://www.linkedin.com/in/jane-roe" } });
    expect(url).toMatchObject({ status: "moved", confidence: "verified" });
    expect(run([{ current_companies: ["Globex"] }])).toMatchObject({ status: "moved", confidence: "possible", moved_on: null, recommended_action: "review" });
    expect(run([{ current_companies: ["Globex"], headline: "VP, Revenue Operations at Globex" }], { contact: { title: "Director of Revenue Operations" } })).toMatchObject({ status: "moved", confidence: "probable" });
    expect(run([{ current_companies: ["Globex"], about: "Before this I was COO of Acme Robotics." }])).toMatchObject({ status: "moved", confidence: "probable", recommended_action: "update_company" });
  });

  it("never moved on a name alone", () => {
    const r = run([{ current_companies: ["Globex"], search: { query: "another contact's search", position: 1 } }]);
    expect(r).toMatchObject({ status: "unverified", confidence: null, current_company: null, profile_url: null, recommended_action: "review" });
    expect(run([{ name: "Janet Rowe", current_companies: ["Globex"] }]).status).toBe("unverified");
  });

  it("namesakes, and a site that disagrees, need a review", () => {
    expect(run([{ current_companies: ["Globex"] }, { current_companies: ["Initech"] }])).toMatchObject({ status: "moved", confidence: "possible", recommended_action: "review" });
    const site = { people: [{ name: "Jane Roe", role: null, credential: null, source: "team" }] };
    expect(run([{ current_companies: ["Globex"] }], { site })).toMatchObject({ status: "still_there", confidence: "possible", current_company: "Acme Robotics", profile_url: null, current_title: null, recommended_action: "review" });
    expect(run([{ current_companies: ["Globex"], about: "Formerly at Acme Robotics." }], { site })).toMatchObject({ status: "moved", confidence: "possible", recommended_action: "review" });
    // a namesake elsewhere doesn't outweigh the one who works there
    expect(run([{ current_companies: ["Globex"] }, { current_companies: ["Acme Robotics"] }])).toMatchObject({ status: "still_there", confidence: "verified" });
  });

  it("left, with nothing current; a second role in the headline", () => {
    expect(run([{ experience: [{ company: "Acme Robotics", end: "2025", current: false }] }])).toMatchObject({ status: "left_unknown", recommended_action: "re-find_contact", moved_on: "2025" });
    expect(run([{ headline: "Founder at Globex, board member at Acme Robotics", current_companies: ["Globex"] }])).toMatchObject({ status: "still_there", recommended_action: "review" });
  });

  it("the CSV has a line per CRM row and no live formulas", () => {
    const r = { ...run([{ current_companies: ["=HYPERLINK(1)"] }]), input_row_ids: ["a", "b"] };
    const lines = freshnessCsv([r]).trim().split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain(",'=HYPERLINK(1),");
  });

  it("the second pass asks only for the unverified", () => {
    const contacts = importContacts([{ full_name: "Jane Roe", company_name: "Acme" }, { full_name: "Sam Lee", company_name: "Acme" }]).contacts;
    const plan = planFreshness(contacts, { companySites: true });
    const rows = [{ dataType: "profile", url: "https://www.linkedin.com/in/a", name: "Jane Roe", current_companies: ["Acme"] }] as LinkedInRow[];
    const retry = planRetry(contacts, checkContacts(contacts, { plan: [plan], rows, sites: [] }));
    expect(retry.queries.map((q) => q.query)).toEqual(['site:linkedin.com/in "Sam Lee" Acme']);
  });
});

describe("the tools", () => {
  it("import -> check -> sheet -> export -> retry", async () => {
    const t = await connect();
    const csv = "Record ID,Full name,Company domain\n1,Jane Roe,acme.test\n2,Jane Roe,acme.test\n3,Sam Lee,acme.test\n";
    const imp = await t.call("import_contacts", { csv });
    expect(imp.body.result).toMatchObject({ rows: 3, contacts: 2, duplicates_merged: 1 });
    expect(imp.body.result.next_steps[0].estimate_usd_at_most).toBeGreaterThan(0);
    expect(t.apify.started).toHaveLength(0);
    expect(atob(imp.body.job_id.slice(4).replace(/-/g, "+").replace(/_/g, "/"))).not.toContain("Jane"); // people stay out of job ids

    const query = 'site:linkedin.com/in "Jane Roe" "acme"';
    t.apify.datasets["ds-run1"] = [{ dataType: "profile", url: "https://www.linkedin.com/in/jr", name: "Jane Roe", current_companies: ["Globex"], search: { query, position: 1 } }];
    t.apify.datasets["ds-run2"] = [{ businessId: "acme.test", website: { url: "https://acme.test", status: "ok" }, people: [] }];
    const chk = await t.call("check_freshness", { job_id: imp.body.job_id });
    const [li, site] = t.apify.started;
    expect(li.input).toMatchObject({ googleQueries: [query, 'site:linkedin.com/in "Sam Lee" "acme"'], maxResultsPerQuery: 2, maxItems: 4 });
    expect(site.input).toMatchObject({ platforms: [], readContactPage: false, businesses: [{ id: "acme.test", website: "https://acme.test" }] });
    expect(chk.body.result).toMatchObject({ contacts: 2, crm_rows: 3, status: { moved: 1, unverified: 1 } });

    const sheet = await t.call("freshness_sheet", { job_id: chk.body.job_id, status: "moved" });
    expect(sheet.body.rows).toHaveLength(1);
    expect(sheet.body.rows[0]).toMatchObject({ input_row_ids: ["1", "2"], current_company: "Globex" });
    expect((await t.call("export_contacts", { job_id: chk.body.job_id, changes_only: true })).raw.trim().split("\n")).toHaveLength(1); // a hint isn't a change
    const out = await t.call("export_contacts", { job_id: chk.body.job_id });
    expect(out.raw.trim().split("\n").map((l) => l.split(",")[0])).toEqual(["id", "1", "2", "3"]);

    t.apify.datasets["ds-run3"] = [{ dataType: "profile", url: "https://www.linkedin.com/in/sl", name: "Sam Lee", current_companies: ["Acme"], search: null }];
    const again = await t.call("check_freshness", { job_id: chk.body.job_id });
    expect(t.apify.started[2].input.googleQueries).toEqual(['site:linkedin.com/in "Sam Lee" acme']);
    expect(again.body.result.status).toEqual({ moved: 1, still_there: 1 });
    expect((await t.call("check_freshness", { job_id: again.body.job_id })).error).toBe(true);
    expect((await t.call("lead_sheet", { job_id: chk.body.job_id })).error).toBe(true);
  });
});
