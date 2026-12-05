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

const tall = await b.newContext({ viewport: { width: 390, height: 2600 }, deviceScaleFactor: 1080 / 390, isMobile: true, hasTouch: true,
  userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36' });
await tall.addInitScript(() => { try { localStorage.setItem('p_onboarded', '1'); localStorage.setItem('p_launch_pref', 'browser'); } catch (e) {}
  Object.defineProperty(navigator, 'doNotTrack', { get: () => '1' }); });
const t = await tall.newPage();
async function tallShot(url, name) {
  await t.goto(BASE + url, { waitUntil: 'domcontentloaded' }); await t.waitForTimeout(9000);
  await t.addStyleTag({ content: '#tour-chip,#launch-ov,.toast{display:none!important}' }).catch(() => {});
  await t.waitForTimeout(1500); await t.screenshot({ path: OUT + name + '.png' }); log('shot', name);
}
try {
  await tallShot('/', 'home-tall');
  await tallShot('/feeds', 'feeds-tall');
} catch (e) { log('tall failed', e.message); }

try {
  // Squads: the owner's public squad "Gents" (detail is public for public squads)
  await go('/');
  await p.evaluate(() => window.openSocialSheet && openSocialSheet('squads'));
  await p.waitForTimeout(3000);
  await p.evaluate(() => { renderSquadTabs([{ id: '75020040-9306-43e5-98a0-16e23d444d21', name: 'Gents', template_type: 'general' }]); showSquadTab('75020040-9306-43e5-98a0-16e23d444d21'); });
  await p.waitForTimeout(5000);
  await shot('squad');
} catch (e) { log('squad failed', e.message); }

try {
  await go('/?ev=org_sauciety_somewhere_in_dubane_20261212');
  await p.waitForTimeout(3000);
  await shot('event');
} catch (e) { log('event failed', e.message); }

try {
  await go('/');
  await p.evaluate(() => window.showTab && showTab('discover'));
  await p.waitForTimeout(4000); await hide();
  await p.click('text=Ask Lumi', { timeout: 8000 });
  await p.waitForTimeout(3000);
  await shot('lumi-open');
  const box = await p.$('textarea, input[placeholder*="looking"], input[placeholder*="Ask"]');
  if (box) { await box.fill("What's on in Durban this weekend?"); await box.press('Enter'); await p.waitForTimeout(15000); await shot('lumi'); }
  else log('no lumi input');
} catch (e) { log('lumi failed', e.message); }
await b.close();
