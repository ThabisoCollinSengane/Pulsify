// Speed-of-light journey 1: "a fan wants something to do tonight".
// Opens pulsefy.co.za as a brand-new visitor on a phone and records how long it takes
// to see events, Quicket events and tonight's events, what covers the screen, and how
// much data the page costs. Usage:
//   node scripts/speed-of-light/fan-tonight.mjs [outDir] [runs]
// Writes <outDir>/results.json and screenshots. Needs network access to pulsefy.co.za.
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
const require = createRequire(import.meta.url);
const { chromium, devices } = require('playwright');

const SITE = process.env.SOL_URL || 'https://pulsefy.co.za/';
const OUT = process.argv[2] || 'sol-out';
const RUNS = Number(process.argv[3] || 3);
const WAIT_MS = 30000;
// "Slow 4G" as in Chrome DevTools: 150 ms latency, 1.6 Mbit/s down, 0.75 Mbit/s up; CPU 4x slower.
const CONDITIONS = [
  { name: 'phone-slow-4g', net: { latency: 150, down: 1.6e6 / 8, up: 0.75e6 / 8 }, cpu: 4 },
  { name: 'phone-fast', net: null, cpu: 1 },
];
const SHOTS = [1500, 3000, 5000, 8000, 15000];

// Runs inside the page before Pulsefy's own scripts.
const PROBE = () => {
  const sol = (window.__sol = { overlays: {} });
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date());
  sol.today = today;
  const inView = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.top >= innerHeight || r.bottom <= 0) return false;
    const cs = getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none' && cs.opacity !== '0';
  };
  new PerformanceObserver((l) => { for (const e of l.getEntries()) sol.lcp = e.startTime; })
    .observe({ type: 'largest-contentful-paint', buffered: true });
  const tick = () => {
    const t = Math.round(performance.now());
    const cards = document.querySelectorAll('#events-feed .fc');
    if (cards.length && sol.firstCard == null) sol.firstCard = t;
    for (const c of cards) {
      const v = inView(c);
      if (v && sol.firstCardInView == null) sol.firstCardInView = t;
      if (sol.firstQuicketCard == null && (c.dataset.evid || '').startsWith('qkt_')) sol.firstQuicketCard = t;
      if (c.dataset.date === today && sol.firstTonightCard == null) sol.firstTonightCard = t;
      if (v && c.dataset.date === today && sol.firstTonightCardInView == null) sol.firstTonightCardInView = t;
    }
    const rail = document.querySelector('#tonight-rail-row .bc');
    if (rail && inView(rail) && sol.tonightRailInView == null) sol.tonightRailInView = t;
    // Anything fixed on top that covers 30%+ of the screen (tour, prompts, modals).
    for (const el of document.querySelectorAll('body *')) {
      const cs = getComputedStyle(el);
      if (cs.position !== 'fixed' || cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') continue;
      const r = el.getBoundingClientRect();
      const area = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
      if (area < innerWidth * innerHeight * 0.3 || Number(cs.zIndex || 0) < 500) continue;
      const key = el.id ? '#' + el.id : el.tagName.toLowerCase() + '.' + [...el.classList].join('.');
      const o = (sol.overlays[key] ||= { first: t, last: t });
      o.last = t;
    }
  };
  setInterval(tick, 100);
};

