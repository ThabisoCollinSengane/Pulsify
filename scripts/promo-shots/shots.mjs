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

try {
  await go('/');
  await shot('home');
  await p.evaluate(() => window.scrollTo(0, 0));
  await shot('home-tall', { full: true });

  await go('/feeds');
  await shot('feeds');
  await shot('feeds-tall', { full: true });

  await go('/');
  await p.evaluate(() => window.showTab && showTab('discover'));
  await p.waitForTimeout(5000); await hide();
  await shot('discover');
  try {
    await p.evaluate(() => window.openSocialSheet && openSocialSheet('squads'));
    await p.waitForTimeout(4000);
    await shot('squads');
    const chip = await p.$('.sq-tab-chip');
    if (chip) { await chip.click(); await p.waitForTimeout(4000); await shot('squad'); }
    else log('no squad chip');
  } catch (e) { log('squads failed', e.message); }

  await go('/');
  await p.evaluate(() => window.showTab && showTab('map'));
  await p.waitForTimeout(9000); await hide();
  await shot('map');

  // An event with a poster: first feed card
  await go('/');
  const card = await p.$('#events-feed .fc');
  if (card) { await card.click(); await p.waitForTimeout(4000); await shot('event'); await shot('event-tall', { full: true }); }
  else log('no event card');

  // Lumi
  await go('/');
  await p.evaluate(() => window.showTab && showTab('discover'));
  await p.waitForTimeout(4000); await hide();
  const lumi = await p.$('text=Ask Lumi');
  if (lumi) { await lumi.click(); await p.waitForTimeout(3000); await shot('lumi'); }
  else log('no lumi card');
} catch (e) { log('ERROR', e.message); }
await b.close();
