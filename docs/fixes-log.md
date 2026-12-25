# Pulsify fixes log + roadmap

Moved out of CLAUDE.md on 16 Dec 2026 (owner: shrink CLAUDE.md to save tokens).
Read the section for the area you are about to touch: `grep -n '^### ' docs/fixes-log.md`.
Add new dated notes here, not in CLAUDE.md.

## 7. Fixes Log (branch `claude/fix-event-organizer-feeds-ZCzRM`)

Major fixes applied. Read this before touching the related areas — these are non-obvious and easy to regress.

### Overlay z-index hierarchy + back button
Overlays must stack and close in descending z-index order.
- `fl-overlay` (followers/following) **4000** → `comments-overlay` **3600** → `prof-overlay` **3500** → `friends-list-overlay` **3000** → `squad-invite-overlay` **2700** → `social-sheet-ov` **2600** → `notif-overlay` **2000** → `#map-panel` **400**.
- The `popstate` handler's `styleOverlays` array must list overlays in this same descending order so the back button closes the topmost one first.
- **PWA exit guard:** `DOMContentLoaded` seeds two history entries (`replaceState` base sentinel + `pushState` current). When `popstate` reaches the sentinel, `showExitConfirm()` shows an "Exit Pulsify?" dialog instead of letting the app close. `_exitConfirmed` flag lets the real exit through on the second back.
- **Back + tabs (10 Dec 2026):** a tab tap that changes tab **pushes** a history entry (`showTab`), so Back returns to the previous tab, then the previous page. The base sentinel + "Exit Pulsefy?" exist **only in the installed app** (`_isPWA()`) and are seeded only on a fresh entry; returning to an entry we made earlier (Back from another page, reload) reopens `history.state.tab` without re-seeding. In a browser tab, popstate's exit branch returns early. Overlays that don't push their own entry restore the popped one with `_keepEntry()` (pushState) when Back closes them — never `replaceState`, which relabels the previous tab's entry; `biz-lb` and `loc-sheet` push their own entry and keep `replaceState`. A head script sets `html[data-boot-tab]` so `/?tab=map` (bottom nav on /feeds, /user-profile) doesn't flash Home first; `showTab` removes it.
- **Map search (🔍, 10 Dec 2026):** finds events and places by name (`_mapSearchInput` → loaded pins at once, then `/events/search` + `quicket-proxy?q=` across SA, like the home search), list under the bar; tap = fly to the pin + open its card. The last row ("Go to the area") is the old Mapbox place lookup (`doMapSearch`). The Explored bar is a small pill (title only, no subtitle line).
- **App-or-browser box (`#launch-ov`, `checkLaunchPref`):** asked at most once per visit, never when the referrer is pulsefy itself, and any saved answer (`p_launch_pref`, "Don't ask me again" ticked by default) means never again; a saved "app" no longer auto-reloads with `?pwa=1`. Logout (`profile-settings` `_clearAccountStorage`) keeps `p_launch_pref` and `p_pwa_installed`.

