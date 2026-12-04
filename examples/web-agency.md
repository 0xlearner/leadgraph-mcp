# Web agency: Dallas roofers with dead or weak websites

Use case: **web / SEO agency prospecting**. Run on 2026-12-04 in Claude Code (headless, Claude Opus 5.5) with leadgraph-mcp as the only MCP servers. The prompt doesn't name any tool. People's names in the answer are replaced with `[name]`.

## Prompt

> I build websites for home-service contractors. Find roofing contractors in Dallas, TX whose website is dead, broken or weak (no way to email them, for example), and give me a phone number and a person to call for each. Budget: $1.

## What Claude called

1. `estimate_pipeline` {"businesses": 30, "platforms": ["facebook"]}
1. `find_businesses` {"query": "roofing contractor", "location": "Dallas, TX", "max_places": 30, "max_cost_usd": 0.1, "wait_s": 90}
1. `check_presence` {"n": 30, "platforms": ["facebook"], "max_cost_usd": 0.25, "wait_s": 120}
1. `job_status`
1. `find_decision_makers` {"max_cost_usd": 0.6, "wait_s": 120}
1. `job_status` (x4, polling)
1. `lead_sheet` {"focus": "web_agency", "limit": 30}
1. `export_leads` {"format": "csv", "focus": "web_agency"}

About 12 min end to end. Apify cost: **$0.66** (Claude's own count from the tools' charged amounts).

## Answer

I found 30 Dallas roofing contractors on Google Maps and checked each one's website. **15 have a dead website or no public email.** Total spend was **about $0.66** of your $1.

**I couldn't recheck the three dead sites myself.** My own test was blocked pending your approval, so "dead" is the tool's result from one visit. Open them in a browser before you pitch.

### Website dead (the strongest pitch)
| Business | Phone | Person to ask for | Problem |
|---|---|---|---|
| Firefighter Roofing (5.0★, 279 reviews) | 972-587-0514 | [name], Owner (probable) | Site timed out; no email; no Facebook |
| AM Roofing Company (4.9★, 39) | 214-980-4366 | [name], General Contractor (probable) | Site's security certificate (TLS) is broken; no email; no Facebook |
| Reformed Roofing & Contracting (5.0★, 73) | 972-946-1775 | No name found, ask for the owner | Site's security certificate (TLS) is broken; no email; no Facebook |

Firefighter Roofing has several locations, so the timeout may only affect its Dallas page, or the site may block automated visits.

### Website works but has no email
| Business | Phone | Person to ask for |
|---|---|---|
| Accent Roofing & Construction | 214-295-5500 | **[name], Owner** (verified); also no Facebook |
| Qualis Roofing & Construction | 972-200-4001 | **[name]** (verified) |
| DTX Construction (202 reviews) | 469-820-3830 | [name], President (probable); also no Facebook |
| Longhorn Commercial Roofing | 469-983-5041 / 214-774-0280 | [name], President (probable); two Google listings, same company |
| Lone Star Roofing Dallas | 469-630-7982 | [name], CEO (probable, but weak: only 1 review, and "Lone Star Roofing" is a common name) |
| Ortega Brothers Roofing & Remodeling | 469-940-4249 | No name found |
| Chavez Family Roofing | 469-780-8781 | No name found |
| Lone Star Roofing & General Contractors | 972-469-1102 | No name found; Facebook silent about 3 years |
| White Rock Roofing (222 reviews) | 972-362-9647 | No name found |

How sure the names are:
- **Verified:** the person's LinkedIn or the company's own website ties them to the business.
- **Probable:** their LinkedIn lists the business as their employer.
- **No name found:** LinkedIn turned up nobody. A rerun can sometimes fill these gaps (about $0.02–0.05 per business).

The other 15 have working sites with an email. A few look neglected in other ways, like a Facebook page silent for a year or more, but they're weaker leads for a website pitch.

These are business phone numbers. Check them against the Do Not Call registry and follow the TCPA rules before cold-calling.

## Since this run

- One `job_status` got "Malformed job id": the model mis-copied a 1,000+ character `lg1_` id and retried. Job ids are now compressed (`lg2_`, about half as long for a three-step chain).
