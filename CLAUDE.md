# CLAUDE.md — Pulsify Project Guidelines

Behavioral guidelines + project context for Claude Code.
Derived from Andrej Karpathy's observations on LLM coding pitfalls.

---

## 1. Think Before Coding

**Don't assume. Don't hide confusion. Surface tradeoffs.**

Before implementing:
- State your assumptions explicitly. If uncertain, ask.
- If multiple interpretations exist, present them — don't pick silently.
- If a simpler approach exists, say so. Push back when warranted.
- If something is unclear, stop. Name what's confusing. Ask.

## 2. Simplicity First

**Minimum code that solves the problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code.
- No "flexibility" or "configurability" that wasn't requested.
- No error handling for impossible scenarios.
- If you write 200 lines and it could be 50, rewrite it.

Ask yourself: "Would a senior engineer say this is overcomplicated?" If yes, simplify.

## 3. Surgical Changes

**Touch only what you must. Clean up only your own mess.**

When editing existing code:
- Don't "improve" adjacent code, comments, or formatting.
- Don't refactor things that aren't broken.
- Match existing style, even if you'd do it differently.
- If you notice unrelated dead code, mention it — don't delete it.

When your changes create orphans:
- Remove imports/variables/functions that YOUR changes made unused.
- Don't remove pre-existing dead code unless asked.

The test: Every changed line should trace directly to the user's request.

## 4. Goal-Driven Execution

**Define success criteria. Loop until verified.**

For multi-step tasks, state a brief plan:
1. [Step] → verify: [check]
2. [Step] → verify: [check]

---

## 5. Pulsify Project Rules

### Hard rules
1. vercel.json must only contain the API route — never add /(.*) → index.html
2. Never commit .env
3. All Python scripts must use encoding utf-8
4. Friend-search functions must use getSB() — never a locally-scoped supabase variable
5. Map markers must validate SA bounds: lat -35 to -22, lon 16 to 33
6. Never run broad regex replacements on the whole HTML file
7. Supabase service key is server-only — never in any HTML file
8. Mock data stays as fallback — real API first, mock if empty

### index.html fragile areas
- Only ONE let searchTimeout declaration
- initSupabaseSession must exist and be called via DOMContentLoaded
- searchUsers, toggleFollow, escapeHtml must use getSB()
- File must end with </script></body></html>
- Backtick count must be even
- Always backup before editing: cp index.html index.html.bak

### Database facts
- events.id is TEXT not UUID
- businesses lat/lon must be validated SA bounds before saving
- profiles.id = Supabase Auth user ID

### Deploy command
npx vercel --prod --yes --force --token=<VT>

**CRITICAL — always use `--force`.** Without it, Vercel's edge cache can serve the old CDN response for `/` even after a successful deploy. `--force` bypasses the cache and guarantees the new bundle is served immediately.

### Deployment gotcha — pulsify Vercel project was Git-linked to MzansiAcademy
On 22 Oct 2026 pulsefy.co.za started serving MzansiAcademy. The `pulsify` Vercel project
(prj_Mw2nEB…) is Git-connected to the `thabisosengane5-collab/MzansiAcademy-` repo, so a
merge there deployed MzansiAcademy to production here. MzansiAcademy's `vercel.json` now
has an `ignoreCommand` that skips builds in this project. Production here still comes from
this repo's GitHub Actions deploy. If it happens again, push to `main` here to redeploy.
Fixed 22 Oct 2026: the owner disconnected the MzansiAcademy repo in pulsify → Settings → Git.

### Deployment gotcha — root index.html shadows the `/` rewrite
Vercel serves static files with higher priority than `rewrites`. If any `index.html` exists at the repo root, it will be uploaded by the CLI and served for `/`, completely bypassing the `/ → apps/landing-page/index.html` rewrite in `vercel.json`. This is why `.vercelignore` excludes `/index.html`. **Never create or leave an `index.html` at the repo root.**

Diagnosis: if `/diagnose` shows the new build version but `/` still shows old code, a stale static file is being served. Check `.vercelignore` and run with `--force`.

---

## 6. Workflow with Claude (MCP ↔ GitHub Actions)

Claude works in an **MCP environment** with the repo mounted. All deploys happen automatically via GitHub Actions — no Codespaces or terminal required.

