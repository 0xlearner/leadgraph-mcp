# Account signals: a weekly check from n8n to Slack

Use case: **buying signals at target accounts**. Run on 2026-12-15 with the [weekly n8n workflow](n8n/weekly-account-signals.json) against the hosted server; no AI agent involved.

## Input

The **Settings** node, with two accounts:

```js
monitor: "my-accounts",
accounts: [
  { domain: "notion.com", name: "Notion" },
  { domain: "lattice.com", name: "Lattice" },
],
signals: ["hiring", "company", "leadership", "tech", "website"],
min_strength: "low",
```

## What the workflow called

1. `watch_accounts` with the settings above and `wait_s: 0`
1. `job_status` every 30 seconds until the check finished
1. `account_signals` {"checks": 1, "min_strength": "low", "limit": 100}

| Run | Time | Apify cost | Signals |
|---|---|---|---|
| 1, the baseline | 2 min | $0.09 | none, as intended: no Slack message |
| 2 | 6 min | $0.10 | 5 |

**These five signals were provoked.** Nothing changes at a company within three minutes, so a few entries were deleted from the saved baseline before run 2 to make the check find them again. The pages and tools are real; that they were new isn't.

## Slack message

> 5 account signals this week
>
> **Notion**
> • added Contentful (cms) ([source](https://notion.com))
> • homepage now links to a new product page: Product ([source](https://notion.com/product/all-features))
> • homepage now links to a new solution page: Small businesses ([source](https://notion.com/teams))
>
> **Lattice**
> • homepage now links to 2 more product pages: Explore Our Platform High-performing teams are built here, Habits Make high performance a habit ([source](https://lattice.com/platform))
> • added Google Ads (advertising) ([source](https://lattice.com))

The page names are the link texts of the site's menu, so they can be wordy.

## One row per signal

The same signals as items, for a sheet or a CRM:

```json
{
  "detected_at": "2026-12-15T15:12:17.134Z",
  "domain": "notion.com",
  "company": "Notion",
  "type": "page_added",
  "strength": "med",
  "summary": "homepage now links to a new solution page: Small businesses",
  "evidence_url": "https://notion.com/teams"
}
```

`company` (headcount and followers) had nothing verified for either account in these runs. `job_status` lists such gaps under `not_read`, and nothing is concluded from them.
