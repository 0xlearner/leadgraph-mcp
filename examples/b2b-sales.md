# B2B sales: small Chicago law firms and who runs them

Use case: **B2B sales to small businesses**. Run on 2026-12-04 in Claude Code (headless, Claude Opus 5.5) with leadgraph-mcp as the only MCP servers. The prompt doesn't name any tool. People's names in the answer are replaced with `[name]`.

## Prompt

> I sell practice-management software to small law firms. Give me 10 small law firms in Chicago, IL with a decision-maker I can actually reach: their name, role, how sure you are it's really them, and a business email or phone. Stay under $1.50.

## What Claude called

1. `estimate_pipeline` {"businesses": 20, "platforms": ["facebook"]}
1. `find_businesses` {"query": "law firm", "location": "Chicago, IL", "max_places": 30, "max_cost_usd": 0.1}
1. `check_presence` {"n": 20, "pick": "fewest_reviews", "min_reviews": 5, "platforms": ["facebook"], "max_cost_usd": 0.2, "wait_s": 120}
1. `find_decision_makers` {"max_cost_usd": 0.65, "wait_s": 120}
1. `job_status` (x2, polling)
1. `lead_sheet` {"limit": 20}
1. `lead_sheet` {"limit": 20}
1. `lead_profile`
1. `find_decision_makers` {"max_cost_usd": 0.6, "wait_s": 120}
1. `job_status` (x2, polling)
1. `lead_sheet` {"limit": 20, "has_decision_maker": true}

About 12 min end to end. Apify cost: **$0.49** (Claude's own count from the tools' charged amounts).

## Answer

I found 10 Chicago firms where the decision-maker is most likely the founder, because their surname is on the firm's name. Total spend was about **$0.49** of your $1.50.

| # | Firm | Decision-maker | Role | How sure | Contact |
|---|---|---|---|---|---|
| 1 | Saper Law (IP/entertainment) | [name] | Founder (name on the firm) | Verified | office@saperlaw.com · (312) 527-4100 |
| 2 | Just Results Law Group | [name] | Founding Partner | Verified | office@justresultslaw.com · (312) 600-6001 |
| 3 | [name] & Associates | [name] | Principal (name on the firm) | Verified | info@perezandassociates.net · (773) 869-0955 |
| 4 | Cipolla Law Group (immigration) | [name] | Principal (name on the firm) | Verified | info@immigrationvisaus.com · (773) 687-0549 |
| 5 | Shea Law Group | [name] | Principal (name on the firm) | Verified | info@shealawgroup.com · (877) 365-0040 (toll-free) |
| 6 | The Thiel Law Group, P.C. | [name] | Owner (his LinkedIn says so) | Verified | (773) 732-6297 |
| 7 | Sklare Law Group, Ltd. | [name] | Attorney / principal | Verified | (312) 759-1616 |
| 8 | Sherwood Law Group | [name] | Attorney / principal | Verified | (312) 627-1650 |
| 9 | The Davis Law Group, P.C. | [name] | Principal (name on the firm) | Verified | (847) 834-7112 |
| 10 | Buchanan Law Group (divorce) | [name] | Divorce & family attorney | Probable | info@rbbfirm.com · (312) 248-6170 |

**How sure:**
- **Verified** means the person's LinkedIn lists the firm's web address, or the firm's own website names them.
- **Probable** means their LinkedIn employer matches the firm name in Chicago, but there's no direct link between the two.
- **Roles:** Only Soukaras and Thiel state their roles outright. For the others the tool gave no title or just "Attorney," so "principal" is my guess from the surname matching the firm. Expect founders, but confirm on the call.

**Before you dial:**
- **Emails:** These are shared office inboxes (office@, info@), not personal addresses. Rows 6–9 had no public email on their sites, so the main line is your best route.
- **[name]:** "[name]" is a common name, so check his LinkedIn photo or bio before reaching out.
- **Size:** I chose the firms with the fewest Google reviews as a stand-in for "small." I can't see actual headcount.

**Spares if any of these don't pan out:** [name] (Law Offices of [name], verified, (312) 236-7078, though the site timed out), [name] (Wilde Law Group, probable, (312) 517-0963) and [name] (Foutris Law Office, probable, (312) 212-1200).

**I dropped four firms:** Witherite is a multi-state personal-injury firm, not small. At Blake Horwitz, Haytham Faraj and Elman Joseph, the only people found were associates or a clerk, not the owner.

**Note on cost:** The first LinkedIn lookup came back empty, probably because Google limited the searches, and still charged $0.23. The retry worked. That empty run is why the total is about $0.49 rather than about $0.27.

Please contact these people in line with CAN-SPAM (a real sender, a physical address and an opt-out in any email). I can export a CSV for your CRM at no extra cost.

## Since this run

- One `job_status` got "Malformed job id" (a mis-copied long id, see above); ids are now compressed.
