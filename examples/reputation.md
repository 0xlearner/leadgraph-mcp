# Reputation management: Austin dentists trailing the local norm (with placegraph)

Use case: **reputation management, with placegraph-mcp**. Run on 2026-12-04 in Claude Code (headless, Claude Opus 5.5) with leadgraph-mcp and placegraph-mcp as the only MCP servers. The prompt doesn't name any tool. People's names in the answer are replaced with `[name]`.

## Prompt

> I do reputation management for dentists. Find dental practices in central Austin, TX (about 3 km around downtown) whose ratings lag their local competitors, then tell me who runs each one and whether they're active on social media. Pick the 5 best prospects. Under $1.50 in total.

## What Claude called

1. `estimate_pipeline` {"businesses": 8}
1. `territory_leads` {"query": "dentist", "location": "30.2672,-97.7431", "radius_km": 3, "cell_km": 1, "max_places": 150, "max_cost_usd": 0.6, "wait_s": 120}
1. `job_status` (x5, polling)
1. `find_places` {"max_rating": 4.7, "min_reviews": 10, "sort": "rating", "limit": 50}
1. `import_businesses` {"rows": "[9 businesses]"}
1. `check_presence` {"n": 8, "max_cost_usd": 0.25, "wait_s": 120}
1. `find_decision_makers` {"max_cost_usd": 0.3, "wait_s": 120}
1. `job_status`
1. `lead_sheet` {"focus": "reputation"}
1. `lead_profile` (x2)

About 19 min end to end. Apify cost: **$0.51** (Claude's own count from the tools' charged amounts).

## Answer

I found 9 independent dental practices within 3 km of downtown Austin rated below the local norm, and picked the 5 best prospects below. Spend was **$0.51** of your $1.50.

I scanned 135 dental listings. The median rating is **4.9★**, and 75 of them are at 4.8 or higher, so anything at 4.4–4.7 stands out. Note that I compared each practice to the local median, not to its own specific competitors on Google Maps; that per-practice comparison would add about $0.03 each.

Finding owners was the weak part. LinkedIn confirmed only 2 of the 9 owners, and only one of those is in my top 5. For the others, the owner is either named in the practice name or still unknown.

| # | Practice | Rating (reviews) | Who runs it | Social media | Contact |
|---|---|---|---|---|---|
| 1 | **Sunny Days Dental**, 1154 Lydia St | **4.4★** (127) | Not found; LinkedIn only turned up a former student who worked there | Instagram has 2 followers and no posts; the website's Facebook link is broken (points to someone else's page name) | smile@sunnydaysdental.com · 512-539-0093 |
| 2 | **East Austin Dental**, 1000 E 5th St | 4.7★ (89) | Not found; only a dental assistant showed up | Inactive: last Instagram post was 128 days ago, last Facebook post about 6.7 years ago | eastaustindental@gmail.com · 512-499-0067 |
| 3 | **Althea Eggleston, DDS**, 1209 W 5th St | 4.6★ (66) | [name] (from the practice name; LinkedIn didn't confirm it) | No accounts at all | No public email · 512-322-0010 |
| 4 | **Eggleston Oral & Facial Surgery**, same building | 4.7★ (32) | Most likely [name] (from the email address the site publishes) | No Instagram; the website's Facebook link is broken | [a personal address] · 512-391-0011 |
| 5 | **Aloha Dental**, 1614 E Riverside | 4.6★ (711) | **[name]**, confirmed on LinkedIn | Very active: posted on Instagram and Facebook within the last day, but has small followings (154 and 60) | No public email · 512-707-7300 |

**Why these 5:**
- **Sunny Days** has the biggest rating gap, a decent number of reviews, and almost no social presence.
- **East Austin Dental** is a similar opportunity: it's below the area average and its social accounts have gone quiet.
- **The two Eggleston practices** are side by side and probably related, so one pitch could cover both offices.
- **Aloha** is a 6-location local group. It has the most reviews in the list, so even a 0.3★ gap is visible to a lot of people, and it's the only pick with an owner confirmed on LinkedIn.

**Left out on purpose:**
- **Access Dental** (3.9★, 322 reviews) has the lowest rating, but it's a national chain, so decisions are made at head office.
- **Swish Dental** (4.5★ and 4.7★) is a multi-location group that's already very active on social media.
- **Dr. Trent Smith, DDS** (4.6★) and **Stevan Koprivnik, DDS** (4.2★) each have only 10 reviews, and Koprivnik has no website.

If you contact the Gmail addresses, the commercial-email rules still apply (opt-out link, real postal address). Running the LinkedIn search again later might find the owners of Sunny Days and East Austin Dental for a few cents, since those searches sometimes come back empty.

## Since this run

- The answer listed one practice's email, a surgeon's own address at a practice named after him, which the presence step had classed as a business address because it carried the practice's name. Since Business Presence build 0.1.7 such an address (a first name plus the firm's surname) is personal: withheld unless asked for. It is redacted here.
