// Promo video screenshots from the live site (run by .github/workflows/promo-shots.yml).
// Phone 390 px wide at 1080 px output. Signed out. Writes PNGs to scripts/promo-shots/out/.
import { chromium } from 'playwright';
import fs from 'fs';
const OUT = new URL('./out/', import.meta.url).pathname;
fs.mkdirSync(OUT, { recursive: true });
const BASE = 'https://pulsefy.co.za';
const log = (...a) => { console.log(...a); fs.appendFileSync(OUT + 'log.txt', a.join(' ') + '\n'); };
const b = await chromium.launch();
const ctx = await b.newContext({ viewport: { width: 390, height: 693 }, deviceScaleFactor: 1080 / 390, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' });
// Seen the tour; no install box; Do Not Track so these visits aren't counted
await ctx.addInitScript(() => { try { localStorage.setItem('p_onboarded', '1'); localStorage.setItem('p_launch_pref', 'browser'); } catch (e) {}
  Object.defineProperty(navigator, 'doNotTrack', { get: () => '1' }); });
const p = await ctx.newPage();
const shot = async (name, opts = {}) => { await p.waitForTimeout(opts.wait ?? 1500); await p.screenshot({ path: OUT + name + '.png', fullPage: !!opts.full }); log('shot', name); };
const hide = () => p.addStyleTag({ content: '#tour-chip,#launch-ov,.toast{display:none!important}' }).catch(() => {});
async function go(url) { await p.goto(BASE + url, { waitUntil: 'domcontentloaded' }); await p.waitForTimeout(6000); await hide(); }

await ctx.grantPermissions(['geolocation'], { origin: BASE });
await ctx.setGeolocation({ latitude: -29.8579, longitude: 31.0292 });
try {
  await go('/');
  await p.evaluate(() => window.showTab && showTab('map'));
  await p.waitForTimeout(8000); await hide();
  await p.evaluate(() => { const el = document.querySelector('#explore-bar,.explore-bar'); if (window.toggleExplore && el && el.offsetParent) toggleExplore(); });
  await p.evaluate(() => mapObj && mapObj.jumpTo({ center: [31.02, -29.84], zoom: 11.2, bearing: 0, pitch: 0 }));
  await p.waitForTimeout(6000);
  await shot('map');
  await p.evaluate(() => mapObj && mapObj.jumpTo({ center: [31.0, -29.8], zoom: 9.6 }));
  await p.waitForTimeout(6000);
  await shot('map-wide');
} catch (e) { log('map failed', e.message); }
await b.close();
