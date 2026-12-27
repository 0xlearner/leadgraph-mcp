# Medical billing and coding: independent family practices in Houston

Use case: **B2B sales to medical practices (billing, coding, insurance claims)**. Run on 2026-12-04 in Claude Code (headless, Claude Opus 5.5) with leadgraph-mcp as the only MCP servers. The prompt doesn't name any tool. People's names in the answer are replaced with `[name]`.

## Prompt

> I run a medical billing and coding company. We also handle insurance claims and credentialing for small practices. Find me about 10 independent family medicine practices in Houston, TX (skip hospital-owned groups and big chains) and tell me who runs each one and how to reach them. Keep it under $1.

## What Claude called

1. `estimate_pipeline` {"businesses": 25, "platforms": ["facebook"]}
1. `find_businesses` {"query": "independent family medicine practice", "location": "Houston, TX", "max_places": 25, "max_cost_usd": 0.1, "wait_s": 90}
1. `lead_sheet` {"limit": 30}
1. `find_businesses` {"query": "family doctor private practice", "location": "Houston, TX", "max_places": 40, "max_cost_usd": 0.1, "wait_s": 90}
1. `job_status`
1. `lead_sheet` {"limit": 40}
1. `import_businesses` {"rows": "[14 businesses]"}
1. `check_presence` {"n": 14, "platforms": ["facebook"], "max_cost_usd": 0.2, "wait_s": 120}
1. `find_decision_makers` {"max_cost_usd": 0.4, "wait_s": 120}
1. `job_status`
1. `lead_sheet` {"limit": 14}
1. `lead_profile` (x4)

About 11 min end to end. Apify cost: **$0.23** (Claude's own count from the tools' charged amounts).

## Answer

I found 10 independent primary care practices in Houston for about **$0.23** in total. Each one has its own website and isn't part of a hospital system or chain. For most of them I have a named physician-owner and a direct office phone. Only three show a public email address.

| # | Practice | Who runs it | Phone | Email / other | How sure |
|---|---|---|---|---|---|
| 1 | Camille Goff MD (camillegoffmd.com) | [name] (LinkedIn) | 713-622-7060 | none public | Verified |
| 2 | William Manuel, MD (wmanuel.com) | [name] (LinkedIn) | 713-528-3366 | none public | Verified. His LinkedIn says internal medicine, not family medicine |
| 3 | Dr. Van Tran Family Practice (drvantran.com) | [name] | 713-862-5797 | contact@drvantran.com | Named in the practice name. 1,400+ reviews, so it's a busy practice |
| 4 | Memorial Heights Medical (memorialheightsmed.com) | [name] | 713-461-4101 | info@memorialheightsmed.com | From the Google listing |
| 5 | Lily Primary Care, Bellaire (lilyprimarycare.com) | [name] (LinkedIn) | 832-726-1648 | admin@lilyprimarycare.com | Named in the Google listing ("by [name]") |
| 6 | Houston Family Practice (houstonfamilypractice.com) | [name] | 713-520-6016 | none public | From the Google listing |
| 7 | Houston Primary Care Consultants (houstonprimarymd.com) | [name] (LinkedIn) | 281-784-9223 | none public | Probable. LinkedIn lists him here but calls him a hospitalist. New practice, with a small Facebook page last active about 8 months ago |
| 8 | Nandita Gupta, MD PLLC (nanditaguptamd.com) | [name] | 713-861-9500 | none public | Named in the practice name |
| 9 | Greater Heights Family Medical Clinic | [name] | 832-308-0508 | none public | From the Google listing |
| 10 | Dr. Leila G. Vizirov, MD (vizirov.com) | [name] | 713-869-4404 | none public | Named in the practice name |

**Backups:** [name] (doctorbarrios.com, 713-942-7546) and Houston Family Physicians PA (houstonfamilydoctors.com, 713-492-0433). For the second one LinkedIn turned up an [name], but her role is unknown, so she may be the office manager rather than the owner.

**Things to know:**
- **Corrections to the automatic matches:** For Houston Family Practice, the LinkedIn search returned [name], but he works at *West Houston* Family Practice, a different office, so I dropped him. It also found a physician assistant there, who isn't a decision-maker.
- **Where the owner names come from:** Where the table says "From the Google listing" or "Named in the practice name", I didn't confirm the person on LinkedIn. The doctor named on a solo practice is almost always the owner, but for billing and credentialing work the person you need to reach is usually the **office or practice manager**. Ask for them when you call.
- **What I left out:** One Medical, Village Medical, MDVIP doctors, Kelsey-Seybold, Memorial Hermann, Houston Methodist, St. Luke's, UT Physicians, Baylor, UH, HarmonyCares, Medical Clinic of Houston (a large multi-specialty group) and the multi-location groups Core Primary Care and First Primary Care. I also dropped Prickly Pear Family Medicine because its website didn't load (713-574-9821 if you want to try).
- **Where the emails come from:** These are the practices' own published inboxes. A few websites also listed staff members' personal addresses, which I didn't collect. If you email these practices, follow CAN-SPAM rules.

I can export this as a CSV for your CRM at no cost.

## Since this run

- The run hit the Claude plan's usage limit after its last tool call; the session was resumed to write the answer (no new tool calls).
- Claude caught a wrong match: for "Houston Family Practice" the server linked a physician who works at *West Houston* Family Practice, another clinic. A name made only of the city and trade words now has to appear as a whole phrase, not just share its words ("West Houston Family Practice" no longer matches).
- **Correction (2026-12-27):** Camille Goff MD, first in the table, is a poor lead for a billing company. The practice's website says it is part of Privia, a medical group that offers its doctors billing services. The run removed hospital groups and chains but didn't check who handles the billing. Before you call, look on each website for a larger medical group.