async function runOnce(browser, cond, i, shots) {
  const ctx = await browser.newContext({ ...devices['Pixel 5'], locale: 'en-ZA', timezoneId: 'Africa/Johannesburg' });
  const page = await ctx.newPage();
  await page.addInitScript(PROBE);
  const cdp = await ctx.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
  if (cond.net) {
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: cond.net.latency, downloadThroughput: cond.net.down, uploadThroughput: cond.net.up,
    });
  }
  if (cond.cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: cond.cpu });

  const reqs = new Map(), failed = [];
  cdp.on('Network.responseReceived', (e) => reqs.set(e.requestId, { url: e.response.url, type: e.type, status: e.response.status, bytes: 0 }));
  cdp.on('Network.loadingFinished', (e) => { const r = reqs.get(e.requestId); if (r) r.bytes = e.encodedDataLength; });
  cdp.on('Network.loadingFailed', (e) => failed.push({ id: e.requestId, error: e.errorText, blocked: e.blockedReason || null }));
  cdp.on('Network.requestWillBeSent', (e) => { if (!reqs.has(e.requestId)) reqs.set(e.requestId, { url: e.request.url, type: e.type, status: 0, bytes: 0 }); });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 200)));

  const shotTimers = shots ? SHOTS.map((ms) => setTimeout(() => page.screenshot({ path: `${OUT}/${cond.name}-${ms}ms.png` }).catch(() => {}), ms)) : [];
  await page.goto(SITE, { waitUntil: 'commit', timeout: 60000 });
  await page.waitForTimeout(WAIT_MS);
  shotTimers.forEach(clearTimeout);

  const pageData = await page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0] || {};
    const fcp = performance.getEntriesByName('first-contentful-paint')[0];
    const sol = window.__sol || {};
    const cards = [...document.querySelectorAll('#events-feed .fc')];
    return {
      ttfb: Math.round(nav.responseStart || 0), domContentLoaded: Math.round(nav.domContentLoadedEventEnd || 0),
      load: Math.round(nav.loadEventEnd || 0), fcp: fcp ? Math.round(fcp.startTime) : null,
      lcp: sol.lcp ? Math.round(sol.lcp) : null, today: sol.today,
      firstCard: sol.firstCard ?? null, firstCardInView: sol.firstCardInView ?? null,
      firstQuicketCard: sol.firstQuicketCard ?? null, firstTonightCard: sol.firstTonightCard ?? null,
      firstTonightCardInView: sol.firstTonightCardInView ?? null, tonightRailInView: sol.tonightRailInView ?? null,
      overlays: sol.overlays,
      counts: {
        cards: cards.length,
        quicketCards: cards.filter((c) => (c.dataset.evid || '').startsWith('qkt_')).length,
        tonightCards: cards.filter((c) => c.dataset.date === sol.today).length,
        tonightRail: document.querySelectorAll('#tonight-rail-row .bc').length,
        tonightRailShown: getComputedStyle(document.getElementById('tonight-rail') || document.body).display !== 'none',
      },
      firstCardTop: cards[0] ? Math.round(cards[0].getBoundingClientRect().top) : null,
      viewportHeight: innerHeight,
    };
  });

  // Taps to tonight's list: close the tour if it's up, then tap "Tonight".
  let tonightTap = null;
  if (shots) {
    let taps = 0;
    const launchUp = await page.locator('#launch-ov').isVisible().catch(() => false);
    if (launchUp) { await page.locator('#launch-ov button', { hasText: 'Continue in browser' }).click().catch(() => {}); taps++; await page.waitForTimeout(800); }
    const tourUp = await page.locator('#ob-ov').isVisible().catch(() => false);
    if (tourUp) { await page.locator('#ob-ov button', { hasText: 'Skip' }).first().click().catch(() => {}); taps++; await page.waitForTimeout(800); }
    taps++; // the Tonight button itself
    const t0 = Date.now();
    await page.locator('button.rd-qbtn', { hasText: 'Tonight' }).click({ timeout: 10000 }).catch((e) => errors.push('tonight tap: ' + e.message.slice(0, 120)));
    await page.waitForFunction((today) => {
      const cards = [...document.querySelectorAll('#events-feed .fc')];
      return document.querySelector('#events-feed .no-results') || (cards.length && cards.every((c) => c.dataset.date === today));
    }, pageData.today, { timeout: 20000 }).catch(() => {});
    await page.waitForTimeout(3000);
    tonightTap = await page.evaluate((today) => {
      const cards = [...document.querySelectorAll('#events-feed .fc')];
      return { cards: cards.length, tonight: cards.filter((c) => c.dataset.date === today).length,
        quicket: cards.filter((c) => (c.dataset.evid || '').startsWith('qkt_')).length,
        empty: !!document.querySelector('#events-feed .no-results'), tourWasUp: false };
    }, pageData.today);
    tonightTap.ms = Date.now() - t0 - 3000;
    Object.assign(tonightTap, { tourWasUp: tourUp, launchPromptWasUp: launchUp, taps });
    await page.screenshot({ path: `${OUT}/${cond.name}-after-tonight-tap.png` }).catch(() => {});
  }

  const list = [...reqs.values()];
  const byHost = {}, byType = {};
  for (const r of list) {
    let host = '?'; try { host = new URL(r.url).host; } catch {}
    byHost[host] = (byHost[host] || 0) + r.bytes;
    byType[r.type] = (byType[r.type] || 0) + r.bytes;
  }
  const html = list.find((r) => r.type === 'Document');
  await ctx.close();
  return {
    condition: cond.name, run: i + 1, ...pageData, tonightTap,
    network: { requests: list.length, kb: Math.round(list.reduce((s, r) => s + r.bytes, 0) / 1024),
      htmlKb: html ? Math.round(html.bytes / 1024) : null,
      kbByHost: Object.fromEntries(Object.entries(byHost).sort((a, b) => b[1] - a[1]).map(([h, b]) => [h, Math.round(b / 1024)])),
      kbByType: Object.fromEntries(Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([t, b]) => [t, Math.round(b / 1024)])),
      failed: failed.length, failedSamples: failed.slice(0, 8),
      top: [...list].sort((a, b) => b.bytes - a.bytes).slice(0, 15).map((r) => {
        const q = r.url.indexOf('?');
        return { url: q < 0 ? r.url : r.url.slice(0, q + 1) + r.url.slice(q + 1, q + 121), type: r.type, kb: Math.round(r.bytes / 102.4) / 10 };
      }) },
    errors: errors.slice(0, 10),
  };
}

await mkdir(OUT, { recursive: true });
const browser = await chromium.launch();
const results = [];
for (const cond of CONDITIONS) {
  for (let i = 0; i < RUNS; i++) {
    const r = await runOnce(browser, cond, i, i === 0);
    results.push(r);
    console.log(JSON.stringify({ c: r.condition, run: r.run, fcp: r.fcp, lcp: r.lcp, firstCardInView: r.firstCardInView,
      firstQuicketCard: r.firstQuicketCard, firstTonightCardInView: r.firstTonightCardInView, counts: r.counts, kb: r.network.kb }));
  }
}
await browser.close();
await writeFile(`${OUT}/results.json`, JSON.stringify({ url: SITE, at: new Date().toISOString(), results }, null, 2));
console.log('wrote', `${OUT}/results.json`);