### How edits flow
1. Claude edits files directly in the MCP repo using Read/Edit/Write.
2. Claude commits + pushes to the assigned branch (e.g. `claude/fix-...`).
3. **Merge the PR to `main`** — this is the step that deploys to production.
4. Claude merges using `mcp__github__merge_pull_request` once conflicts are resolved.

### GitHub Actions deploy workflow
- Triggers on push to `main` or any `claude/**` branch.
- **CRITICAL — only `main` deploys to production (`pulsefy.co.za`).**
  `claude/**` branches deploy to a **preview URL only** — the live site is NOT updated.
  Always merge to `main` before telling the user to check the site.
- Requires 3 repository secrets (already configured):
  - `VERCEL_TOKEN` — authentication token
  - `VERCEL_ORG_ID` — Vercel team/org ID
  - `VERCEL_PROJECT_ID` — Vercel project ID
- Production deploy: `npx vercel --prod --yes --force --token=$VERCEL_TOKEN` (main only).
- Preview deploy: `npx vercel --yes --token=$VERCEL_TOKEN` (claude/** branches).
- Workflow file: `.github/workflows/deploy.yml`

### Manual deploy (fallback if Actions unavailable)
```
npx vercel --prod --yes --force --token=<VT>
```

### Rules for this workflow
- **Prefer file edits over scripts.** Edit the file, push — Actions handles the rest.
- **No broad regex replacements** on `index.html` (Hard rule #6 above).
- **Always read before editing.** Check the actual file state — past sessions may have left partial changes.
- **Claude can merge PRs** using the GitHub MCP tools (`mcp__github__merge_pull_request`). Do this when CI is green and work is complete.
- Subscribe to PR activity with `mcp__github__subscribe_pr_activity` to watch CI and auto-fix failures.

---

## 6a. AI team (agents + skills)

Set up from `PULSIFY_MISSION.txt` (27 Nov 2026). Run any bug fix, feature or UI change
through the **pulse-pipeline** skill.

| Name | Kind | Job | Edits files? |
| --- | --- | --- | --- |
| `researcher` | agent (sonnet) | Fires first: root cause with evidence, or cited outside research → BRIEF | No |
| `builder` | agent | Implements the BRIEF, nothing more | Yes |
| `designer` | agent | Layout, visuals, animation; phone-first (390px), screenshots its work | Yes |
| `reviewer` | agent (sonnet) | Reviews the diff: correctness, security/RLS, hard rules, simplicity → PASS or BLOCKER/FIX/NIT | No |
| `security` | agent (sonnet) | After the reviewer, when the diff touches api/lib/db/supabase, vercel.json, sign-in pages, payments, storage or other users' data: access control/RLS, auth, money, escaping, secrets, POPIA → PASS or CRITICAL/HIGH/MEDIUM/LOW | No |
| `qa-tester` | agent | Playwright at 390px + desktop, signed in/out, reload, second user | No |
| `pulse-pipeline` | skill | researcher → builder/designer → reviewer (≤3 rounds) → security (when needed) → qa-tester → owner approval → draft PR | — |
| `ship-check` | skill | Release checklist + hard rules as PASS/FAIL/NOT TESTED before a merge | — |

The reviewer also checks **scope**: a change the BRIEF didn't ask for is a FIX, and one touching
sign-in/accounts is a BLOCKER.

**Live sign-in check** (`.github/workflows/signin-check.yml`, script `.github/signin-check/check.mjs`):
after every production deploy, daily at 05:41 SAST, and by hand (Actions → Live sign-in check → Run).
Phone + desktop Chrome on pulsefy.co.za: Continue with Google on /signin, /create-account,
/business/login, /admin and /leads must reach Google's sign-in page with no `prompt`/`access_type`
on the main button, and a wrong password on /signin must show an error. Never signs in for real.
A red run = sign-in broken for real users (GitHub emails the owner); screenshots are in the run's
artifacts. If a page's Google button moves, update its selector in `GOOGLE_PAGES`.

Files: `.claude/agents/*.md`, `.claude/skills/*/SKILL.md`. An agent's `model:` frontmatter
takes precedence over `CLAUDE_CODE_SUBAGENT_MODEL=haiku` in `.claude/settings.json`; agents
without one run on haiku.

**For the PULSIFY_MISSION work, section 6's "Claude can merge PRs" is suspended:** no merge
to `main`, no production deploy, no paid services or sign-ups without the owner's explicit OK.
Work on `claude/**` branches and open draft PRs (preview URLs only).
**Owner, 12 Dec 2026 (in chat: "for the next few sessions, I allow you to auto-match [merge] after the preview build
has passed", then "Add the merge permission to CLAUDE.md"):** Claude may merge its own PR to `main` once that PR's
preview build ("Vercel Deploy" check) has passed and review/security have passed. Still no paid services or sign-ups.

---

## 7. Must-know rules (full history: `docs/fixes-log.md`)

**Start every session by reading `docs/open-items.md`** (what's unfinished / waiting on the owner) and update it before you finish.
**Before touching an area, grep its section in `docs/fixes-log.md`** (`grep -n '^### ' docs/fixes-log.md`).
New dated notes go there, not here. Keep this list short.

- **Labels (genre, vibe, dress code, age, business type…)** live only in `apps/shared/taxonomy.js` (`docs/taxonomy.md`): never hard-code a
  label list or genre regex in a page or API. After changing it run `node scripts/taxonomy-sql.js` and apply the block. Never delete `classification_corrections`.
- **Map markers:** marker element keeps inline `position:absolute;top:0;left:0`; never `transform` it, never
  `position:relative`, rings use explicit width/height (never `inset`); hover via filter/box-shadow only.
  `#map-panel` must be a direct child of `<body>`. GL layers live in `_addMapSourcesAndLayers` (re-added after
  `setStyle`); layer/map handlers are attached once in the `load` handler. Overlay z-order + popstate list: fixes log.
- **Home feed breaks** are strings injected into `#events-feed` (`_placeBreak`, `_injectFeedBreaks`); never DOM-move
  them, never add static placeholders, break content never uses `.fc`.
- **Supabase JS:** never `.catch()` a query builder (it throws); use `{ error }` or `.then(null, …)`. Storage uploads
  `upsert:false`. Tables without UPDATE policy: `ignoreDuplicates:true`. `follows` has no `id`.
- **Generated columns:** never insert `ticket_tiers.is_free` / `sold_out`.
- **Admin routes** go in `api/admin/index.js` (`/api/admin/*`, `/api/leads/*` rewrite there); `/admin/*` in
  `api/index.js` is unreachable. Max 12 `api/*` functions: never add a new api file.
- **Privacy:** API runs as service role, so any route returning posts/comments/attendances must use
  `hiddenAuthorIds` / `canSeePost`. Keep `/privacy` and `/terms` true when data flows change. POPIA: opt-out line on
  outreach, suppression lists respected, retention in `lib/retention.js`.
- **Roles are locked at sign-up** (`guard_profile_write`); dashboards check `my_profile()` role only (admins also get into the organiser and business ones). Creators are a
  separate table (`drop_creators`), not a role.
- **No payment provider:** nothing may link Pulsefy to Paystack or any provider, offer checkout, Premium prices or
  "buy" wording. Never "yet/currently/right now" about ticket sales on public pages.
- **Google sign-in:** never send `prompt` on the main buttons (`signInWithGoogle(true)` link is the only exception).
- **Notifications** for likes/follows/comments come from DB triggers; don't also insert them in the API.
- **Engagement counters, roles, organiser_name, posts** are server/API-only (guard triggers).
- **Posting/check-in radius 150 m** (`PHOTO_RADIUS_M`, ≤ 50 m GPS credit, `gpsCredit`), events + listed places.
- **Event pins** must match the town (`checkPinVsTown`); admins set any pin via `PATCH /admin/events/:id/location`
  (confidence 100). Location confidence: 100 admin / 90 placed / 80 looked up / 50 typed / 0 none.
- **Squads RLS:** policies on `squads` / `squad_members` never reference each other directly (definer helper).
- **Unclaimed listings:** public facts only (no photos/menus/ratings without the owner's OK); honour removals in 48 h.
- **Organiser content/contacts** need an active `organiser_consents` row with the matching `allow_*`.
- **Drops** (`db/drops.sql`): creators and businesses never see each other's contacts (allow-listed fields only);
  status moves via `DROP_MOVES` (lib/shared.js) with history rows; no money moves in the app.
- **Escaping:** `x()` doesn't escape `'` — use `jsStr()` inside inline JS strings; SEO pages use `esc()`/`ld()`/`safeUrl()`.
- **Token budget:** prefer direct edits over agents for small/medium work; one review per PR; don't subscribe to PR
  activity (check the build once, then merge).
