# Leads Dashboard — Pulsify

## Files
- `index.html` — admin lead triage UI, the only place to work leads (the admin dashboard no longer shows them).
- `leads.html` — legacy alternate view; largely superseded by `index.html`.

## UI (`index.html`, phone-first, reorganised 1 Dec 2026)
- Header: "Leads" + last Instagram/TikTok scan line (`last_scan` from GET /leads; next scan = Monday 07:00 SAST) + **Tools** menu (outreach templates, CSV export of the current filtered list (all pages, 100 per request), sync all to HubSpot, OSM scrape (often returns 0), email status / test email).
- Three views: **Leads** | **Event drafts** (`lead_events`, moved here from the admin dashboard) | **Inbox** (email threads, 16 Dec 2026).
- Leads view: status tabs To contact (`new`) / Contacted / Signed up (`converted`) / Not a fit (`ignored`), type chips (`TYPES` maps a chip to a `category=a,b` list), search, source, sort (`best|upcoming|newest|followers`), "Has email/phone" (`has_contact=1`). One card list, 30 per page; "Load more" asks for the page that holds the next unseen row and skips ids already shown (cards leave the list when their status changes).
- Card taps use `data-act` delegation (no ids inside inline JS). Status buttons PATCH `/leads/:id`, remove the card, adjust counts locally and offer Undo. Tapping the card body opens the lead modal (Details/Notes/Activity/Follow-ups, HubSpot push, "+ Event draft").
- Email/WhatsApp modals send to `_sendIds` (one card, or the selection from Select mode). One lead with no address: the email window asks for it (saved via PATCH, then sent). `bulk-email` never emails `ignored` leads or leads with an `unsubscribed` activity (the public `/unsubscribe` link logs it and sets the lead `ignored`); only `new` leads move to `contacted`.
- Outreach templates: one `OUTREACH` list of 11 (already listed / food spot / organiser / upcoming event / creator (Drops) / business Drops `drops_business` / organiser Drops `drops_organiser` / 3 from the Creator Handbook `creator_founding`, `creator_howitworks`, `creator_weekend` (no rates, tiers or ticket talk) / follow-up) shared by the WhatsApp window, the email window and the Templates sheet. One lead → the text is filled with its name + city (`fillTpl`); several → `{{name}}`/`{{city}}` stay and are filled per lead (wa.me links in the browser, bulk email on the server). `tplFor` picks the first chip from category/status. Email also lists templates the admin saved (`email_templates` keys starting `custom_`). Keep claims true (free listing; no Premium offers, prices, payments or ticket sales: Pulsefy has no payment provider since 4 Dec 2026). POPIA/ECTA: every first-contact template ends with `OPTOUT` ("Reply STOP"); the follow-up is the last message unless they reply. "Already listed" explains the listing uses only public facts and offers claim or removal within 48 h.
- Contact record: WhatsApp opens and emails store the full message in `lead_activities.data` (`text` / `body`), shown under "Full message" in the Activity tab. Status changes are logged with an awaited insert (un-awaited ones can be lost on Vercel).
- Email replies (15 Dec 2026): on load (once, quietly) and from Tools "↩ Check email replies" / the assistant quick button "Check replies" (page-only intent `check_replies`, never sent to the model) the page calls `POST /leads/check-replies`. New replies → toast + dismissible `#rp-banner` under the header (up to 5, "↩ <name> replied: <subject>" + Open; `ensureLead` fetches the row via `GET /leads?search=` when it isn't in `_cache`). Each reply is an `email_reply` activity (↩) whose message shows under "Full message". A reply that starts with STOP/unsubscribe also logs `unsubscribed` (saved before the reply, so a failure retries both) and sets the lead `ignored` unless `converted` (banner says so). From is not authenticated: a forged reply can only opt a lead out. Stored replies are deleted after 12 months (`lib/retention.js`). DOM built with textContent only.
- Drops templates (16 Dec 2026): the creator template invites creators to Pulsefy Drops (no paid-promo / rates ask); business and organiser ones offer a creator visit, they choose what to offer, nothing posted without their OK. All three end with `DROPS_NOTE` ("All Drops are managed through Pulsefy. Please do not contact each other directly — Pulsefy will coordinate everything.", keep verbatim) + `OPTOUT`; no fees or prices. The creator text also says "Apply in the app: Me tab → Become a creator." (16 Dec 2026, Drops PR 2). Thread emails always show a "Reply STOP" footer; STOP counts only when the first line is just STOP/unsubscribe; In-Reply-To/References only pass `<…>`-shaped ids; lead bulk email also skips `email_suppressions`.
- Inbox (16 Dec 2026, `db/email_threads.sql`): conversations with anyone, one person per email. List (unread dot, name/address, subject, snippet, time; Open/Closed; "said stop" tag) → thread sheet (sent right, received left, textContent only) with a template picker (all `OUTREACH` + saved, filled with the thread's name/city), reply box, Close/Reopen. "✉️ New email": template, To, Name (typing it refills `{{name}}` while the text is untouched), subject, body → POST, then the new thread opens. A person who can't be emailed (STOP, unsubscribed, lead Not a fit) shows the reason instead of the reply box. The reply check on load / Tools also refreshes the Inbox badge (`loadInboxBadge`) and toasts thread replies. Lead bulk email is NOT threaded. The ✨ button hides while a thread is open (`body.th-open`).
- TikTok (17 Dec 2026): Tools / assistant **Find TikTok creators** (`tiktok_scan`, SCAN=tiktok: Durban food + lifestyle, a video over 1k views) and **Add TikTok accounts** (paste ≤ 20 links/@names → `tiktok_profiles`, SCAN=profiles). Leads get "Views: best …" at the top of the description. Details: docs/fixes-log.md.
- Businesses (19 Dec 2026): Tools / assistant **🏪 Find Durban businesses** (`business_scan`, page-only, SCAN=businesses, free): OpenStreetMap places Amanzimtoti → Ballito (no chains) + contact emails from their websites (`scripts/scrape-durban-businesses.js`, `scripts/site-email.js`), source `osm`.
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
| `POST` | `/api/leads/check-replies` | Reads INBOX of hello@pulsefy.co.za **read-only** (`lib/inbox.js`, IMAP; last 90 days, ≤ 50 not-yet-saved messages per check from **any sender** except hello@ itself (19 Dec 2026)). A sender without a thread gets a new open, unread Inbox thread (linked to a lead with that address), so every email to hello@ can be read and answered in the Inbox; lead addresses also get `lead_activities` `email_reply` (deduped per lead by `data.message_id`). The Inbox shows a ⚠️ line when the mailbox isn't connected (no `IMAP_PASS`) or can't be read. Returns `{ configured, new, replies:[{lead_id,name,subject,date}] }` (no bodies/addresses), `{ configured:false, message }` without `IMAP_PASS`/`SMTP_PASS`, or `{ configured:true, error }`. One mailbox read per 2 min per instance (else last result + `throttled:true`); 20 s IMAP deadline. |
| `GET` | `/api/leads/threads` | `status=open\|closed`, `page` (30) → `{ threads, has_next, unread_count }`, latest first |
| `POST` | `/api/leads/threads` | `{ to, name?, subject, body, template_key? }`: one recipient, address checked like PATCH /leads email; 409 + plain reason when suppressed / lead unsubscribed / lead `ignored`; 30/min (shared with replies). To a lead's address: thread `lead_id` + `email_sent` activity on the lead |
| `GET` | `/api/leads/threads/:id` | thread + messages (≤ 200), marks it read, `can_send` + `reason` |
| `POST` | `/api/leads/threads/:id/reply` | `{ body }`: "Re: subject", In-Reply-To = latest stored Message-ID, References = last 20 |
| `PATCH` | `/api/leads/threads/:id` | `{ status?: open\|closed, unread?: bool }` |

## Database
- `scraped_leads` — prospects. Schema: `db/scraped_leads_schema.sql`.
- `lead_events` — event drafts. Schema: `db/lead_events_schema.sql`.
- `profile_claims` — "claim this business" form submissions. Schema: `db/profile_claims_schema.sql`.
- `email_threads`, `email_messages`, `email_suppressions` — Inbox (`db/email_threads.sql`): RLS on, no policies, service role only. Sends use our own Message-ID `<uuid@pulsefy.co.za>` (`sendThreadEmail`, lib/email.js; Resend custom header / nodemailer `messageId`). `check-replies` files a reply by In-Reply-To/References → stored Message-ID, else From + subject without Re:, else that address's latest thread; a reply reopens a closed thread and marks it unread. STOP (reply) and `/unsubscribe` add `email_suppressions`; STOP marks the thread `opted_out` (kept open). Messages kept 12 months, then empty threads deleted (`lib/retention.js`).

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
