#!/usr/bin/env node
// Drop video check (GitHub Actions, drop-check.yml: every 12 hours, or for one Drop from the admin page).
// Opens the creator's TikTok in TikTok's own embed player (tiktok.com/player/v1/<id>) in Chrome and saves on the Drop:
// is it up, which account posted it, the caption, the likes/comments/shares the player shows, and Pulsefy's own
// numbers. The first time it sees a video it also stores one sheet of 8 pictures from it (private bucket
// 'drop-checks') for Lumi to look at (api/admin/index.js). Never signs in, never changes a Drop's step.
// Needs SUPABASE_URL, SUPABASE_SERVICE_KEY. DROP_ID (optional) = only that Drop. db/drops.sql.
'use strict';
const http = require('http');
const { chromium } = require('playwright');
const { sb, dropResults } = require('../lib/shared');

const ACTIVE = ['CONTENT_SUBMITTED', 'IN_REVIEW', 'APPROVED', 'POSTED'];
const BUCKET = 'drop-checks', PICS = 8, KEEP = 60;   // 60 checks = 30 days
const ONE = process.env.DROP_ID || '';
if (ONE && !/^[0-9a-f-]{36}$/i.test(ONE)) { console.error('Invalid DROP_ID'); process.exit(1); }

const tiktok = u => { try { const h = new URL(u).hostname.toLowerCase(); return h === 'tiktok.com' || h.endsWith('.tiktok.com'); } catch (_) { return false; } };
const videoId = u => (String(u).match(/\/(?:video|photo|v|embed|player\/v1)\/(\d{8,25})/) || [])[1] || null;
// Share links (vt.tiktok.com/…) forward to the real address. null = really a profile or page, 'unknown' = TikTok didn't say.
async function findId(url) {
  for (let i = 0; i < 4 && tiktok(url); i++) {
    if (videoId(url)) return videoId(url);
    const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(15000) });
    const to = r.headers.get('location');
    const short = /^(vt|vm)\./.test(new URL(url).hostname) || /^\/t\//.test(new URL(url).pathname);
    if (!to) return short || r.status >= 400 ? 'unknown' : null;
    url = new URL(to, url).href;
  }
  return null;
}
const num = s => { const m = /^([\d.,]+)\s*([KMB])?$/i.exec(s || ''); return m ? Math.round(parseFloat(m[1].replace(/,/g, '')) * ({ K: 1e3, M: 1e6, B: 1e9 }[(m[2] || '').toUpperCase()] || 1)) : null; };

// The player's text: name, account, caption, sound, 00:08/00:30, likes, comments, shares
function readPlayer(text) {
  const l = text.split('\n').map(s => s.trim()).filter(Boolean);
  const t = l.findIndex(s => /^\d+:\d\d\s*\/\s*\d+:\d\d/.test(s));
  const counts = t < 0 ? [] : l.slice(t + 1).map(num).filter(n => n != null);
  return {
    account: /^[A-Za-z0-9._]{1,30}$/.test(l[1] || '') ? l[1] : null,
    caption: l.slice(2, t < 0 ? undefined : Math.max(2, t - 1)).join(' ').replace(/\s*more$/, '').slice(0, 1000),   // "more" is the player's button
    likes: counts[0] ?? null, comments: counts[1] ?? null, shares: counts[2] ?? null,
  };
}

async function openPlayer(browser, port, id, extra) {
  const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
  await page.goto(`http://localhost:${port}/?id=${id}&x=${extra}`);
  let msgs = [];
  for (let i = 0; i < 40; i++) {   // up to 20 s
    await page.waitForTimeout(500);
    msgs = await page.evaluate(() => window.m);
    if (msgs.some(m => /^on(Player)?Error$/.test(m.type)) || msgs.some(m => m.type === 'onCurrentTime')) break;
  }
  return { page, msgs, frame: page.frames().find(f => /tiktok\.com\/player/.test(f.url())) };
}
async function look(browser, port, id) {
  const { page, msgs, frame } = await openPlayer(browser, port, id, 1);
  try {
    if (msgs.some(m => m.value && m.value.errorCode === 1001)) return { state: 'down' };
    const text = frame ? await frame.evaluate(() => document.body.innerText) : '';
    const r = readPlayer(text);
    if (!msgs.some(m => m.type === 'onPlayerReady') || !r.account) { console.log('  no clear answer:', JSON.stringify(msgs.map(m => m.type)), JSON.stringify(text.slice(0, 200))); return { state: 'unknown' }; }
    return { state: 'up', ...r };
  } finally { await page.close(); }
}
// One sheet of pictures spread over the video, without the player's text on top
async function pictures(browser, port, id) {
  const { page, frame } = await openPlayer(browser, port, id, 0);
  try {
    const length = await frame.evaluate(() => { const v = document.querySelector('video'); return v ? v.duration : 0; });
    if (!length) return null;
    const shots = [];
    for (let i = 0; i < PICS; i++) {
      await frame.evaluate(t => new Promise(ok => {
        const v = document.querySelector('video'); v.pause(); v.onseeked = () => ok(); setTimeout(ok, 4000); v.currentTime = t;
      }), length * (i + 0.5) / PICS);
      await page.waitForTimeout(150);
      shots.push((await page.screenshot({ type: 'jpeg', quality: 75 })).toString('base64'));
    }
    const sheet = await browser.newPage({ viewport: { width: 1080, height: 960 } });
    await sheet.setContent('<body style="margin:0;display:grid;grid-template-columns:repeat(4,270px);background:#000">' + shots.map(s => `<img src="data:image/jpeg;base64,${s}" style="width:270px;height:480px;object-fit:cover">`).join(''));
    const out = await sheet.screenshot({ type: 'jpeg', quality: 75 });
    await sheet.close();
    return out;
  } finally { await page.close(); }
}

