#!/usr/bin/env node
// Organiser post pull (GitHub Actions, organiser-posts.yml, run by hand or from the admin assistant):
// reads the last 21 days of public Instagram posts from organisers who said yes to Pulsefy posting
// their events (organiser_consents: status 'active', allow_post_events, an Instagram name), and saves
// them to organiser_post_inbox for the admin 🤝 Organisers tab ("Draft with Lumi"). Images are copied
// to the private 'organiser-inbox' bucket. Nothing is published: an admin checks every post first.
// Apify free plan ($5 a month): about $0.03 per organiser. db/organiser_post_inbox.sql.
// Requires: APIFY_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY.
'use strict';
const { createClient } = require('@supabase/supabase-js');

const { APIFY_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
if (!APIFY_TOKEN || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error('Missing APIFY_TOKEN, SUPABASE_URL or SUPABASE_SERVICE_KEY'); process.exit(1);
}
const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

const MAX_HANDLES = 40;
const DAYS = 21;
const MAX_IMG = 6 * 1024 * 1024;
const IMG_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function apify(path, body) {
  const r = await fetch('https://api.apify.com/v2' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + APIFY_TOKEN, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Apify ${path.split('?')[0]} ${r.status}: ${j.error && j.error.message || ''}`);
  return j;
}

// Start an Apify scraper, wait (max 20 min) and return its results, or null if the run failed.
async function run(label, actor, input) {
  try {
    const { data: started } = await apify(`/acts/${actor}/runs`, input);
    console.log(`${label}: run ${started.id} started`);
    const end = Date.now() + 20 * 60e3;
    let st = started;
    while (!['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(st.status) && Date.now() < end) {
      await sleep(15e3);
      st = (await apify(`/actor-runs/${started.id}`)).data;
    }
    console.log(`${label}: ${st.status}, cost $${(st.usageTotalUsd || 0).toFixed(3)}`);
    if (st.status !== 'SUCCEEDED') return null;
    const r = await fetch(`https://api.apify.com/v2/datasets/${st.defaultDatasetId}/items?clean=true&format=json`, { headers: { Authorization: 'Bearer ' + APIFY_TOKEN } });
    return r.ok ? r.json() : null;
  } catch (e) {
    console.error(`${label}: ${e.message}`);
    return null;
  }
}

// Copy a post image into the private bucket. Returns the storage path, or null.
async function saveImage(src, consentId) {
  if (typeof src !== 'string' || !/^https:\/\//.test(src)) return null;
  const igHost = u => { try { return /(^|\.)(cdninstagram\.com|fbcdn\.net)$/.test(new URL(u).hostname); } catch (_) { return false; } };
  if (!igHost(src)) return null; // only Instagram's own image servers
  try {
    const r = await fetch(src, { signal: AbortSignal.timeout(15000) });
    if (!r.ok || !igHost(r.url || src)) return null;
    const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!IMG_TYPES[type] || Number(r.headers.get('content-length') || 0) > MAX_IMG) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (!buf.length || buf.length > MAX_IMG) return null;
    const path = `${consentId}/${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${IMG_TYPES[type]}`;
    const { error } = await sb.storage.from('organiser-inbox').upload(path, buf, { contentType: type, upsert: false });
    return error ? null : path;
  } catch (_) { return null; }
}

(async () => {
  const { data: consents, error } = await sb.from('organiser_consents').select('id,instagram')
    .eq('status', 'active').eq('allow_post_events', true).not('instagram', 'is', null)
    .order('created_at', { ascending: true });
  if (error) { console.error('consents:', error.message); process.exit(1); }
  const byHandle = new Map();
  for (const c of consents || []) {
    const h = String(c.instagram).toLowerCase();
    if (!byHandle.has(h) && byHandle.size < MAX_HANDLES) byHandle.set(h, c.id);
  }
  const handles = [...byHandle.keys()];
  if (!handles.length) { console.log('No organisers with an active OK and an Instagram name. Nothing to pull.'); return; }
  console.log(`organisers: ${handles.length}`);

  const items = await run('Instagram', 'apify~instagram-scraper', {
    directUrls: handles.map(h => 'https://www.instagram.com/' + h + '/'),
    resultsType: 'posts', resultsLimit: 12, onlyPostsNewerThan: `${DAYS} days`, addParentData: false,
  });
  if (!items) process.exit(1);
  if (items[0]) console.log('item fields:', Object.keys(items[0]).join(', '));

  const since = Date.now() - DAYS * 864e5;
  const posts = [];
  let skipped = 0;
  for (const it of items) {
    if (!it) { skipped++; continue; }
    const url = it.url || (it.shortCode && 'https://www.instagram.com/p/' + it.shortCode + '/');
    const owner = (it.ownerUsername || '').toLowerCase();
    const consentId = owner ? byHandle.get(owner) : (handles.length === 1 ? byHandle.get(handles[0]) : null);
    const ts = it.timestamp || it.takenAtTimestamp;
    const at = ts ? new Date(typeof ts === 'number' && ts < 1e12 ? ts * 1000 : ts) : null;
    const caption = String(it.caption || '').slice(0, 4000);
    const image = it.displayUrl || (Array.isArray(it.images) && it.images[0]) || it.display_url;
    if (!consentId || typeof url !== 'string' || !/^https:\/\//.test(url)) { skipped++; continue; }
    if (!at || isNaN(at) || at.getTime() < since) { skipped++; continue; }
    if (!caption.trim() && !image) { skipped++; continue; }
    posts.push({ consent_id: consentId, url, caption, image, at: at.toISOString() });
  }

  // Posts already in the inbox keep their row (and status): don't download their images again.
  const known = new Set();
  const urls = [...new Set(posts.map(p => p.url))];
  for (let i = 0; i < urls.length; i += 100) {
    const { data, error: kErr } = await sb.from('organiser_post_inbox').select('post_url').in('post_url', urls.slice(i, i + 100));
    if (kErr) { console.error('known posts:', kErr.message); process.exit(1); }
    (data || []).forEach(r => known.add(r.post_url));
  }
  const fresh = posts.filter((p, i) => !known.has(p.url) && posts.findIndex(q => q.url === p.url) === i);

  const rows = [];
  let images = 0;
  for (const p of fresh) {
    const image_path = p.image ? await saveImage(p.image, p.consent_id) : null;
    if (image_path) images++;
    rows.push({ consent_id: p.consent_id, platform: 'instagram', post_url: p.url, caption: p.caption || null, image_path, posted_at: p.at });
  }
  if (rows.length) {
    const { error: insErr } = await sb.from('organiser_post_inbox').upsert(rows, { onConflict: 'post_url', ignoreDuplicates: true });
    if (insErr) { console.error('save:', insErr.message); process.exit(1); }
  }
  console.log(`posts: ${items.length} from Apify, ${posts.length} usable, ${skipped} skipped, ${known.size} already in the inbox`);
  console.log(`saved: ${rows.length} new posts, ${images} images`);
})();
