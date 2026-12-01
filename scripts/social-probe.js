#!/usr/bin/env node
// One-off check: what do TikTok and Instagram show a GitHub Actions browser (no login)?
// Prints, per page: HTTP status, title, login wall or not, and how many creator handles /
// post links it could read. Also says which lead-job secrets are set (yes/no, never values).
'use strict';
const { chromium } = require('playwright');

const SECRETS = ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'APIFY_TOKEN', 'GOOGLE_PLACES_API_KEY'];
const PAGES = [
  ['tiktok tag', 'https://www.tiktok.com/tag/durbanevents'],
  ['tiktok search', 'https://www.tiktok.com/search?q=durban%20events'],
  ['tiktok profile', 'https://www.tiktok.com/@tiktok'],
  ['instagram tag', 'https://www.instagram.com/explore/tags/durbanevents/'],
  ['instagram profile', 'https://www.instagram.com/instagram/'],
  ['instagram profile api', 'https://www.instagram.com/api/v1/users/web_profile_info/?username=instagram'],
];

(async () => {
  for (const s of SECRETS) console.log(`secret ${s}: ${process.env[s] ? 'set' : 'MISSING'}`);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({
    locale: 'en-ZA',
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    viewport: { width: 1280, height: 900 },
  });
  for (const [name, url] of PAGES) {
    const page = await ctx.newPage();
    const api = [];
    page.on('response', r => { const u = r.url(); if (/item_list|search\/|web_profile_info|graphql|user\/detail/.test(u)) api.push(r.status() + ' ' + u.split('?')[0].slice(0, 90)); });
    let status = 0;
    try {
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      status = resp ? resp.status() : 0;
      await page.waitForTimeout(6000);
      await page.mouse.wheel(0, 1500); await page.waitForTimeout(3000);
      const info = await page.evaluate(() => {
        const txt = (document.body && document.body.innerText || '').slice(0, 4000).toLowerCase();
        const handles = new Set([...document.querySelectorAll('a[href*="/@"]')].map(a => (a.href.match(/\/@([^/?#]+)/) || [])[1]).filter(Boolean));
        const posts = document.querySelectorAll('a[href*="/video/"], a[href*="/p/"], a[href*="/reel/"]').length;
        return {
          title: document.title.slice(0, 80),
          login: /log in|sign up|login|captcha|verify you are human|something went wrong/.test(txt),
          handles: handles.size, posts, len: txt.length, start: txt.slice(0, 160).replace(/\s+/g, ' '),
        };
      });
      console.log(`\n== ${name} | HTTP ${status} | title "${info.title}" | loginWall=${info.login} | handles=${info.handles} | postLinks=${info.posts}`);
      console.log(`   text: ${info.start}`);
    } catch (e) {
      console.log(`\n== ${name} | HTTP ${status} | ERROR ${e.message.split('\n')[0]}`);
    }
    if (api.length) console.log('   api: ' + api.slice(0, 6).join(' ; '));
    await page.screenshot({ path: `probe-${name.replace(/\s+/g, '-')}.png` }).catch(() => {});
    await page.close();
  }
  await browser.close();
})();
