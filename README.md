# leadgraph-mcp

An MCP server for **local lead generation**. Ask your assistant for "dentists in Austin whose Instagram went quiet, and who runs them", and it:

1. **finds the businesses** on Google Maps (or takes your own list, or a [placegraph-mcp](https://github.com/0xlearner/placegraph-mcp) job);
2. **checks their presence**: is the website alive, which business email and phone it publishes, who its team page names, and which Instagram, Facebook, TikTok and YouTube accounts are really theirs, with followers and **when each last posted**;
3. **finds the decision-makers** on LinkedIn, each with a tier (*verified*, *probable*, *possible*) and the evidence behind it;

then returns one scored, explained row per business, ready for your CRM (CSV), a spreadsheet, or Neo4j.

> Most lead lists tell you a business exists. This one tells you whether anyone is home: a dental practice that last posted on Instagram 4 years ago, with the owner's LinkedIn and the front desk's inbox.

It also checks whether the contacts in your CRM [still work where it says](#b2b-do-your-crm-contacts-still-work-there).

Data comes from three actors on Apify, run on **your** Apify account (you pay per result, see [Costs](#costs)): [Google Maps Full Suite](https://apify.com/nextgensda/google-maps-full-suite), [Business Website Contacts & Social Media Presence](https://apify.com/nextgensda/business-presence) and [LinkedIn Profile & Company Search](https://apify.com/nextgensda/linkedin-scraper). The server itself is free and open source.

## What you can ask

| You are | Ask your assistant | `focus` |
|---|---|---|
| **A social media agency** | "Dentists in Austin whose Instagram or Facebook went quiet, with someone to contact" | `social_agency` |
| **A web / SEO agency** | "Roofers in Dallas with a dead website or no public email" | `web_agency` |
| **A B2B sales team** | "Dental practices near Houston and who runs them, with a business email" | `b2b_sales` |
| **Medical billing / coding** | "Independent family practices in Houston (no hospital groups) and who runs them" | `b2b_sales` |
| **Reputation management** | "From my placegraph territory job: businesses trailing their competitors, with their owners" | `reputation` |
| **AI visibility (AEO)** | "Roofers in Dallas that ChatGPT doesn't recommend though they're as good as the ones it does, with who to contact" | `aeo_agency` |
| **CRM / RevOps** | "Add social accounts and decision-makers to these 80 accounts" (your rows) | any |

**[Worked examples](examples/README.md)**: one per use case, run from a plain prompt in Claude Code, with the tools it picked, its answer and the Apify cost ($0.04 to $0.66 each, six use cases). **[n8n workflows](examples/n8n/README.md)**: weekly account signals and a monthly CRM freshness check, ready to import.

### Example: 15 Austin dentists (December 2026)

One prompt, three steps, about 9 minutes, **$0.53**:

- **Websites:** 15 of 15 working; a business inbox on 13 (info@, frontdesk@, care@…), staff members' personal addresses withheld.
- **Social:** 33 accounts read, 9 practices active in the last 30 days, **10 silent on at least one platform for over 6 months**. One practice's Instagram, Facebook and YouTube had all been quiet for 10 months to 3 years.
- **Decision-makers:** found for 10 of 15: **6 verified** (the practice's own site names the dentist and the profile matches city and profession, or their LinkedIn lists the practice's domain), **4 probable** (their LinkedIn employer is the practice, in Austin). An owner, an operations director, an office manager and dentists; where only staff turned up (assistants, hygienists), no one is called the decision-maker.

`focus: social_agency` put the practice with every account silent on top; `b2b_sales` put the ones with a verified dentist and a business inbox on top.

### Example: 10 Dallas roofers

About 2.5 minutes, **$0.30**: business inbox on 8 of 10, decision-maker for 7 (5 verified), one roofer's Instagram silent for 4 years and Facebook for 2.5, one whose site links an Instagram account that no longer exists (`instagram_link_broken`).

## Directories

Listed in the [official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=leadgraph) (`io.github.0xlearner/leadgraph-mcp`) and on Glama:

<a href="https://glama.ai/mcp/servers/0xlearner/leadgraph-mcp"><img width="380" height="200" src="https://glama.ai/mcp/servers/0xlearner/leadgraph-mcp/badge" alt="leadgraph MCP server on Glama" /></a>

On [Glama](https://glama.ai/mcp/servers/0xlearner/leadgraph-mcp) you can browse the tools, check the server's quality score, and try it online in the [MCP Inspector](https://glama.ai/mcp/inspector) before installing.

## Install

You need an [Apify API token](https://console.apify.com/settings/integrations). A free Apify account includes monthly credit.

**Hosted (no install).** The server runs on Cloudflare Workers at `https://leadgraph-mcp.rhat398.workers.dev/mcp` (Streamable HTTP). Send your Apify token as a bearer header; it's used for that request only and never stored or logged:

```bash
claude mcp add --transport http leadgraph https://leadgraph-mcp.rhat398.workers.dev/mcp \
  --header "Authorization: Bearer apify_api_..."
```

Clients that can't set headers (claude.ai custom connectors, which use OAuth) aren't supported yet. Or run it locally:

**Claude Code**

```bash
claude mcp add leadgraph -e APIFY_TOKEN=apify_api_... -- npx -y github:0xlearner/leadgraph-mcp
```

**Claude Desktop, Cursor, VS Code** (`mcpServers` config):

```json
{
  "mcpServers": {
    "leadgraph": {
      "command": "npx",
      "args": ["-y", "github:0xlearner/leadgraph-mcp"],
      "env": { "APIFY_TOKEN": "apify_api_..." }
    }
  }
}
```

Works well next to placegraph-mcp: its job ids are accepted by `import_businesses`. (The few placegraph functions leadgraph uses are vendored in `src/placegraph/`, so it installs from npm alone.)

**Docker**: `docker build -t leadgraph-mcp . && docker run -i --rm -e APIFY_TOKEN=apify_api_... leadgraph-mcp` (stdio).

## Tools

| Tool | What it does | Starts runs |
|---|---|---|
| `estimate_pipeline` | Upper-bound cost of each step for N businesses. | no |
| `find_businesses` | Google Maps search (optionally a grid past ~120 per search): name, category, address, phone, website, rating. | yes |
| `import_businesses` | Your own rows (up to 100), or a placegraph job (its competitor context comes along). | no |
| `check_ai_visibility` | Asks ChatGPT and Google AI Mode for this trade in this place (5 questions, twice each) and shows which of the businesses they name, who is named instead, and the sites the engines read. One price however long the list. | yes |
| `check_presence` | Website status, business emails, phones, the team; each social account's match to the business, followers, last post, posts in 90 days. | yes |
| `find_decision_makers` | LinkedIn: company pages the websites link (and the people they list), the business name, the people the website names. Tiered, with evidence. | yes |
| `job_status` | A step's status; when done, its result and the next step with its estimate. | no |
| `lead_sheet` | The joined list, scored by `focus`, with filters (`has_email`, `has_decision_maker`, `inactive_on`, `flag`, `min_score`). | no |
| `lead_profile` | Everything about one business: every person and account with its evidence, scores for every focus. | no |
| `export_leads` | `csv` (one row per business, CRM-ready), `json`, `cypher` (Neo4j: Business, Account, Person). | no |

**Jobs.** Each step takes minutes. A step waits up to `wait_s` (default 45 s), then returns a `job_id`; `job_status(job_id)` returns the result when it's done, including the next step's call and estimate. Job ids are self-contained: they work in a later conversation too, while Apify keeps the runs' data (your plan's retention).

## How accounts and people are matched

**Social accounts** (`tier` on each account):

| Tier | Meaning |
|---|---|
| `mutual` | the website links the account and the account links back: certain |
| `website` | the website links it (header, footer or structured data; site builders' own accounts are left out) |
| `profile` | only the account links the website |

**People** (`tier` on each person):

| Tier | Meaning |
|---|---|
| `verified` | their LinkedIn lists the business's domain; **or** the business's own website names them and the profile is in the same city and profession; **or** the business's LinkedIn page (its website is the business's domain) lists them, in the city |
| `probable` | their LinkedIn employer, headline or title names the business, in the city |
| `possible` | weaker (e.g. the right employer, another city). Listed, never scored |

Same-name profiles in other cities are dropped. `decision_maker` is `yes` for owner, founder, partner, principal, director, manager roles; `likely` for the practitioner at a small practice (Dr, DDS, Esq.); `no` for staff (assistant, hygienist, coordinator…), who are listed but never chosen.

### Which business an AI answer means

`check_ai_visibility` counts a business as **named** only when the name fits and so does the place: its address, phone, own website, or exact Google rating and review count (`certain`), or a distinctive name that only one business on the list has (`probable`). Another branch of a chain or a generic name is `unclear`, never named and never left out. Google's sponsored block doesn't count. Checked by hand on four December 2026 runs of 100 businesses each: Houston family doctors, 13 of 14 named businesses right, then 13 of 13 after fixing that one; Phoenix family lawyers, 21 of 21 named businesses right with the rules as they were; Dallas roofers, 22 of 23, then 22 of 22 after fixing that one; Austin dentists, on which the rules were written, 19 of 19.

Most businesses are left out of AI answers, so that alone says little. `strong_but_left_out` lists those rated and reviewed at least like the typical named one. Answers change from day to day: quote the count and the date ("named in 0 of 19 answers on December 16"), never "you're not in ChatGPT". `pitch_line` does that for each business, and stays empty when a match is unclear or fewer than 8 answers named anyone.

**With [CiteScope](https://apify.com/nextgensda/citescope)** (a separate MCP server: citations, share of voice, content gaps):

- Answers you already paid for there can be used here for free: `check_ai_visibility(job_id, reuse: "<CiteScope job_id or citescope-worker run id>")`. Only its ChatGPT and Google answers to questions about this trade in this city count; pass `prompts` to choose others. The answers keep their own date, which the pitch line states.
- `lead_profile` gives the CiteScope `content_gaps` call for that business, with the questions, its site and its competitors filled in (about $0.33, or $0.05 when the answers came from a CiteScope job: it then reuses that job): which pages the engines cite, and where its own are missing.

To pay for contacts only where there's a case: `check_ai_visibility` → `check_presence(pick: ai_left_out)` → `find_decision_makers` → `lead_sheet(focus: aeo_agency)`. Flags: `ai_left_out_but_strong`, `ai_names_a_weaker_competitor`, `ai_cites_but_does_not_name`, `ai_match_unclear`, `ai_other_trade`, `ai_group_location` (likely a branch of a larger group). To choose the businesses yourself, pass `check_presence(business_ids: [...])`. Worked examples: [family lawyers](examples/aeo-agency.md), [medical practices](examples/medical-billing-ai.md). The same steps behind a plain form, with a report page: [Local AI Visibility Leads](https://apify.com/nextgensda/local-ai-visibility-leads) on the Apify Store.

A Maps search for "family lawyer" also returns criminal defence and injury firms. Being left out of answers about another trade is no case, so their Google categories are checked: `trade_fit` 1 or 0.9 does this trade, 0.5 is a sideline or can't be told, 0 is another trade (never picked, no pitch). Two offices of one firm are picked once. Exports get `ai_*` columns, with the competitor named most, the sites the engines read, and a link to a saved answer.

## Scores

All 0-100, computed on the server from the row (change them in `src/score.ts`):

- **presence_score**: per platform, 1 if the business's own account posted in the last 30 days, 0.5 in 90 days, 0 otherwise or missing; platforms weighted by how many businesses in the batch use them (at least 0.1).
- **contactability**: business email 50, phone 20, decision-maker 30 × tier (verified 1, probable 0.7).
- **lead_score** by `focus`:
  - `social_agency`: 55 × (1 − presence/100) + 25 × email + 20 × decision-maker tier (no website and no accounts: 0);
  - `web_agency`: 60 × website problem (no site or dead 1, blocks visitors 0.7, no public email 0.5) + 20 × phone + 20 × decision-maker tier;
  - `b2b_sales`: 50 × decision-maker tier (×1.2 for a decision-maker role, capped) + 30 × email + 20 × phone;
  - `reputation`: 60 × rating gap to Google's "people also search for" competitors (0.5 stars = full; without them, 4.7 − rating over 0.7) + 20 × email + 20 × decision-maker tier.
  - `aeo_agency` (after `check_ai_visibility`): 60 × AI opportunity (left out = 1 × `trade_fit`, named less than the most-named business = up to 0.5, unclear = 0; times its rating and reviews against the typical named business) + 20 × email + 20 × decision-maker tier. 0 without an opportunity.

Flags explain the rest: `website_dead`, `no_public_email`, `instagram_inactive_90d`, `facebook_link_broken`, `no_tiktok_while_40pct_of_peers_have_one`, `no_decision_maker_found`, `rating_below_competitors`…

## B2B: do your CRM contacts still work there?

Leads above are local businesses you don't know yet. This is the other half: contacts you already have. Paste a CRM export and ask *"which of these people left, and where are they now?"*

| Tool | What it does | Runs an actor |
|---|---|---|
| `import_contacts` | Rows or CSV text (HubSpot and Salesforce headers recognised). Cleans names and merges duplicates first, so a person in three rows is checked once. | no |
| `check_freshness` | Reads each person's public LinkedIn profile and the company's own team page. Run it again on its own result to search more broadly for the unverified. | yes |
| `find_replacements` | For the people who left: who holds their role at the old company now? Up to three candidates each. | yes |
| `freshness_sheet` | One row per person: status, confidence, current employer, evidence, recommended action. | no |
| `export_contacts` | CSV with your record ids, one line per CRM row. `changes_only` leaves out everything that doesn't need an update. | no |

| Status | Means | Action |
|---|---|---|
| `still_there` | a current employer on their profile is the CRM's company, or its own site names them | `keep` |
| `moved` | their current employer is another company, and something ties this person to the old one | `update_company` |
| `left_unknown` | the old job has ended and no current one is shown | `re-find_contact` |
| `unverified` | nothing could be tied to the contact. **It doesn't mean they left** | `review` |

**Confidence.** `verified`: the profile URL came from your CRM, or the old job is listed as ended. `probable`: their own text names the old company, or their work matches the CRM title. `possible`: only a hint (Google finds the company on a profile of that name); the action is then always `review`.

**Give `linkedin_url` when you have it.** The identity is then certain, no search is needed (a search takes about 9 seconds, so one check takes at most 300 contacts without a URL), and it's cheaper: at most $0.004 a contact, against about $0.01 with a search. Reading the company's team page adds $0.003 a company.

**What public LinkedIn shows.** Most profiles show a visitor only the current employer; earlier jobs and dates are masked. `moved_on` is therefore usually empty, and `current_title` is what Google shows. The employer LinkedIn lists first can be a board seat: compare it with the title before you overwrite a field.

**How well it does.** Checked on 76 real people (December 2026, without LinkedIn URLs): 57 got a verdict, 54 of them right; 19 (25%) stayed `unverified`, mostly because their public page hides the employer or Google has no page for them. Ten made-up contacts ("Maria Garcia at Plaid") gave five wrong `moved`, all `possible` and so all sent to `review`. Most real moves found by a search are `possible` too: expect to look at them. Executives are over-represented in the sample, so your list may differ. Running `check_freshness` again on the result resolved nobody else here; a LinkedIn URL helps more.

### Someone left: who has the job now?

`find_replacements(job_id)` takes a finished check and searches LinkedIn for the old company and the CRM title, then reads the profiles. It also uses the company's team page. The candidates appear in `freshness_sheet`, and the best one in `export_contacts` (`replacement_name`, `replacement_title`, `replacement_linkedin_url`, `replacement_confidence`).

| Confidence | Means |
|---|---|
| `verified` | they work there in that role, and the company's own site says so |
| `probable` | they work there in that role, by their profile, or by the team page alone |
| `possible` | a narrower or wider remit, another level, or an employer that isn't certain |

- It tells you who holds the role, not that they took over from your contact.
- People write their own titles. In the live test one profile claimed to be the CEO of a company whose CEO is someone else; it came back as `possible`. At a large company "CFO" can also be a division's.
- Contacts need a `title` in the CRM, or give `role`. Confirm departures marked `possible` first and pass those people's `contact_ids`.
- Call it again with its own `job_id` to search the roles still without a candidate under another spelling of the title. In the live test (20 roles, December 2026) the first call found someone for 10 and the second for 3 more. The other 7 had nobody whose public page shows both the employer and the title. That cost $0.28 at list price.

### HubSpot and Salesforce

1. Export a view with the record id, name, company or company domain, email, title, and the LinkedIn URL if you keep one.
2. `import_contacts` → `check_freshness` → `export_contacts(changes_only: true)`.
3. Re-import with the record id as the key, and map the new employer to **its own property** (say, *Verified employer*) before you overwrite *Company name*. Don't map empty columns, so nothing your team typed gets blanked.

### Watching accounts for buying signals

| Tool | What it does | Runs an actor |
|---|---|---|
| `watch_accounts` | Create a monitor for up to 200 company domains, or run its next check. The first check is a baseline and reports nothing. | yes |
| `account_signals` | What changed: one row per signal with its evidence, strength and an `account_score` per company. `format: "csv"` for Clay, n8n or a sheet. | no |
| `account_timeline` | One company: open jobs by function, headcount, known leaders, every signal so far. | no |

| Source | Signals |
|---|---|
| `hiring` (Indeed) | new postings, a hiring surge, an open leadership role, a posting that names your `job_keywords` |
| `company` (LinkedIn page) | headcount band or follower changes |
| `leadership` (LinkedIn) | a leader who left or arrived |
| `tech` (website, off by default, no extra charge) | a technology added or removed: marketing automation, chat, analytics, shop, payments and more, about 170. Name the ones you care about in `technologies` and they count as high |
| `website` (off by default, no extra charge) | pages the homepage newly links to (product, solution, comparison, integration, partners...), plan and price changes, names that appear on or disappear from the team page |
| `news` (off by default, no extra charge) | funding, acquisitions (either side), IPO plans, layoffs, executive hires, new offices; product launches as low |
| `employer` (Glassdoor, off by default) | rating changes, a new CEO, reviews that mention layoffs |

A technology counts as removed only after two checks in a row miss it. Tools loaded after consent, or used only inside a company, can't be seen.

Website changes follow the same rule: a price change, a dropped page or a name gone from the team page is reported only when two checks in a row show it, so about a week later. A name gone from a team page isn't proof that the person left. Prices are the ones shown to a visitor from the US. Prices drawn by scripts can't be read, and amounts that aren't tied to a plan come back as `low`: some pages vary them between visits. In a replay of archived versions of 17 software companies' sites (April to August 2026) it found, for example, Zendesk's Contact Center going from $50 to $83.

News comes from Google News headlines, and only from the headline. One counts when the company itself does the thing ("Ramp raises...", not "Boat ramp closes..."), so some news is missed, and companies with little press get none. Give each account its name as the press writes it. One event is reported once, with the number of articles. On 25 companies the rules had not been tuned on (90 days, December 2026) they gave 40 signals; one was about another company of the same name (Mercury), three took a raised forecast or a revenue figure for funding (since fixed), and at least four events were missed over their wording (since added).

A source with nothing verified for a domain is listed under `not_read` and nothing is concluded from it. Nothing is scheduled for you: run `watch_accounts(monitor: "name")` about once a week, from a scheduled agent if you like. Snapshots are kept in the key-value store `leadgraph-account-monitors` on your own Apify account; delete it to forget everything. A check of three companies cost $0.05 to $0.08.

### Personal data

Only public professional data is read; no personal emails or phone numbers are looked up. Imported contacts are saved in a private, unnamed dataset on **your** Apify account, which Apify deletes after your plan's retention period; the job id carries no names. For people in the EU or UK you need a lawful basis (usually legitimate interest, documented); `exclude_countries` leaves contacts out by their country column.

## Costs

Each step shows its estimate first, refuses to start above `max_cost_usd` (default $5), and is capped at its estimate on Apify. Measured in December 2026:

| Task | Time | Cost |
|---|---|---|
| 15 dentists, all three steps | ~9 min | $0.53 |
| 10 roofers, all three steps | ~2.5 min | $0.30 |
| Find businesses, per business | | ~$0.002 |
| AI visibility, per list (20 answers) | 5-19 min | $0.35 |
| 100 Phoenix family lawyers, AI visibility, contacts for 15 | 32 min | $1.02 |
| Presence, per business (website + ~2 accounts) | | ~$0.01 |
| Decision-makers, per business | | ~$0.015-0.02 |

`lead_sheet`, `lead_profile` and `export_leads` cost nothing: they reuse finished jobs' data.

## Good to know

- **Emails are business inboxes** (info@, office@, names of the business) unless you ask `check_presence` for `personal_emails`; staff members' own addresses published on websites are counted (`personal_emails_withheld`) but not returned. No email guessing, no personal phone numbers.
- **LinkedIn searches can come back empty** when Google limits them for a while; the result says which businesses weren't reached. Run `find_decision_makers` again later.
- **Facebook pages that can't be seen logged out** (removed, renamed, age-restricted, or a personal profile) are reported as `unavailable` with `facebook_link_broken`.
- **YouTube upload dates are approximate** (YouTube shows "3 weeks ago").
- **Hosted server limits.** The hosted endpoint runs on Cloudflare's free plan, which gives each call a small CPU and request budget: `lead_sheet` returns up to 100 rows per call (page with `offset`), and a call that would need more requests than the budget says so. Measured: a 100-business sheet in 15-42 ms of CPU. The local server (`npx`) has no such limits.
- You're responsible for using the data lawfully, including how you contact people (GDPR, CAN-SPAM, PECR).

## Development

```bash
npm install
npm test            # offline: fixtures from a real job, people pseudonymized
npm run build
APIFY_TOKEN=... node scripts/live-smoke.mjs dentist "Austin, TX" 15   # live, ~$0.50
APIFY_TOKEN=... node scripts/weekly-check.mjs   # five known businesses, all steps, ~$0.15 (also weekly in CI)
```

## License

Apache-2.0
