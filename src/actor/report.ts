/** REPORT.html: one self-contained page for the agency. Everything from outside is escaped. */

import { coreName } from "../leads.js";
import type { SheetRow } from "../score.js";
import type { Outcome } from "./run.js";

export const esc = (v: unknown): string => String(v ?? "").replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function link(url: string | null | undefined, label: string): string {
  return url && /^https?:\/\//i.test(url) ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>` : esc(label);
}

const ENGINES: Record<string, string> = { chatgpt: "ChatGPT", "google-ai-mode": "Google AI Mode", "google-ai-overview": "Google AI Overviews" };
const stars = (r: { rating: number | null }, reviews: number | null) => (r.rating === null ? "no rating" : `${r.rating.toFixed(1)}★ (${(reviews ?? 0).toLocaleString("en-US")})`);

const CSS = `:root{color-scheme:light dark;--bg:#fff;--ink:#1b1f24;--dim:#5d6670;--line:#dfe3e8;--soft:#f5f7f9;--link:#0b5cad}
@media(prefers-color-scheme:dark){:root{--bg:#14171a;--ink:#e8eaed;--dim:#9aa4ae;--line:#2d333a;--soft:#1c2025;--link:#7db8f5}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.55 system-ui,sans-serif}
main{max-width:920px;margin:0 auto;padding:40px 20px 64px}h1{font-size:28px;line-height:1.2;margin:0 0 6px}h2{font-size:20px;margin:40px 0 8px}h3{font-size:17px;margin:0}
p{margin:6px 0}.dim{color:var(--dim);font-size:14px}a{color:var(--link)}
.nums{display:flex;flex-wrap:wrap;gap:12px 36px;margin:24px 0;padding:16px 0;border-block:1px solid var(--line)}.nums b{display:block;font-size:28px;line-height:1.2;font-variant-numeric:tabular-nums}
.lead{border-top:1px solid var(--line);padding:18px 0;break-inside:avoid}blockquote{margin:10px 0;padding:10px 14px;background:var(--soft);border-radius:6px}
.wrap{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:15px}th,td{text-align:left;padding:7px 12px 7px 0;border-bottom:1px solid var(--line);vertical-align:top;overflow-wrap:anywhere}th{color:var(--dim);font-weight:500;font-size:13px}
.tel{white-space:nowrap}.note{background:var(--soft);border-radius:6px;padding:10px 14px;margin:8px 0}`;

