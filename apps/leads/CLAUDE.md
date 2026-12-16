# Leads Dashboard — Pulsify

## Files
- `index.html` — admin lead triage UI, the only place to work leads (the admin dashboard no longer shows them).
- `leads.html` — legacy alternate view; largely superseded by `index.html`.

## UI (`index.html`, phone-first, reorganised 1 Dec 2026)
- Header: "Leads" + last Instagram/TikTok scan line (`last_scan` from GET /leads; next scan = Monday 07:00 SAST) + **Tools** menu (outreach templates, CSV export of the current filtered list (all pages, 100 per request), sync all to HubSpot, OSM scrape (often returns 0), email status / test email).
- Two views: **Leads** | **Event drafts** (`lead_events`, moved here from the admin dashboard).
- Leads view: status tabs To contact (`new`) / Contacted / Signed up (`converted`) / Not a fit (`ignored`), type chips (`TYPES` maps a chip to a `category=a,b` list), search, source, sort (`best|upcoming|newest|followers`), "Has email/phone" (`has_contact=1`). One card list, 30 per page; "Load more" asks for the page that holds the next unseen row and skips ids already shown (cards leave the list when their status changes).
- Card taps use `data-act` delegation (no ids inside inline JS). Status buttons PATCH `/leads/:id`, remove the card, adjust counts locally and offer Undo. Tapping the card body opens the lead modal (Details/Notes/Activity/Follow-ups, HubSpot push, "+ Event draft").
- Email/WhatsApp modals send to `_sendIds` (one card, or the selection from Select mode). One lead with no address: the email window asks for it (saved via PATCH, then sent). `bulk-email` never emails `ignored` leads or leads with an `unsubscribed` activity (the public `/unsubscribe` link logs it and sets the lead `ignored`); only `new` leads move to `contacted`.
- Outreach templates: one `OUTREACH` list of 6 (already listed / food spot / organiser / upcoming event / creator / follow-up) shared by the WhatsApp window, the email window and the Templates sheet. One lead → the text is filled with its name + city (`fillTpl`); several → `{{name}}`/`{{city}}` stay and are filled per lead (wa.me links in the browser, bulk email on the server). `tplFor` picks the first chip from category/status. Email also lists templates the admin saved (`email_templates` keys starting `custom_`). Keep claims true (free listing; no Premium offers, prices, payments or ticket sales: Pulsefy has no payment provider since 4 Dec 2026). POPIA/ECTA: every first-contact template ends with `OPTOUT` ("Reply STOP"); the follow-up is the last message unless they reply. "Already listed" explains the listing uses only public facts and offers claim or removal within 48 h.
- Contact record: WhatsApp opens and emails store the full message in `lead_activities.data` (`text` / `body`), shown under "Full message" in the Activity tab. Status changes are logged with an awaited insert (un-awaited ones can be lost on Vercel).
- Email replies (15 Dec 2026): on load (once, quietly) and from Tools "↩ Check email replies" / the assistant quick button "Check replies" (page-only intent `check_replies`, never sent to the model) the page calls `POST /leads/check-replies`. New replies → toast + dismissible `#rp-banner` under the header (up to 5, "↩ <name> replied: <subject>" + Open; `ensureLead` fetches the row via `GET /leads?search=` when it isn't in `_cache`). Each reply is an `email_reply` activity (↩) whose message shows under "Full message". A reply that starts with STOP/unsubscribe also logs `unsubscribed` (saved before the reply, so a failure retries both) and sets the lead `ignored` unless `converted` (banner says so). From is not authenticated: a forged reply can only opt a lead out. Stored replies are deleted after 12 months (`lib/retention.js`). DOM built with textContent only.
- Filters/tab/view live in `localStorage.pf_leads_ui`. `onAuthStateChange` keeps `p_token` fresh; a 401/403 shows "This page is for Pulsefy admins".
- Draft images upload with the page's `sbAuth` client to `uploads/lead-events/<timestamp>-<rand>.<ext>`, `upsert:false`.

## Routing
All `/api/leads/*` and `/api/admin/*` requests are served by **`api/admin/index.js`**
(via `vercel.json` rewrites). Identical-looking lead/scrape handlers in `api/index.js`
(~lines 1299–1507, ~2017) are dead code — never reached.

## API endpoints (all in `api/admin/index.js`)
| Method | Path | Notes |
|---|---|---|
| `POST` | `/api/leads/ingest` | Bulk insert via `x-ingest-key` header |
| `GET` | `/api/leads` | List + filter (`status, category=a,b, source, search, sort, has_contact, page, limit`); returns `stats`, `by_status`, `by_category`, `last_scan`, `has_next` |
| `PATCH` | `/api/leads/:id` | Update `status` / `notes` / `email` (one plain address; logged as `email_set` with the old one) |
| `GET` | `/api/leads/:id/events` | Lead_event drafts for a lead |
| `POST` | `/api/leads/:id/events` | Create a lead_event draft |
| `GET` | `/api/admin/lead-events` | All drafts (joins scraped_leads) |
| `PATCH` | `/api/admin/lead-events/:id` | `action: approve\|reject`, optional `admin_notes`; approve upserts into `events` |
| `POST` | `/api/admin/scrape` | On-demand OSM Overpass scraper |
| `POST` | `/api/leads/check-replies` | Reads INBOX of hello@pulsefy.co.za **read-only** (`lib/inbox.js`, IMAP; last 30 days, ≤ 50 messages from lead addresses), saves new replies as `lead_activities` `email_reply` (deduped per lead by `data.message_id`). Returns `{ configured, new, replies:[{lead_id,name,subject,date}] }` (no bodies/addresses), `{ configured:false, message }` without `IMAP_PASS`/`SMTP_PASS`, or `{ configured:true, error }`. One mailbox read per 2 min per instance (else last result + `throttled:true`); 20 s IMAP deadline. |

## Database
- `scraped_leads` — prospects. Schema: `db/scraped_leads_schema.sql`.
- `lead_events` — event drafts. Schema: `db/lead_events_schema.sql`.
- `profile_claims` — "claim this business" form submissions. Schema: `db/profile_claims_schema.sql`.

## Permissions
All three tables: `service_role` = ALL, `authenticated` = admin-policy-gated,
`anon` = blocked. Grant file: `db/grant_leads_tables_service_role.sql`.

## Known gaps / deferred
- Email claim-link flow (Resend `POST /api/leads/email/:id`) is NOT implemented.
- OSM scraper city boxes are hardcoded in `api/admin/index.js`.
- Dead duplicate handlers in `api/index.js` should be removed.
- Legacy `leads` table (1 row, no policies) is unused — safe to drop.

## Hard rules
- Only admin users can access (frontend and API both enforce role check).
- Edit lead endpoints in `api/admin/index.js`, NOT `api/index.js`.
