# Open items — read at the start of every session, update at the end

_Last updated: 25 Dec 2026. Claude's working memory between sessions (the cloud container forgets everything)._
History of what was built: `docs/fixes-log.md`. Rules: `CLAUDE.md`.

## Classification + map + visuals plan (owner's PDF, 22 Dec 2026)
Build order from the PDF "Pulsefy Classification, Map Changes & Animated Visuals" (7 prompts):
1. Taxonomy, 2. poster → labels, 3. admin Labels queue, 5a. filters use labels: **DONE 22 Dec (PR #360, `db/event_labels.sql` applied live)**.
   Labels checked by Claude 22 Dec (owner asked). To do: post one real poster (real Lumi answers weren't testable from the sandbox).
4a. Business labels: **DONE and live 22 Dec** (PR #361, `db/business_labels.sql` + the adopt_listing line applied live).
   All 34 places checked by Claude 22 Dec (owner asked; 15 changed, old values in `admin_activity_log`). No pickup label: it depends on orders, which are off.
   Supabase now asks the owner to confirm changes to the live database: tell them to keep the app open before applying one.
4b. Lead labels: **DONE 22 Dec** (PR #362, no database change). Left out: "likely to pay" (no paid plans). ~29 hot / 294 warm / 101 cold.
5b. Ranking: **BUILT 22 Dec** (`_rankEvents` in the home page, on the phone; no database change). Search and the map list keep their own order (text match, distance).
6. Living map: **BUILT 22 Dec** (owner saw the pictures, said "Yes build"): time chips on pins, tapped pin + route + countdown, night colours + pill, food/music/stay pins.
   Left out: crowd levels (no live crowd data), pickup pins (orders are off). Quicket gives no end times, so "live" is an estimate for those (see fixes-log).
7. Animated cards + Lumi: **CLOSED 22 Dec.** The owner saw the pictures, asked "Is this necessary?" and chose "Only for places without photos": still drawings by place type (`_placeArt`). No moving cards, no Lumi character; the orb stays.
Mock-ups show "Get tickets", "Selling fast", "rooms left", ratings and crowd counts: not allowed/not real here (no-payments rule, no such data).

**Owner, 22 Dec 2026: "Always auto merge after completing"** → merge finished work once the preview build and the review pass, without asking each time.

## Whole-site check (22 Dec 2026): DONE, see fixes-log
Every page at phone + desktop width, every button on every page/dashboard (writes stubbed), all public API routes.
Not testable from the sandbox: a real signed-in session on the live site, real Lumi answers, email sending.
Mzoli's Place and The Joint Jazz Cafe: taken down 22 Dec at the owner's request (`is_active=false`, reversible). Owner is keeping the test business
accounts for now. Owner also keeps the 3 TEST Drops for now (one shows as a box on the live map).
A 4th, open test Drop (`50036984…`, All White Picnic) was added 23 Dec so the owner can try accepting one on Discover as GrokDurban. The owner's admin account (PULSEFY EVENTS) was approved as a creator the same day at their request, so it sees Drops on Discover and the map.
Asked, no answer yet: show finished Drops to everyone on Discover? Unused files: `apps/map/index.html`, `apps/landing-page/storage.js`,
`apps/admin/admin-panel.html`, `apps/leads/leads.html`. Leaked-password protection is off in Supabase Auth.

## Next up
- **Festive theme (owner, 24 Dec 2026): live until 5 Jan 2027**, then it switches itself off. After that, delete `apps/shared/festive.js` and its script tag in index, feeds, user-profile and profile-settings.
- **Community redesign: BUILT 24 Dec** (fixes-log), from page 17 of the owner's designs, with labels on event cards and in the filters. The deleted 24 Dec picnic's post (`1a4b4040…`) is hidden from the feed but still in the database: **Owner, 24 Dec: "Don't delete the all white yet"**, so leave it until they say so. From 25 Dec it shows again in the feed as ENDED. Old post for the deleted "Gqom friday" event (May) is still up as ENDED: the owner can remove it.
- **Old events:** 98 of 102 events have ended, most are old examples. The owner can now clear them in Admin → Events → Ended. The older "Delete Mock Events" button deletes every `source='manual'` event, which includes real ones: ask the owner whether to remove it.
- **Lumi in Drops (owner said yes 23 Dec): BUILT 23 Dec** (fixes-log). Not testable from the sandbox: Lumi's real answers on a video, a signed-in admin. Owner: fix the creator's TikTok name (@plusefysa is saved, the video is on @pulsefyzn); the All White Picnic test Drop links to a profile, not a video. Not built: views (the TikTok player doesn't show them), Instagram checks, Lumi hearing the video, Lumi on other admin tools.
- **Business dashboard (asked 23 Dec): BUILT 23 Dec** (fixes-log): setup list on Home, Profile in five parts, poster-first event form, simpler menu form. Not tested signed in on the live site; the owner should post one real poster from a business account.

## Waiting on the owner
- **First creator partner (25 Dec 2026):** the owner wants a Durban TikTok creator (148k followers) on the team long term. Lead + personal proposal are in /leads (lead `488a12df…`, template `custom_lead_488a12df…`); the owner sends it. It offers a share of partnerships they bring in together (numbers not agreed), a say, first pick of Drops, their shop on the map, a 3-month trial at about 2 videos a month.
- **Admin Drops redesign (23 Dec):** boxes + one page per Drop is live; waiting for the owner's reaction after running the test Drop.
- **Morning brief (23 Dec):** switch Supabase on at claude.ai/code/routines/trig_01BfYGRnsHp2scGmb396EfYf (can't be done from a session).
- **Zaba's Shisanyama claim** waiting since 4 Oct in Admin → Businesses.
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
- **Quicket photos (22 Dec):** images.quicket.co.za answered 403 to the sandbox and the owner's phone showed a blank photo; cards now show the genre icon instead. Check on a phone whether any Quicket photo loads.
- **Organiser dashboard rebuild (21 Dec):** PR 1 (2-step Create Event) and PR 2 (4 bottom tabs, Promote/Deals templates first, Scan screen) shipped. Not built from the mock-ups: "Add walk-in" on Scan (needs a new booking flow, ask the owner), views/saves/ticket-click stats (no such counters; cards show likes/going/shares), "This week +24%" (no weekly data). Drafts are on the phone only.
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