function table(head: string[], rows: string[][]): string {
  return `<div class="wrap"><table><thead><tr>${head.map((h) => `<th scope="col">${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

function contact(r: SheetRow): string {
  if (!r.checked.presence) return `<p class="dim">Contacts not looked up. ${[r.phone && `<span class="tel">${esc(r.phone)}</span>`, r.website && link(r.website, "Website")].filter(Boolean).join(" · ")}</p>`;
  const dm = r.decision_maker;
  const who = dm ? `${link(dm.url, dm.name)}${dm.role ? `, ${esc(dm.role)}` : ""} <span class="dim">(${esc(dm.tier)} match${dm.tier === "verified" ? "" : ": check before writing"})</span>` : r.checked.people ? `<span class="dim">no decision-maker found</span>` : "";
  return `<p>${[who, r.emails[0] && esc(r.emails[0].address), r.phone && `<span class="tel">${esc(r.phone)}</span>`, r.website && link(r.website, "Website")].filter(Boolean).join(" · ")}</p>`;
}

function leadCard(r: SheetRow): string {
  const a = r.ai!;
  const hints = [
    a.trade_fit <= 0.5 ? "This trade looks like a sideline for them, going by their Google categories." : "",
    r.flags.includes("ai_group_location") ? "Probably one branch of a larger group: the decision may be made elsewhere." : "",
    a.cited_in ? `The answers cite its website ${a.cited_in} time${a.cited_in > 1 ? "s" : ""} without naming it.` : "",
  ].filter(Boolean);
  return `<section class="lead"><h3>${esc(r.name)}</h3><p class="dim">${esc(stars(r, r.review_count))} · ${esc(r.category ?? "")}${r.city ? ` · ${esc(r.city)}` : ""} · score ${r.lead_score}</p>
${a.pitch_line ? `<blockquote>${esc(a.pitch_line)}</blockquote>` : ""}${contact(r)}${a.evidence ? `<p class="dim">${link(a.evidence, "See a saved answer")}</p>` : ""}${hints.map((h) => `<p class="dim">${esc(h)}</p>`).join("")}</section>`;
}

export function renderReport(o: Outcome): string {
  const { config: c, ai } = o;
  const title = `${c.niche[0].toUpperCase()}${c.niche.slice(1)} in ${c.location}: who AI answers leave out`;
  const enough = ai.left_out !== null;
  const at = ai.asked.at ? new Date(ai.asked.at).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "UTC" }) : null;
  const engines = Object.entries<any>(ai.asked.engines ?? {});
  const num = (n: number | string, label: string) => `<div><b>${esc(n)}</b>${esc(label)}</div>`;
  const total = Object.values(o.spent).reduce((x, y) => x + y, 0);
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title><style>${CSS}</style></head><body><main>
<h1>${esc(title)}</h1>
<p class="dim">${at ? `Asked on ${esc(at)}: ` : ""}${ai.asked.questions.length} questions, ${c.runs === 1 ? "once" : c.runs === 2 ? "twice" : `${c.runs} times`} each, to ${esc(engines.map(([e]) => ENGINES[e] ?? e).join(", "))}</p>
<div class="nums">${num(o.rows.length, "businesses on Google Maps")}${num(ai.answers_that_name_businesses, "answers that named businesses")}${num(ai.named, "named by AI")}${enough ? num(ai.left_out, "left out") + num(o.leads.length, "worth pitching") : ""}</div>
${o.notes.map((n) => `<p class="note">${esc(n)}</p>`).join("")}
${o.leads.length ? `<h2>Who to pitch</h2><p>Left out of the answers, although they do this trade and are rated about as well as the businesses AI names. Best case first; the lower scores have fewer reviews.${o.config.includeGroups ? "" : " Branches of larger groups are not listed here."}</p>${o.leads.map(leadCard).join("")}` : ""}
<h2>Who AI names instead</h2>
${ai.most_named.length ? table(["Business", "Named in", "Google rating", "Engines"], ai.most_named.map((w: any) => [esc(coreName(w.name)), esc(w.named_in), w.rating === null ? "" : esc(stars(w, w.reviews)), esc(w.engines.map((e: string) => ENGINES[e] ?? e).join(", "))])) : "<p>The answers named no business.</p>"}
${ai.sites_the_engines_read.length ? `<h2>Sites the engines read</h2><p>Where a client would need to be listed or written about.</p>${table(["Site", "Answers", "Example"], ai.sites_the_engines_read.map((s: any) => [esc(s.site), esc(s.answers), link(s.example, s.title ?? s.example)]))}` : ""}
<h2>The questions</h2><ul>${ai.asked.questions.map((q: string) => `<li>${esc(q)}</li>`).join("")}</ul>
${table(["Engine", "Asked", "Failed", "Named businesses"], engines.map(([e, v]) => [esc(ENGINES[e] ?? e), esc(v.asked), esc(v.failed), esc(v.answers)]))}
<h2>Before you write to anyone</h2><ul>
<li>Give the counts and the date, as the sentences above do. Answers change from day to day, so never tell a business it "isn't in ChatGPT".</li>
<li>${esc(ai.unclear)} businesses are <em>unclear</em>: an answer names something that may be them. They aren't in the list above.</li>
<li>Check the person. A "probable" match can be the wrong one.</li>
<li>Saved answers are kept only as long as your Apify plan keeps run storage. Download the ones you need.</li>
<li>Follow the rules on contacting people where you are (CAN-SPAM, GDPR, PECR).</li></ul>
<p class="dim">Data collected by the steps of this run: $${total.toFixed(2)}.</p>
</main></body></html>
`;
}
