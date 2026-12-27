# Medical billing: independent Houston practices that AI answers leave out

Use case: **B2B sales to medical practices (billing, coding, insurance claims), with a reason to call**. Run on 2026-12-17 by calling the tools in order from a script; no AI agent involved. People's names are replaced with `[name]`.

The [first medical billing example](medical-billing.md) finds independent practices and who runs them. This one adds an opening line: what ChatGPT and Google's AI Mode say when a patient asks for a family doctor in Houston.

## What was called

| Step | Time | Apify cost |
|---|---|---|
| `find_businesses` {"query": "family doctor", "location": "Houston, TX", "max_places": 100} | 3 min | $0.20 |
| `check_ai_visibility` (5 questions, twice each, to 2 engines) | 4 min | $0.35 |
| `lead_sheet` {"focus": "aeo_agency"}, then choosing the independents | by hand | free |
| `check_presence` {"business_ids": [8 ids], "platforms": ["facebook"]} | 1 min | $0.04 |
| `find_decision_makers` | 5 min | $0.20 |
| **Total** | **13 min, without the choosing** | **$0.79** |

## Choosing the independents

Half of the first ten picked by `ai_left_out` belong to groups such as Kelsey-Seybold, UT Physicians and HarmonyCares, which do their billing centrally. That first pick cost another $0.10. Two things came out of it:

- the flag `ai_group_location`: the website is one page of a bigger site, or three or more listings share it. It is a hint: it missed one hospital-owned practice that has its own web address
- `business_ids` on `check_presence`: contacts for exactly the practices you choose

## What the AI answers said

18 of the 20 answers named practices or doctors. Of the 100 on the list, 13 are named, 74 left out and 13 unclear. The answers mostly name single doctors, many of them from hospital groups. Sites the engines read most: healthgrades.com (10 answers), webmd.com (9), zocdoc.com (8).

## Who to call

| Score | Practice | Google | Who to ask for | Business email |
|---|---|---|---|---|
| 77 | **Fairway Medical Clinic** | 4.7 (236) | [name], **office manager**, probable | yes |
| 68 | **Camille Goff MD** | 4.7 (188) | the doctor, verified | phone only |
| 41 | Prickly Pear Family Medicine | 5.0 (18) | [name], a doctor there, probable | yes |
| 40 | Superior Family Clinic Wayside | 5.0 (50) | [name], nurse practitioner | phone only; website timed out |
| 39 | Houston Family Practice | 4.5 (118) | [name], family physician | phone only |
| 23 | Dr. M. Sandra Scurria, MD | 4.9 (60) | the doctor, not confirmed on LinkedIn | phone only |
| 20 | BellaireCare Direct Family Health | 5.0 (52) | not found | phone only |
| 19 | Zhu Family Medicine | 5.0 (48) | not found | phone only |

The score ranks the AI visibility case, so practices with few reviews come last. For billing alone, sort by contact instead (`focus: b2b_sales`). BellaireCare is direct primary care, which usually doesn't bill insurance: ask before pitching claims work.

**Correction (2026-12-27):** Camille Goff MD, second in the table, is a poor lead for a billing company. The practice's website says it is part of Privia, a medical group that offers its doctors billing services. Neither the score nor `ai_group_location` shows this, so look on each website for a larger medical group before you call.

An opening line, for the first one:

> On December 17, 2026 we asked ChatGPT and Google AI Mode 5 questions like "best family doctor in Houston, TX", twice each. Of the 18 answers that named businesses, none named Fairway Medical Clinic; at least 3 named Greater Heights Family Medical Clinic (4.3 stars from 54 Google reviews; Fairway Medical Clinic has 4.7 stars from 236).

It gets a conversation started; it isn't about billing. For billing work the person to reach is usually the office or practice manager, found here for one practice of eight.

## How right it was

Checked by hand against the saved answers. As first run, 13 of 14 practices counted as named were right. The run showed these faults, all fixed, and the figures above are from after the fixes:

- a listing called just "Family Medicine" was "named" in all 20 answers, which only used the words
- two doctors in one building were counted as one, so one competitor's count was 9 instead of 6
- a competitor that isn't on the list was compared by the rating the AI gave, and two answers gave different ones. Only Google Maps figures are compared now
- counts now say "at least": a name mentioned only in passing may not be counted
