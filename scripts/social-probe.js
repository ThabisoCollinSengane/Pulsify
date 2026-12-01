#!/usr/bin/env node
// One-off check: what do TikTok and Instagram show a GitHub Actions browser (no login)?
// Prints, per page: HTTP status, title, login wall or not, and how many creator handles /
// post links it could read. Also says which lead-job secrets are set (yes/no, never values).
'use strict';
const { chromium } = require('playwright');

const SECRETS = ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'APIFY_TOKEN', 'GOOGLE_PLACES_API_KEY'];
const PAGES = [
  ['tiktok tag', 'https://www.tiktok.com/tag/durbanevents'],
  ['tiktok tag2', 'https://www.tiktok.com/tag/durbanshisanyama'],
  ['tiktok search', 'https://www.tiktok.com/search/user?q=durban%20events'],
  ['instagram embed', 'https://www.instagram.com/instagram/embed/'],
  ['ddg instagram', 'https://html.duckduckgo.com/html/?q=site%3Ainstagram.com+durban+shisanyama'],
  ['bing instagram', 'https://www.bing.com/search?q=site%3Ainstagram.com+durban+events+organiser'],
  ['bing tiktok', 'https://www.bing.com/search?q=site%3Atiktok.com+durban+events'],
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
    page.on('response', async r => {
      const u = r.url();
      if (!/item_list|search\/user|search\/general|user\/detail/.test(u)) return;
      let note = '';
      try {
        const j = await r.json();
        const items = j.itemList || j.item_list || j.user_list || j.data || [];
        const authors = items.map(it => (it.author && it.author.uniqueId) || (it.user_info && it.user_info.unique_id) || (it.item && it.item.author && it.item.author.uniqueId)).filter(Boolean);
        const sample = items.slice(0, 2).map(it => ((it.desc || (it.item && it.item.desc) || '') + '').slice(0, 70));
        note = ` items=${items.length} authors=${[...new Set(authors)].slice(0, 6).join(',')} statusCode=${j.statusCode ?? j.status_code} desc=${JSON.stringify(sample)}`;
      } catch (e) { note = ' (not json)'; }
      api.push(r.status() + ' ' + u.split('?')[0].replace('https://www.tiktok.com', '') + note);
    });
    let status = 0;
    try {
      const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      status = resp ? resp.status() : 0;
      await page.waitForTimeout(6000);
      await page.mouse.wheel(0, 1500); await page.waitForTimeout(3000);
      const info = await page.evaluate(() => {
        const txt = (document.body && document.body.innerText || '').slice(0, 4000).toLowerCase();
        const handles = new Set([...document.querySelectorAll('a[href]')].map(a => (decodeURIComponent(a.href).match(/(?:tiktok\.com\/@|instagram\.com\/)([A-Za-z0-9._]{2,30})/) || [])[1]).filter(h => h && !/^(p|reel|explore|accounts|tag|search)$/.test(h)));
        const posts = document.querySelectorAll('a[href*="/video/"], a[href*="/p/"], a[href*="/reel/"]').length;
        return {
          title: document.title.slice(0, 80),
          login: /log in|sign up|login|captcha|verify you are human|something went wrong/.test(txt),
          handles: handles.size, sampleHandles: [...handles].slice(0, 8).join(','), posts, len: txt.length, start: txt.slice(0, 300).replace(/\s+/g, ' '),
        };
      });
      console.log(`\n== ${name} | HTTP ${status} | title "${info.title}" | loginWall=${info.login} | handles=${info.handles} [${info.sampleHandles}] | postLinks=${info.posts}`);
      console.log(`   text: ${info.start}`);
    } catch (e) {
      console.log(`\n== ${name} | HTTP ${status} | ERROR ${e.message.split('\n')[0]}`);
    }
    if (api.length) console.log('   api: ' + api.slice(0, 6).join('\n   api: '));
    await page.screenshot({ path: `probe-${name.replace(/\s+/g, '-')}.png` }).catch(() => {});
    await page.close();
  }
  await browser.close();
})();
