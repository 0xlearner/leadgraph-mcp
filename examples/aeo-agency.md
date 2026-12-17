# AI visibility agency: Phoenix family lawyers that AI answers leave out

Use case: **selling AI visibility (AEO / GEO) to local businesses**. Run on 2026-12-16 and 17 by calling the tools in order from a script; no AI agent involved. People's names are replaced with `[name]`.

The question: when someone asks ChatGPT or Google's AI Mode for a family lawyer in Phoenix, which good firms are never named, and who is named instead?

## What was called

| Step | Time | Apify cost |
|---|---|---|
| `find_businesses` {"query": "family lawyer", "location": "Phoenix, AZ", "max_places": 100} | 2 min | $0.20 |
| `check_ai_visibility` (5 questions, twice each, to 2 engines) | 19 min | $0.35 |
| `check_presence` {"pick": "ai_left_out", "n": 10} | 1 min | $0.08 |
| `find_decision_makers` | 5 min | $0.30 |
| `lead_sheet` {"focus": "aeo_agency"} | seconds | free |
| **Total** | **27 min** | **$0.93** |

The AI check costs the same for 10 businesses or 100. Its time varies: ChatGPT answers one question at a time.

## What the AI answers said

18 of the 20 answers named firms. Of the 100 firms on the list:

- **21 are named** in at least one answer, the most named one in 13
- **75 are left out**, of which 22 are other kinds of lawyer (a Maps search for "family lawyer" also returns criminal defence and injury firms), so there is nothing to pitch them
- **4 are unclear**: an answer names something that may be them. They are never told "you were left out"

Sites the engines read most: avvo.com (10 answers), avocolab.com (8), expertise.com (6), justia.com (5), superlawyers.com (4).

## Who to pitch

| Score | Firm | Google | Who to ask for | Business email |
|---|---|---|---|---|
| 88 | **IBF Law Group** | 4.9 (90) | [name], probable | yes |
| 83 | **DuMond Law Firm** | 4.8 (37) | [name], has the firm's name; role not shown | yes |
| 68 | **Hernandez Family Law** | 4.7 (107) | [name], family law trial attorney | phone only |
| 63 | **DeShon Laraye Pullen PLC** | 4.7 (51) | [name], an attorney there, not the owner | phone only |
| 60 | **Huffman-Shayeb Law** | 4.9 (53) | not found | phone only |
| 52 | **Hildebrand Law** | 4.6 (60) | [name], has the firm's name | phone only |
| 50 | The Law Offices of Alcock & Associates | 4.9 (3,623) | not found | yes |
| 50 | Tyler Allen Law Firm | 4.9 (1,171) | [name], estate planning attorney: likely the wrong person | phone only |
| 44 | Law Office of Daniel Hutto | 4.8 (308) | [name], partner, probable | phone only |
| 41 | Randall Law | 4.9 (36) | not found | phone only |

The three at 50 and 44 list family law next to another main practice (`trade_fit` 0.5), so they count half.

The sentence for the first one (`ai.pitch_line`), with a link to a saved copy of an answer (`ai.evidence`):

> On December 16, 2026 we asked Google AI Mode and ChatGPT 5 questions like "best family lawyer in Phoenix, AZ", twice each. Of the 18 answers that named businesses, none named IBF Law Group; at least 8 named Paradise Law (4.8 stars from 49 Google reviews; IBF Law Group has 4.9 stars from 90).

## How right it was

Checked by hand against the saved answers: all 21 firms counted as named are the right ones, and for the 10 above both "none named" and the competitor's count hold.

## Before you write to anyone

- **Check the person.** Three of ten had nobody found, and at least two of the others aren't who decides on marketing.
- **Give the date and the counts**, as the sentence does. Answers change from day to day, so "you're not in ChatGPT" is more than anyone can know.

## Since this run

- The first run (2026-12-16, contacts for 15 firms, $1.02) picked 9 firms that don't list family law on Google. Their Google categories are now checked first, and the contact steps were run again on the same answers: that is the table above.
- It also said "none named" about a lawyer listed with a middle initial and named without it. Such names are now unclear.
