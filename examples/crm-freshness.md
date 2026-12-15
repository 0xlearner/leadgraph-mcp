# CRM freshness: who left, and who has the job now

Use case: **keeping CRM contacts up to date**. Run on 2026-12-15 with the [monthly n8n workflow](n8n/monthly-crm-freshness.json) against the hosted server; no AI agent involved. People's names are replaced with `[name]`.

## Input

Three contacts who were known to have left, each with a LinkedIn URL. The job titles were picked for the test, so they aren't necessarily the jobs these people held.

| id | Contact | Company | Title |
|---|---|---|---|
| left-2 | [name] | Starbucks | CEO |
| left-11 | [name] | Salesforce | Chief Marketing Officer |
| left-35 | [name] | Airbnb | VP Engineering |

## What the workflow called

1. `import_contacts` {"rows": "[3 contacts]"}
1. `check_freshness` {"max_cost_usd": 5, "wait_s": 0}
1. `job_status` until it finished ($0.02)
1. `find_replacements` {"max_cost_usd": 5, "wait_s": 0}
1. `job_status` until it finished ($0.04)
1. `freshness_sheet` {"limit": 100}

Under 3 minutes end to end. Apify cost: **$0.06**.

## Slack message

> 3 CRM contacts left their company. "possible" means: check by hand first.
>
> • **[name]** (CEO, Starbucks) is now at Verizon, verified
>     role now held by [name], chief executive officer (probable)
> • **[name]** (Chief Marketing Officer, Salesforce) is now at OpenAI, verified
>     role now held by [name], President, Chief Marketing Officer (probable)
> • **[name]** (VP Engineering, Airbnb) is now at Lenny's Newsletter, verified
>     role now held by [name], VP of Engineering (probable)

## CSV

`contacts-who-left.csv`, one line per person, with your own record ids:

```csv
crm_ids,name,crm_company,crm_title,status,confidence,recommended_action,current_company,current_title,profile_url,replacement_name,replacement_title,replacement_linkedin_url,replacement_confidence
left-2,[name],Starbucks,CEO,moved,verified,update_company,Verizon,,[url],[name],chief executive officer,[url],probable
left-11,[name],Salesforce,Chief Marketing Officer,moved,verified,update_company,OpenAI,,[url],[name],"President, Chief Marketing Officer",[url],probable
left-35,[name],Airbnb,VP Engineering,moved,verified,update_company,Lenny's Newsletter,,[url],[name],VP of Engineering,[url],probable
```

## What to expect from a real list

These three are an easy case: with a LinkedIn URL the person is certain, and all three replacements were found. Without URLs most moves come back as `possible`, some contacts as `unverified`, and a candidate turns up for roughly half of the roles on the first search. See [the measured accuracy](../README.md#b2b-do-your-crm-contacts-still-work-there) in the main README. With nobody gone, the workflow ends without a message.
