// TEMP (marketing): phone screenshots of the live site for the TikTok video. Delete after use.
const { chromium } = require('playwright');
const fs = require('fs');

const BASE = 'https://pulsefy.co.za';
const OUT = 'shots-out';
fs.mkdirSync(OUT, { recursive: true });
const wait = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const mk = async (h) => {
    const ctx = await browser.newContext({
      viewport: { width: 360, height: h }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      locale: 'en-ZA', timezoneId: 'Africa/Johannesburg',
    });
    await ctx.addInitScript(() => { try { localStorage.setItem('p_launch_pref', 'browser'); localStorage.setItem('p_onboarded', '1'); } catch (e) {} });
    const page = await ctx.newPage();
    page.on('pageerror', e => console.log('pageerror:', e.message));
    await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 }).catch(e => console.log('goto', e.message));
    await wait(12000);
    return page;
  };
  const scrollTo = (page, sel, o = 8) => page.evaluate(([s, o]) => {
    const el = document.querySelector(s); if (!el) return false;
    let sc = el.parentElement; while (sc && !(sc.scrollHeight > sc.clientHeight && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
    sc = sc || document.scrollingElement; sc.scrollTop += el.getBoundingClientRect().top - sc.getBoundingClientRect().top - o; return true;
  }, [sel, o]);
  const shot = async (page, name, fn) => {
    try { await fn(); await page.screenshot({ path: `${OUT}/${name}.png` }); console.log('ok', name); } catch (e) { console.log('FAIL', name, e.message); }
  };

  // 1) Tall feed: a very tall phone, so the home panel lays out ~6 screens of feed at once.
  const tall = await mk(3400);
  await shot(tall, '20-feed-tall', async () => { await tall.evaluate(() => document.querySelectorAll('.panel').forEach(p => { p.scrollTop = 0; })); await wait(3000); });
  // what the feed shows (for checking)
  const names = await tall.evaluate(() => [...document.querySelectorAll('#events-feed .fc')].slice(0, 14).map(c => c.innerText.split('\n').slice(0, 3).join(' | ')));
  console.log('FEED', JSON.stringify(names));
  const spots = await tall.evaluate(() => [...document.querySelectorAll('#feed-break-biz .bn2')].map(e => e.textContent));
  console.log('SPOTS', JSON.stringify(spots));

  // 2) Normal phone shots
  const page = await mk(640);
  await shot(page, '21-home-top', async () => { await wait(500); });
  await shot(page, '22-trending-spots', async () => { await scrollTo(page, '#feed-break-biz'); await wait(2500); });
  await shot(page, '23-first-events', async () => { await scrollTo(page, '#events-feed .fc'); await wait(2500); });
  await shot(page, '24-this-weekend', async () => { await scrollTo(page, '#feed-break-weekend'); await wait(2500); });
  await shot(page, '25-joe-cools', async () => { await page.evaluate(() => window.openBiz && window.openBiz('biz_joecools')); await wait(5000); });
  await page.keyboard.press('Escape').catch(() => {});
  await shot(page, '26-maxs', async () => {
    await page.goto(BASE + '/', { waitUntil: 'networkidle', timeout: 60000 }).catch(() => {}); await wait(9000);
    await page.evaluate(() => window.openBiz && window.openBiz('biz_maxs')); await wait(5000);
  });
  await browser.close();
})();
