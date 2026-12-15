# n8n workflows

Two workflows that run leadgraph on a schedule, without an AI agent. They call the hosted server's tools over HTTP with n8n's own nodes, so there is nothing to install in n8n.

| Workflow | What it does | Example run |
|---|---|---|
| [weekly-account-signals.json](weekly-account-signals.json) | Every Monday: what changed at the companies you watch (hiring, leadership, tech stack, pages and prices), posted to Slack | [account-signals.md](../account-signals.md) |
| [monthly-crm-freshness.json](monthly-crm-freshness.json) | On the 1st: which CRM contacts left their company, where they work now, and who holds their role; a Slack message and a CSV | [crm-freshness.md](../crm-freshness.md) |

## Set up

1. In n8n, create a workflow and choose **Import from file** (or paste the JSON into the canvas).
2. Create a **Header Auth** credential: name `Authorization`, value `Bearer apify_api_...` with your [Apify API token](https://console.apify.com/settings/integrations). Pick it in every node whose name starts with *leadgraph:*.
3. Open **Settings** and put in your [Slack incoming webhook](https://api.slack.com/messaging/webhooks) URL, and your accounts (weekly) or spending limit (monthly).
4. Monthly only: replace the **Contacts** node, which holds two made-up people, with your CRM's node, and match its field names in **Map fields**.
5. Run it once by hand, then activate it.

To write to a sheet or a CRM, connect its node after **One row per signal** (weekly) or **People who left** (monthly): one item per row. Neither workflow changes anything in your CRM by itself.

## Good to know

- **The first weekly run reports nothing.** It's the baseline. Price changes, and things that disappear from a website, are reported when two checks in a row show them.
- **Cost.** Runs are billed to your Apify account. `max_cost_usd` in **Settings** stops a step from starting when its estimate is higher; the monthly workflow has two paid steps, each with that limit.
- **Contacts.** A LinkedIn URL is the best input: no search, and the identity is certain. One check takes at most 300 contacts without one. The hosted server returns at most 100 people per sheet, people who left first. With more leavers than that, split the list.
- **`possible`** means: check by hand before you change the CRM. A replacement holds the role now; that they took over from your contact isn't known.
- **Nodes that start paid runs don't retry** after a network error, so nothing is paid for twice. The others retry three times.
- **"Apify storage 401"** means the token in the credential is wrong. "This monitor's last check is still running" means what it says: run the workflow again later.
- **Self-hosted server:** change `leadgraph_url` in **Settings**.

Tested on n8n 3.6.4 in December 2026, started by hand and by their schedules, with a local address in place of Slack.
