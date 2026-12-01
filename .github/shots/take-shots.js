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
  const scrollTo = async (sel, offset = 8) => page.evaluate(([s, o]) => {
    const el = document.querySelector(s); if (!el) return false;
    let sc = el.parentElement; while (sc && !(sc.scrollHeight > sc.clientHeight && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
    sc = sc || document.scrollingElement;
    sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - o; return true;
  }, [sel, offset]);
  const panelTop = () => page.evaluate(() => document.querySelectorAll('.panel').forEach(p => { p.scrollTop = 0; }));

  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 }).catch(e => console.log('goto', e.message));
  await wait(9000);

  await shot('01-home-top', async () => { await panelTop(); await wait(1500); });
  await shot('02-feed-first-cards', async () => { await scrollTo('#events-feed .fc'); await wait(2500); });
  await shot('03-spots-near-you', async () => { await scrollTo('#feed-break-biz'); await wait(2500); });
  await shot('04-this-weekend', async () => { await scrollTo('#feed-break-weekend'); await wait(2500); });
  await shot('05-categories', async () => { await scrollTo('#feed-break-categories'); await wait(2000); });

  await shot('06-community', async () => { await scrollTo('#feed-break-community'); await wait(2500); });
  await shot('06b-feed-cards-2', async () => { await scrollTo('#events-feed .fc:nth-of-type(3)'); await wait(2500); });

  await shot('07-vibe-party', async () => {
    await panelTop();
    await page.click('.vibe-chip[data-v="party"]'); await wait(5000);
    await scrollTo('#vibe-chip-row', 8); await wait(1500);
  });
  await page.click('.vibe-chip[data-v="party"]').catch(() => {}); await wait(4000);

  await shot('08-event-detail', async () => {
    const idx = await page.evaluate(() => {
      const cs = [...document.querySelectorAll('#events-feed .fc')];
      const good = /amapiano|party|festival|music|jazz|comedy|gqom|beach|live|dj|night/i, bad = /soweto|automotive|workshop|masterclass|seminar|conference|training/i;
      let i = cs.findIndex(c => good.test(c.textContent) && /durban|umhlanga|ballito|kzn|kwazulu/i.test(c.textContent) && !bad.test(c.textContent));
      if (i < 0) i = cs.findIndex(c => good.test(c.textContent) && !bad.test(c.textContent));
      return Math.max(i, 0);
    });
    await scrollTo(`#events-feed .fc:nth-of-type(${idx + 1})`); await wait(800);
    await page.locator('#events-feed .fc').nth(idx).click(); await wait(4500);
  });
  await page.keyboard.press('Escape').catch(() => {});
  await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {});
  await wait(7000);

  // Map tab
  await page.evaluate(() => window.showTab && window.showTab('map')).catch(() => {});
  await wait(16000);
  const cam = (o) => page.evaluate(x => { if (typeof mapObj !== 'undefined' && mapObj) mapObj.jumpTo(x); }, o);
  const chip = (x) => page.evaluate(f => { const b = [...document.querySelectorAll('.mcb')].find(e => (e.getAttribute('onclick') || '').includes(`'${f}'`)); if (b) b.click(); }, x);
  await shot('09-map-globe-sa', async () => { await cam({ center: [25.5, -29], zoom: 3.6, pitch: 0, bearing: 0 }); await wait(9000); });
  await shot('10-map-durban-tilt', async () => { await cam({ center: [31.0, -29.84], zoom: 10.4, pitch: 52, bearing: -18 }); await wait(9000); });
  await shot('11-map-durban-flat', async () => { await cam({ center: [31.0, -29.83], zoom: 10.2, pitch: 0, bearing: 0 }); await wait(8000); });
  await shot('12-map-umhlanga-tilt', async () => { await cam({ center: [31.07, -29.74], zoom: 12.3, pitch: 58, bearing: 28 }); await wait(9000); });
  await shot('13-map-outdoors', async () => { await chip('outdoors'); await cam({ center: [31.03, -29.82], zoom: 10.6, pitch: 45, bearing: -10 }); await wait(9000); });
  await shot('14-map-food', async () => { await chip('food'); await cam({ center: [31.0, -29.84], zoom: 10.4, pitch: 40, bearing: 12 }); await wait(9000); });
  await shot('14b-map-list', async () => { await chip('all'); await wait(3000); await page.evaluate(() => window.toggleMapSheet && window.toggleMapSheet()); await wait(4000); });

  // Crawlable Durban pages
  for (const [p, n] of [['/durban/this-weekend', '15-seo-this-weekend'], ['/durban/amapiano', '16-seo-amapiano'], ['/durban/shisanyama', '17-seo-shisanyama']]) {
    await shot(n, async () => { await page.goto(BASE + p, { waitUntil: 'networkidle', timeout: 45000 }); await wait(2500); });
  }

  await browser.close();
})();