(async () => {
  const db = sb(), must = r => { if (r.error) throw new Error(r.error.message); return r.data; };
  let q = db.from('drops').select('id,title,status,content_url,visit_code,creator_id,business_id,event_id,scheduled_for,created_at,video_check').not('content_url', 'is', null);
  q = ONE ? q.eq('id', ONE) : q.in('status', ACTIVE);
  const drops = must(await q.order('created_at').limit(200));
  console.log(`${drops.length} Drop video(s) to check`);
  const handles = Object.fromEntries((must(await db.from('drop_creators').select('user_id,handle_tiktok').in('user_id', drops.map(d => d.creator_id).filter(Boolean))) || []).map(c => [c.user_id, c.handle_tiktok]));

  const server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://localhost').searchParams, x = p.get('x') === '1' ? 1 : 0;
    res.setHeader('content-type', 'text/html');
    res.end(`<body style="margin:0"><script>window.m=[];addEventListener('message',e=>{if(e.data&&e.data.type)m.push({type:e.data.type,value:e.data.value})})</script><iframe allow="autoplay;fullscreen" style="width:360px;height:640px;border:0" src="https://www.tiktok.com/player/v1/${/^\d+$/.test(p.get('id') || '') ? p.get('id') : 0}?autoplay=1&muted=1&loop=1&rel=0&description=${x}&music_info=${x}&controls=${x}"></iframe>`);
  });
  await new Promise(ok => server.listen(0, ok));
  const port = server.address().port;
  const browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] });

  let unsure = 0, asked = 0, failed = 0;
  for (const d of drops) {
    try {
      const old = d.video_check && d.video_check.url === d.content_url ? d.video_check : {};
      const c = { url: d.content_url, at: new Date().toISOString(), hist: old.hist || [], pics_at: old.pics_at || null };
      if (!tiktok(d.content_url)) c.state = 'other';
      else {
        const id = await findId(d.content_url).catch(() => 'unknown');
        if (!id) c.state = 'no_video';
        else {
          asked++;
          let r = id === 'unknown' ? { state: 'unknown' } : await look(browser, port, id);
          if (id !== 'unknown' && r.state !== 'up') r = await look(browser, port, id);   // never call a video down on one try
          Object.assign(c, r);
          if (r.state === 'unknown') { unsure++; if (old.state === 'down') { c.state = 'down'; c.down_since = old.down_since; } }   // still down until it's seen again
          if (r.state === 'up') {
            const want = handles[d.creator_id];
            c.account_ok = want ? want.toLowerCase() === r.account.toLowerCase() : null;
            c.code_ok = new RegExp('PULSE[\\s-]*' + d.visit_code, 'i').test(r.caption);
            if (!ACTIVE.includes(d.status)) c.pics_at = null;   // pictures are only kept while a Drop is running
            else if (!c.pics_at || ONE) {
              const pic = await pictures(browser, port, id).catch(e => { console.log('  pictures:', e.message.slice(0, 150)); return null; });
              if (pic) { must(await db.storage.from(BUCKET).upload(d.id + '.jpg', pic, { contentType: 'image/jpeg', upsert: true })); c.pics_at = c.at; }
            }
          }
          if (r.state === 'down') c.down_since = old.down_since || c.at;
        }
      }
      if (d.status === 'POSTED') {
        const n = await dropResults(db, d);
        // Another run may have saved a check since this one started
        const now = must(await db.from('drops').select('video_check').eq('id', d.id).single()).video_check;
        if (now && now.url === d.content_url) c.hist = now.hist || [];
        c.hist = [...c.hist, { at: c.at, likes: c.likes ?? null, comments: c.comments ?? null, shares: c.shares ?? null, seen: n.view + n.pin, directions: n.directions, tickets: n.tickets, visits: n.visits }].slice(-KEEP);
      }
      // Only if the link wasn't changed while this ran
      must(await db.from('drops').update({ video_check: c }).eq('id', d.id).eq('content_url', d.content_url));
      console.log(`${d.id}: ${c.state}`, JSON.stringify({ account_ok: c.account_ok, code_ok: c.code_ok, likes: c.likes, comments: c.comments, shares: c.shares, caption_length: (c.caption || '').length, pictures: !!c.pics_at }));
    } catch (e) { failed++; console.error(`${d.id}: ${e.message}`); }
  }
  await browser.close(); server.close();

  // Pictures are only kept while a Drop is running (asked again: a creator may have sent a video meanwhile)
  if (!ONE) {
    const files = must(await db.storage.from(BUCKET).list('', { limit: 1000 })) || [];
    const live = must(await db.from('drops').select('id').in('status', ACTIVE).limit(1000));
    const gone = files.map(f => f.name).filter(n => !live.some(d => d.id + '.jpg' === n));
    if (gone.length) must(await db.storage.from(BUCKET).remove(gone));
  }
  if (failed || (asked && unsure === asked)) { console.error('Some checks did not work'); process.exit(1); }
  process.exit(0);
})().catch(e => { console.error(e.message); process.exit(1); });
