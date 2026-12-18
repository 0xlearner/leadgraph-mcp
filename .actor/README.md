# Local AI Visibility Leads: good businesses that ChatGPT leaves out

![Local AI Visibility Leads: which family lawyers AI answers name in Phoenix, and a 4.9-star firm named in none of 18](https://api.apify.com/v2/key-value-stores/0TIEB8EtOzEGFuuPV/records/banner-3c38050342.png?signature=18uke9Djm7kCNyCwGZiis)

Type a trade and a city. This Actor finds the businesses on Google Maps, asks **ChatGPT** and **Google AI Mode** the questions customers ask ("best family lawyer in Phoenix, AZ"), and shows **which businesses the answers name, which they leave out, and who is named instead**. For the ones worth pitching it looks up the business email, the phone number and who runs the place, and writes one sentence you can use.

Made for agencies that sell **AEO / GEO** (answer engine and generative engine optimization), local SEO and reviews. It also works as a **lead list with a reason to call** for anyone who sells to local businesses.

### Example: leads for a medical billing company

Set the trade to `family doctor` and the place to your city. You get the independent practices (branches of hospital groups are skipped), their phone numbers, the emails they publish and, if you want, who runs them. Open with what they care about, then make your own offer:

> "We asked ChatGPT and Google for a family doctor in Houston. They named two practices near you with fewer reviews, and not yours. We handle billing for independent practices, so you have time to fix things like that."

Use the counts and the date from the report instead of "two". Change the trade to `pediatrician`, `dentist` or `physical therapist` for other specialties.

## What you get

| Output | What's in it |
|---|---|
| **REPORT.html** | Who to pitch, best case first, each with a sentence, contacts and a saved AI answer; who AI names instead; the sites the engines read |
| **Leads** | One row per business, as a table, CSV, Excel or JSON: AI status, in how many answers it was named, score, email, phone, decision-maker, competitor |
| **Summary** | The counts, the questions asked and what each step cost, as JSON |

A pitch sentence from a real run:

> On December 16, 2026 we asked Google AI Mode and ChatGPT 5 questions like "best family lawyer in Phoenix, AZ", twice each. Of the 18 answers that named businesses, none named IBF Law Group; at least 8 named Paradise Law (4.8 stars from 49 Google reviews; IBF Law Group has 4.9 stars from 90).

## Why it isn't just "not in ChatGPT"

AI answers leave out most businesses, so being left out is no reason to pitch by itself. **Worth pitching** means the business does this trade (by its Google categories), no answer named it, and its rating is about as good as the businesses that were named. Best case first: more reviews and a better rating score higher. Branches of hospital groups and chains are left out unless you ask for them, since nobody there can buy from you.

- **named**: the name matches, and so does the address, phone, website or exact Google rating. Or the name is distinctive enough that only one business has it
- **unclear**: an answer names something that may be it, such as another branch. These are never called left out
- **left_out**: neither
- **unknown**: fewer than 8 answers named any business, so nobody is called left out

## What it costs

This Actor charges **$0.25 per finished report**. If too few answers name any business to call anyone left out, the report is free.

Each step is a separate Actor run on your account, billed at that Actor's own price:

| Step | Actor | Typical cost |
|---|---|---|
| Find 50 businesses | Google Maps Full Suite | $0.10 |
| Ask 5 questions, twice, on 2 engines | CiteScope Worker | $0.35, however many businesses |
| Websites and emails for 10 | Business Presence | $0.08 |
| Decision-makers for 10 | LinkedIn Scraper | $0.30 |

That is about **$0.85** for a default run, **$1.10 with the report**. **Maximum cost of the steps** in the form covers all four: the run stops before spending anything if the first two could exceed it, and skips contact steps that don't fit. Apify's own "maximum cost per run" setting doesn't count these steps.

## How long it takes

Usually 10 to 30 minutes. ChatGPT answers one question at a time, and that is most of it. If you stop this run, a step that has already started still finishes and is billed.

## Good to know

- Answers change from day to day. Always give the counts and the date, as the sentence does.
- Check the person before you write. Some businesses have no findable decision-maker, and a "probable" match can be wrong.
- It works best for trades where AI names local businesses: lawyers, dentists, roofers, clinics. If few answers name any, the report says so.
- It needs at least 3 of the businesses found to be named, to compare the others with them. With a short list that can fail: 50 or more is better.
- Emails are the businesses' own inboxes (info@, office@). Follow the rules where you are: CAN-SPAM, GDPR, PECR.

## Use it from an AI assistant

The same steps are tools in the open-source [leadgraph MCP server](https://github.com/0xlearner/leadgraph-mcp). The summary's `leadgraphJobId` opens this run's results there.
