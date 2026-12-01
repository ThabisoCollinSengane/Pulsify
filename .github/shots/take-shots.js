// TEMP (marketing): phone screenshots of the live site at 1080x1920 for the TikTok video.
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = 'https://pulsefy.co.za';
const OUT = 'shots-out';
fs.mkdirSync(OUT, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({
    channel: 'chrome',
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'],
  });
  const ctx = await browser.newContext({
    viewport: { width: 360, height: 640 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
    locale: 'en-ZA', timezoneId: 'Africa/Johannesburg',
    geolocation: { latitude: -29.8587, longitude: 31.0218 }, permissions: ['geolocation'],
  });
  await ctx.addInitScript(() => {
    try { localStorage.setItem('p_launch_pref', 'browser'); localStorage.setItem('p_onboarded', '1'); } catch (e) {}
  });
  const page = await ctx.newPage();
  page.on('pageerror', e => console.log('pageerror:', e.message));

  const shot = async (name, fn) => {
    try { await fn(); await page.screenshot({ path: `${OUT}/${name}.png` }); console.log('ok', name); }
    catch (e) { console.log('FAIL', name, e.message); }
  };
  const scrollTo = async (sel, offset = 70) => page.evaluate(([s, o]) => {
    const el = document.querySelector(s); if (!el) return false;
    window.scrollTo(0, el.getBoundingClientRect().top + window.scrollY - o); return true;
  }, [sel, offset]);

  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 }).catch(e => console.log('goto', e.message));
  await wait(9000);

  await shot('01-home-top', async () => { await page.evaluate(() => window.scrollTo(0, 0)); await wait(1500); });
  await shot('02-feed-first-cards', async () => { await scrollTo('#events-feed .fc'); await wait(2500); });
  await shot('03-spots-near-you', async () => { await scrollTo('#feed-break-biz'); await wait(2500); });
  await shot('04-this-weekend', async () => { await scrollTo('#feed-break-weekend'); await wait(2500); });
  await shot('05-categories', async () => { await scrollTo('#feed-break-categories'); await wait(2000); });

  // Tall image of the feed for a fake "scroll" pan in CapCut.
  try {
    await page.evaluate(() => window.scrollTo(0, 0)); await wait(1000);
    const h = await page.evaluate(() => Math.min(document.documentElement.scrollHeight, 4200));
    await page.screenshot({ path: `${OUT}/06-feed-tall-scroll.png`, fullPage: true, clip: { x: 0, y: 0, width: 360, height: h } });
    console.log('ok 06-feed-tall-scroll');
  } catch (e) { console.log('FAIL 06', e.message); }

  await shot('07-vibe-party', async () => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('.vibe-chip[data-v="party"]'); await wait(5000);
    await scrollTo('#vibe-chip-row', 90); await wait(1500);
  });
  await page.click('.vibe-chip[data-v="party"]').catch(() => {}); await wait(4000);

  await shot('08-event-detail', async () => {
    await scrollTo('#events-feed .fc'); await wait(800);
    await page.click('#events-feed .fc'); await wait(4500);
  });
  await page.keyboard.press('Escape').catch(() => {});
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await wait(7000);

  // Map tab
  await page.evaluate(() => window.showTab && window.showTab('map')).catch(() => {});
  await wait(16000);
  await shot('09-map-all', async () => {
    await page.evaluate(() => { const s = document.getElementById('map-city-jump'); if (s && window.jumpToCity) { s.value = 'durban'; window.jumpToCity('durban'); } });
    await wait(9000);
  });
  for (const [f, n] of [['tonight', '10-map-tonight'], ['weekend', '11-map-weekend'], ['food', '12-map-food'], ['nightlife', '13-map-nightlife'], ['outdoors', '14-map-outdoors']]) {
    await shot(n, async () => {
      await page.evaluate(x => { const b = [...document.querySelectorAll('.mcb')].find(e => (e.getAttribute('onclick') || '').includes(`'${x}'`)); if (b) b.click(); }, f);
      await wait(7000);
    });
  }

  // Crawlable Durban pages
  for (const [p, n] of [['/durban/this-weekend', '15-seo-this-weekend'], ['/durban/amapiano', '16-seo-amapiano'], ['/durban/shisanyama', '17-seo-shisanyama']]) {
    await shot(n, async () => { await page.goto(BASE + p, { waitUntil: 'networkidle', timeout: 45000 }); await wait(2500); });
  }

  await browser.close();
})();
