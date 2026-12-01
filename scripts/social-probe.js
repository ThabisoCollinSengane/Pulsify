#!/usr/bin/env node
// One-off check (read-only): the saved Apify account's plan and this month's usage, and whether
// a TikTok profile page gives bio + follower count to a logged-out browser. Never prints secrets.
'use strict';
const https = require('https');
const { chromium } = require('playwright');

function getJson(url) {
  return new Promise((res) => {
    https.get(url, { headers: { Authorization: 'Bearer ' + process.env.APIFY_TOKEN } }, r => {
      let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res({ status: r.statusCode, j: JSON.parse(b) }); } catch (e) { res({ status: r.statusCode, j: null }); } });
    }).on('error', e => res({ status: 0, err: e.message }));
  });
}

(async () => {
  const me = await getJson('https://api.apify.com/v2/users/me');
  const d = me.j && me.j.data || {};
  console.log(`== apify account | HTTP ${me.status} | plan=${d.plan && d.plan.id} | monthlyUsageCreditsUsd=${d.plan && d.plan.monthlyUsageCreditsUsd} | createdAt=${d.createdAt}`);
  const use = await getJson('https://api.apify.com/v2/users/me/usage/monthly');
  const u = use.j && use.j.data || {};
  console.log(`== apify usage this month | HTTP ${use.status} | totalUsd=${u.totalUsageCreditsUsdAfterVolumeDiscount ?? u.totalUsageCreditsUsdBeforeVolumeDiscount}`);
  const lim = await getJson('https://api.apify.com/v2/users/me/limits');
  const l = lim.j && lim.j.data || {};
  console.log(`== apify limits | HTTP ${lim.status} | maxMonthlyUsageUsd=${l.limits && l.limits.maxMonthlyUsageUsd} | currentMonthlyUsageUsd=${l.current && l.current.monthlyUsageUsd}`);

  const browser = await chromium.launch();
  const ctx = await browser.newContext({ locale: 'en-ZA', userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36' });
  for (const h of ['tiktok', 'ushakamarineworld']) {
    const page = await ctx.newPage();
    try {
      const r = await page.goto('https://www.tiktok.com/@' + h, { waitUntil: 'domcontentloaded', timeout: 30000 });
      const info = await page.evaluate(() => {
        const el = document.getElementById('__UNIVERSAL_DATA_FOR_REHYDRATION__');
        if (!el) return { ssr: false };
        const j = JSON.parse(el.textContent), ud = j.__DEFAULT_SCOPE__ && j.__DEFAULT_SCOPE__['webapp.user-detail'];
        const u = ud && ud.userInfo && ud.userInfo.user, s = ud && ud.userInfo && ud.userInfo.stats;
        return { ssr: true, status: ud && ud.statusCode, bio: u && (u.signature || '').slice(0, 80), link: u && u.bioLink && u.bioLink.link, followers: s && s.followerCount, videos: s && s.videoCount };
      });
      console.log(`== tiktok profile @${h} | HTTP ${r && r.status()} | ${JSON.stringify(info)}`);
    } catch (e) { console.log(`== tiktok profile @${h} | ERROR ${e.message.split('\n')[0]}`); }
    await page.close();
  }
  await browser.close();
})();
