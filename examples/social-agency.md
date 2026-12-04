# Social media agency: Austin dentists gone quiet

Use case: **social media agency prospecting**. Run on 2026-12-04 in Claude Code (headless, Claude Opus 5.5) with leadgraph-mcp as the only MCP servers. The prompt doesn't name any tool. People's names in the answer are replaced with `[name]`.

## Prompt

> I run a small social media agency. Find me about 10 dental practices in Austin, TX whose Instagram or Facebook has gone quiet, plus who I should reach out to at each one and how. Keep the whole thing under $1.

## What Claude called

1. `estimate_pipeline` {"businesses": 30, "platforms": ["instagram", "facebook"]}
1. `find_businesses` {"query": "dentist", "location": "Austin, TX", "max_places": 30, "max_cost_usd": 0.1, "wait_s": 90}
1. `check_presence` {"n": 30, "platforms": ["instagram", "facebook"], "max_cost_usd": 0.35, "wait_s": 120}
1. `job_status`
1. `lead_sheet` {"focus": "social_agency", "limit": 15}
1. `find_decision_makers` {"seeds_per_business": 1, "results_per_search": 2, "people_per_company": 2, "max_cost_usd": 0.6, "wait_s": 120}
1. `job_status` (x2, polling)
1. `lead_sheet` {"focus": "social_agency", "limit": 14}
1. `lead_profile` (x6)
1. `export_leads` {"format": "csv", "focus": "social_agency"}

About 12 min end to end. Apify cost: **$0.52** (Claude's own count from the tools' charged amounts).

## Answer

I found 10 Austin dental practices whose Instagram and/or Facebook have gone quiet, each with a contact and a suggested approach. **Total spend was about $0.52**, under your $1 limit (Google Maps search $0.05, social check of 30 practices $0.24, LinkedIn owner search $0.23).

I checked the first 30 dentists Google Maps returned for Austin. Most of the others are active. Several of the well-known chains post daily, so these 10 stand out.

| # | Practice | What's gone quiet | Who to contact | How |
|---|---|---|---|---|
| 1 | **Downtown Dental Design** (5.0★, 250 reviews) | IG and FB both silent for 106 days (they stopped together) | **[name]**, listed as owner on LinkedIn (likely match, not confirmed) | downtowndentaldesign@gmail.com · (512) 482‑9383 · LinkedIn |
| 2 | **Moontower Dental** (4.9★) | IG silent for 2+ years; the Facebook link on their website is broken | **[name]**, listed as owner (likely match) | info@moontowerdental.com · (512) 489‑0474 · LinkedIn |
| 3 | **38th Street Dental** (5.0★, 744 reviews) | FB silent for 10 months; IG has 3,200 followers but hasn't posted in 86 days | **[name]**, confirmed | frontdesk@myaustindds.com · (737) 260‑5523 |
| 4 | **Austin Dental Works** (4.9★, 642 reviews) | IG and FB both silent for 311 days | No owner found. Ask the front desk for the office manager | info@austindentalworks.com · (512) 877‑9822 |
| 5 | **The Tooth Inc** (4.9★, 609 reviews) | IG silent for 14 months, FB for 6 years | **[name]**, named on their website (weak LinkedIn match) | toothinctx@gmail.com · (512) 593‑1874 |
| 6 | **Alta Dental** (4.9★) | IG silent for 18 months, FB for 16 months | No owner found. Ask for the office manager | altadentalaustin@gmail.com · (512) 222‑9772 |
| 7 | **The Dental Centre** (4.8★) | FB silent for 8 months; no Instagram | No owner found (2 staff emails exist but weren't pulled) | care@dentalcentreaustin.com · (512) 892‑7800 |
| 8 | **Westlake Family Dental** (5.0★) | FB silent for 5 years; no Instagram | No owner found | admin@wlfamilydental.com · (512) 328‑0911 |
| 9 | **Emergency Dentist of Austin** (4.8★, **1,632 reviews**) | FB silent for 3 years with only 24 followers; no Instagram | [name] works there, but their role is unclear and they may not be the owner | info@emergencydentistofaustin.com · (512) 961‑6200 |
| 10 | **Little House Dentistry** (5.0★, 442 reviews) | FB silent for about 11 years; no Instagram | No owner found | littlehousedentistry@gmail.com · (512) 443‑6167 |

**Two more you could add:**
- **KoLa Family & Cosmetic Dentistry** has no social accounts at all (never set up, rather than gone quiet). The contact is [name], a likely match. info@koladentistry.com
- **Lady Bird Dental** posts on Instagram, but its Facebook has been dead for 7 months.

**One to skip for now:** Westlake Hills Dentistry ([name]). Its website lists a second email at `scmedia.us`, a domain that looks like a marketing agency's, so they probably already have one.

**How to approach them:**
- **Email first, then call.** Of the 10, only Downtown Dental Design, Moontower and 38th Street have a likely owner or confirmed dentist. For those, use the business email but address the person by name, and reference something specific, like "your last Instagram post was in January." Then follow up with a LinkedIn connection request.
- **Where no owner was found,** call and ask who handles marketing. At small practices that's usually the office manager.
- **Pitch angle:** these practices have strong ratings (4.8–5.0) but quiet accounts. Offer to turn their reviews into posts. For Emergency Dentist of Austin, 1,632 reviews against a 24‑follower Facebook page makes this an obvious pitch.
- **Check before sending:** most of the contact names above are "probable" or weaker matches. The emails are the practices' general inboxes, not personal addresses. Follow CAN‑SPAM: include your real business address and an unsubscribe line.

I tried to save the full list of all 30 practices as a CSV in your working folder, but you declined the file write. If you want it, approve the write or tell me where to put it.

## Since this run

- Run on the build before compressed job ids (lg2_); same tools.
