# Open items — read at the start of every session, update at the end

_Last updated: 21 Dec 2026. Claude's working memory between sessions (the cloud container forgets everything)._
History of what was built: `docs/fixes-log.md`. Rules: `CLAUDE.md`.

## Waiting on the owner
- **Quicket access is broken since 2 Dec 2026.** `GET api.quicket.co.za/api/events` → 404 "No HTTP resource was found" for every key/param; single events need a `usertoken` header (from a Quicket account: My Account → API Keys). Docs: docs.quicket.com (Postman). The stored list (`quicket_cache`, fetched 2 Dec) is still served (~1,175 events to Feb) but nothing new appears. Owner to ask Quicket support for the current list endpoint or get a user token → save it as an environment secret (never in chat), then update `supabase/functions/quicket-proxy` (deploy via Supabase MCP) + `api/index.js` QUICKET_KEY use.
- **Drop email test:** "TEST – Picnic setup Drop" moved to BRIEFED 17 Dec 11:18 UTC; bell row for GrokDurban exists. Owner to confirm the email arrived (Vercel logs not reachable from the sandbox). Next test: move it to SCHEDULED with a date → GrokDurban + PULSEFY EVENTS get "booked" bell + email.
- **3 TEST Drops** on All White Picnic (`c8e1c1f6…` Picnic setup BRIEFED, `66887526…` Night Drop IN_PROGRESS, `a56d0ad3…` Highlights POSTED): delete when the owner says so.
- **GrokDurban** (`c7a7b0c6-8d6e-418a-a6a4-f4efcb0990b0`, owner's test creator) is approved: ask whether it stays.
- **Creator templates:** owner hasn't said whether to add paid tiers from the Creator Handbook (left out: no-payment rule).
- **LinkedIn profile kit** (18 Dec): copy-and-paste page at https://claude.ai/artifact/9SqcW1EgqLZP6VBUQHrLb4 (headline, About, Pulsefy/MzansiAcademy/call-centre experience, featured, skills, launch post). Still needs the owner's call-centre company, job title, dates and number of years, plus start dates for Pulsefy and MzansiAcademy. No LinkedIn connector; HubSpot social needs the `social.read` permission. MzansiAcademy facts (from mzansiacademysa.co.za): free forever, CAPS-aligned, Grade 10–12, 21 subjects, 500+ topics, quizzes, certificates, AI learning guide, study groups.
- **DONE 19 Dec: legacy Supabase keys disabled** (leaked service key dead; site on publishable/secret keys). Still to do: rotate the shared secrets in tracked files (`pulsify_seed_2026` in apps/admin/index.html, `pulsify_poi_2026` in import-pois, the Quicket key fallback in quicket-proxy) into env vars. Keep the `pulsefy` secret key (quicket-proxy uses it).
- ~~**SECURITY — rotate the Supabase service key (19 Dec):** it was in the public repo (docs/pulsify_handover.md, since 27 Nov); removed from the file, still in git history. Owner: Supabase → Settings → API keys → new secret key, put it in Vercel (SUPABASE_SERVICE_KEY) + GitHub secrets, then disable the old legacy keys (the anon key in the HTML pages must move to the new publishable key at the same time: ask Claude Code).~~
- **Claude Duet handover (19 Dec):** docs/claude-duet/*.txt (handover, leads, templates, system setup). No contact details in the repo (public).
- **Apify credit:** ~$4 of $5 used this month (17 Dec); TikTok/Instagram scans may run out.
- **Lead scans need the owner's tap (19 Dec):** Claude's sandbox token can't start workflows (403). On /leads → Tools: **🏪 Find Durban businesses** (free, OpenStreetMap + website emails) and **🎵 Find TikTok creators** (new food + events tags, ~$0.80). Then pull the lists (TikTok creators < 2k and 1k–10k followers with emails, ranked by views; businesses with emails).
- **Inbox shows every email to hello@ (19 Dec):** needs `IMAP_PASS` in Vercel (unverified: Vercel MCP blocked). If the investor emails were sent from the owner's Gmail, the replies are in Gmail, not hello@.

## Known follow-ups (not started)
- **Organiser dashboard rebuild, PR 2 (owner's 8 mock-ups, 21 Dec):** 4 bottom tabs Home / Events / Grow / More replacing the top tab row; compact header (profile stats only on More); Events tab with Upcoming/Drafts/Past cards; Grow = Promote/Deals/Pricelist with templates first (city chips, 1/3/7-day chips, Mon–Sun chips); Scan screen as in the mock-up (owner: keep Scan + Orders as shown); More row "Settings" instead of "Payout and plan" (no money wording). PR 1 (2-step Create Event) shipped 21 Dec. Drafts are on the phone only (localStorage), so a Drafts list can only show this phone's draft.
- "umhlanga food" style searches need every word to match; a place-type word with an area could match places only.
- Lumi error replies send `_debug: msg` to the browser (api/siza catch) — consider removing.
- Drop emails are awaited inline (slower accept tap); re-approving a creator re-sends the approval email (security review LOW items, PR #334).
- Business/organiser bell: tapping a Drop notification while already on `#drops` doesn't reload (no hashchange).
- Dead code: `/events/search` and lead/scrape handlers in `api/index.js` are unreachable (rewrites send them elsewhere).
- `apps/business/CLAUDE.md` still describes Premium R499 tiers — out of date with the "no Premium / no payments" rule.
- Maskandi chip shows nothing until a Maskandi event is listed.
- Organiser reviews (live 18 Dec): no "Report review" yet (admins can delete); a fake account could still tap "I'm going" before an event to qualify. No reviews exist yet.
- Business page (18 Dec): "Creator Drops" row from the owner's mock-up not built (needs a public, creator-consented list of posted Drop content). Only 2 of 33 places are claimed and none have menu items or deals yet, so most pages show the basic sections.
- Map chip row: at 390px the "Tonight near me" chip starts near the right edge (its ON/OFF pill needs a small scroll); move it earlier if the owner wants it fully visible.

## Key IDs
- PULSEFY EVENTS (owner/admin/organiser): `3fdbaa30-40bb-424a-a276-bb748b4c3811`
- Supabase project: `cjzewfvtdayjgjdpdmln`; work branch `claude/fix-event-organizer-feeds-ZCzRM`
