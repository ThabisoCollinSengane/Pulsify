# Pulsefy speed of light: timeline

NVIDIA's "speed of light" idea, applied to Pulsefy: for each main journey, write down how it
works **today** and the **fastest it could possibly be** if only real limits applied (the network,
a person reading, the law, money). The gap is the to-do list. We compare against that ideal, not
against competitors or last month.

Rules:
- One journey at a time. Measure it for real (cheap Android phone, mobile data), fix the biggest
  gap, measure again. Add a dated entry below each time.
- Steps that exist for a real reason stay: POPIA consent, checking who owns a listing before
  handing it over, approval before money moves. For those the question is "what's the fastest
  way to do it properly?", not "can we remove it?".
- Score = speed of light ÷ today. 2 steps ideal vs 12 today = 17%.

## Journeys

| # | Journey | Speed of light | Status |
| --- | --- | --- | --- |
| 1 | A fan wants something to do tonight | Open the site and see tonight's events near you within ~2 s on slow 4G, with 0 taps | **In progress** (4 Dec 2026) |
| 2 | An organiser lists an event | Paste a Quicket link or a poster photo; live in about a minute | Not started |
| 3 | A business takes over its listing | WhatsApp/SMS code proves it's them; listing is theirs in minutes | Not started |
| 4 | A lead becomes a business on Pulsefy | One message with a link that opens their listing, filled in, ready to claim | Not started |
| $ | Cost per active fan | About R0 per extra fan | Not started |

---

## 4 Dec 2026: Journey 1, first look (from the code and a local test run)

Tool: `scripts/speed-of-light/fan-tonight.mjs`. It opens the site as a brand-new visitor on a
Pixel 5 (once on "slow 4G" with a 4x slower CPU, once unthrottled), 3 runs each, and records:
when the first event card, first Quicket card and first tonight event appear; what covers the
screen; the taps to tonight's list; data used by host and type; screenshots.

**Live timings are still to come.** This cloud session's network can't reach pulsefy.co.za. A
"Pulsefy projects" cloud environment that can was created on 4 Dec; the run needs a session on it.
Everything below was read from the code and confirmed by running the real page locally.

### Today, for a new visitor on a phone

1. Page loads (the home page file is 716 KB before compression).
2. ~0.6 s after load, an **"Open Pulsify: Open the app / Continue in browser"** box covers
   everything. **Tap 1:** Continue in browser.
3. ~0.9 s after load, the **welcome tour** (7 steps, it moves between tabs) covers the page.
   **Tap 2:** Skip.
4. The feed shows. "Happening Tonight" appears only if Pulsefy's own database has events today.
5. **Tap 3:** Tonight, to filter the feed to today.

**Score: 0 taps ideal vs 3 today, before counting load time.**

### Gaps found (biggest first)

| # | Gap | Why it's not a real limit | Fix idea |
| --- | --- | --- | --- |
| G1 | The "Open the app" box shows to **every** browser visitor, including people who never installed the app (e.g. arriving from TikTok). For them "Open the app" just reloads the page, and the box comes back unless "Remember my choice" was ticked. | A first-time visitor has no app to open. | Only offer it to people who installed the app, or show a small "Install" button instead of a full-screen box. |
| G2 | The box still says **"Open Pulsify"** (old name). | Copy only. | Say "Pulsefy". |
| G3 | The welcome tour starts on its own and covers the events. | The events are the answer the fan came for; the tour can wait. | Start the tour after the fan has seen the feed, or offer it as a small "Take the tour" chip. |
| G4 | "Happening Tonight" uses only Pulsefy's own events, which are often 0, so it hides. Quicket's events tonight never show there. | The feed already loads Quicket events. | Fill the rail from both, Pulsefy's first. |
| G5 | The rail and the Tonight button take "today" from the UTC date (`new Date().toISOString()`). From midnight to 02:00 SA time, "tonight" means yesterday. | Clock bug. | Use SA time (`_sastDate`, already in the code for the map). |
| G6 | Paystack's checkout script (`js.paystack.co/v1/inline.js`) loads on every visit, though checkout is closed during the beta. | Not needed until someone buys. | Load it when a Buy button is tapped. |
| G7 | One 716 KB home page file holds the whole app. On slow 4G that is the biggest wait before anything works. | The first screen needs a small part of it. | Long-term: the planned split of index.html (roadmap #14). Short-term: measure first (see live run). |

### Next

1. Run `node scripts/speed-of-light/fan-tonight.mjs sol-out 3` from a session on the
   "Pulsefy projects" environment and add the live numbers here: time to first event card,
   first Quicket card, first tonight event on screen, data used.
2. Pick the biggest gap (likely G1 + G3 together: they block every new visitor) and fix it
   through the pulse-pipeline.
3. Measure again and add a dated entry.