### Map marker positioning (CSS specificity — the big one)
**Root cause:** the page `<style>` loads *after* `mapbox-gl.css` with equal specificity, so `.mp-dot { position:relative }` overrode Mapbox's required `.mapboxgl-marker { position:absolute; top:0; left:0 }`. This caused markers to drift (correct at max zoom, drifting to the ocean at low zoom — flow-offset that's tiny in pixels but huge in km when zoomed out).
- **Fix:** `.mp-dot` must explicitly set `position:absolute; top:0; left:0`. **Never** set `position:relative` on a marker element.
- **Pins (10 Dec 2026):** markers are now teardrop pins (`.mp-pin`, built by `_makeMarkerEl`; outdoor POIs use the same shape, smaller) with `anchor: 'bottom'`, so the tip sits on the spot. The rotation lives on the child `.mp-shape` only; the marker element still gets `position:absolute;top:0;left:0` inline and is never transformed. Events with a picture show it inside the pin's head (`.mp-photo`); multi-event venues get a `.mp-count` bubble. Size = `--pw` × `--mz`.
- Removed `will-change:transform` from `.mp-dot` and `#mc` (GPU compositor fought Mapbox's main-thread positioning on Android Chrome).
- Hover/active effects use `filter`/`box-shadow` only — **never `transform`** (Mapbox owns the element's `transform`).
- Marker rings & the "YOU" pin use explicit `width/height` + negative margins for centering — **never `inset:-Npx`** (on Android Chrome `inset` on an absolutely-positioned child resolved against the map canvas, blowing the ring up to full-screen size).

### Map "snap back to Durban"
Every `placeMapMarkers()` call used to filter to KZN and `fitBounds`. Replaced with a `_mapFitDone` flag — fit to **all** markers exactly once per explicit map-tab open, never on filter changes or background refreshes.

### Map popup card not opening
**Root cause:** `#map-panel` lived inside `#tab-map` (`position:fixed; z-index:20`), which creates a stacking context — capping the panel's effective z-index at 20 globally, so the bottom nav (`z-index:800`) painted over it.
- **Fix:** `#map-panel` must be a **direct child of `<body>`**, not nested in any positioned/z-indexed panel.
- Markers listen to both `click` and `touchend` (Android Chrome sometimes drops `click` on Mapbox elements).

### Marker icons render as text
`el.textContent = svgString` printed raw `<svg>` markup. Icons are SVG strings now — use `el.innerHTML` / `insertAdjacentHTML` with a `pointer-events:none` wrapper span.

### Live-location help sheet showed raw JS
`showLocationHelp` built its retry button with `retryFn.toString()` inlined into an `onclick` attribute — the function body contained `<div>` tags that broke HTML parsing and dumped source as visible text. **Fix:** store the retry fn in `window._locRetry` and call `window._locRetry()` from the handler. Never inline `.toString()` of a function into HTML.
- The 📍 location button is a **toggle**: if the "YOU" marker is already shown, tapping hides it; otherwise it requests geolocation. Active state = bright cyan border.

### Map: globe projection + free navigation
Map uses `projection:'globe'` with `minZoom:1.5`, `dragRotate/pitch/touchPitch` enabled, touch rotation on, and `setFog()` atmosphere — gives the spinnable "circle/sphere" look. `maxBounds` was **removed** for free navigation.
- **This does NOT affect marker positioning** — that's a pure-CSS concern (see above). Globe/rotation/pitch are orthogonal; Mapbox recomputes marker transforms every frame.
- `snapMapBack()` (⌂ button) resets `bearing:0, pitch:0` too, so users can undo free rotation.
- **Trade-off:** removing `maxBounds` lets users pan off South Africa. The ⌂ reset and the once-per-open auto-fit keep the default view anchored on SA.

### Database coordinates
Inspected `cjzewfvtdayjgjdpdmln` — coordinates were clean (no positive lats, no zeros, 1 null). A one-time geocoding migration (`_archive/patches/geocode_migration.py`, Nominatim) and SA-bounds validation triggers exist for future bad data. SA bounds: **lat -35 to -22, lon 16 to 33** (Hard rule #5).

### `ticket_tiers.is_free` / `sold_out` are GENERATED columns — never insert them
`is_free` is `(price = 0)` and `sold_out` is `(capacity IS NOT NULL AND sold >= capacity)`, both `GENERATED ALWAYS`. Inserting an explicit value raises Postgres `428C9: cannot insert a non-DEFAULT value into column`. Both the organizer and business dashboards used to insert `is_free` into `ticket_tiers` inside a `.catch(()=>{})`, so paid events were saved with **zero tiers** and the event detail panel fell through to "Contact the organiser" instead of showing the Paystack buy flow. **Fix:** insert only `event_id, name, price, sort_order`; surface (don't swallow) the error. The buy flow in `index.html` `openEv()` keys entirely off `ticket_tiers` rows existing.

### Home feed breaks (businesses / community / trust) — MUST use string injection
**Do NOT use DOM-movement** and **never add a static skeleton placeholder** for these sections in the page HTML. DOM-movement (`appendChild`) broke 3× because `feedEl.innerHTML = injectPromos(...)` destroys any live node moved into `feedEl`. A static `#frontline-row` skeleton left in the HTML also caused a permanent **empty "ghost"** section near the top because the string-based `loadFrontline()` no longer fills it. There must be **no** `#frontline-row`, `#feed-break-src`, or static "Where to go" / Trust / Community blocks in the page flow — only the JS-injected ones.

**Correct pattern (enforced in production — Phase-1 business-first order):** the breaks are woven INTO `#events-feed`:
- **businesses** (`_frontlineHtml`, id `feed-break-biz`) → **TOP**, prepended above the first event card (`_placeBizBreak`). Header is "📍 Spots near you" only when the cards shown are within 50 km of the user (`_bizNear`, request radius 50; 16 Dec 2026), else "🔥 Trending spots" with all places. Discover's places header works the same ("Trending spots" otherwise). Cards are proximity-ranked client-side (`_rankBusinesses`: proximity 0.5 / rating-as-hype 0.3 / frontline+reviews-as-popularity 0.2) and show an `_bizDist` "Xkm" badge — both no-ops without `userLat/userLon`.
- **this weekend** (`_weekendHtml()`, id `feed-break-weekend`) → after **4** events (`_placeWeekendBreak`). Fri–Sun events (`_weekendDates`, SA time) from `eventsForMap` (DB + Quicket), so it waits for `_quicketDone`; hidden while a quick filter is on. Replaced the mini map (1 Dec 2026) — the hero's "Explore Map" button already opens the map.
- **host card** (`_HOST_HTML`, id `feed-break-host`) → after **18** events, signed-out visitors only: "I organise events" / "I run a business" → `/create-account?type=organizer|business` (preselects the account type).
- **category chips** (`_CATEGORY_HTML`, id `feed-break-categories`) → after **6** events (`_placeCategoryBreak`, fixed count — no longer anchored to the businesses break)
- **trust + why Pulsefy** (`_TRUST_HTML` const, id `feed-break-trust`) → compact strip anchored directly under the category break (`_placeTrustBreak`)
- **community** (`_communityHtml`, id `feed-break-community`) → after **12** events

Mechanics:
- Each section is a **plain string**, built when its data is ready (`loadFrontline`, `loadCommunityPosts`) or a constant/function (`_TRUST_HTML`, `_HOST_HTML`, `_weekendHtml`).
- `_placeBreak(id, html, afterCount, fallbackLast)`: queries `feedEl.querySelectorAll('.fc')`, inserts `html` via `insertAdjacentHTML('afterend')` after the Nth `.fc` card. **Idempotent** — if `#id` already exists it leaves it. `fallbackLast` (only true when `_feedFinal`, i.e. last page loaded) lets a break drop to the last card when there aren't enough events. `_placeBizBreak` prepends above the first `.fc` instead (idempotent on `feed-break-biz`).
- `_injectFeedBreaks(final)` calls `_placeBizBreak`/`_placeWeekendBreak`/`_placeCategoryBreak`/`_placeTrustBreak`/`_placeBreak` for all five; `_ejectFeedBreaks()` removes all five by id (called before clearing the feed).
- Break content uses `.bc` / `.rd-why-card` / inline divs — **never `.fc`** — so the `.fc` index stays = event cards only.
- `loadFeed` calls `_injectFeedBreaks(_feedFinal)` after page-1 render, after promos replace innerHTML, and after each infinite-scroll append. `loadFrontline` / `loadCommunityPosts` also call it (race-safe).
- `featured-weekend` is the only remaining standalone hidden div (admin promo renderer finds it by id).
- **Few DB events (1 Dec 2026):** breaks count Quicket cards too. `_injectFeedBreaks` only drops a break to the last card once `_quicketDone` (set in `loadQuicketEvents`' `finally`, which re-runs the breaks); fallback breaks stack below earlier ones, in order. With 0 DB events the empty state still calls `loadQuicketEvents`, which removes `.no-results` when it adds cards. The Trending rail hides under 5 DB events (it'd repeat the feed). The top ticker never hides just for that: under 5 DB events it shows them plus Quicket's next events (`_tickerWithQuicket`, 12 Dec 2026, owner: "why did you remove the top moving banner"); it only hides when there's nothing at all. Trust strip makes no payment/verification claims while checkout is in beta. The two seeded Ticketmaster NYE galas were set inactive.

### Likes on Quicket events (3 Dec 2026, `db/event_likes_quicket.sql`)
Quicket events (`qkt_<n>`) are not rows in `events`. `event_likes` has no FK any more: a trigger allows a real event id or `qkt_<n>`, and an `events` delete trigger keeps the cascade; Quicket like counts are counted from `event_likes`. `event_attendances` keeps its FK (user-profile.html embeds `events` through it), so "going" is hidden on Quicket events.

### Quicket events (`supabase/functions/quicket-proxy`, 1 Dec 2026)
Quicket's `/api/events` **ignores** location/date/search params and returns every listing (~3000) sorted by start date, **oldest first** — the first pages are long-running "evergreen" listings (permits, season passes) that started months ago. Fetching only pages 1–2 is why the feed showed no Quicket events. The proxy reads all pages (`pageSize=500`, ~2 MB each, slow), keeps events starting in the next 90 days and lasting ≤ 14 days, takes city/province from Quicket's `locality` (levelThree/levelTwo), and stores the one list in `public.quicket_cache` (key `all`, service-role only). Fresh 30 min; older copies are served at once and refreshed in the background (`EdgeRuntime.waitUntil`). Requests filter it: `city` (distance from the centre for big cities, `CITY_AREA`), `province` (code, e.g. `KZN`), `genre` (comma list vs tags from Quicket category + name keywords), `free=1`. The browser calls the proxy directly (`loadQuicketDirect`) — Quicket blocks Vercel's IPs.

### Sport (12 Dec 2026)
Sport sat only in the hidden "More" category strip and the Discover chips, and Quicket only tagged events Quicket filed
under "Sports & Fitness" (41 of 1645). Now:
- Home chip row has **Sport** (`browseVibe('sport')`, `VIBE_MAP.sport = ['sport']`); map chips have **⚽ Sport**
  (`setMapFilter('sport')` → `_isSportEv`: genre/tag `sport` or `_SPORT_NAME`). Discover + feeds.html already had it.
- The sport word list (soccer, rugby, cricket, fun/trail/park runs, `5 km`, races, padel, golf days, boxing but not
  "Boxing Day", MMA, horse racing, Durban July, derby…; never "… Club/Estate/Grounds/Course" venue names) lives in four
  copies kept identical: quicket-proxy `NAME_TAGS`, index.html `_SPORT_NAME`, lib/seo-pages.js `SPORT_NAME`,
  api/siza `SPORT_NAME`. quicket-proxy applies `NAME_TAGS` when **filtering** too (`nameTags`), because the stored
  list keeps the tags it was saved with (all name rules, not just sport). Words like rugby/tennis/hockey/cricket
  don't count when followed by "club" (venue names); `race` only as "fun/tube/road/cycle… race", "race day".
- The home Sport chip sends `genre=sport`, so a **DB** event shows there only if its genre is sport; the map chip also
  goes by name. Lumi keeps sport words in typed text when looking up event names ("Padel Day", "Soweto Derby").
- SEO guides `/durban/sport`, `/johannesburg/sport`, `/cape-town/sport`. Big PSL/rugby fixtures are often sold by the
  clubs' ticket partners, not Quicket, so they may be missing: an organiser/admin can post them with genre `sport`.

### Home search is live (2 Dec 2026)
`handleSearch` (index.html) searches as you type: first the events already loaded (`eventsForMap`), then, 250 ms after the last key, `/api/events/search` (DB: name, venue, city, genre, organiser, description) + `quicket-proxy?q=` (all of SA, every word must match name/venue/area/organiser/tags; the chosen city/province comes first). There are often 0 approved upcoming DB events, so Quicket is what search mostly finds. Results live in `_searchHits` (openEv falls back to it). While `_searchQ` is set: no feed breaks, no infinite scroll, late promos/feed loads are ignored (`_feedReqId`/`_feedGen` bumped). Any feed reload (filters, refresh) clears the search; clearing the box reloads the feed.

### Lumi knows the Quicket events (2 Dec 2026)
Lumi's discovery mode (`findEvents` in api/siza/index.js) used only DB events (often 0), so it said "no events". It now also reads `quicket_cache` directly (service role, kept 10 min per instance) and filters it like the proxy (city by distance, SA only, genre → tags, date range, free); DB events come first. The prompt gets upcoming events per province (`eventsByArea`) and is told never to say "no events" when the list has some. Quicket events link to `/?ev=qkt_…`; `openEv` fetches one from `quicket-proxy?id=` when it isn't in the loaded feed. The Discover tab also adds Quicket events (first page).

### Unclaimed listings: facts only (2 Dec 2026)
Business listings made by Pulsefy (`owner_id` null) show only public facts: name, address, hours, category, public business phone. Their photos, menus and written descriptions are the business's copyright: they need the owner's OK first. Menus on unclaimed listings are hidden (`is_available=false`, `db/hide_unclaimed_menus.sql`, undo inside). Don't seed menus, photos or ratings onto unclaimed listings. The business page shows "Listed by Pulsefy from public information. Not managed by this business." plus a **Remove this listing** link: the claim form in remove mode (`openClaimForm(true)`), stored in `profile_claims` with reason prefixed `REMOVAL REQUEST:`; admins get a "Listing removal request (reply within 48h)" notification. Honour removals within 48 h (set `is_active=false`). Outreach: one message with an opt-out (see apps/leads/CLAUDE.md).

### Vibes row (Phase 2 — UX layer over genres, not a new feature)
A static `#vibe-chip-row` (5 pills: Party/Chill/Luxury/Social/Cultural) sits in the home header directly under the Quick Actions row — **static markup, NOT a woven feed-break**. It's a fast "decide what to do" layer on top of the existing genre system. `browseVibe(vibe, btn)` maps the vibe to a set of real genre tokens via `VIBE_MAP` and sets `feedGenre` to the comma-joined list, which `loadFeed` passes straight through (CAT_MAP miss → `[feedGenre]` fallback) to the events API as `genre=a,b,c`. **No new backend, no DB column.** Re-tapping the active vibe toggles back to all. Selecting a vibe clears the genre-chip highlight (and vice versa) so the two rows never show conflicting active states. The genre chips (`feed-break-categories`) remain the deeper dive-in layer woven after 6 events. **`luxury` has no DB flag** — it's a best-effort proxy (`nightlife,festival,food`) until a real `is_premium` tag exists on events/businesses.

### Map quick-jump, style toggle, stacked-marker fan-out
- **City jump** (`<select id="map-city-jump">` → `jumpToCity()`): flies to Durban/Joburg/Cape Town/Pretoria/Gqeberha; "All SA" resets `_mapFitDone=false` and re-fits to all markers. A manual jump sets `_mapFitDone=true` so the auto-fit doesn't fight it.
- **Auto-jump on feed filter:** `showTab('map')` maps `feedCity`/`feedProvince` via `_cityKeyFromName()` and focuses the map there on open. First-open uses `_pendingCityJump` (applied in the `load` handler since init is async).
- **Style toggle** (🌗 `toggleMapStyle()`): satellite-streets ⇄ dark-v11. `setStyle()` wipes custom sources/layers/images, so the cluster source + heatmap + animated cluster layers are extracted into `_addMapSourcesAndLayers()` and re-added on `once('style.load')`. Layer/map event handlers (click/hover/zoomend) are attached **once** in the `load` handler — they persist across `setStyle`, so don't re-attach them.
- **Venue grouping (replaces fan-out):** events are grouped by rounded lat/lon (4 d.p. ≈ 11m). One marker per venue; if multiple events, shows a count badge and tapping opens a venue panel listing all events. `showVenueEventsPanel(events, s)` renders the list.

### Privacy settings (27 Nov 2026 — `db/privacy_settings.sql`)
- `profiles.profile_visibility` ('public'|'followers'), `comment_permission` ('everyone'|'followers'|'nobody'), `show_attended`. **Not** in the client column grant — owners read via `my_profile()`, others via `get_profile_privacy(p_owner)` → `{can_view, show_attended, can_comment}`.
- Enforced in RLS (posts `posts_select`, `event_attendances.attendances_select`, comments `cmt_select`) through definer helpers `can_view_private` / `can_view_attended` / `can_comment_on` / `can_view_post`, plus the `trg_enforce_comment_permission` BEFORE INSERT trigger (42501 `COMMENTS_NOT_ALLOWED`).
- **The API runs as service role, so any new route returning posts, comments or attendances must call `hiddenAuthorIds` / `canSeePost` (api/index.js).** Policies can't read profile columns outside the grant directly — use a definer helper.
- Following is instant (no follow requests yet). "Show email" was removed.

### Storage uploads: never `upsert: true`; service_role grants (28 Nov 2026)
- Storage buckets only grant INSERT on `storage.objects`. `upload(..., { upsert: true })` also needs SELECT+UPDATE, so it fails with an RLS error (broke squad photo, profile cover, ID verification). Paths are timestamped — always `upsert: false`.
- Table upserts on tables without an UPDATE policy (e.g. `reactions`) must use `ignoreDuplicates: true` (ON CONFLICT DO NOTHING).
- `service_role` had lost all privileges on 19 tables (feature_flags, payments, pending_emails, …) → `flagEnabled()` read every flag as OFF and those API routes errored. Restored in `db/restore_service_role_grants.sql`. If API calls fail with `permission denied for table X`, check grants first: `has_table_privilege('service_role','public.X','SELECT')`.
- `follows` has no `id` column — count with `select('follower_id', { count:'exact', head:true })`.

### Map accuracy: one confirmed spot per place (29 Nov 2026)
- `location_confidence`: 100 admin-verified (only via approved `location_requests` / service role) · 90 organiser placed the pin on a map · 80 venue-level lookup · 50 typed/GPS/legacy · 0 none. `guard_event_write` clamps client writes to ≤ 90 (and drops a client-moved verified pin to 90). `db/clamp_location_confidence.sql`.
- `geocodeSA` (lib/shared.js): Nominatim first, Mapbox fallback, and **never accepts a suburb/city-centre result** — a miss returns null so the organiser places the pin. `/api/geocode` uses the same function.
- Organiser/business forms use `apps/shared/pin-picker.js` (drag-the-pin map, loaded on demand) instead of typed lat/lon boxes.
- Public map: events with confidence < 80 draw dashed + "Approximate location"; an event whose venue name matches a listed business (≥ 6 chars, < 25 km) is drawn at the business pin.
- Future map features (visits, missions, friends) should hang off one place identity (venue/business), not raw event coordinates.
- Map tab (calmer map): default style **dark-v11** (`_mapStyleDark = true`), satellite/heatmap/reset live in the ⋯ menu (`toggleMapMore`). Chips: All · Tonight · This weekend · Free · Food · Nightlife (`_sastDate` / `_weekendDates`, SA time). Only event markers with an event today keep the pulsing ring.
- **Mockup restyle (16 Dec 2026, owner's mockup):** `_tintMapStyle()` recolours dark-v11 indigo (from `_addMapSourcesAndLayers`, so it survives `toggleMapStyle`; satellite untouched). No `.map-hdr` bar: an always-visible search pill with 📍 `#map-loc-btn` inside; ⋯ / 🧭 / ☰ are round buttons under the chips; "N spots" lives in the list-sheet summary. **"Tonight near me"** pill (`toggleTonightNear`, `_applyTonightNear`): tonight's events (SA date) within 20 km of the user, no businesses, sheet lists them closest first; location denied → off + help sheet. **Busy-areas glow** (`spots-heat`, purple ramp, now to zoom 17) is on 6pm–2am SA by `_heatAuto()` together with pins and clusters; the ⋯ item overrides the clock for the visit and never hides pins. Pin colours in `_ms()`: tonight orange, food red, music/clubs/bars purple, hotel/bnb blue, market pink, sport teal, other indigo; name pill right of the pin from zoom 12; tonight pins 3 rings, "LIVE NOW" only while on (`_evLiveNow`, start + 4 h when no end time). Clusters = purple teardrop image, "N spots here" (no FREE count). Bottom-right round +/− and ➤ locate (+/− hidden under 740 px tall); post FAB bottom-left above the key. `#map-panel` is a white bottom sheet (no dim; still a direct child of `<body>`): photo + ♡ (`toggleEvLike`) left, eyebrow/title/date/price/distance/MET weather right, "View Details →" + Directions (Google Maps). No Vibe/Safety/e-hailing (owner: no real data).
- **Outdoors layer** (🏖 chip): beaches, viewpoints, named parks (wikidata) and nature reserves from OpenStreetMap, imported into `pois` (`source='osm'`, unique `osm_id`) **inside the database** (`db/outdoor_pois_pgnet.sql`): Overpass returns 406 to Vercel and to Supabase edge functions but answers pg_net. pg_cron `osm-import-start` (Mon 03:17 UTC) calls `start_osm_import()` (one Overpass GET via pg_net, id kept in `osm_import_state`); `osm-import-finish` (every 10 min, Mon 03–05h) calls `finish_osm_import()`, which upserts `pois` on 200 or retries (max 5) on 502/timeout. Both functions are service-only. Run by hand: `select start_osm_import();` then, a minute later, `select finish_osm_import();`. The old Vercel path (`lib/outdoor.js` from the hype-score cron) never imported anything and was removed (1 Dec 2026). An unused `outdoor-pois` edge function is still deployed in Supabase (it gets 406); safe to delete in the dashboard. Client loads OSM rows in their own query; they show **only** under the Outdoors chip. Card shows sunset time (`_sunsetSAST`), directions and the required "© OpenStreetMap contributors" credit. `pois` is read-only to clients (SELECT policy only).

### Explored map (🧭) — `place_visits` (29 Nov 2026, `db/place_visits.sql`)
- A visit = ticket scanned at the door (`trg_visit_on_checkin` on `bookings.checked_in`), a photo post that passed the 150 m check (POST /posts), or "📍 I'm here" (`POST /visits/checkin`, same 150 m check, rate-limited). All go through `record_place_visit()` (definer, service_role only).
- One place identity: business id > event at a same-named listed business (< ~20 km) > the event's `venue_id` > the event. **Only the place's pin is stored, never the user's coordinates.** Rows are private (own-row SELECT, no client writes).
- Client: `toggleExplore()` adds a 2D canvas `#explore-fog` right after the GL canvas (under the markers), redrawn on camera events only (`_FOG_EVENTS`, never `render`), with destination-out holes ~800 m around each visit. "% of <city> explored" = share of ~1 km cells with something on the map that are within 1 km of a visit (`_exploreStats`, grid-bucketed). Turned off when leaving the map tab.

### Missions (🎯 in the Explored bar) — `db/missions.sql` (29 Nov 2026)
- `missions`: business mission (`business_id` set; progress = your counted visits there **since `starts_at`**, from the private `place_visit_log` — one row per visit, same 6-hour rule as `place_visits.visits`; 1–10) or Pulsefy mission (`business_id` null; places in `mission_places`, service-role only; progress = places visited since `starts_at`).
- Businesses create/pause missions from Deals (`createMission`, `loadMyMissions`, `toggleMission`) — RLS: owner of the business only, column-limited grants; max 5 active per business (`trg_missions_cap`); missions of inactive businesses are hidden. `db/missions_review_fixes.sql`. Pulsefy missions are inserted with the service role (no admin UI yet).
- Claiming is server-side: `claim_mission(uuid)` (definer, auth.uid(), locks the mission row `for update` so `max_claims` can't be overshot) re-checks progress, `max_claims` and dates, and returns a 6-char code (same code on repeat). The business redeems it in Deals (`redeemMissionCode`: UPDATE `redeemed_at` only, owner-only policy, `redeemed_at is null`).
- **Squad missions** (`missions.kind='squad'`, `db/squad_missions.sql`): business → progress = distinct squad members with a counted visit since `starts_at`; place list → places visited by any member. `squad_mission_progress(mission, squad)` returns counts only (caller must be a member). `claim_mission(mission, squad)` gives one code per squad (`mission_claims.squad_id`, unique per mission+squad), readable by all members. Client list var is `_msSquads` (not `_mySquads`, which the squads feature already uses).
- Map: `_loadMissions` / `_missionProgress` / `showMissionsPanel`; places still to visit get a gold ring on the fog canvas. Fog drawing culls by screen position (getBounds() is unreliable on the globe).

### Admin panel (`apps/admin/index.html`) — routes live in `api/admin/index.js` (29 Nov 2026)
- `vercel.json` rewrites `/api/admin/(.*)` to `api/admin/index.js`, so **any `/admin/*` route added to `api/index.js` is unreachable**. Several were (KYC docs, add event/business, claims, location requests) — moved. Copies of GET/PATCH `/admin/events` and `/admin/verifications` still sit unreachable in `api/index.js` (dead code, left in place).
- RLS hides other users' rows from the admin's own JWT (squad_promos pending, other users' notifications, unapproved events, location_requests). Admin reads of those go through admin API routes (`/admin/squad-promos`, `/admin/broadcasts`, `/admin/system-stats`, `/admin/events?filter=pending`, `/admin/location-requests`) which check `role === 'admin'` then use `sb()`.
- Broadcast history = `admin_activity_log` rows with `action_type='notification_broadcast'` (message in `details.message`), not the per-recipient notification rows.
- `adminToken` is refreshed by `onAuthStateChange`; login refuses unless the profile role reads as `admin`.
- 🎯 Missions tab: Pulsefy-wide missions via GET/POST/PATCH `/admin/missions` (places = listed businesses with SA-bounds pins, max 20).
- Admin-added events get `location_confidence` 50 (typed coordinates). Seed button still calls the Supabase function with a secret that is visible in the page — owner to rotate it and move the call server-side.

### Never `.catch()` a Supabase query — it throws (29 Nov 2026)
postgrest-js 2.x builders have `then` but **no `catch`** (checked: 2.103 server, 2.119 browser CDN). `sb().from(x).insert(...).catch(() => {})` throws `TypeError` right after the write succeeds, so the route 500s and the user sees "failed" (free tickets, pickup orders, event approval, claims, KYC, squad invites, Paystack webhook all did). For fire-and-forget writes use `.then(null, () => {})`, or `const { error } = await …` and check it. `.catch` on `fetch(...)`, `queueEmail(...)` and other real Promises is fine.
- `POST /events/:id/request-map` lives in `api/events/index.js` (the `/api/events/*` rewrite); the copy in `api/index.js` was unreachable.
- Business dashboard ids: `register-business` and `ensure-business-profile` both create `businesses.id = owner id` — the dashboard keys menu, orders, missions and the public order link on it.

### Premium = 30 days per payment; tiers editable via API only (29 Nov 2026)
- No auto-debit. Each confirmed subscription payment calls `apply_premium_payment(payment_id)` (service_role only, idempotent via `payments.premium_applied_at`): premium + `profiles.premium_expires_at` = max(now, current) + 30 days. The 4am event-cleanup cron sets expired premium back to `free`. `premium_expires_at` is protected by `guard_profile_write`. `db/premium_30_days.sql`.
- Payout banks = `SA_BANK_CODES` (lib/payouts.js) only; `/auth/profile` and the register routes reject or drop any other bank. No "Other"/"Bidvest" options.
- Ticket tiers are edited through `PATCH /events/:id` with `tiers: [{id?, name, price, capacity}]`: price locked once `sold > 0`, capacity ≥ sold, tiers with sales/bookings can't be removed. Clients can only INSERT tiers (update/delete policies dropped — a client could reset `sold`). `db/ticket_tiers_edit_via_api_only.sql`.
- Organisers get the full ticket price; the 8% commission is added on top for the buyer. Pickup orders are pay-on-collection.
- Client notification inserts: only to yourself, or `order_ready` from the business that owns that pickup order (`db/notifications_insert_scoped.sql`).

### Loophole sweep (30 Nov 2026)
- DB CHECKs (`db/safe_ids_and_urls.sql`): `events.id` ^[A-Za-z0-9_.:-]{1,120}$; event/promo image and promo link must be `http(s)://` with no quotes/brackets/spaces. APIs return a friendly 400 first (`SAFE_URL`); admin lead/add-event clean image links (`cleanImg`).
- Landing Discover card escapes `image_url` and uses `jsStr(ev.id)`; `x()` does NOT escape `'` — use `jsStr()` for anything inside an inline JS string.
- Promo edits by non-trusted owners that change a value send it back to review.
- `/location-request` only for the owner of the business/event. `/ticket/purchase` and `/pickup-order-status` are rate-limited. Pickup orders store lines priced from `menu_items` (available only). Order refs are random.
- `squads.member_count` is kept ONLY by `trg_squad_member_count` (default 0) — never adjust it in the API (it was doubled).
- Removed the dead `/payments/*` copy from api/index.js. `CRON_SECRET` must be set in Vercel (without it, cron routes trust the user agent).

### Privacy (POPIA/GDPR) + beta checkout block (30 Nov 2026)
- `/privacy` (apps/landing-page/privacy.html) is the privacy policy; keep its claims true when changing data flows.
- `GET /account/export` = "Download my data" (Settings). `POST /account/delete` wipes social data/visits/personal mission claims, anonymises bookings (`buyer_email` is NOT NULL → placeholder), pickup/siza orders and payment metadata, deletes queued emails and the HubSpot contact (must succeed before the email is replaced).
- Marketing is opt-in: `marketing_opt_in` default false, set from the sign-up checkbox via auth metadata in `handle_new_user`; `marketing_consent_at` stamped by trigger. HubSpot ticket sync only for opted-in buyers; bulk sync = opted-in users + organisers/businesses.
- Organisers can't read buyer email/phone: column-level SELECT grants on `bookings`/`siza_orders` (`db/popia_consent_and_access.sql`). A client `select('*')` on those tables now fails — list columns.
- Admin KYC views are logged (`kyc_viewed`, `kyc_list_viewed`), signed URLs 1 h. `lib/retention.js` (daily, from the email-queue cron): sent emails purged after 30 days; ID docs 90 days after the latest decision.
- Breach steps: `docs/data-breach-runbook.md`.
- **Beta checkout block:** while `feature_flags.paystack_live` is off, every Buy/Checkout tap shows the beta notice and opens no form (`_betaCheckoutBlocked` in index.html, `showBetaBlock` in the menu pages); `/pickup-orders` returns 503 and the `pickup_orders` insert policy requires the flag. Turning the flag on opens tickets, orders and Premium together.

### Account type is fixed at sign-up (30 Nov 2026 — `db/lock_account_roles.sql`)
- `handle_new_user` sets `role` from sign-up metadata (`organizer`/`business`, else `user`). `guard_profile_write` blocks **every** client role change; only admins/service role can change it.
- No API route may turn an existing fan into an organizer/business: `PATCH /auth/profile` ignores `role`, `POST /auth/profile` reads it from `user_metadata`, `ensure-business-profile` upgrades only accounts < 1 hour old (new Google sign-ups on /business/login), else 403 `FAN_ACCOUNT`.
- Dashboards check the role from `my_profile()` only (never localStorage / cached `biz_session`): `/organizer` = `organizer`, `/business` = `business`. Admins use `/admin`. The Me tab shows a dashboard row only to that role.
- "GrokDurban" had been given `admin` (not by the owner) → set back to `user`.

### Security sweep (30 Nov 2026) — keep these true
- Ranking/engagement numbers are never client-writable: `guard_event_write` (hype_score, like/comment/share/attendance counts), `guard_post_photo_write` (post like/comment/repost counts, user_id), `guard_deal_write` (`deals.is_featured`). Triggers run nested, so `is_client_call()` lets them through.
- Squads: `squads` INSERT/UPDATE, `squad_members` UPDATE and `squad_points` INSERT are API-only (service role). Clients may only join as `role='member'`. One check-in per squad/user/event (`squad_points_one_checkin`), and it needs a confirmed ticket. `db/squad_writes_server_only.sql`.
- API: plan type must match the caller's role; page post types (`business_update`/`business_event`/`organizer`) only for that role; own-event announcements don't count toward the 5 free posts; `/squad-promos` business_id must be yours; tickets only for active + approved + not-past events; organisers never get buyer email/phone (`/booking/:ref`, `/validate-ticket`); comment/reaction `entity_type` allow-list (the app stores both `event(s)` and `businesses`).

### Onboarding fixes before launch (2 Dec 2026)
- `handle_new_user` copies the sign-up metadata (handle if free, phone, city, province, genres, dob — each validated) and falls back to the old minimal insert inside an EXCEPTION block, so an odd value can never block a sign-up (`db/signup_keeps_details.sql`). Email confirmation is ON.
- POST /auth/profile with an existing profile < 7 days old: saves the sign-up bank details (organiser/business, `SA_BANK_CODES`, only while none are set) and queues the welcome email once.
- /create-account hides Google sign-up for organiser/business (Google can't carry the account type, so it made fan accounts).
- Organiser tier form and business menu/orders show "opens soon" beta notes. Trial organisers' events go live at once; business events wait for admin approval (`/admin` → Events → Pending).
- 15 seeded listings had made-up ratings/review counts + Unsplash photos → cleared; old values in `_seed_values_backup_20261202` (undo SQL in `db/clear_seeded_fake_values.sql`).
- Claims hand the listing over on approval (3 Dec 2026, `db/adopt_listing.sql`): the dashboard/RLS/API key a business on `businesses.id = owner id`, so `adopt_listing(listing, owner)` (service role only) copies the listing's public facts into the owner's own row (listing name wins, other blanks filled), moves menu, hours, reports, likes, saves, comments, visits and mission places, and retires the listing (`is_active=false`, `merged_into = owner id`, slug moved). `GET /businesses/:id` and `openBiz` follow `merged_into`. Owner = `profile_claims.user_id` (claim sent while signed in) else the business account with the claim email; fan accounts are refused (409) — they need a business account. The owner gets a notification. Admin should call the number on the listing before approving. Instant self-verification needs WhatsApp/SMS (not set up; no unclaimed listing has an email).

### First-run tour + sign-in (30 Nov 2026)
- The welcome tour (`OB_STEPS`, `startOnboarding`/`_obRender`/`_obPlace`/`obClose` in index.html) opens the **real** tabs with `showTab(tab, true)` and spotlights real elements by selector — no mock-ups. If you rename/move a targeted element (`.rd-srow`, `#vibe-chip-row`, `#events-feed .fc`, `#map-city-jump`'s row, the Discover Lumi card, `#tab-tickets .stbs`, `#prof-out .fmb`), update its step. Missing targets fall back to no spotlight. The tour suppresses the map splash and the auto-locate prompt while it runs. Since 4 Dec 2026 it **never starts by itself**: new visitors get a small `#tour-chip` ("New here? Take the 30-second tour", under `#vibe-chip-row`, outside `#events-feed`) once the feed renders; ✕ sets `p_onboarded`.
- **Google sign-in: never send `prompt` (consent / select_account) in `signInWithOAuth`** (3 Dec 2026). `prompt=consent` slipped into /signin and /business/login on 27 Nov (in unrelated PR #212); on the owner's Huawei Nova 12i Google then never returned (auth logs: `/authorize` but no `/callback`). Without it sign-in worked at once, like /admin; adding `select_account` broke it again. The button shows "Opening Google…" and ignores repeat taps. Google picks the browser's only signed-in Google account by itself; the optional **"Use a different Google account"** link under the button (`signInWithGoogle(true)`) is the only place that sends `prompt=select_account`, so if it fails on a phone the main button still works. The live sign-in check guards the main buttons. **Huawei phones (no Google Play services):** when the browser is signed in to Google, Google's own pages (accounts.google.com, the account list) don't open in a normal tab — confirmed on the owner's Nova 12i in Chrome and the Huawei browser; private/incognito tabs work. /signin shows a `#g-help` note ("Sign in with email instead" + "use Google in a private tab") on load for Huawei/Honor/HarmonyOS user agents (Chrome hides the model, so it can miss), and on any phone when the page is still visible 8 s after tapping Google. Admins who pick **Fan / User** on /signin go to `/`, other tabs to `/admin`.
- `/signin` never signs anyone out for picking the "wrong" Fan/Organizer/Business tab — the account's real role decides where it goes (`redirectByRole`). OAuth `?error=` returns (e.g. "OAuth state has expired") show a friendly message on `/signin` and `/`.

### Speed of light, journey 1: a new visitor sees events at once (4 Dec 2026)
Timeline and gaps: `docs/speed-of-light.md`; measuring script `scripts/speed-of-light/fan-tonight.mjs`.
- The full-screen "Open Pulsefy / Continue in browser" box (`#launch-ov`, `checkLaunchPref`) shows only when this browser saw the app installed (`appinstalled` → `p_pwa_installed`) or the user chose "app". People without the app never see it.
- Paystack's `inline.js` is not in the page at all (see "No payment provider" below).
- "Today" on the home page = SA date (`_sastDate(0)`), not UTC: Tonight rail, Trending, ticker, card badge, Tonight button. "This weekend" button = `_weekendDates()` (Fri–Sun, like the feed break).
- Tonight rail = DB events today, then Quicket events today (proxy, 8 s timeout), deduped by `_evFp`, max 8. While a home quick filter is on, Quicket feed cards follow `feedFrom`/`feedTo` too.
- `vercel.json` "/" rule: `Cache-Control: no-cache` (overrides the `/(.*)` no-store, later rule wins) so repeat visits get a 304. Other pages unchanged.
- **Boot prefetch (G8):** on the plain home URL (no query, or `?pwa=1`) `_bootPrefetch` starts the first `/events` page and the Quicket `limit=200` list at script start. Query strings come from `_feedParams()` / `_qkParams(city, genre)`; keys = query without `_t`. `loadFeed` (page 1) and `_qkJson` take them **once** and clear them on first use, matching or not; the Tonight rail reads `qkRail` once. On page-1 loads Quicket starts alongside the DB request (`_qkEarly`, keyed by `_feedGen` + query). If you change how the feed or Quicket URL is built, change it in those helpers only. Use `_timeoutSignal(ms)`, not bare `AbortSignal.timeout`, in code that runs at boot (older Android/Huawei browsers lack it).
- `map-splash.webp` is not prefetched on the home page; the Map tab loads it.
- **Discover (`loadDiscover`):** businesses + DB events render first; Quicket cards are appended when the proxy
  answers (`_discGen` drops stale answers). `_discQuicket(url)` keeps proxy answers 5 min per URL
  (`_discQkCache`); `showTab('discover')` skips the reload when `_discFilterKey()` is unchanged and < 60 s old.
  Skeletons while loading; "Couldn't load. Tap to retry" on failure.
- **G11 (4 Dec 2026, owner's OK):** 75 large stored photos were re-saved ≤ 1600 px at the same path; originals in
  the private `g11-originals` bucket (delete when no longer needed). New uploads are compressed in the browser.
- **Organiser posters given with their OK** can live in `apps/landing-page/posters/` (served at `/posters/…`).

### Post with Lumi (5 Dec 2026) — organisers draft events from a poster, Quicket link or text
- Organiser dashboard "✨ Post with Lumi" card → `POST /events/draft` (api/events/index.js; organiser or admin, 6/min,
  **30 a day per user** counted in `lumi_draft_log`, `db/lumi_draft_log.sql`). Poster → Groq vision model (`groqVision`,
  lib/groq.js: `GROQ_VISION_MODEL` env or the first available of qwen3.6-27b / llama-4 maverick / scout, max 2 tries);
  text → `groqJson`; Quicket link → `quicket_cache` (one tier from price_min, never Quicket's image, never fetch
  quicket.co.za). Instagram/TikTok/Facebook link with nothing else → 422 "share the poster". Output goes through
  `cleanDraft` (allow-listed keys, future dates ≤ 2 years, ORG_GENRES, stripped lineup, SAFE_URL) and only **fills the
  form** (`fillEventForm`); nothing is published until the organiser taps publish. No coordinates from Lumi.
- `POST /events` now saves `venue_address`, `lineup` (strings), `external_url` (SAFE_URL).
- **Share to Pulsefy (Android, installed app only):** manifest `share_target` → `/organizer/share-target` (POST multipart);
  `/sw.js` answers only that POST, stashes poster/text/url in Cache Storage `pf-share`, 303 → `/organizer?shared=1`.
  The dashboard (`pickUpShare`) fills the Lumi card but **never starts Lumi by itself** (any site can POST to the share
  address); stash ignored after 1 h, deleted on use and for non-organisers. iPhone: no share target for web apps.
- Privacy policy lists Groq (Lumi + poster reading). `GET /siza/health` (admin) shows `vision_models`.
- Admin accounts can use the organiser dashboard (owner's admin account posts events too).
- **From the dashboard Lumi chat (13 Dec 2026):** `apps/shared/lumi-partner.js` takes an opt-in `onAttach` (organiser
  only; /business never passes it, so it has no 📎 or post buttons). 📎 picks a JPG/PNG/WebP poster (+ optional note),
  "✨ Post an event with Lumi" chip / post-intent buttons open the card, a Quicket event link offers "Draft my event from
  this link". `lumiFromChat` (organizer/index.html) loads the Lumi box and calls the same `lumiDraft()`; it starts at
  once (in-page tap, unlike Share to Pulsefy), never publishes, and its `{ ok, message }` (30/day cap, rate limit) is
  shown in the chat. The stored chat keeps text only ("📎 poster.jpg"), never the poster.
  Since 13 Dec 2026 the chat stays open while the form fills behind it, then Lumi sums up what the form now holds
  (`_lumiChatReply`, from form values; "I couldn't find event details…" when the draft had nothing) and asks for any
  missing name/date/venue/town (+ time; lineup once). That reply goes to opt-in `onDetails` (`lumiDetailsFromChat`):
  the same `/events/draft` in text mode with "Already known: …" from the form, filling **only empty fields**
  (`fillEventForm(d, file, onlyEmpty)`); max 3 replies, ✕ Cancel / a chip / New chat leave it (not saved). When
  name/date/venue/town are set: "All set ✨" + 👁 Preview / 📍 Place the pin / ✏️ Edit in the form (close chat, then act). Organiser prompt
  (`PARTNER_GUIDE.organizer`) has no Premium/plan story and partner-chat no longer sends the plan or Rand revenue
  (the model told an admin "you're on a premium plan"). Admins' events go live like trial/premium
  (`POST /events`, still subject to `location_review`, which never applies to admins).
- **From the admin assistants (14 Dec 2026):** /admin + /leads "Post an event" (quick button or typed; page-only intent `post_event`)
  shows `EventHandoff.card` (`apps/shared/event-handoff.js`), which stores poster/text/organiser in Cache Storage `pf-handoff` and opens
  `/organizer?handoff=1`; `pickUpHandoff` (admins only, ≤ 1 h, always deleted) sets `#ev-org-name` and calls `LumiPartner.post()` (same
  path as 📎). It starts Lumi at once since only our page JS writes `pf-handoff` (unlike `pf-share`, any site). Never publishes.

### Organiser contact on events (12 Dec 2026, `db/event_contact_fields.sql`)
- `events.organiser_whatsapp` (27XXXXXXXXX, SA cellphones 06x/07x/081-085 only), `organiser_instagram` / `organiser_tiktok`
  (account name), `organiser_facebook` (page name); DB CHECKs guard the formats (clients have table-level grants).
- `cleanContacts` (api/events/index.js) on POST /events and PATCH /events/:id: 0XX… → 27…, strips '@', takes the name out of
  a profile link, rejects path words (reel, events, share, profile.php…) with a 400; '' clears. Only keys sent are changed.
- Admins may send `organiser_name` (POST and PATCH) so the event shows the organiser's name, not the admin's.
- Lumi drafts fill them (`organiser_whatsapp` from the poster's phone if it's an SA mobile, `organiser_instagram`,
  `organiser_tiktok`). Organiser form + Edit sheet have a "Contact for fans" group; admins also get "Organiser name".
- Home `_evContactRow` (event About box, RSVP ticket card) uses these fields first, then per platform what
  `_evContacts` finds in the description. `/user/bookings` embeds them.
- Porting an organiser: the owner (admin) uses ✨ Post with Lumi on their poster, sets the organiser name, publishes,
  only with the organiser's OK to show their contact details.
- **Consent list** (12 Dec 2026, `db/organiser_consents.sql`): admin 🤝 Organisers tab records who said yes, when
  (`consent_at`), how (`consent_how`), a note, and what they allowed: `allow_post_events` (post their events/posters on
  Pulsefy + our socials), `allow_contact` (show their WhatsApp/socials). Withdraw/Restore keeps the row (POPIA record).
  Service role only (no client policies); routes GET/POST/PATCH `/admin/organiser-consents` in api/admin/index.js
  (`cleanConsent` mirrors `cleanContacts`; keep the two in step). Anything that pulls an organiser's posts or shows their
  contacts must check an `active` row with the matching `allow_*` first.
- **Organiser post inbox** (12 Dec 2026, `db/organiser_post_inbox.sql`): GitHub Actions "Organiser post pull"
  (`organiser-posts.yml`, manual only; `scripts/pull-organiser-posts.js`, Apify `instagram-scraper`, ~$0.03 per
  organiser, max 40) saves the last 21 days of Instagram posts from `active` + `allow_post_events` consents to
  `organiser_post_inbox` (images in the private `organiser-inbox` bucket; service role only; upsert ignores known
  `post_url`s, so a rerun never resets a status). Admin 🤝 Organisers → "New posts from organisers": Draft with Lumi →
  `/organizer?inbox=<id>` (`pickUpInbox`, admins only) loads image, caption, organiser name and, only if `allow_contact`,
  their contacts into the Lumi box, marks the post `drafted`; never runs Lumi by itself. Routes: GET
  `/admin/organiser-posts`, GET/PATCH `/admin/organiser-posts/:id` (403 "Consent withdrawn" when no longer allowed).
  Withdrawing a consent deletes its posts + files; `lib/retention.js` purges drafted/dismissed after 30 days, unused
  after 60, and leftovers of withdrawn consents. Privacy policy lists Apify.
- **Admin assistant** (12 Dec 2026): POST `/admin/assistant` (Groq `groqJson`, 12/min; context = cheap counts; the page
  sends lead + template keys as DATA; server keeps only known template keys and actions `instagram_scan` /
  `organiser_pull`, never writes message text) and POST `/admin/assistant/run` (3/hour, 10 min per action) dispatches
  `scrape-leads.yml` (scan=instagram) or `organiser-posts.yml` on `main` with `GH_ACTIONS_TOKEN` (Vercel env, server
  only: Actions read/write on Pulsify). Without the token it answers `not_set_up`.
  Page-run intents (`ASSIST_INTENTS`, never `/run`): /leads `top_leads`, `set_status` (contacted|converted|ignored),
  `whatsapp` (OUTREACH `template_key`, never `saved:`), `add_consent`; /admin `attention`, `weekly_summary`. `cleanAssistReply(o, templates, page)` keeps only the page's intents + their one param (max 3 actions). /leads
  quick buttons above the input run them with no model call; every card takes the lead id, phone and text from the
  page, shows the lead's name, and aborts on Confirm if `_activeLead` changed. WhatsApp = a real wa.me link that logs
  the exact text like `logWa` (refused for `ignored` leads / no phone). "They said yes" posts to
  `/admin/organiser-consents` (how has no default; 409 "Already on the list" for an active row with the same lead,
  Instagram or TikTok; partial unique indexes back it up, `db/organiser_consents_unique.sql`, 23505 → 409). `PATCH /leads/:id` rejects unknown statuses (400). Greeting uses the first name (session
  `user_metadata` on the pages; `display_name` for the model).
  /admin quick buttons (no model call): "What needs my attention?" reads the 4 existing GETs (`Promise.allSettled`, a
  failed one says "Couldn't load …"): removal requests oldest first with hours since asked (OVERDUE ≥ 48 h, due soon
  ≥ 36 h; "Take listing down" = Confirm → PATCH claim `approved`; no `business_id` → "Open in Businesses tab"; never the
  claimant's email/phone), pending events (Approve only for `new_event` / no reason; `location` / `location_changed` →
  "Review in Events" with the Pending filter), new organiser posts (Draft with Lumi / Dismiss), location requests (count +
  Review, no approve). **No Reject in chat** (event reject deletes the event). "Weekly summary" = GET
  `/admin/weekly-summary` (last 7 SA days incl. today, one boundary = `admin_visitor_stats(7)`'s; each number null on
  error; converted = distinct `lead_activities` `status_changed` → converted; visitor numbers include likely robots).
  🤝 Organisers add form: "How they said yes" starts at "Choose how…" and the add is refused until one is picked.
  **Lookups** (13 Dec 2026): the model may ask for up to 3 read-only `lookups` (`ASSIST_LOOKUPS`, params clamped by
  `cleanLookups`; ilike text 2–60 chars, PostgREST/wildcard characters stripped); the server runs them and returns `cards`
  (plain fields, rendered with textContent; buttons only open tabs). PERSONAL ones (`new_signups`, `find_user`, `reports`)
  never reach Groq; PUBLIC ones (`events`, `find_event`, `top_events`, `find_lead` (also /leads), `find_business`) send only
  their `model` fields (no ids, email or phone) to a 2nd call that writes the answer. Both pages retry once on a network error.
- **Lead email replies** (15 Dec 2026): `POST /leads/check-replies` (api/admin/index.js, admin only) reads the INBOX of
  hello@pulsefy.co.za (the outreach reply-to) through `lib/inbox.js` (imapflow + mailparser): **read-only** (EXAMINE,
  BODY.PEEK; never flags, moves or deletes), last 30 days, ≤ 50 messages whose From is a lead's email, text cut before the
  quoted part, ≤ 3000 chars. Saved as `lead_activities` `email_reply` (`data.message_id/from/subject/date/body`), deduped per
  lead by `message_id`; 1 read per 2 min per instance, 20 s IMAP deadline. Env (Vercel, server only): `IMAP_PASS` (+ optional
  `IMAP_HOST`, `IMAP_PORT` 993, `IMAP_USER`), falling back to `SMTP_HOST`/`SMTP_USER`/`SMTP_PASS`; without a password it
  answers `configured:false`. /leads checks on load (toast + banner), Tools "↩ Check email replies", assistant "Check
  replies" (page-only). Privacy policy v1.5 says replies are kept with the lead record.
- **Inbox + Drops templates** (16 Dec 2026, `db/email_threads.sql`): /leads → Inbox: email anyone (one person per send,
  `POST /leads/threads`) and answer in the same conversation (`/leads/threads/:id/reply`), Orbit/Salesforce-style. Our own
  Message-ID `<uuid@pulsefy.co.za>` + In-Reply-To/References (`sendThreadEmail`, lib/email.js; other senders unchanged);
  `check-replies` (lib/inbox.js now returns `in_reply_to`/`references`, still read-only) files replies by Message-ID, then
  From + Re:-less subject, then the address's latest thread. Send refuses (409) suppressed addresses, unsubscribed leads and
  `ignored` leads. STOP replies and `/unsubscribe` write `email_suppressions` (any address, not only leads). A send to a lead's
  address links the thread and logs `email_sent`. Lead bulk email stays unthreaded. Tables are service role only; messages
  12 months (`lib/retention.js`); privacy v1.6. Templates: creator = Drops (no paid promo), + `drops_business`,
  `drops_organiser`, each with the verbatim "All Drops are managed through Pulsefy…" line + STOP opt-out.

### Event pin must match the town (5 Dec 2026) — `checkPinVsTown`, `db/guard_event_location.sql`
The owner showed the fraud: town "Mthwalume", pin dragged to central Durban, saved as organiser-placed (90).
- `lib/shared.js` `townPoint(city, province)`: Nominatim settlements only (`class=place`, town/village/suburb… types,
  `address.state` must match the province), spelling variants (`townVariants`: isiZulu u-/e- before m, `mth`→`mt`;
  Nominatim knows "Mtwalume", not "Mthwalume"), Mapbox fallback only with a province. Returns all candidates; the
  nearest to the pin counts. 3 s timeouts on every geocoder; misses cached 1 h only after clean 200s; cache ≤ 500.
- `POST /events`, `PATCH /events/:id`: pin > 25 km from the town (Durban 35, Joburg 30, Cape Town 40, Pretoria 25) →
  400 `PIN_TOWN_MISMATCH` ("Your map pin is 80 km from Mthwalume…"). Organiser pin + town not found → confidence 50 and
  (non-admins) `approved=false`, `location_review:true` (dashboard toast: our team checks it). A pin the server looked
  up itself is used only if the town is found and it's near it, else dropped (pin null, 0). Town: ≤ 60 letters/space/.'-
  (400 otherwise); province normalised by `provCode` (invalid → null). Event writes 10/min per IP (`evwrite`).
- Direct client writes skip the API: `guard_event_write` sends an event back to Pending (`approved=false`) when a client
  UPDATE changes `venue_lat/lon/city/province` (placed after the 42501 approval check). Client INSERTs were already
  pending. So a business editing an approved event's location needs re-approval.
- 🚩 Report has `wrong_location` (DB CHECK, API allow-list, admin label).
- Limit: a consistent lie (town and pin both Durban) still passes — reports and admin review are the next layer.
- Admin Pending shows *why* (11 Dec 2026, `db/event_pending_reason.sql`): `events.pending_reason` = `location` (API: town
  not found), `location_changed` (client moved a live event's pin/town, set by `guard_event_write`), `new_event` (no
  trial/premium, or a client INSERT). Clients can't set it (the trigger keeps OLD); approving clears it.

### Place search, coordinates + admin moves any event's pin (16 Dec 2026)
- `apps/shared/pin-picker.js` has a search box (searches **only on Enter / Search**, never as you type: Nominatim's
  rules) → `GET /api/geocode?search=` (2–120 chars, same 30/min limit as `?venue=`) → up to 5 places to tap (source
  `search`, zoom 17), and a coordinates box ("-29.85, 31.02", comma/space/semicolon, what Google Maps copies; SA bounds
  checked) → Go (source `coords`). Organiser/business forms count `search`/`coords` as 90 like `pin`.
- `geocodeCandidates(q)` (lib/shared.js): Nominatim limit 5 (areas allowed, a person picks), Mapbox limit 5 when
  Nominatim has none; SA bounds; `{ lat, lon, label, area }`. `geocodeSA` (saves) is unchanged.
- Admin Events tab: All/Pending filter + name search (`GET /admin/events?filter=all&q=`), "📍 Location" on every event →
  editor with the picker (loaded on demand), venue/town/province → `PATCH /admin/events/:id/location` (api/admin,
  checked before `/admin/events/:id`): admin only, SA bounds, `checkPinVsTown` → 400 `PIN_TOWN_MISMATCH` unless
  `force:true` ("Save anyway"), saves `location_confidence` 100, logs `event_location` {old, new, force}. Approval and
  `pending_reason` are not touched. Quicket (`qkt_`) events can't be edited (400; not in that list anyway).

### Lumi writes the write-up; admin Visitors + Likes (5 Dec 2026)
- `POST /events/caption` (api/events/index.js): organiser/admin, 6/min, shares the 30/day `lumi_draft_log` cap. Writes a
  2-4 sentence description from the form facts only. Organiser form: "✨ Write it nicely with Lumi" under the description,
  with Undo; Preview shows it (and "Time not set"); posting without a time asks first. The draft prompt writes the same way.
- Lumi discovery (`api/siza/index.js` `matchTyped`/`findTypedEvents`/`placeKey`): finds DB + Quicket events by typed
  name, venue or town (Mthwalume/Umtwalume/eMthwalume match), listed first; never guesses which province a town is in.
  Event-page Lumi answers only from the event's facts (food rules, directions, parking, dress code: "not listed" →
  Contact Organiser); reports → 🚩 Report (Pulsefy team reviews). `lib/groq.js` genre dress-code hint is off on event pages.
- Visits: `POST /api/track` (api/index.js, before the global limiter, 60/min/IP, always 204): random per-device id
  (`localStorage.pf_vid`), page (allow-list; `/e/<id>` only if the event exists or `qkt_<n>`), referrer host, phone/desktop,
  OS + browser name (read from the user agent, which is not stored), area from Vercel geo headers, screen size.
  No IP, no user agent stored, Do Not Track respected. Automated browsers (`navigator.webdriver`, incl. our live sign-in
  check) aren't counted (8 Dec 2026). Admin Recent visitors hides likely robots behind a toggle (`_visBot`: no taps, and a Linux
  computer or outside ZA); the stat tiles still count them. Snippet on home, signin, create-account, privacy, terms and the SEO
  pages (keep those copies identical; home's copy is the exception, it adds `pfTrack`). Needs `db/page_views_details.sql` applied before deploy, or every insert fails; not on dashboards. Home also sends in-app steps via `pfTrack(action, target)`
  (`TRACK_ACTIONS` allow-list; target = id/tab name only; searches never send text; likes/RSVPs/saves/follows are NOT tracked, since the Likes tab names who did them and their times could unmask a visitor). Page views
  = rows with `action` null. `page_views` + `admin_visitor_stats(days)` / `admin_recent_visitors(n)` /
  `admin_visitor_journey(visitor)` service-role only (`db/page_views.sql`, `db/page_views_details.sql`), 90-day purge in
  `lib/retention.js`. Admin 👁 Visitors tab (`GET /admin/visitors`, `/admin/visitors/:visitor`: recent visitors, tap for
  their timeline). Privacy policy says so.
- **organiser_name is admin/API-only after insert** (`db/lock_organiser_name.sql`): `guard_event_write` keeps OLD
  `organiser_name` on client UPDATEs (stops renaming an event to another organiser's name from the browser).
  Client INSERTs still set it but go to Pending. Privacy policy says event contact details are public.
- **Get tickets taps (12 Dec 2026, `db/ticket_taps.sql`):** action `get_tickets` (target = event id) fires from the
  home event page's "Buy on … →" buttons and the /e/:id "Get tickets from the seller" button (its own small script,
  not the shared snippet). `/api/track` keeps it only for a real event (DB row, or a `qkt_<n>` in the stored Quicket list). Anyone can still
  make up device ids, so counts are indicative (fine for admin; harden before showing organisers numbers). Admin Visitors shows a
  tile + "Get tickets taps per event" (taps, distinct devices, name/date from `events` or `quicket_cache`). Proof of
  demand for organisers. RSVPs are still not tracked.
- Admin Users: `GET /admin/users` adds `last_sign_in_at` from Supabase Auth (`auth.admin.listUsers`, best effort); shown as
  "Last signed in" (desktop column, and "Joined … · last in …" under the name on phones). Account data, kept apart from visits.
- Admin ❤️ Likes tab (`GET /admin/likes`): `event_likes` + `reactions` type `like` (post/events/businesses), names via
  `profiles.username`. Privacy policy says staff can see who liked what.
- Admins see the Organizer dashboard row on the Me tab. The owner's account (role admin) is admin + organiser + fan;
  don't switch it to `organizer` in /admin (that drops admin).

### No payment provider, no checkout (4 Dec 2026)
The owner has no payment provider yet: **nothing on any page may link Pulsefy to Paystack or any provider, or offer checkout.** Until the owner says otherwise:
- Paid events show their ticket prices as **information only** + "Tickets are sold by the organiser" (+ the event's own Quicket/Ticketmaster/Eventbrite link). Free RSVP (`/ticket/purchase`, R0) stays. No buy buttons, cart, pickup checkout, order fees, Lumi "buy" flow or `?buy=1`.
- Menus (home, `business-menu.html`, `apps/business/menu.html`) are information only. Business Orders tab says ordering isn't available yet.
- No Premium prices/upgrade sheets, no Payment Method / Payout Account / bank details (sign-up no longer collects them), no "Paystack" admin column. Leads templates make no Premium or payment promises.
- Lumi (`lib/groq.js`, `api/siza/index.js` prompt) says Pulsefy takes no payments. `scripts/lumi-eval.js` checks it.
- `vercel.json` CSP has no Paystack hosts; Permissions-Policy `payment=()`.
- Privacy/terms say "Pulsefy doesn't take payments." Bank details given before 4 Dec 2026 are still stored (privacy policy says so) until the owner OKs deleting them.
- **Server payment code is left in place but off:** `api/payments`, `/ticket/init`, `/ticket/confirm`, webhooks, `lib/payouts.js` (paid routes return 503 while `feature_flags.paystack_live` is off). Bringing payments back = new provider, then re-add UI deliberately (git history before 4 Dec 2026).

### Terms v2.0 (10 Dec 2026) — keep them true
`/terms` (apps/landing-page/terms.html) now spells out Pulsefy's boundaries: no ticket sales or payments, who is
responsible for each listing source (organisers, ticket sellers' public listings, Pulsefy-made business listings,
OpenStreetMap, user posts), buying elsewhere, organiser duties + indemnity (owner kept it), missions rewards given by
businesses, and **commission**: Pulsefy *may* earn commission from some links. Promises made there: commission never
decides whether/where a listing shows, it costs the buyer nothing, and **any link that can earn commission is labelled
next to it**. When affiliate links are added, add that label, and keep `/privacy` section 10 in step. Company details
(registered name, reg no, address) are still only "Pulsefy (Pty) Ltd, South Africa": owner to supply.
Owner (10 Dec 2026): say plainly that Pulsefy doesn't sell tickets or take payments. Never "at the moment",
"right now", "currently", "yet" or "if we ever" about ticket sales on public pages (v2.1 / privacy v1.2).

### Tickets: links, QR, emails (10 Dec 2026)
- A ticket = `/?tab=tickets&ref=<booking_ref>` (ref checked `^[A-Za-z0-9-]{4,80}$`): opens My events → RSVPs, scrolls to and outlines that card (`goToTicket`, `_focusTicketRef`, used once). Ticket notifications (`type='ticket'`, ref in `data.booking_ref`) go there from home, /feeds and both dashboards. `vercel.json` redirects the old email link `/tickets` → `/?tab=tickets`.
- Tapping an RSVP's QR opens `openBookingQrModal`: big black-on-white code (scanners read it with the screen dimmed). It pushes its own history entry; Back or ✕ closes it (`closeBookingQr`, `_qrSkipPop`). It used to throw (`esc` only existed inside other functions), so nothing opened.
- Emails (`lib/email.js`): one calm look, `shell()` = dark header + white card + one orange accent (`C` palette); no neon colours. Refs go through `refHtml()` (short spans + format-detection meta) so Gmail doesn't turn the number into a blue link. Escape every user/organiser value with `escapeHtml`.
- Organiser Edit Post sheet can change/remove photos and, on announcement posts, opens the event editor ("Fix the event's name, date or venue"). No edit time limit.
- One free RSVP per person per event (11 Dec 2026): `/ticket/purchase` finds a confirmed R0 booking with the same email
  (case-insensitive) or the same signed-in account. Its signed-in owner gets the same ticket back (`already: true`);
  anyone else gets 409 "already RSVP'd" and no ticket details (else typing someone's email would show their QR).
  More people = quantity. Older duplicates were left as they are.

### Weather at events (11 Dec 2026) — MET Norway
- `GET /api/events/weather?lat&lon&date&time` (api/events/index.js, before `/events/:id`): forecast at the event's place and
  start time (SAST; no time → 12:00) from MET Norway Locationforecast (free incl. commercial, CC BY 4.0). Their terms:
  identify the app in the User-Agent (`Pulsefy/1.0 https://pulsefy.co.za`, never an email) and cache ≥ 3 h outside the
  Nordics: kept per ~5 km square (0.05°) in memory + `public.weather_cache` (service role only, `db/weather_cache.sql`).
  MET 403/429 pauses all MET calls for 10 min; max 20 MET calls/min per instance.
  SA bounds only, 30/min per IP. `null` when the date is past the forecast (~9 days) or the event is over.
- Shown on the map event card (bottom-right chip, `_wxChip`) and on the event page (`#ev-wx`), via `_wxGet` (index.html).
  Always credit "MET Norway" next to it. Privacy policy lists MET Norway (only an event's location or a city centre is sent).
- The MET code lives in `lib/weather.js` (`forecastAt`, `dayForecast`), shared by the route and Lumi. **Lumi** (api/siza/index.js)
  fetches forecasts only when the message asks about weather (`WEATHER_ASK`): event page = at the start time + the day at the
  venue; discovery = the city's day (CITY_CENTERS point, up to 3 days of the asked range) + up to 2 listed events (no city:
  only events they named, else she asks where). Never the user's own coordinates. `WEATHER_ASK` stays narrow ("hot spots",
  "cold drinks" must not trigger it). Every weather reply must say it's MET Norway's forecast and can change; the server
  appends that line if the model left it out. Eval case 36.
- Not built: a rain-radar layer (Open-Meteo's free API is non-commercial; RainViewer cut its free tier in Jan 2026).
- Place cards (`buildBizCard`, Discover + home rails): one-line name, bottom row always "View →" (no blank gap).
  Discover event cards: Tonight/Free badge sits top-right so it doesn't cover the date badge.

### Fans post only from an event or place they're at (11 Dec 2026)
Owner's rule: a fan's post is a moment at a real event or place. Decided: events + listed places, **150 m** (16 Dec 2026, was 300 m), events
dated today (SA; yesterday's still count until 06:00), photo or text, **up to 5 photos** (camera or gallery).
GPS accuracy from the request body (a number 0–5000) gives up to 50 m credit: a place counts when
distance − min(accuracy, 50) ≤ 150 m (`gpsCredit`, api/index.js).
- `/feeds` composer (only composer for fans; Home "Create a post", profile Pulse menu and `?compose=1` all open it):
  fans first see "Are you at an event?" → location → `POST /api/posts/nearby` (coords in the body, never stored) → pick
  the event/place → photos (📷 `capture="environment"` or 🖼 `multiple`) + caption. Nothing near → "Open the map".
  Organisers/businesses/admins keep the old sheet (announcement box, event-name tag), now with up to 5 photos too.
- `POST /posts`: every non-exempt poster (`postsFromAnywhere` false, not announcing their own event) must pass
  `checkPhotoLocation`, text posts too; `event_id` / `business_id` must be one of the nearby places, else 403; the tag
  is always the verified place (typed names ignored); photos via `cleanPostPhotos` (our `post-images` bucket URLs only,
  1 URL or a JSON array ≤ 5); 20 fan posts/hour per IP. `PATCH`: fans can't re-tag; removing photos works anywhere,
  adding one needs the location check.
- Organiser/business accounts not yet exempt (no approved event / active listing) keep the old rule: text from anywhere,
  photos only from a listed place. A fan's text post at a place records a visit (source `checkin`), like "I'm here".
- `PHOTO_RADIUS_M` = 150 and the "today, or yesterday until 06:00" window also apply to "I'm here" check-ins and
  mission visits.
- DB: `guard_post_photo_write` now refuses **every** client INSERT on `posts` (`POSTS_VIA_API`) and client UPDATEs that
  change `image_url`, `event_id` or `event_name`; counters + `user_id` stay locked (`db/posts_via_api_only.sql`, applied
  11 Dec 2026). The business dashboard's caption-only edit still works.
- Quicket events count too (11 Dec 2026): `findNearbyPlaces` adds today's `quicket_cache` events with a pin within
  150 m (`quicketCached`, 10 min per instance; skipped when a DB event today has the same name). Their visits go
  through `record_quicket_visit` (service role, `db/quicket_visits.sql`: same-named listed business nearby, else the
  `qkt_` event itself) via `recordVisit`. quicket-proxy now keeps yesterday's events in the stored list (every list
  request filters >= today) so last night's events still count until 06:00. Multi-day Quicket events only count on
  their start day (the list has no end date).
- Organisers/businesses/admins who post from anywhere: tagging someone else's event or a place (`event_id` /
  `business_id`) still needs the 150 m check; their own events and typed announcement labels don't.
- Organisers/businesses/admins also start at "Are you at an event?" (a picked place tags their post), with "Not at an
  event? Post an announcement or update instead →" (`skipPlace`) to post from anywhere.
- Map "📍 I'm here" → the button becomes **"📸 Post here"** for 30 min (`_checkedIn`, `postFromCheckIn`) →
  `/feeds?compose=1&at=event:<id>|place:<id>` → the composer checks the location again and picks that place.
  `/visits/checkin` returns `place: { kind, id, name }`.
- Explored % showed 0 on reopen: it's lit cells ÷ cells with places on the map (`_exploreStats`), and right after launch
  the map's places hadn't loaded (0 cells → 0%) and nothing recomputed it. Now `placeMapMarkers` re-runs
  `_updateExploreBar`; visits are also kept on the device (`p_visits_<uid>`, full rows) for an instant first paint, and
  missions load separately so they never hold the % up.
- A fan's first test post never sent (11 Dec 2026): after "Yes" the place list didn't look tappable, so they tapped
  "Yes" again (5 `/posts/nearby`, no `POST /posts`). Now "Yes" picks the nearest place at once (or the `at=` one) and goes
  straight to photos + caption; "Change" shows the list (rows with ›). Sharing with nothing typed and no photo posts
  "📍 I'm here!" at that place.
- Map: round selfie-camera button `#map-post-fab` (bottom-right, above the Map key) opens `#map-post-menu`
  (`toggleMapPostMenu`, `mapPostAction`): "📸 Post from here" → `/feeds?compose=1` ("Are you at an event?"), or the
  checked-in place for 30 min after a check-in; "📍 I'm here" → `exploreCheckIn()` without opening the Explored bar.
  Signed out → `/signin`.

### Squads RLS recursion (11 Dec 2026, `db/fix_squad_rls_recursion.sql`)
`squads_read` looked into `squad_members` and `sm_select` looked into `squads`, so every signed-in read of
`squad_members` failed (42P17 infinite recursion): squads and squad missions didn't load. `squads_read` now uses the
definer helper `in_my_squad(id)` (caller's own membership only). Never point a policy on one of these two tables at the
other table directly; use a definer helper.

### Notifications come from DB triggers — don't insert them in the API too
`trg_notif_on_reaction` (likes), `trg_notif_on_follow`, `trg_notif_on_comment` (comments + replies) create these notifications; `_sync_comment_count` / `_sync_like_count` keep the counts. An API-side insert/`+1` on top doubles them (happened 27 Nov 2026). Reposts have no trigger — the API sends that one.

### The Pulsefy orb (`apps/landing-page/mascot.js`) — Dot retired 4 Dec 2026
The owner retired Dot (the mascot in shades with flames and a ring: "too playful and distracting").
Every place Dot was drawn now shows the **plain glossy orange orb** (`/mascot/dot-orb.webp`, 70% of the old
`size`) with a slow soft glow; no face, confetti or tap tricks.
- **Goo moves (owner, 4 Dec 2026):** the orb rests round and now and then turns gooey and re-forms, by mood:
  idle = wobble every 10-16 s, sleepy = melt + drip every 9-13 s, party = bounce every 6-9 s, cheer = splits
  into 5 droplets that merge back (once; also `react()` and the `celebrate()` pill). The ball image is drawn
  1.2x inside `.pm-body` (overflow hidden) so the box can morph its `border-radius`; droplets (`.pm-d`, behind
  the body) and the body sit in `.pm-goo` with an SVG goo filter (blur + alpha threshold, one per blur size).
  One 400 ms ticker drives all orbs; it skips hidden orbs and stops when none are left. Reduced motion: still.
- Same API, so pages didn't change: `PulseMascot.mount(el,{size,mood,message,side})`, `scan(root)` for
  `[data-pulse-mascot="<mood>"]` (+ `data-size`, `data-msg`), `celebrate(msg)`, `.react()` = re-form.
- `celebrate(msg)` is a small status pill (orb + text) for the person's own actions only: "Posted!",
  "Mission complete!", "New place explored!". **No pop-ups** for likes, saves, follows or RSVPs, and no
  daily hello (`notify()` and `pf_dot_hi` were removed).
- The orb is decorative (`<span class="pm" aria-hidden>`). Only a host with `data-interactive` (the feeds /
  user-profile Pulse FAB) gets a `<button class="pm" aria-label="Pulse menu">`; `_pfToggle` sets `aria-expanded` on it.
- Never put the orb on map markers. Source stays ASCII-only. Dot's code and the flame images
  (`dot-pink/gold.webp`) are in git history before 4 Dec 2026 if it's ever wanted back.
- 3 Dec 2026: the top bar shows the ring-halo wordmark (`/pulsefy-wordmark.webp`, `.logo-mark`).

### SEO pages (`lib/seo-pages.js`, served from `api/index.js`)
The app is a client-rendered SPA, so Google only saw one page. Crawlable, server-rendered HTML lives at `/durban`, `/durban/{events,nightlife,gqom,amapiano,shisanyama,this-weekend}`, `/johannesburg`, `/johannesburg/{events,this-weekend,nightlife,amapiano}`, `/cape-town`, `/cape-town/{events,this-weekend,nightlife}` (12 Dec 2026), `/e/:id` (event page, schema.org `Event`) and `/sitemap.xml`. `vercel.json` rewrites these to `/api` **before** the `/(.+)` catch-all (`/joburg`, `/capetown` redirect), and `api/index.js` calls `seoPages()` for GET/HEAD. No new `api/*` file was added (12-function limit).
- Cities are defined in `CITIES` (centre, radius, town names, province test, pages). An event is in a city when its province fits (or is blank) and its town is a listed area (whole words) **or** its pin is within the radius (same as quicket-proxy `CITY_AREA`). Suburb names other places share (berea, rosebank, claremont, newtown…) are left out of the lists; pins catch them. Adding a city = a `CITIES` entry + its pages + the route regexes in `api/index.js` (route + `TRACK_PAGES`) + `vercel.json` rewrites.
- Data = approved DB events + Quicket events from the stored list (`quicketCached()` → `public.quicket_cache`; the direct Quicket API no longer answers). A cached price of 0 shows "See ticket prices", not Free (0 can mean no prices listed). Unapproved events (`approved=false`) never appear, not even at `/e/:id`.
- `/e/:id` returns inactive events only if they ended within 3 days; otherwise 404. Crumbs and "More events in X" follow the event's city. Non-200 responses are `no-store`; DB errors give 500, not 404.
- Every interpolated value goes through `esc()`; JSON-LD through `ld()` (escapes `< > &`); URLs through `safeUrl()`. Keep it that way.
- Page links into the app use `/?bid=<id>` (business), `/?city=<name>` and `/e/:id`.
- Home help box WhatsApp button = the owner's number (`wa.me/27679132678`). Its Facebook/Instagram/Twitter links still point at "pulsify" accounts that may not be the owner's (owner to confirm).

### Drops, PR 1 (16 Dec 2026, `db/drops.sql`): admin core only, no public UI yet
A creator films a real visit to a business/event; Pulsefy arranges the offer (business-provided, or Pulsefy up to
R1500). No money moves in the app: `pulsefy_budget_zar` is a record. Creators and businesses never get each other's contacts.
- Tables `drop_creators` (user_id pk), `drops`, `drop_status_history`: RLS on, no policies, service role only;
  history is append-only (service_role has SELECT + INSERT only). `drops.business_id`/`event_id` have no FK (id-shape CHECKs).
- `POST /creator/apply` (3/hour, back to `applied` only from none/applied/rejected), `GET /creator/me` (api/index.js).
  `drop_creators` is in `/account/export` and wiped by `/account/delete`.
- Admin 🎬 Drops tab + `/admin/creators`, `/admin/drops` (+ `/:id/history`) in api/admin/index.js. Status moves =
  `DROP_MOVES`; ACCEPTED+ needs an approved creator, CONTENT_SUBMITTED+ a content link, SCHEDULED/IN_PROGRESS a date, and a
  night drop a safety plan (buddy, ride home, check-in time). Only these admin routes return creator handles.
- **PR 2, creator side (16 Dec 2026):** `DROP_MOVES` lives in lib/shared.js (admin + api/index.js import it). Me tab →
  "🎬 Become a creator" → `/profile-settings#creator` (apply form + status). api/index.js, approved creators only:
  GET `/drops/available` (PITCHED, no creator; your city first), GET `/drops/mine` (safety plan from SCHEDULED on),
  POST `/drops/:id/accept` (PITCHED → ACCEPTED), `/checkin` (SCHEDULED → IN_PROGRESS within 150 m + `gpsCredit` of the
  place pin; coords never stored), `/content` {url} (IN_PROGRESS → CONTENT_SUBMITTED, tiktok.com/instagram.com links only).
  Each move = guarded UPDATE on the stored status + history row; accept and content notify admins. Place info comes only
  from `dropPlaces` (business name/city or event name/date/venue/city). Discover shows a "🎬 Drops" strip
  (`loadDiscoverDrops`) only to approved creators; everyone else sees nothing.

### Poster maker (12 Dec 2026) — admin 🎨 Posters tab
- All logic in `apps/admin/posters.js` (served by the `/admin/(.*)` rewrite, `<script src="/admin/posters.js">` before the
  main inline script); index.html only has the tab button, an empty `#tab-posters`, the script tag and one `switchTab` line.
- Events: public `GET /api/events?limit=50&page=&search=` (approved upcoming DB events, `from_date`/`to_date` = SA today for
  "Today only"), then `GET /api/events/:id` for `ticket_tiers` + `organiser_id`. No Quicket events. "Custom text" mode types
  any event (price is a select: none / free / paid from–to + optional seller site, so the wording rules still apply).
- Plain `<canvas>` 2D, 1080×1080 / 1350 / 1920 (story keeps ~170 px clear top and bottom; the list layout has no story size).
  Layouts: Text (default, no photo), Photo (cover-cropped top), "Tonight / This weekend in {City}" list (≤ 5 rows, sorted by
  time). Public palette, Bebas Neue name, Syne 800 date/venue, DM Sans small; `document.fonts.load` with the real text first.
  Wordmark top-left, orb only as a small accent, "pulsefy.co.za" footer. Emoji are stripped from the artwork.
- Copy: "FREE ENTRY"; paid = "Tickets from R…"/"Tickets R…–R…" + "Tickets sold by the organiser" (or "Tickets at {host}" from
  `external_url`); no price → no line. Never buy/book/checkout/provider wording, never contacts. "Organised by {name}" credit
  unless it's the admin's own event.
- Photo consent: "Use the event photo" defaults ON only when `event.organiser_id` = the admin's user id
  (`sb.auth.getSession()`); otherwise OFF with the "Photo and name are the organiser's…" hint.
- Images: `crossOrigin='anonymous'` (Supabase storage sends ACAO `*`), fetch→blob fallback only for `*.supabase.co` (CSP
  connect-src), else the Text layout with a note. A tainted canvas is caught (`getImageData` check + `toBlob` try/catch).
  Share (`navigator.canShare({files})`, hidden when unsupported) and Download PNG (blob URL revoked after 1 s).

---

## 8. Roadmap / Deferred Checklist

Tracked work from the security, architecture and map briefs. Tackle in order:
**architecture first, then map.** Tick items as they ship.

> See `docs/roadmap-fixes.md` for the ranked, phased fix plan (Critical → High →
> Medium) derived from the dashboards code review, and `docs/dashboards-handover.md`
> for the line-referenced review findings behind those items.

### A. Done (shipped)
- [x] #2 API rate limiting (per-IP, all entrypoints) — PR #21
- [x] #1 RLS lockdown: revoked EXECUTE on trigger fns; anon blocked on login-RPCs; auth required for notifications/report inserts — PR #21
- [x] #5 Upload limits: client guard + 6 storage buckets (5MB, jpg/png/webp) — PR #21
- [x] QR validate prefix bug (PULSEFY→PULSIFY) — PR #21
- [x] #11 Sentry wiring (inert until DSN set) — PR #21
- [x] Category mapping, Tonight rail, social-proof pill, hero, card polish — PR #20
- [x] Infinite scroll on home feed — PR #22
- [x] Venues table (DB): `public.venues`, SA-bounds trigger, location_confidence, venue_id FK + back-fill — PR #23
- [x] Group map markers by venue; count badge; multi-event venue panel — PR #23
- [x] Load events by map bounds (`?bounds=w,s,e,n`, debounced moveend) — PR #23

### B. Needs YOU (decisions / accounts — not code)
- [ ] **Enable Leaked Password Protection** — Supabase → Auth → Passwords (1 click)
- [ ] **Sentry DSN** — create project; set `PULSIFY_SENTRY_DSN` (frontend) + `SENTRY_DSN` (Vercel env)
- [ ] **Daily backups (#12)** — confirm Supabase plan includes PITR/daily backups
- [ ] **Paystack go-live** — provide live keys before payment-verify can be enabled

### C. Architecture (do FIRST — `pulsefy_architecture_1.txt`)
- [x] **Server-side payment verification (#3 / arch §3,§7,§10)** — paid flow is
      Client→`/ticket/init` (pending booking, server-computed amount)→Paystack→
      `/ticket/confirm` + `/paystack/webhook`. **Both now re-verify with Paystack
      AND assert `currency==='ZAR'` and `amount >= total_paid*100`** before flipping
      status to `confirmed` (guards client amount-tampering). Idempotent on
      `status='pending'`. Only remaining step is **YOU**: set live Paystack keys
      (`PAYSTACK_SECRET_KEY` / `PAYSTACK_PUBLIC_KEY`) + point the webhook at
      `/api/paystack/webhook`. Free tickets still auto-confirm via `/ticket/purchase`.
- [x] **Frontend API service layer (arch §2)** — `Api` object in index.html wraps all
      `/api/*` calls with auth-token attachment, JSON encoding, and error handling; 74
      call sites migrated; 1 remaining direct getSB() call is a client-only `menu_items`
      query with no API equivalent.
- [x] **Infinite scroll (arch §6D)** — keep 10/page, load next page on scroll — PR #22
- [x] **Consistent request validation (arch §3)** — `validate()` helper in `lib/shared.js` used across api/events, api/index, api/payments, api/siza — PR #135.
- [x] **Organiser payout hold** — no Paystack split at checkout; all ticket money settles
      to Pulsify. `lib/payouts.js` (run from the daily `event-cleanup` cron) pays each
      organiser the ticket subtotal 2 business days after the event via Paystack Transfers,
      recording `organiser_payouts` + `bookings.payout_id` (claimed before sending — never
      double-pays). Gated by the `payouts_auto` flag (off = report-only). Needs Paystack
      Transfers enabled with OTP off. `db/organiser_payouts.sql`.
- [ ] **Frontend modularization (#14)** — split index.html into modules (big, later).
- [x] **Queue/background jobs (arch §8)** — async email queue (`pending_emails` table + `lib/email-queue.js` + `api/cron/email-queue.js` 7am cron) — PR #134

### D. Map (do AFTER architecture — `pulsefy_map_fixes.txt`)
- [x] **Venues table (#1)** — `public.venues`, SA-bounds trigger, location_confidence, venue_id FK + back-fill — PR #23
- [x] **Auto-geocoding (#2)** — `geocodeSA()` (api/shared.js) is now **Mapbox primary,
      Nominatim fallback**, both SA-bounds validated. Events auto-geocode on
      create/edit (api/events) → `location_confidence` 80. Self-registered
      businesses geocode their address on sign-up (`/auth/register-business`).
- [x] **Coordinate validation (#3)** — SA-bounds DB trigger; client also validates before rendering — PR #23
- [x] **`location_confidence` field (#4)** — 100 verified / 80 geocoded / 50 manual / 0 unknown — PR #23
- [x] **Group events by venue (#5)** — one marker per venue; count badge; multi-event venue panel — PR #23
- [x] **Load events by map bounds (#6)** — `GET /events?bounds=w,s,e,n`; debounced moveend — PR #23
- [x] **Render only visible markers / limit at low zoom (#7)** — clustering already in place (unchanged)
- [x] **Heatmap view toggle (#8)** — 🔥 `toggleHeatmapView()` forces the `spots-heat`
      density layer at all zooms, hides clusters/markers. Fixed a leak where
      `placeMapMarkers()` (on every pan/moveend) rebuilt markers visible over the
      forced view — PR #74.
- [x] **Nearby list (#9)** — ☰ List opens `#map-sheet`, a pull-up sheet (`toggleMapSheet`,
      `_renderMapSheet`) listing what the pins show (`_mapShown`: events, businesses, outdoor
      spots) inside the current view, nearest first; re-rendered on moveend. Tap = fly + card.
- [x] **User-location intelligence (#10)** — `toggleNearMe()` geolocation auto-centre +
      proximity ranking + distance badges exist. `_autoLocateOnce()` fires from the
      map `load` event (first open) and from `showTab('map')` (re-opens); guarded by
      `_mapAutoLocateDone` flag so it prompts only once per session.
- [x] **Data cleaning (#11)** — daily 4am cron (`api/cron/event-cleanup.js`):
      deactivates past events, then calls `cleanup_map_data()`
      (`db/cleanup_map_data_fn.sql`) to null out-of-SA-bounds event coords and
      dedupe venues by normalized (name, city) — repointing `events.venue_id` to
      the best survivor (verified / confidence / oldest) before deleting losers.

### E. Other deferred (from security audit)
- [x] **RLS: scope `leads` + `profile_claims`** — both had qual=true permissive
      policies (`leads` readable/updatable by any authenticated user; `profile_claims`
      ALL-access granted to `public`, not service_role). Usage review confirmed no
      client touches either table directly (lead-gen uses `scraped_leads` via the API;
      claims are service-role only), so dropped all permissive policies — RLS on, 0
      policies, service_role unaffected. `db/scope_leads_profile_claims_rls.sql`.
- [x] **Move `pg_trgm` extension out of `public` schema** — relocated to the
      `extensions` schema (`db/move_pg_trgm_to_extensions_schema.sql`). Safe: no
      trigram indexes, no user functions call its operators, `extensions` is
      already in the search_path. Clears linter 0014 (extension_in_public).
- [x] **#15 Engagement-based `hype_score`** — `event_likes` table + `trg_like_count` trigger
      (keeps `events.like_count` live); RLS policies on `event_attendances` so RSVP writes
      land; `POST /events/:id/like` + `POST /events/:id/rsvp` toggle endpoints in
      `api/events/index.js`; `toggleEvLike`/`rsvpEv`/`_loadEvInteractionState` wired into
      event detail panel (`index.html`). `recompute_hype_scores()` cron (6am) now has real
      inputs: likes × 2 + comments × 3 + attendances, floor 20 / cap 100.
- [x] **#13 Feature-flag system** — `feature_flags` table (key/enabled/rollout/notes) with
      SELECT-only RLS for anon/authenticated; `flagEnabled(key)` helper in `shared.js`
      (30s in-process cache, fails-closed on error). First gate: `paystack_live` flag in
      `/ticket/init` blocks paid ticket init when false. Flip to true once live Paystack
      keys are set. `db/feature_flags_fn.sql`.

### F. CRM + Leads (shipped PR #124, bugs fixed PR #125)

#### HubSpot CRM integration — PR #124 (merged to main, commit `41275c3`)
- **`lib/hubspot.js`** — `upsertContact(profile)` maps Supabase profiles → HubSpot contacts:
  `email`, `firstname`/`lastname` (split on space), `phone`, `city` (from `province`), `pulsify_user_id` (custom prop).
- **`api/admin/index.js`** — `POST /admin/hubspot-sync`: iterates all `profiles` rows in
  batches of 50, upserts each to HubSpot. Requires admin JWT. Returns `{ synced, errors }`.
- **`api/events/index.js`** — ticket purchases (`/ticket/purchase`, `/ticket/confirm`)
  call `upsertContact` after a booking confirms, so buyers land in HubSpot automatically.
- **`api/index.js`** — `/auth/register-business` calls `upsertContact` on new business
  registrations.
- **Env var:** `HUBSPOT_TOKEN` (Private App token) stored as Vercel env var ONLY.
  **NEVER commit it to any file or HTML.**
- **One-time bulk sync:** `POST https://pulsefy.co.za/api/admin/hubspot-sync` with admin JWT.
  Run this once after deploy to backfill all existing profiles.

#### Bug fixes — PR #125 (merged to main after migration)
- **Emoji reactions on comments** (`feeds.html` + `index.html`): per-comment emoji
  reaction bar (`❤️ 😂 🔥 😮`) was rendering below every comment. Removed `_reactBar` from
  `buildCmts` in `feeds.html` and cleared `cm-reaction-bar` in `renderComments` in
  `index.html`. Comments now show like + reply only.
- **"Could not load orders"** (`pickup_orders` table): table was created without a
  `user_id` column; `GET /user/pickup-orders` queries `.eq('user_id', ...)` — Postgres
  error caused the orders tab to show "Could not load orders". Fixed in `db/schema_additions.sql`.
  **Migration required:** run `db/add_pickup_orders_user_id.sql` on Supabase:
  ```sql
  ALTER TABLE pickup_orders ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES profiles(id);
  CREATE INDEX IF NOT EXISTS idx_orders_user ON pickup_orders(user_id);
  ```

### G. Durban social leads — Instagram + TikTok (1 Dec 2026)

**Why the old one found nothing:** `api/cron/tiktok-leads.js` (Vercel, Playwright) was cut off
at 60 s, and TikTok/Instagram block datacenter IPs from search (probed from GitHub runners:
TikTok search returns empty, Instagram 429). The weekly Actions job had died at `npm ci` and was
then disabled by GitHub. All of that is removed (cron, `scrape-social*.js`, playwright deps).

**Now:** `scripts/scrape-durban-social.js`, job `social-durban` in `.github/workflows/scrape-leads.yml`
(Monday 05:00 UTC + manual run). It uses the existing **free** Apify account (hard cap $5/month,
~$1 a run): `apify~instagram-hashtag-scraper` (12 Durban event/food tags) and
`clockworks~tiktok-scraper` (8 tags). Don't add date filters on the TikTok actor (charged extra).
- **Manual Instagram scan** (4 Dec 2026): Actions → Scrape Leads → Run workflow → scan `instagram` runs
  only Instagram with 15 other venue/event tags (`IG_TAGS_MORE`, ~360 posts, ~$0.95), so it finds accounts
  the weekly scan doesn't. Apify cost: ~$0.49 per ~190 Instagram posts, ~$0.53 per ~150 TikTok videos.
- `venue` category: an organiser/event account whose name says it's a place (lounge, bar, club, rooftop,
  shisanyama, …, `VENUE`; not when the name also says events/productions/nights, `PROMO`). The leads page
  shows it under Venues and offers the food spot / venue template. `NOT_FIT` drops property, jobs, car
  sales, politics/news and timeshare accounts (a third of the 4 Dec scan was those; triaged by hand).
- Posts are grouped per account; only Durban-matching ones are kept. Category: `food`
  (menu/food posts), `event_organizer` (posts events repeatedly), `event` (someone posted one
  upcoming event), `creator` (food bloggers/reviewers/influencers — bio words or "tried @place" posts; not the place itself). Others are dropped. `scraped_leads.post_url` / `event_date`
  (`db/scraped_leads_social.sql`); one lead per IG handle (unique index) and per TikTok handle.
- Known lead: only refreshes `event_date`/`post_url`/`description` while still `status='new'`.
- Leads page shows the category, 📅 event date and a link to the post.
- POPIA: one outreach message asking consent is fine; don't republish their photos/menus on
  Pulsefy without a yes.
- Google Places jobs in the same workflow are skipped until a `GOOGLE_PLACES_API_KEY` secret exists.

### Squads redesign (16 Dec 2026, PR "Squads: Pick from Pulsefy…")
- Squad avatar = emoji + colour in `squads.template_config` (`SQUAD_EMOJIS`/`SQUAD_COLORS` in index.html and api/squads; default 🔥 #FF6A1A). PATCH /squads/:id merges template_config.
- `squad_messages.event_id` (FK events, `db/squad_messages_event_card.sql`) = event card in chat. Pick from Pulsefy uses `eventsForMap` (a `let`, never `window.eventsForMap`).
- POST /squads/:id/plans with event_id: event must be approved+active; same event twice returns `{existing:true}`.
- Deals/Plans never blank: real map events only. No made-up prices, ratings or "interested" counts.

### Drops stage 3 (16 Dec 2026)
- Partners: GET /drops/partner (business owner_id / events.organiser_id) → `apps/shared/drops-partner.js` panel on the Analytics tab of /business and /organizer (`#drops` opens it). Creator = "Creator #NNN"; handle + video only POSTED/COMPLETED.
- Map: GET /drops/live (APPROVED/POSTED) → `pf-drops` source + `drops-star` layer in `_addMapSourcesAndLayers`; click handler in the load handler.
- Results: page_views action `drop` (`<id>:view|pin|directions|tickets`) via pfTrack; saves/likes as before→after totals. Snapshot to drops.results on COMPLETED. Partner notified on ACCEPTED/SCHEDULED/POSTED/COMPLETED (`notifyDropPartner`).
- Drop counts are per random device id (anyone could send fake ids, like the Visitors tab); no money depends on them.

### 17 Dec 2026 — Comment counts, Squads calendar edit, admin Drop edit/back, assistants post + scan, Lumi knows Squads/Drops
- **Comments showed 0:** the full-screen event view saves comments as `entity_type 'event'`, the feed card as `'events'`;
  `_sync_comment_count` only counted `'events'`. It now counts both, and all counts were recounted
  (`db/comment_count_event_alias.sql`, applied). Keep both spellings counted.
- **Squads calendar:** tapping a day always opens its box: `＋ Plan on this day` (today or later) opens the plan form with that
  date (`sqPlanOnDay` → `_sqWantForm`, picked up by `loadSquadPlans`), and plans you made show `✏️ Edit` (calendar + Plans
  cards → `sqEditPlan`, form in edit mode → PATCH, `Delete plan` → DELETE). PATCH also takes `outing_type` and
  `budget_per_person`; PATCH/DELETE return 403 when nothing changed (not the creator).
- **Admin Drops:** `✏️ Edit this drop` edits title, brief, offer, who provides it, budget, creator, date, video link, night +
  safety plan. `↩ Back to` (admin only, `dropBackMoves` in api/admin) moves a Drop back to any earlier step, or reopens
  REJECTED/NO_SHOW/SKIP_ATTEMPT as PITCHED. Back moves write a history row ("↩ Moved back."), never notify the partner, and
  leaving COMPLETED clears the results snapshot (live counts again). `DROP_MOVES` (creator/partner flow) is unchanged.
- **Admin/leads assistant:** `post_event` is now a model action on both pages (prompt says never "I can't post"), and
  `POST_ASK` accepts "post this event to the landing page" etc. "Generate leads" → instagram_scan on both pages; /admin got
  a "Find new leads" quick button with the same cost + Confirm card. The prompt explains the 🎬 Drops tab and how an event
  reaches the home page (handoff → /organizer Lumi → Publish).
- **Lumi:** fan Lumi's APP_GUIDE covers Squads, Community and Drops (siza app-topic regex now matches squad/drop/creator/
  community/calendar); organiser and business guides explain 🎬 Creator Drops with the panel's own step names.

### 17 Dec 2026 — TikTok creator scan + add TikTok accounts by hand
- Why TikTok couldn't be scanned on demand: TikTok was only in the Monday `weekly` scan; the assistant's only on-demand
  scan was `instagram_scan` (SCAN=instagram skips TikTok).
- `SCAN=tiktok` (assistant/Tools "Find TikTok creators", `tiktok_scan`, ~$0.80): TikTok only, Durban food + lifestyle
  hashtags (`TT_TAGS_CREATORS`). Keeps an account only if one of its videos has more than `MIN_VIEWS` (1,000) plays;
  followers don't gate. Accounts with creator/lifestyle words and no other category become `creator`.
- `SCAN=profiles` (Tools / assistant "Add TikTok accounts", page-only `tiktok_profiles`, ~$0.02 an account): the admin
  pastes up to 20 tiktok.com/@ links or @names (`tiktokHandles` on the server, `ttHandles` on the page; vm.tiktok.com short
  links have no name and are refused) → workflow input `profiles` → last 6 videos each; no town/fit/views gate; default
  category `creator`. The model never names `tiktok_profiles`.
- Both TikTok scans put "Views: best Xk, typical Yk (N videos seen)" at the top of the lead's description, add views to
  the score, and refresh followers/views on leads still `new` (others are left alone).

### 17 Dec 2026 — Drop visit codes + creator scorecard
- **Visit code:** every Drop has `drops.visit_code` (5 chars, shown `PULSE-XXXXX`, default `drop_new_visit_code()`, service
  role only). The creator sees it from SCHEDULED on (`/drops/mine`) and says it in the video/caption. The business owner /
  event organiser sees it in the 🎬 Drops panel and, once the Drop is APPROVED/POSTED/COMPLETED (`DROP_VISIT_OPEN`), taps
  `+1 visit` / `−1` → `POST /drops/:id/visit {delta}` (owner check on businesses.owner_id / events.organiser_id; −1 removes
  their own latest tap; max 5000 per Drop; 60/min). Rows in `drop_visits` (RLS on, no policies) hold only drop, who tapped
  (the staff account) and when — never the customer. `dropResults` adds `visits`; `/drops/partner` always sends the live
  count (taps continue after COMPLETED, so the snapshot's number is overridden). Admin drop cards show code + visits.
- **Creator scorecard:** `GET /admin/creators` adds `scorecard` per creator (`creatorScorecards`): Drops done / assigned,
  no-shows (NO_SHOW + SKIP_ATTEMPT), video within 48 h of check-in (history IN_PROGRESS → CONTENT_SUBMITTED), people
  reached (results.view), visit codes said; level New / Regular / Top (3+ done, no no-shows) / Watch (2+ no-shows).
- Privacy policy 1.8 mentions visit codes.

### 17 Dec 2026 — Creators know where their Drop is (My Drops)
- **Bell showed system notifications blank:** the bell rendered only `notifications.message`; Drop/creator notifications
  carry `title` + `body`. It now shows title (bold) + body when there's no message.
- **Creator notifications:** `notifyDropCreator` (lib/shared.js) on admin moves (ACCEPTED when Pulsefy assigns,
  BRIEFED, SCHEDULED, APPROVED, POSTED, COMPLETED, REJECTED, NO_SHOW/SKIP_ATTEMPT), never on back moves or the creator's
  own moves; `data.for = 'creator'`, `url /?drops=mine`. Tapping one (or the creator-approved one) runs `openMyDrops()`;
  partner notifications with `/business#drops` / `/organizer#drops` open that dashboard.
- **My Drops (Discover → 🎬 Drops):** "How it works" line, "Your Drops" with a step bar (`_DROP_BAR`: Yours → Brief →
  Booked → At venue → Video sent → Approved → Live), the brief (from BRIEFED), a "Next: …" line per status (`_DROP_NEXT`),
  "Your visit: <date>" separate from the event date, COMPLETED Drops included; "Open Drops · tap Accept to make one yours".
- **Me tab:** the 🎬 row (`#mm-creator-row`, `refreshCreatorRow`) reads "My Drops · N active · Booked: <title>" for
  approved creators (opens My Drops) or "Creator application · In review" for applicants.
- `/?drops=mine` opens My Drops.

### Drops: email alerts + dashboard bells (17 Dec 2026)
- Every Drop notification now also emails the person (sign-in address via `auth.admin.getUserById`): `dropEmail` (lib/shared.js) → `sendDropEmail` (lib/email.js, DROPS_NOTE footer, never names/contacts the other side). Best effort: a failed email never stops a move.
- Creator: their own Accept now sends a `TAKEN` confirmation ("It's yours…"); admin moves send the existing messages. Approving a creator application emails them too.
- Business/organiser: ACCEPTED (creator picked), SCHEDULED, POSTED, COMPLETED → bell + email, link `/business#drops` / `/organizer#drops`.
- Business/organiser bells (`openSNPanel`) showed system notifications blank (they only read `message`): now show bold title + body, and Drop ones open the Drops panel (`hashchange` reloads it when already on the page).

### Quicket list frozen since 2 Dec + Maskandi chips (17 Dec 2026)
- `quicket_cache` last refreshed 2026-12-02: Quicket now answers `GET api.quicket.co.za/api/events` with 404 "No HTTP resource was found that matches the request URI" for every key and param form (checked from the DB with pg_net; `usertoken` header too). Single events (`/api/events/:id`) now say "not authorized without a usertoken header" (a token from a Quicket account). Docs moved to docs.quicket.com (Postman). The proxy keeps serving the stored list (still ~1,175 events up to Feb), logs Quicket's reply, and waits 10 min after a failed refresh instead of retrying on every request. New Quicket events won't appear until Quicket gives a working list endpoint / user token.
- Maskandi chips added: home "More" categories (`browseCategory('maskandi')`) and Discover events (`setDiscGenre(this,'maskandi')`). There are no upcoming Maskandi events right now (DB ones are from June; none in the stored Quicket list), so the chip shows the empty state.

### Smarter search + Lumi (18 Dec 2026)
- `lib/query.js` reads a search like a person types it: city slang → place filter (dbn/jozi/pta/pmb/cpt…, `CITIES` with centre + km + towns), provinces (kzn…), dates (`detectDateRange`, moved here from api/siza and shared), free/mahala, phrases (hip hop, r&b, stand up, shisa nyama, sip and paint, new year's eve), `SYNONYMS`, plurals, `fixTypos` (`KNOWN_WORDS` one/two letters off: "amapaino", "johanesburg"), `closeWord`.
- `db/pulse_search.sql` (applied): `pulse_search(groups, city…, province, from, to, free, near…, limit)` ranks upcoming approved events + the stored Quicket list + active places in one call (~130 ms). Every word group must match (one may miss with 3+), as a whole word (≤3 letters), word start, inside a word, or a near-spelling (`fuzzystrmatch` levenshtein). Name hits weigh most; our events, the feed city, soon dates and hype rank higher. Service role only.
- `GET /events/search` (api/events) uses both; returns `{ results, places, understood }`; falls back to the old name/venue search if the function fails. Home search and map search now make this one call (no direct quicket-proxy call); home shows a 📍 Places row and "· in Durban · this weekend" after the count.
- Lumi (api/siza): knows maskandi / food / outdoor / film, reads typo-fixed text, typed event names tolerate near-spellings, our "hiphop" genre now matches "hip-hop", says to check time/price on the event page when the Quicket list is >2 days old, and when the AI fails in a discovery chat it lists the events it already found instead of only apologising.
- Eval (53 real queries, before → after results): amapaino 0→2, piano dbn 0→1, jazz this weekend 0→4, hiphop jozi 0→3, stand up comedy 0→8, comedy pta 0→1, free this weekend 0→29, pmb 0→5, hiking durban 0→3, shisa nyama 0→6 (+5 places), soccer 0→4, sundowners 0→3. Maskandi/gqom: still 0 (none listed).

### Discover search on the new engine + "Not in the map" (18 Dec 2026)
- Discover: a typed search (`discQuery`) calls `GET /events/search` (genre chip added as a word, place category chip and Near me filter the results), header shows "· in Durban · this weekend"; falls back to the old direct queries if the call fails. Browsing without a search is unchanged.
- Map search list: events/places without a valid SA pin show "Not in the map" in their line; tapping one opens it and toasts "Not in the map: … has no map pin yet".

### Search results above the keyboard + small "Tonight near me" chip (18 Dec 2026)
- Home (`#search-inp`) and Discover (`#disc-search-inp`) searches now open a list right under the box (`_searchDrop`, `.sdrop`), like the map: up to 8 events + 4 places and "See all N results ↓". Owner: the keyboard hid the results lower down, so it looked like nothing was found.
- Shown only while the box has focus; Enter or "See all" closes the keyboard and scrolls to the full results (`#feed-lbl` / `#disc-biz-hdr`). If there's little room, the box's scroller (home scrolls `.hi`, not the panel) moves the search row up first; the list height follows `visualViewport` (above the keyboard and tab bar).
- Rows keep focus with `mousedown` preventDefault; a picked event is added to `_searchHits` so `openEv` finds Quicket results that aren't in the feed.
- Map: the big Tonight near me bar is now a small switch chip in the chip row, between 🌙 Tonight and 📅 This weekend (same `#map-tonight-btn` / `_syncTonightUi`). The top is one row shorter, so the round tools, More menu and Explored bar moved up (188px → 136px).

### Business page redesign + place card shortcuts (18 Dec 2026)
- Owner sent 3 mock-ups ("not like another social media page"). `openBiz` now renders: photo hero (♡ / save / share on top, 📷 count + 1/N), big uppercase name + verified, open state, star rating (→ Reviews tab), meta row, 4 tiles (Directions, WhatsApp, Call, Menu → Menu tab), website/IG/FB pills, amenity chips (`_bizChipIco`), squad deal card, tabs Overview / Menu / Gallery / Reviews (Menu stays 2nd: `_pendingBizTab` uses nth-child(2)).
- Overview, filled by `_bizFill` (guarded by `window._bizCur`): What's on here (DB events with the venue name + loaded Quicket events, "View event", never ticket wording), Popular menu items, Reviews (listing rating + Pulsefy comments, "Write a review" opens comments), Gallery preview (+N), About, Opening hours card, Address card (copy, Mapbox static dark map → `_bizOnMap` opens the app map on the place, Get directions), Nearby (5 km, open state), claim card, Remove/Report links. Empty sections are left out.
- No new data for unclaimed listings: same photos/menu/rating sources as before. Creator Drops row from the mock-up left out (no public, consented feed of Drop content).
- Map tap card for places: open state, rating, WhatsApp / Call / Menu shortcuts, "View place". `ensureBizForMap` also selects `review_count,hours,phone,whatsapp,price_range,is_verified` (public columns the page already shows).

### Organiser profile redesign (18 Dec 2026)
- Owner's 5 mock-ups for organisers on `/user-profile` (role organizer/admin; fans and businesses keep the old layout). `_orgSetup` adds `body.org-mode`: tall cover with rounded bottom, 108px gradient-ring avatar, big uppercase name + verified, "📍 Organiser in <top event city> · On Pulsefy since <year>" (`_orgFacts`), full-width Follow + Share, stats card Events / Followers / Attendees (sum of `attendance_count`, only when > 0), genre chips.
- Contacts in ONE place (owner: "only one place… I prefer the middle"): a Contact tile row (WhatsApp / Instagram / TikTok / Facebook / X from `social_links`) between the genres and the tabs; both `#social-links-row` copies are hidden in org-mode.
- Tabs Events / Gallery (their posts) / About (bio + "Based in" card). Events: upcoming cards (FEATURED / TONIGHT / NEW badge, date, venue, "from R…", "View event →" — never ticket wording), past events row with "N attended".
- Left out from the mock-ups: ratings and "Reviews from attendees" (no organiser ratings/reviews exist), Message button, "Report organiser" (no report flow on this page).

### Organiser reviews from attendees + fan profile layout (18 Dec 2026)
- `db/organiser_reviews.sql`: `organiser_reviews` (organiser, reviewer = `auth.uid()` default, event, 1–5 stars, ≤ 600 chars, one per person per event). `can_review_event()` (definer): a confirmed booking, or an `event_attendances` 'going' row created BEFORE the event ended (security review: going rows are self-inserted, so marking old events afterwards must not count); the last event day (`end_date_local` or `date_local`) is over (SA date); not your own event. RLS: public read; insert only your own when eligible, organiser must match the event; update own (only rating/body/updated_at granted); delete own or admin. Added to the account export and account delete. Column grants: insert (organiser_id, event_id, rating, body), update (rating, body, updated_at). Trigger notifies the organiser ('review').
- Organiser profile: Rating stat (avg★), About tab "Reviews from attendees" (avg + count, cards with initials, stars, "Attended X · Mon YYYY", Edit/Delete on your own), "★ Rate an event you went to" form (event picker, stars, text, public notice). Signed out: sign-in link; not eligible: explains you must have gone. `/privacy` says reviews are public.
- Fan profile (`fan-mode`, owner mock-up): avatar + name + 📍 city side by side, bio, genres, "➕ Add to Squad" (invites via `POST /api/squads/:id/invite`) + Follow + Share, "Linked" icons row (only place links show), stats, Going to as wide cards, Saved places (own profile only — saved items are private), Squads / Squads in common (public ones or shared; Join links `/?squad=`), tabs Moments / Events / Activity. Private accounts: squads hidden like posts.
- Checked, no change needed: `insert_squad_invite(p_squad_id, p_inviter_id, p_invitee_id)` trusts its inviter argument, but EXECUTE is revoked from anon/authenticated (db/harden_rpc_and_tiktok_leads.sql, 4 Oct 2026); only `POST /api/squads/:id/invite` (api/squads/index.js, service key) calls it, with `auth.user.id`. Verified live 18 Dec: anon/authenticated cannot execute it. (The `/squads/:id/invite` copy in api/index.js is unreachable — rewrites send /api/squads/* to api/squads.)
- Same day, after applying: every ended event is `is_active = false`, which events RLS hides from clients, so the insert check (organiser lookup) and the page's event names failed. Fixed: `can_review_event(event, organiser)` checks the organiser inside the definer function; `organiser_reviews_for(org)` (definer, anon+auth) returns reviews with reviewer name/avatar + event name/date and the caller's rateable events; `organiser_past_events(org)` (approved, not cancelled/postponed, ended) feeds the organiser "Past events" row, which was empty for visitors since PR #341. Verified in a rolled-back transaction: eligible insert ok; duplicate, future event, forged organiser/user, organiser change, late "going" and anon insert all blocked; edit ok; organiser notification created.

### 18 Dec 2026 — Squad invite link (`/?squad=…`) blanked the app
- Signed in, `handleSquadInviteLink` called `showTab('friends')`, but the Friends tab became the social sheet long ago: no `#tab-friends`, so every panel was hidden (blank screen with header + nav). It also saved `friends` as the last tab, so reloads stayed blank.
- Now it opens the Squads sheet on that squad (`openSocialSheet('squads')` + `loadSquads()`); not in it yet → `showSquadTab` + its Members tab, where Join is. `showSquadTab` ignores a response for a squad you've since switched away from.
- `showTab` falls back to Home when `#tab-<name>` doesn't exist (stale `p_last_tab` / Back history).

### 18 Dec 2026 — Map flicker + faster page changes
- **Pins blinked:** `placeMapMarkers()` removed and rebuilt every pin on each call (every Map-tab visit, each data load, Quicket/feed refresh, pan that loaded events), so photos repainted and tonight rings restarted. Pins are now kept by a signature (`_keepMarker`, `_mkCache`: spot, look, label, count, photo, tonight/live, approx); only new/changed ones are built, gone ones removed. Tap handlers read `el._pf` (latest data). `_mkOn(m, on)` adds/removes a pin only when its state changes (Mapbox `addTo()` re-appends it). Cluster `setData` only when the spots changed (`_spotsJson`, reset when the source is re-added after `setStyle`).
- **Blank flash coming back to the map:** Mapbox 3.8 resizes on every window resize; on a phone the address bar/keyboard resizes the window while another tab is open, and the hidden map (0×0 container) fell back to 400×300, then had to resize + redraw on return. Now `trackResize:false` + our own `_mapFitWindow` (resizes only while `#mc` has a size).
- **Page changes:** index, feeds, user-profile, profile-settings, signin, create-account have `@view-transition{navigation:auto}` (0.18 s fade, off for reduced motion) and speculation rules: `<a>` links prefetch on touch/hover (`moderate`); buttons that navigate in JS are prefetched on `pointerdown` from their `onclick="location.href='/x'"` or `data-href` (set on `#auth-btn`). Speculation prefetch isn't blocked by our `no-store` headers. Not done: bfcache (pages are `no-store` and fetch `no-store` APIs).

### 18 Dec 2026 — Map listed one event 7 times ("7 events · The Villa")
- `loadQuicketDirect` appended its events to `eventsForMap` with no id check (its dedupe is against the feed DOM and `_feedSeenFp`, which reset on every feed reload), so each reload/filter added another copy of every Quicket event. Now merged by id like the other loaders.
- `placeMapMarkers` also drops repeats (same id, or same `_evFp` + venue name, e.g. a Pulsefy and a Quicket copy), so pins, the venue card and the "in view" list show each event once.

### 19 Dec 2026 — Business page shows the Pulsefy map; Google only from the map card
- Owner: the business page should show the Pulsefy map; Google only via a small "Get directions" in the map card.
- Address card (pins: the place 1.5×, nearby 1.1×, 19 Dec): live mini map (`_bizMiniMap`, `#bzx-mini`, dark-v11, `interactive:false`, `trackResize:false`) with the place's pin + name and nearby event/place pins inside the view (no labels). Loads when scrolled near (IntersectionObserver), on top of the static Mapbox picture, which stays if WebGL/Mapbox fails. Tap → `_bizOnMap()` (full map + place card). One mini map at a time (`_bizMini` removed on the next `openBiz`).
- Top tile "Directions" → "View on map" (`_bizOnMap`) for pinned places; places with no pin keep the Google search link. The page's own "Get directions" Google link is gone (kept only for places with no pin).
- `_mpDirLink` label is now "Get directions" (map cards: places, events, POIs).

### 19 Dec 2026 — Every email to hello@ in the /leads Inbox; Durban business leads; TikTok custom hashtags
- Owner: show every email sent back (investors, creators), even if it isn't pretty, somewhere to read and reply.
- `checkLeadReplies` now reads **all senders** (not only lead/thread addresses), last 90 days, 50 not-yet-saved
  messages per check (`known` = stored inbound Message-IDs, so each check reaches older mail). A sender with no
  thread gets a new open + unread `email_threads` row (lead_id when a lead has that address); the messages are
  filed by the existing thread logic. Replies use the existing thread reply. The Inbox shows a ⚠️ line when
  `IMAP_PASS` is missing or the mailbox can't be read (`_mailNote`, set in `checkReplies`).
- `scripts/scrape-durban-businesses.js` (scan=businesses, free): OpenStreetMap Overpass, Amanzimtoti → Ballito,
  restaurants/cafes/takeaways/bars/pubs/clubs/venues/hotels/guest houses, chains (brand tag) skipped, SA bounds
  checked; websites without an email are read (home + up to 2 contact/about pages, `scripts/site-email.js`).
  New leads source `osm`; known `new` leads only get blank email/website/phone filled. Overpass is blocked in the
  Claude sandbox: it only runs on GitHub Actions.
- Started from /leads → Tools **🏪 Find Durban businesses** / assistant quick button (`business_scan`, page-only,
  free, dispatches `scan=businesses` on main). Claude's sandbox token can't dispatch workflows (403).
- TikTok scan: default creator tags switched to food + events tags (durbanfoodies, durbanfoodspots, durbanfoodreview,
  durbanevents, durbanweekend, …). `tags` input (scan=tiktok, ≤ 14 hashtags) replaces them when given; creators without an
  email in their bio get their link in bio (Linktree/own site) checked for one.
- Review fixes: senders the Inbox can't store (address shape, mailer-daemon/postmaster) are skipped in lib/inbox.js;
  mail with no Message-ID gets a stand-in id from the envelope only (so `known` matches it); thread creation
  re-reads existing threads first (two instances). site-email.js: only public hosts (no IPs/localhost), redirects
  followed by hand and checked; link-in-bio services' own addresses are never picked.
- /privacy: says where lead contact details come from and that any email to hello@ is kept 12 months.

### 19 Dec 2026 — Supabase keys moved off the leaked legacy ones
- The legacy service_role key was in docs/pulsify_handover.md (public repo) since at least 27 Nov; an old
  sb_secret key was in _archive/patches/seed.py. Both removed from the files (still in git history).
- Owner created a new secret key named `server` and put it in Vercel `SUPABASE_SERVICE_KEY` + GitHub secret
  `SUPABASE_SERVICE_KEY`; Vercel `SUPABASE_ANON_KEY` = the `default` publishable key.
- Code: every page/script with the legacy anon JWT now uses `sb_publishable_…` (27 places, literal swap).
- quicket-proxy (v19): reads `SUPABASE_SECRET_KEYS` (the `server` key, else any; legacy service_role only as a
  fallback) and sends sb_ keys on the `apikey` header only (a Bearer sb_ key is rejected as "Invalid JWT").
- Live 19 Dec 07:21 UTC (PR #353): logs showed the server on the `server` secret key and browsers on the
  publishable key; the owner then disabled the legacy JWT-based API keys (07:3x UTC), so the leaked key is dead.
- quicket-proxy picked the older `pulsefy` secret key (6 May, never in the repo) from SUPABASE_SECRET_KEYS:
  KEEP that key (deleting it empties the Quicket feed) unless the function is changed to another key name.
- db-backup.yml sends the key as `apikey` only; import-pois uses SUPABASE_SECRET_KEYS too (v4).
- Never put any key in this public repo.

### 21 Dec 2026 — Discover tab header: avatar + greeting + city pill
- Discover only (`html[data-tab="discover"]`, set in `showTab`/`showDetailTab`): wordmark and Community button hidden;
  `.tbd` shows the 40px pink-ring avatar (→ Me tab), "Sharp, <first name>" / "Sharp", and
  "What's on in <city|province|SA> tonight?"; right side keeps the bell and adds `#dh-city` pill (opens `openLocSheet()`).
- `_updDiscHdr()` runs on tab change, session load and `_updLocPill`; user data via textContent only, avatar img
  only for https URLs. Header height unchanged (58px). Classes are `.tbd*` because `.dh` is the event-detail hero.
- Changing province/city while on Discover now reloads Discover (`loadDiscover()`).
- Avatar: profile photo if set, else a red→pink circle with a white person icon (`.tbd-av.ph`).
  `renderProfile()` calls `_updDiscHdr()` so sign-in/sign-out/profile refresh update the header.
- Default (KZN, no city) shows "Durban" on the pill/subline: the KZN default feed is the Durban metro (45 km).

### 21 Dec 2026 — Organiser Create Event in 2 steps (PR 1 of the dashboard rebuild)
- Owner: "the form is too long… Lumi only fills 30%"; no ticket selling ("free events or reshared events"); price =
  Free entry or "From R…" + required ticket link (owner's choice). `#pane-event` is now `#ce-step1` / `#ce-step2`;
  every old field id is kept, so Lumi chat (`lumiFromChat`), Share to Pulsefy, the admin handoff and inbox still work.
- Step 1: dashed poster box (`#lumi-img`), "Paste ticket link" / "Describe it" open `#lumi-url` / `#lumi-text`
  (`ceOpen`, `_ceReveal` shows filled ones after a pick-up), "Let Lumi fill it", "No poster? Fill it myself"
  (`ceManual`), "Duplicate last event" (`ceDuplicate`: newest event minus date/time, its banner URL in `_evDupImg`,
  its pin as confidence 80). My Events list stays under step 1 until the Events tab exists.
- Step 2: name, date + one native time field (`#ev-time`, replaces the Hr/Min/AM selects), venue + pin box + town as
  one line (`_syncTown`; picker only when no town), price (`#ev-free`, `#ev-price` → `readEvTiers()`: one tier), link
  (`#ev-url`, required when not free). "Add more details" `<details>`: genres, lineup, description + Lumi write-up,
  address, admin organiser name, contact toggle `#ev-contacts-on` (filled once from profile `social_links`,
  `_prefillEvContacts`, never for admins), banner. Sticky Publish + Save draft + Preview. Ticket types, Qty, intro-deal
  quick-add and the "Request Map Pin" checkbox are gone from the create form (edit sheet unchanged).
- Lumi: `/events/draft` returns `unsure` (keys Lumi wasn't sure of; DRAFT_PROMPT + `cleanDraft`, allow-listed) →
  orange "Check this" (`_ceMarkUnsure`); no price found = price marked. Lumi failure from step 1 → step 2 with the
  poster as banner (`ceFail`), never a dead end. Poster = banner automatically. No "Groq"/"AI service" wording on the page
  or in Lumi's organiser guide (privacy page still lists Groq).
- Draft: one per phone in localStorage `pf_org_ev_draft` (fields + shrunk poster ≤ 1.2 MB), saved 0.8 s after any change
  on step 2 and after Lumi fills; "Continue your draft" card on step 1; removed on publish and on sign-out, and a
  draft saved by another account (`uid`) is ignored (shared phones). Duplicate never copies contacts for admins. After publish: "Add lineup,
  genres or a deal?" card (edit sheet / Deals tab / Skip).
- Floating Lumi button hidden on step 2 (`body.ce-form`) and while the keyboard is open (`body.kb`).

### 21 Dec 2026 — Organiser dashboard: 4 bottom tabs (PR 2 of the rebuild)
- Bottom nav Home / Events / Grow / More (`.bn .bb[data-g]`, `go(paneId)`, `ORG_GROUP` maps every pane to a tab,
  `_orgNavSync` sets the active tab and the "‹ Events/Grow/More" back row `#sub-back` on sub-screens). The old top
  tab row is still in the page but hidden: every `switchTab(document.querySelector('.tab[onclick*=…]'))` keeps working,
  new panes have hidden tabs too. New ids: `pane-home`, `pane-myevents` (not `pane-events`: `onclick*="pane-event"`
  selectors would match it), `pane-grow`, `pane-more`. First screen = Home (`history.replaceState` pane-home).
- Big profile header + stats only on More (`#org-name`, `#org-handle`, `#stat-*` ids kept; Events count hidden there).
  Top bar = logo, bell, ORGANIZER pill (sign-out moved to More + Settings).
- Home: organiser row (`_orgHeader`, `_orgAv`: https avatar or initial), Create Event, Scan/Promote/Deals tiles, next
  event card, Needs attention (this phone's draft, events waiting for approval, upcoming events without a pin or
  location_confidence < 80 → edit sheet pin). Events: Upcoming / Drafts / Past cards (`_evCardHtml`, actions via
  `data-id` + `evAct`, never inline strings) with likes / going / shares (the real counters; there are no
  views/saves/ticket-click counts), Edit / Promote / Scan / Duplicate (`ceDuplicate(id)`) / Delete. `_loadOrgEvents`
  = one events read shared by Home, Events, Grow, Deals (30 s).
- Grow: Promote / Deals / Pricelist cards, Active now (live promotions), likes/going/shares for upcoming events.
  More: menu Create Post, My Posts, Community Feed, Discover, Edit Profile (/user-profile), Orders, Analytics,
  Settings (instead of the mock-up's "Payout and plan": no money wording), Help (FAQ), Sign out.
- Promote: boost cards first (Featured This Weekend = featured_weekend, In the Feed = feed_inject, Full Boost = both;
  `PROMO_LABEL`, raw names never shown), form after a pick: event, up to 4 city chips (event's town on), 1/3/7-day
  chips (server allows 1–90), "Submit for quick check". `loadOrgPromoEvents` / `loadScanEvents` load once (no duplicate
  options when a card opens them).
- Deals: templates first (`#org-deal-form` opens on a template or "Start from scratch"), event picker fills venue/town,
  Mon–Sun chips write `org-sqp-days` ("Fri–Sun", "Thu, Sat", "Every day"; `_syncDealDays` reads template text).
- Scan: event pill, camera frame (tap = `openOrgQrScanner`), Checked in / Expected / Remaining, every guest listed with
  "Search guest name" (`renderScanGuests`). **"Add walk-in" from the mock-up is not built** (needs a new booking flow).
- Lumi's organiser guide (lib/groq.js PARTNER_GUIDE.organizer) describes the bottom tabs.

### 21 Dec 2026 — Assistant shortcut buttons: one swipeable row (/leads, /admin)
- Owner: the shortcut buttons under the assistant chat wrapped into several big rows and hid the chat.
- `.as-quick` is now `flex-wrap:nowrap; overflow-x:auto` (scrollbar hidden), chips `flex-shrink:0; white-space:nowrap`.
  On /leads the chips are 40px tall at .72rem. Don't go back to wrapping.

### 21 Dec 2026 — Lead scans saved 0: GitHub secret still held the disabled legacy key
- TikTok scan run 50769143913 found 97 leads ($0.78) but every insert failed "Legacy API keys are disabled":
  GitHub secret `SUPABASE_SERVICE_KEY` still had the old service_role key (disabled in the key rotation).
  Same secret is used by organiser-posts.yml and db-backup.yml. Fix: owner sets it to the new `sb_secret_…` key.
- New `reuse_run` input on Scrape Leads (`REUSE_RUN` in scripts/scrape-durban-social.js): re-saves an earlier Apify
  run's results for free (one-platform scans only; Apify keeps them ~7 days). That run: `uzlrEkAwieAfsKFYE`.

### 22 Dec 2026 — Solid labels (classification), from Pulsefy_Classification_Map_Visuals.pdf prompts 1–3 + the filters of 5
- Before: 49 spellings of ~27 genres in `events`, 7+ copied genre lists, free-text genre on the business page, no confidence.
- `apps/shared/taxonomy.js` = one fixed list for browser + server. `db/event_labels.sql`: trigger `trg_clean_event_labels` turns any write
  into known genres/vibes (generated `norm_genre`, `known_vibes`), columns `events.vibes`, `events.setting`, tables `event_label_checks` and
  `classification_corrections` (service role only), view `events_ranked` + vibes/setting, pending_reason `labels`.
- `lib/classify.js`: organiser's pick > clear words in the text > Lumi (Lumi alone is capped at 0.89, so always flagged). 0.9+ live, 0.7–0.89
  live + flagged, below 0.7 held. No genre at all → 422 `PICK_GENRE` (the form asks) instead of a silent hold. Admin events are never held.
  Dress code and age limit come only from the organiser or the text, never a Lumi guess. Price level is worked out from the price.
- Create Event: date, time, place and price need 0.9 from Lumi, else orange "Check this ✓ It's right", and Publish waits for it.
- After review: an event on hold can't be posted about (`EVENT_ON_HOLD`), editing the name/description re-runs the check, a check Lumi couldn't
  do is flagged (0.85), drafts keep their orange flags. Known gap: a direct Supabase update from a client skips the re-check.
- Admin → Labels tab: Approve / Edit / Reject; "Check unlabelled events" does 5 per tap (never takes a live event down).
- Quicket events still use the proxy's own tags (supabase/functions/quicket-proxy has its own copy of the sport regex).

### Business labels (22 Dec 2026)
- `businesses.category` (11 types) and `businesses.tags` (max 5, loud/quiet exclude each other) come from `apps/shared/taxonomy.js`; the trigger
  `clean_business_labels` (`db/business_labels.sql`) turns any other spelling into a known one, unknown type → `other`. Fixed on the way: signing up as
  "Food & Takeout" sent `food`, the old CHECK refused it and the listing wasn't created.
- **Lumi only suggests.** `classifyBusiness` writes to `business_label_checks` (server only); a listing changes when its owner picks labels
  (PATCH /businesses/:id `category`, `tags`) or an admin says yes (Admin → Labels → Places, PATCH `/admin/labels/place/:id`). An owner's own pick closes
  the open suggestion. New name/tagline/description → Lumi looks again.
- Place chips that cover several types (Food = restaurant, shisanyama, café…) are `PLACE_CHIPS`. "Date night", "Quiet"… chips on All Places only show when a place has the tag.
- There is no pickup label: orders are off in beta, so it would promise something places can't do.
- `menu_items` has no foreign key to `businesses` in the live database: never embed it in a PostgREST select, read it separately.
- `adopt_listing` (claims) keeps the listing's approved tags when the owner's row has none (`[]`, not null).

### Lead labels (22 Dec 2026)
- `lib/lead-labels.js` gives each lead heat, event frequency, ticketing and next step from stored facts (event date, contact details, post text,
  messages sent, replies, STOP, follow-ups). Rules, not Lumi: free, instant, nothing sent out. GET /leads works them out on every load, so there is
  no column to go stale; the heat filter (`?heat=hot`) picks the page in JS and then reads the full rows.
- **Admin only.** Never return them from a route a business can call.
- Hot = email or phone AND (event within 30 days or coming up, or weekly/monthly), or they answered us. Two messages with no answer for 5 days, or STOP = cold.
- Text traps from real posts: "Ladies free, gents R100" isn't free; "DM for bookings" on a DJ page isn't ticketing; "#festival" isn't an annual event.

### Home: one event tonight fills the row (22 Dec 2026)
- `#tonight-rail-row` / `#feed-break-weekend` with a single `.bc` card: full width (max 560px) with a 190px photo. The genre icon sits behind the photo, so a photo that
  fails to load no longer leaves a dark box.

### Event ranking on the phone (22 Dec 2026)
- `_rankEvents` / `RANK` (apps/landing-page/index.html) orders the feed, the Quicket list and the Tonight/Trending rows; it replaced `_proximityRank`. In the page because most
  events come from Quicket in the browser and have no server `rank_score`; the base for those is 30 minus days away. One point is about one day.
- Factors: starting soon, finished (down; without an end time that means started 8+ hours ago, because markets run all day), real "going" numbers, profile genres + opened/saved genres and vibes, complete listing, near you. Pickup orders: off, not counted.
- Taste (`p_taste`) lives only in localStorage, belongs to one account (`u`), needs a few taps to count, halves over 40 points, and is removed on every sign-out (home, organiser, business, admin). Never send it to the server without changing /privacy.

### Living map (22 Dec 2026)
- `_evState(ev)`: '' | later | soon (< 3 h) | live | today | over. `_evSpan` guesses the end when none is given (Quicket never gives one): start + 4 h, or 2am for evening parties and 31 December. After a guessed end the pin
  just loses its chip ('today'); it only says "Finished" 8 h after the start (markets run all day).
- The state is in the pin's signature, the countdown text isn't (`_setChip` changes it in place), so pins never blink each minute. `_mapTick` runs every 30 s, only with the map on screen.
- Tapped pin: `_sel` (data) and `_selMk` (marker). `_applySel` runs again after every redraw and style swap. `_openMapCard` clears it, then each card calls `_selectPin`. Others fade with `filter` because Mapbox writes `opacity` on markers.
  Below zoom 12 pins are normally off the map; while one is tapped they stay down to zoom 7 and the bubbles hide.
- Route: Mapbox Directions, only after a tap, only with a shared location, only within 100 km (`_ROUTE_KM`). /privacy says so.
- `_mapMood`: pill counts events in view; ground colours (`_TINT`) and `live-glow` follow the clock + events that are on. No crowd data is used or implied.
- Steam, bars and the stay glow move only with `.mv` (24 pins in view at most, `_animPins`).

### Drawings for places without a photo (22 Dec 2026)
- `_placeArt(category)` in the home page adds `/place/<type>.svg` (apps/landing-page/place/, 1.5-4 KB each, no animation) over the emoji: home and Discover cards, All places, place page top, Nearby, saved places, map card.
  Lounge uses the bar drawing, guest houses the hotel one, "Other" keeps its icon. A real photo always wins. SVGs are cached for a year: give a changed drawing a new file name. They're drawings by type, never made to look like the real place.

### Whole-site check: Share links, /map, map key, broken pictures (22 Dec 2026)
- **Share sent the home page for every event, place and post** (`location.href` never changes when one opens). Now `shareIt(name, path)`:
  events `/e/<id>`, places `/?bid=<id>`; posts `/feeds?pid=<id>` (feeds and user-profile; the profile page used `?post=`, which feeds ignores).
  Any new Share button must pass a path. Copy buttons say "copied" only after it worked; if blocked the link shows to copy by hand (`_copyLink`).
- `/map` was a blank page (old map page with a dead Mapbox key): now redirects to `/?tab=map`. `apps/map/index.html` is unused.
- `lib/shared.js` fallback Mapbox key was the dead one (401): replaced with the public key the pages use, so address lookups have their backup again.
- City/event pages: a picture that fails to load turns into the purple box (cards) or is removed (event page).
- Labels: Claude checked all 34 places + the 1 event by SQL at the owner's request; not in `classification_corrections` (not a human decision).

### Creator Drops as supply boxes on the map (22 Dec 2026)
- Owner's idea (airdrop with smoke). `_setDropPins` makes one `.pf-crate` marker per place (it replaced the gold star layer `drops-star`/`pf-drops`), 40 px left of the place's own pin so both can be tapped.
  Only children move (smoke, lid, parachute), never the marker. `.land` = parachutes in once; `.mv` = smoke, 8 in view at most (`_animPins`). Reduced motion: still smoke, no landing.
- A tap opens `showDropPanel` (light card: place, date, distance, each Drop with "▶ Watch", View event/place, Directions); it used to jump to the event page. `?drop=` links still open the place directly.
- GET /drops/live now returns `video_url` (only when POSTED), date, time, picture and category, and no longer `offer_text` (what the creator gets isn't for fans).

### Drops on Discover: small boxes + card (22 Dec 2026)
- `loadDiscoverDrops` fills one row of small boxes (`.dt`; your Drops that need you first, then your others, open ones, finished). A tap opens `openDropCard` (`#drop-ov`, in the Back-button list), which holds everything
  the long list had: step bar, next step, brief, night plan, visit code, copy link and the Accept / Check in / Send link button. After an action the open card refreshes itself.
- Still only for approved creators; fans see Drops on the map.

### Creators see open Drops on the map too (23 Dec 2026)
- `_setDropPins` adds an approved creator's `_discDrops` (open ones + their own unfinished ones) to the public crates; open ones get a green "Open" tag. "Details" in the map card opens `openDropCard`.
  Everyone else still gets only GET /drops/live. `dropPlaces` (creator routes only) now returns the place's id and pin. Taps on these aren't counted in Drop results.

### Owner's feedback: Drop steps, vibe meter, Friends, page slides (23 Dec 2026)
- Drop card (`openDropCard`): 7 numbered steps (`_DROP_STEPS`, `_dropSteps`) with "Your turn" / "Waiting for Pulsefy". The box for the video link (`#dc-link`) is inside step 5, open after check-in (it was a pop-up prompt).
  Creator emails and bell rows link to `/?drops=mine&d=<id>`, which opens that card (`openMyDrops(id)`).
- Admin → Drops: plain names (`_DROP_NAME`, `_DROP_GO`) and "What to do now" (`_DROP_DO`) on every card. A move button also saves what's typed in the edit fields. `#msg-drops` is fixed on screen (it was far above the list).
- Vibe Meter removed from the event page: low scores discouraged organisers. Don't bring back a score that can look bad.
- Friends page lists who you follow when it opens (`loadFriendList`), Followers is the other tab; the old list pop-up is gone.
- `apps/shared/slide.js` (in <head>, not deferred): going between pages slides from the right, Back slides out (`pagereveal` + view transition types; older browsers just load). Full-screen overlays use class `slide-pg` + `pgClose(id)`.
  Class `.pg` was already taken (pagination). Short pop-ups (comments, share, the Drop card) still come from the bottom.
- Scheduled task "Pulsefy morning brief" has no connector saved. `create_trigger` with `connectors: ["Supabase"]` also saved none, so the owner has to switch it on in the task's settings.

### Admin Drops: boxes + one page per Drop (23 Dec 2026)
- Owner: "one line going down of drops, you can't tell where the other drop ends". `loadDrops` now draws small supply boxes (`.db`) grouped Your turn / Waiting for the creator / Live / Finished (`_DROP_GROUPS`; the status filter is gone).
  A tap opens `#drop-pane` (`openAdminDrop`, slides in, phone Back closes it): place picture, "What to do now" with only that step's field (`_DROP_FIELD`) and button, facts, then "Edit details" and "Cancel, go back or see history" folded.
- New drop is its own page: upcoming events with picture, date and venue show before typing (`GET /admin/events?filter=all&upcoming=1`); the picked one stays on screen with Change. Admin events and drops routes now return the picture.
- Save changes sends only the changed fields too (`_drChanged`), like the move buttons.

### Admin rebuild: Home, 5 groups, labels everywhere (23 Dec 2026)
- Owner: "so many things, some I don't even use… the useful information is not showing". 21 tabs → bottom bar Home / Listings / Grow / People / More, colours and rows like the organiser dashboard.
  `ADM_GROUPS` holds every tool once (a new tool = one row there + its `tab-<id>` + a line in `switchTab`). The old `.tab-nav` is still in the page but hidden: the assistant's `openTab` looks its buttons up.
  Banners, Missions and Squad deals sit under "Used less often" (Banners has never had a row). Nothing was removed.
- `GET /admin/home` (service role, admin only): waiting items (count + oldest), last 7 days, events per genre (own + stored Quicket list, kept 10 min), places per type. Each part is null if it fails. Hot/warm/cold comes from `GET /leads?limit=1&status=new`.
  "Nothing coming up for…" = music genres (the ones before `music` in the taxonomy) with no upcoming event. All label names come from `taxonomy.js`.
- Events: cards with picture and every label, "No genre / No vibe / No pin" marked, filter by label, opens on Coming up. Places: cards instead of the coordinates table, chips per type plus No pin / No picture / No tags / Run by owner / Taken down.
- `switchTab` pushes history (phone Back works between tools; a reload stays on the tool). `/leads?heat=hot|warm|cold` opens that filter.

### Business dashboard: profile setup and forms (23 Dec 2026)
- **Home → "Finish your page"** (`renderSetup`): lists only what is missing (pictures, about, place, hours, contact, menu); gone when all are in. The number tiles are hidden while everything is 0.
- **Profile = five parts** (`PF_PARTS`, `pfRows`): each opens `#pf-page` (slides in, z-index 1900, under the pin sheet at 2000) with one Save (`pfSave`). Back closes it and asks first if something changed. Opening hours moved here from the Menu tab.
- **WhatsApp and Instagram are typed once** and saved to both `businesses` and `profiles.social_links`. If the links can't load (`_bizLinks` null) they are not saved, so they are never wiped.
- **Event form:** poster first → `/events/draft` (now allows role `business`) fills empty boxes only, orange = check. A blank price used to be saved as Free; now price or "Free entry" is required. Every new event asks the admins for a map pin.
- **Menu form:** one photo box (only the first photo was ever saved), name, price, part of menu, "Show it to customers".

### Lumi in Drops + the 12-hour video check (23 Dec 2026)
- **`scripts/drop-check.js`** (`drop-check.yml`: 06:23 and 18:23 SAST, or one Drop via `drop_id`) opens each running Drop's TikTok in TikTok's own embed player (`tiktok.com/player/v1/<id>`) with the runner's Chrome (Chromium can't play the videos). Free. Saves `drops.video_check`: `state` up / down / unknown / no_video (profile link) / other (Instagram), account, caption, likes, comments, shares, visit code in caption, and for live Drops `hist` (with `dropResults` numbers, 60 kept).
- **Don't use TikTok's `/oembed`**: it answers 200 even for a video that doesn't exist. "Down" = player error 1001, twice in a row. A run where every video is "unknown" fails, so GitHub emails the owner.
- 8 pictures per video in one sheet, private bucket `drop-checks`, once per link, deleted when the Drop is finished.
- **Lumi** (`dropLumi`, `POST /admin/drops/:id/lumi`, asked by the page once per new check, `lumi_due`): compares each line of the brief with the pictures and caption → "seen" or "look for this" (never "missing"), and 2 sentences on the numbers for live Drops. Saved in `drops.video_lumi`. Lumi never moves a Drop. `video_check.url` must equal `content_url`, else it is ignored.
- **Check now:** `POST /admin/drops/:id/check` starts the workflow (`startWorkflow`, lib/shared.js); it also starts when a creator sends a video or an admin changes the link.
- **Tick list:** `POST /admin/drops/lumi-brief` writes the brief one thing per line; nothing is saved until the admin saves.
- **Assistant:** its button sits above an open Drop (`body.dp-on`), it gets that Drop's facts (never the creator, safety plan or visit code) and has a `drops` lookup. Home shows "Drop video is not on TikTok any more".

### Deleting and editing events (23 Dec 2026)
- **"Delete failed" on the organiser dashboard:** the event had one free ticket, the organiser's own RSVP, and any booking blocked the delete; the page hid the reason. After a failed try the button stayed "confirmed", so the next tap deleted without asking.
- **`DELETE /api/events/:id`** (organiser's own, or any event for an admin): your own free tickets go with the event. Other people's free tickets → 409 `has_tickets`, then `?cancel=1` = `status 'cancelled'`, `is_active false`, tickets cancelled, holders told in the app and by email (15 s of direct sends, the rest through the morning queue as `event_cancelled`; past events: nobody is told, tickets untouched). Paid tickets or a payout → never deleted. Drops keep their record.
- All three dashboards use `apps/shared/event-delete.js` (`pulsefyDeleteEvent`): always asks first and shows the real reason. Organiser and business lists leave out `cancelled` events.
- **Admin → Events:** Edit (picture, name, date, time, prices, organiser name, description, labels) through `PATCH /api/events/:id`, Delete, and an "Ended" filter with tick boxes to delete many. Logged as `event_edit`, `event_delete`, `event_cancel`. The organiser is told when an admin removes an upcoming event.

### Community redesign + event posts (24 Dec 2026)
- `/feeds` follows page 17 of the owner's "All Designs" PDF (menu and opened post from page 18). `buildCard` makes one card per post:
  an **event card** when the post has an `event_id` and its caption starts with `🎟 ` (organiser page) or `🎉 ` (business page) (`_announcement`), else a photo/text post.
- Event facts come from the live event (`_addEvents`). RLS hides ended events, so those fall back to the caption's first line
  ("🎟 Name — Venue, City · date · price", written by the organiser page: keep that format). ENDED cards have no View event / Save (their page is a 404).
  An announcement for an upcoming event that can't be read (deleted, cancelled, on hold) is left out of the feed (`_offPulsefy`).
- **Labels** on event cards (`_labels`: 2 genres, 1 vibe, dress code, age) and the genre filter list come from `taxonomy.js`.
  The filter sheet (`openFilters`) only offers genres that have posts: live event's labels, else `detectGenres` on the post's text.
- `openPost` **moves** the card into `#post-pg` (ids stay unique) and `closePost` puts it back; Back closes sheet/profile/report first, then the post. `?pid=` opens the post.
- ⋯ menu (`openPostMenu`): follow, repost, copy link, edit/report. Save uses the same list as home (`p_sev` + `saved_items` type `ev`). The orb sits in the top bar.
- Left out of the design: ratings, Reserve, Ready for pickup, "going" counts (rules / no such data).
- **DELETE /events/:id** also removes the organiser's own `🎟 `/`🎉 ` post about that event (delete and cancel); fans' photos from the event stay.

### Admins can open the business dashboard (24 Dec 2026, owner's request)
- `/business`, `/business/login` and the Me tab's "Business dashboard" row now accept `admin` as well as `business` (the role itself is unchanged, so `/admin` still works).
- `ensure-business-profile` gives an admin a `businesses` row with `is_active = false`: not listed anywhere (its direct link still opens). A note on the dashboard's Home says so. Posts and offers made there are real.
- Lumi's partner chat is sent `dashboard`; only for admins does it choose business or organiser answers. `POST /posts` lets admins use the business post types.

### Personal proposal for one lead (25 Dec 2026)
A saved email template with the key `custom_lead_<lead id>` belongs to that lead: while the lead is New, its Send Email button opens the Inbox's New email with address, name, subject and message filled in (plain email, replies in the Inbox) instead of the outreach email with the sign-up tiles. Sending moves the lead to Contacted. No API or table change.

### Leads search looks at every lead type (25 Dec 2026)
The owner searched a name with Hot still on and found nobody (the lead was Warm). Typing in the search box now drops the type, source, contact and hot/warm/cold filters (the status tab stays); Clear filters keeps the typed name on the first tap.
