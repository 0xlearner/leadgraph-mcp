# Examples

One worked example per use case: the prompt, the tools Claude picked, its answer and what the data cost on Apify. Run on 2026-12-04 in Claude Code (headless, Claude Opus 5.5); no prompt names a tool. Answers are verbatim except that people's names are replaced with `[name]` and personal addresses removed. Where the run showed a problem, the fix is under "Since this run".

| Example | Use case | Apify cost |
|---|---|---|
| [Social media agency: Austin dentists gone quiet](social-agency.md) | social media agency prospecting | $0.52 |
| [Web agency: Dallas roofers with dead or weak websites](web-agency.md) | web / SEO agency prospecting | $0.66 |
| [B2B sales: small Chicago law firms and who runs them](b2b-sales.md) | B2B sales to small businesses | $0.49 |
| [Reputation management: Austin dentists trailing the local norm (with placegraph)](reputation.md) | reputation management, with placegraph-mcp | $0.51 |
| [CRM enrichment: five Atlanta salons from a CRM export](crm-enrichment.md) | CRM enrichment | $0.04 |
| [Medical billing and coding: independent family practices in Houston](medical-billing.md) | B2B sales to medical practices (billing, coding, insurance claims) | $0.23 |

## With the AI visibility check

What ChatGPT and Google's AI Mode answer, and who they leave out. Called from a script in December 2026, without an AI agent.

| Example | Use case | Apify cost |
|---|---|---|
| [AI visibility agency: Phoenix family lawyers that AI answers leave out](aeo-agency.md) | selling AI visibility (AEO / GEO) | $0.93 |
| [Medical billing: independent Houston practices that AI answers leave out](medical-billing-ai.md) | B2B sales to medical practices, with a reason to call | $0.79 |

## On a schedule, with n8n

The same tools without an AI agent: [two n8n workflows to import](n8n/README.md), each with an example run from 2026-12-15.

| Example | Use case | Apify cost |
|---|---|---|
| [Account signals: a weekly check from n8n to Slack](account-signals.md) | buying signals at target accounts | $0.10 a check for 2 accounts |
| [CRM freshness: who left, and who has the job now](crm-freshness.md) | keeping CRM contacts up to date | $0.06 for 3 contacts |

Costs are what the actors charged (pay per event) for that run. Claude's own usage is separate.
