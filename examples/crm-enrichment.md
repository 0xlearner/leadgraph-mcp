# CRM enrichment: five Atlanta salons from a CRM export

Use case: **CRM enrichment**. Run on 2026-12-04 in Claude Code (headless, Claude Opus 5.5) with leadgraph-mcp as the only MCP servers. The prompt doesn't name any tool. People's names in the answer are replaced with `[name]`.

## Prompt

> Here are five accounts from my CRM. For each one, add the business email, phone, their social accounts (and whether they're still posting), and the owner or manager if you can find them. Then give me a CSV I can import.
> - id 101: Forté Salon, http://fortehairatlanta.com/, Atlanta, GA
> - id 102: Cut Atlanta Hair Salon, https://www.cutatlanta.com/, Atlanta, GA
> - id 103: Atlanta Hair Studio, http://www.atlantahairstudio.com/, Atlanta, GA
> - id 104: GROW Hair Lounge, https://www.growhairlounge.com/, Atlanta, GA
> - id 105: Eleven Hair Salon, https://www.elevenhairsalon.com/, Atlanta, GA

## What Claude called

1. `import_businesses` {"rows": "[5 businesses]"}
1. `check_presence` {"n": 5, "max_cost_usd": 1, "wait_s": 120}
1. `find_decision_makers` {"max_cost_usd": 1, "wait_s": 120}
1. `lead_sheet`
1. `export_leads` {"format": "csv"}

About 3 min end to end. Apify cost: **$0.04** (Claude's own count from the tools' charged amounts).

## Answer

I've enriched all five accounts, but I couldn't save the CSV file because the write permission wasn't granted. The full CSV is below so you can paste it into a `.csv` file. I couldn't find an owner or manager for any of the five.

| id | Salon | Email | Phone | Social accounts |
|---|---|---|---|---|
| 101 | Forté Salon | fortehairatl@gmail.com | none found | **Instagram** @fortehairatl, 2,937 followers, posted 2 days ago ✅ · TikTok last post about 2 years ago · YouTube last post about 1 year ago |
| 102 | Cut Atlanta Hair Salon | cutatlantasalon@gmail.com | (404) 892-3835 | Instagram, 273 followers, last post about 14 months ago · Facebook, 409 followers, last post about 1 year ago. Both inactive ❌ |
| 103 | Atlanta Hair Studio | none found | (404) 422-9823 | **Facebook** /atlantahair, 431 followers, posted 15 days ago ✅ · no Instagram found |
| 104 | GROW Hair Lounge | none found | none found | **Instagram** @growhairlounge, 2,157 followers, posted 2 days ago ✅ · TikTok last post about 5 years ago |
| 105 | Eleven Hair Salon | elevenhairatlanta@gmail.com | none found | No real accounts found. The Instagram link on their website points to an account that isn't theirs. |

**Notes:**
- **Owners or managers:** the LinkedIn search found nobody, and none of the five websites names anyone. Google sometimes limits these searches, so running it again later could turn something up. It costs about $0.04.
- **Eleven Hair Salon:** I left the Instagram field empty in the CSV because the link on their site goes to someone else's account ([someone else's account]). Importing it would put the wrong account in your CRM. The `instagram_link_broken` flag stays on that row.
- **Phones:** 101, 104 and 105 have no phone number on their websites. Your CRM may already have one.
- **Cost:** about $0.04 in total on your Apify account.

```csv
business_id,name,category,address,city,phone,website,website_status,email,other_emails,decision_maker,decision_maker_role,decision_maker_tier,decision_maker_linkedin,rating,review_count,instagram,instagram_followers,instagram_days_since_last_post,facebook,facebook_followers,facebook_days_since_last_post,tiktok,tiktok_followers,tiktok_days_since_last_post,youtube,youtube_followers,youtube_days_since_last_post,presence_score,contactability,lead_score,flags
102,Cut Atlanta Hair Salon,hair salon,,"Atlanta, GA",4048923835,https://www.cutatlanta.com/,ok,cutatlantasalon@gmail.com,,,,,,,,https://www.instagram.com/cutatlanta/,273,432,https://www.facebook.com/Cutatlantasalon,409,364.1,,,,,,,0,70,50,instagram_inactive_90d facebook_inactive_90d no_decision_maker_found no_tiktok_while_40pct_of_peers_have_one
101,Forté Salon,hair salon,,"Atlanta, GA",,http://fortehairatlanta.com/,ok,fortehairatl@gmail.com,,,,,,,,https://www.instagram.com/fortehairatl/,2937,2.1,,,,https://www.tiktok.com/@fortehairatl,293,739.3,http://www.youtube.com/@forte6483,5,365.2,38,50,30,tiktok_inactive_90d youtube_inactive_90d no_decision_maker_found no_facebook_while_40pct_of_peers_have_one
105,Eleven Hair Salon,hair salon,,"Atlanta, GA",,https://www.elevenhairsalon.com/,ok,elevenhairatlanta@gmail.com,,,,,,,,,,,,,,,,,,,,0,50,30,instagram_link_broken no_decision_maker_found no_facebook_while_40pct_of_peers_have_one no_tiktok_while_40pct_of_peers_have_one
103,Atlanta Hair Studio,hair salon,,"Atlanta, GA",4044229823,http://www.atlantahairstudio.com/,ok,,,,,,,,,,,,https://www.facebook.com/atlantahair,431,15.2,,,,,,,25,20,20,no_public_email no_decision_maker_found no_instagram_while_60pct_of_peers_have_one no_tiktok_while_40pct_of_peers_have_one
104,GROW Hair Lounge,hair salon,,"Atlanta, GA",,https://www.growhairlounge.com/,ok,,,,,,,,,https://www.instagram.com/growhairlounge/,2157,1.7,,,,https://www.tiktok.com/@growhairlounge,8,1772.3,,,,38,0,0,no_public_email tiktok_inactive_90d no_decision_maker_found no_facebook_while_40pct_of_peers_have_one
```

`business_id` matches your CRM ids, so you can use it as the match key. If you allow the write, I'll save this as `atlanta_salons_enriched.csv` in the working directory.

## Since this run

- The headless run allowed only the MCP tools, so writing the CSV file was refused; the CSV is in the answer.
