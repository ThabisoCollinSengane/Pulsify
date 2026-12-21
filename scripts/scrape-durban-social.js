#!/usr/bin/env node
// Weekly Durban lead finder (GitHub Actions, scrape-leads.yml): reads recent Durban hashtag posts on
// Instagram and TikTok through Apify (the free plan: $5 of credit a month, hard-capped), and saves
// three kinds of leads to scraped_leads for the owner to approach:
//   event_organizer — accounts that promote / organise events
//   food            — food places posting menus, specials and dishes
//   event           — anyone who posted an upcoming event (with its date)
//   venue           — lounges, bars, clubs and other places (by name) that post events
// Only public post data is kept: the handle, the post link, the caption and any contact details the
// account published. Nothing is put on the site; leads are approached first (POPIA: ask once).
// Requires: APIFY_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY.
'use strict';
const { createClient } = require('@supabase/supabase-js');
const { emailFromSite } = require('./site-email');

const { APIFY_TOKEN, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
if (!APIFY_TOKEN || !SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error('Missing APIFY_TOKEN, SUPABASE_URL or SUPABASE_SERVICE_KEY'); process.exit(1);
}
const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

// ~200 Instagram posts + ~150 TikTok videos a run: about $1 on Apify's free plan, so a weekly run
// stays inside the free $5 a month.
const IG_TAGS = ['durbanevents', 'durbanparty', 'durbannightlife', 'kznevents', 'durbanamapiano', 'umhlangaevents',
  'durbanfood', 'durbaneats', 'durbanrestaurants', 'durbanshisanyama', 'durbanfoodie', 'durbanbrunch'];
const IG_PER_TAG = 17;
const TT_TAGS = ['durbanevents', 'durbanparty', 'durbannightlife', 'durbanamapiano', 'durbanshisanyama', 'durbanfood', 'durbaneats', 'kznevents'];
const TT_PER_TAG = 18;
// SCAN=instagram (manual run): Instagram only, with venue and event tags the weekly scan doesn't use,
// so it finds new accounts. ~360 posts, about $0.95.
const SCAN = ['instagram', 'tiktok', 'profiles'].includes(process.env.SCAN) ? process.env.SCAN : 'weekly';
const IG_TAGS_MORE = ['durbanlounge', 'durbanclubs', 'durbanbars', 'durbannights', 'durbanvibes', 'durbanweekend',
  'thingstodoindurban', 'umhlangarocks', 'ballitoevents', 'durbanpromoters', 'durbangqom', 'kznparty', 'durbanrooftop',
  'durbancbd', 'durbanevent'];
const IG_PER_TAG_MORE = 24;
// SCAN=tiktok (manual run): TikTok only — Durban food + lifestyle creators and food places. ~210 videos, about $0.80.
// Views matter more than followers: an account is kept only if one of its videos has more than MIN_VIEWS plays.
// 19 Dec 2026: food + events tags (the first list, scanned 17 Dec, was durbanfoodie, durbanfoodblogger, durbanfood,
// durbanrestaurants, durbancafe, durbaninfluencer, durbancreator, durbanblogger, durbanvlog, durbantiktok, …).
const TT_TAGS_CREATORS = ['durbanfoodies', 'durbanfoodspots', 'durbanfoodreview', 'foodiesofdurban', 'kznfoodie', 'durbanbrunch',
  'durbaneats', 'durbanevents', 'durbanweekend', 'thingstodoindurban', 'durbanhiddengems', 'durbannights', 'durbanlifestyle', 'umhlangafood'];
const TT_PER_TAG_CREATORS = 15;
// TAGS (scan=tiktok, optional): hashtags to use instead of the list above, comma-separated, max 14 (~$0.80).
const TAGS = String(process.env.TAGS || '').split(/[\s,#]+/).filter(t => /^[A-Za-z0-9_]{2,40}$/.test(t)).slice(0, 14);
const MIN_VIEWS = 1000;
// SCAN=profiles (manual run): the TikTok accounts the owner pasted on /leads (PROFILES = comma-separated handles,
// max 20), last 6 videos each, about $0.02 an account. Kept whatever their town or numbers: the owner picked them.
const PROFILES = String(process.env.PROFILES || '').split(/[\s,]+/).map(h => h.replace(/^@/, '')).filter(h => /^[A-Za-z0-9._]{2,24}$/.test(h)).slice(0, 20);
const TT_PER_PROFILE = 6;
// REUSE_RUN (manual, one-platform scans only): an Apify run id from an earlier scan's log ("TikTok: run XXXX started").
// Saves that run's results again without paying for a new scan, e.g. when the save failed. Apify keeps them ~7 days.
const REUSE_RUN = SCAN !== 'weekly' && /^[A-Za-z0-9]{8,24}$/.test(process.env.REUSE_RUN || '') ? process.env.REUSE_RUN : '';
const LIFESTYLE = /lifestyle|vlog|day in (my|the) life|things to do|date (night|idea)|staycation|getaway|hidden gem|must ?(try|visit)|weekend|\bspots?\b|foodie|food ?review|taste test|mukbang/i;

const DURBAN = /durban|\bdbn\b|kzn|kwazulu|umhlanga|umlazi|kwamashu|pinetown|ballito|amanzimtoti|westville|chatsworth|phoenix|morningside|florida ?road|berea|glenwood|ushaka|inanda|ntuzuma|clermont|hillcrest|durbs/i;
const FOOD = /\bmenu\b|kota|bunny ?chow|shisa ?nyama|shisanyama|braai|\bgrill|burger|wings|platter|combo|pizza|kitchen|eatery|restaurant|\bcaf[eé]\b|takeaway|take-away|delivery|order now|brunch|breakfast|lunch special|dinner|curry|biryani|seafood|steak|chesa ?nyama|dessert|bakery|food truck|mr ?d|uber ?eats/gi;
// Food bloggers / reviewers / influencers: worth knowing, but they're not the place itself.
const CREATOR = /\bugc\b|collab|creator|influencer|blogger|\bblog|\breviews?\b|lifestyle|foodie|food ?finder|explorer|journo|presenter/i;
// The account is itself a place people go to (its name says so): a venue lead, even when it posts events.
// A promoter brand ("Gqom Club Nights", "XYZ Events") is not a venue, even with a venue word in it.
const VENUE = /lounge|\bbar\b|\bpub\b|tavern|\bclub\b|nightclub|rooftop|\bvenue\b|shisa ?nyama|shisanyama|chesa ?nyama|\btshisa|beer ?garden|taphouse|tap ?room|brewery|\bcellar\b|\binn\b|hotel|bistro/i;
const PROMO = /events?\b|entertainment|\bent\b|productions?|promotions?|promoters?|presents|\bnights\b|\bsessions\b|\bfest/i;
const isVenue = a => { const n = `${a.name} ${a.handle}`.replace(/[_.]/g, ' '); return VENUE.test(n) && !PROMO.test(n); };
// Accounts that aren't going-out leads: property, jobs, car sales, politics/news, timeshares.
const NOT_FIT = /real ?estate|property|apartment|bedroom|\bremax\b|\bhiring\b|job alert|vacanc|recruit|apply now|coalition|politic|\bmk party\b|protest|demonstrat|timeshare|toyota|hilux|dealership|car sales|homeware|clothing|apparel|christian (cent|fellowship)|\bsalon\b|\bnails\b/i;
const VISIT = /\b(visited|tried|went to|hosted (us|me)|new fav|spot you need|my girls)\b/i;
const ORG = /promoter|organi[sz]er|organi[sz]ing|\bevents?\b|entertainment|productions?|presents|bookings?|tickets?|line[- ]?up|hosted by|early ?bird|pre-?sale|general access|\bvip\b|dress ?code|\bdj\b|festival|launch party|day party|all white/gi;
const EVENT_WORDS = /tickets?|entry|line[- ]?up|venue|doors open|rsvp|early ?bird|general access|\bvip\b|dress ?code|this (fri|sat|sun)|tonight|save the date|presents|\bR\s?\d{2,4}\b/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE = /(?:\+27[\s-]?|\b0)[1-8]\d[\s-]?\d{3}[\s-]?\d{4}\b/;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

const sleep = ms => new Promise(r => setTimeout(r, ms));
const count = (re, t) => (t.match(re) || []).length;
const sastToday = () => new Date(new Date().toLocaleString('en-US', { timeZone: 'Africa/Johannesburg' }).split(',')[0]);
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// The earliest event date in a caption that is today or later (and within ~4 months), else null.
// Understands "13 Dec", "13th December 2026", "Dec 13", "13/12", "13.12.26", and "this Saturday" /
// "tonight" / "tomorrow" relative to when it was posted.
function eventDate(text, postedAt) {
  const t = text.toLowerCase(), today = sastToday(), max = new Date(today.getTime() + 120 * 864e5);
  const posted = postedAt ? new Date(postedAt) : today, found = [];
  const add = (y, m, d) => {
    if (m < 0 || m > 11 || d < 1 || d > 31) return;
    const dt = new Date(y || posted.getFullYear(), m, d); // no year given: the next one after posting
    if (!y && dt < new Date(posted.getTime() - 2 * 864e5)) dt.setFullYear(dt.getFullYear() + 1);
    found.push(dt);
  };
  const mon = '(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*';
  let m;
  const r1 = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${mon}\\.?(?:\\s+(\\d{4}))?`, 'g');
  while ((m = r1.exec(t))) add(m[3] ? +m[3] : 0, MONTHS.indexOf(m[2]), +m[1]);
  const r2 = new RegExp(`\\b${mon}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`, 'g');
  while ((m = r2.exec(t))) add(m[3] ? +m[3] : 0, MONTHS.indexOf(m[1]), +m[2]);
  const r3 = /\b(\d{1,2})[/.](\d{1,2})(?:[/.](\d{2,4}))?\b/g;
  while ((m = r3.exec(t))) { const y = m[3] ? (m[3].length === 2 ? 2000 + +m[3] : +m[3]) : 0; add(y, +m[2] - 1, +m[1]); }
  const base = new Date(posted.getFullYear(), posted.getMonth(), posted.getDate());
  if (/\btonight\b/.test(t)) found.push(base);
  if (/\btomorrow\b/.test(t)) found.push(new Date(base.getTime() + 864e5));
  const r4 = /\bthis (sun|mon|tue|wed|thu|fri|sat)[a-z]*/g;
  while ((m = r4.exec(t))) { const diff = (DAYS.indexOf(m[1]) - base.getDay() + 7) % 7; found.push(new Date(base.getTime() + diff * 864e5)); }
  const ok = found.filter(d => d >= today && d <= max).sort((a, b) => a - b);
  return ok.length ? iso(ok[0]) : null;
}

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

// Start an Apify scraper, wait (max 20 min) and return its results. A failure on one platform
// doesn't stop the other.
async function run(label, actor, input) {
  try {
    const { data: started } = REUSE_RUN ? await apify(`/actor-runs/${REUSE_RUN}`) : await apify(`/acts/${actor}/runs`, input);
    console.log(`${label}: run ${started.id} ${REUSE_RUN ? 'reused (no new cost)' : 'started'}`);
    const end = Date.now() + 20 * 60e3;
    let st = started;
    while (!['SUCCEEDED', 'FAILED', 'ABORTED', 'TIMED-OUT'].includes(st.status) && Date.now() < end) {
      await sleep(15e3);
      st = (await apify(`/actor-runs/${started.id}`)).data;
    }
    console.log(`${label}: ${st.status}, cost $${(st.usageTotalUsd || 0).toFixed(3)}`);
    if (st.status !== 'SUCCEEDED') return [];
    const r = await fetch(`https://api.apify.com/v2/datasets/${st.defaultDatasetId}/items?clean=true&format=json`, { headers: { Authorization: 'Bearer ' + APIFY_TOKEN } });
    return r.ok ? r.json() : [];
  } catch (e) {
    console.error(`${label}: ${e.message}`);
    return [];
  }
}

// One shape for both platforms.
function igPost(p) {
  if (!p || !p.ownerUsername) return null;
  return {
    platform: 'instagram', handle: p.ownerUsername, name: p.ownerFullName || p.ownerUsername, bio: '', followers: null, link: null,
    caption: p.caption || '', tags: (p.hashtags || []).join(' '), place: p.locationName || '', url: p.url, at: p.timestamp,
  };
}
function ttPost(v) {
  const a = v && v.authorMeta;
  if (!a || !a.name) return null;
  return {
    platform: 'tiktok', handle: a.name, name: a.nickName || a.name, bio: a.signature || '', followers: typeof a.fans === 'number' ? a.fans : null,
    views: typeof v.playCount === 'number' ? v.playCount : null,
    link: (a.bioLink && (a.bioLink.link || a.bioLink)) || null, caption: v.text || '', tags: (v.hashtags || []).map(h => h.name || h).join(' '),
    place: (v.locationMeta && (v.locationMeta.locationName || v.locationMeta.city)) || '', url: v.webVideoUrl, at: v.createTimeISO,
  };
}

// Group posts by account and decide what kind of lead it is (or drop it).
const fmtN = n => n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, '') + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, '') + 'k' : String(n);
// opts.creators: TikTok creator scan (views gate, lifestyle accounts count as creators).
// opts.manual: accounts the owner pasted (no town, fit or views gate; default category creator).
function leadsFrom(posts, opts = {}) {
  const by = new Map();
  for (const p of posts) {
    if (!p || !p.url) continue;
    const key = p.platform + ':' + p.handle.toLowerCase();
    if (!by.has(key)) by.set(key, []);
    by.get(key).push(p);
  }
  const out = [];
  for (const list of by.values()) {
    const a = list[0], all = list.map(p => `${p.caption} ${p.tags} ${p.place}`).join(' \n ');
    const text = `${a.name} ${a.handle} ${a.bio} ${all}`;
    const plays = list.map(p => p.views).filter(n => typeof n === 'number').sort((x, y) => y - x);
    const best = plays.length ? plays[0] : null;
    if (!opts.manual) {
      if (!DURBAN.test(text)) continue;
      if (NOT_FIT.test(`${a.name} ${a.handle}`) || list.every(p => NOT_FIT.test(p.caption))) continue;
      if (opts.creators && !(best > MIN_VIEWS)) continue;
    }
    const food = count(FOOD, `${a.name} ${a.handle} ${a.bio} ${all}`), org = count(ORG, `${a.name} ${a.handle} ${a.bio} ${all}`);
    let ev = null, evPost = null;
    for (const p of list) {
      if (!EVENT_WORDS.test(p.caption)) continue;
      const d = eventDate(p.caption, p.at);
      if (d && (!ev || d < ev)) { ev = d; evPost = p; }
    }
    let category = null;
    if (food >= 2 && food >= org) category = 'food';
    else if (org >= 3 || (ev && org >= 2)) category = 'event_organizer';
    else if (ev) category = 'event';
    if (!category && (opts.manual || (opts.creators && (CREATOR.test(text) || LIFESTYLE.test(text))))) category = 'creator';
    if (!category) continue;
    if ((category === 'event_organizer' || category === 'event') && isVenue(a)) category = 'venue';
    // A review of someone else's place is a creator lead, not a food place.
    if ((category === 'food' || !ev) && (CREATOR.test(`${a.name} ${a.handle} ${a.bio}`) ||
        (category === 'food' && list.every(p => VISIT.test(p.caption))))) category = 'creator';
    const show = evPost || list.slice().sort((x, y) => String(y.at).localeCompare(String(x.at)))[0];
    const contact = `${a.bio} ${list.map(p => p.caption).join(' ')}`;
    const score = Math.min(100, Math.round(
      (ev ? 30 : 0) + Math.min(Math.max(food, org) * 6, 30) +
      (EMAIL.test(contact) || PHONE.test(contact) ? 15 : 0) + (list.length - 1) * 5 +
      (a.followers ? Math.min(Math.log10(a.followers + 1) * 5, 20) : 0) +
      (best ? Math.min(Math.log10(best + 1) * 4, 20) : 0)));
    const viewsLine = plays.length ? `Views: best ${fmtN(best)}, typical ${fmtN(plays[Math.floor(plays.length / 2)])} (${plays.length} video${plays.length > 1 ? 's' : ''} seen)\n` : '';
    out.push({
      name: a.name.slice(0, 120),
      category,
      city: 'Durban', province: 'KZN',
      instagram: a.platform === 'instagram' ? a.handle : null,
      tiktok: a.platform === 'tiktok' ? a.handle : null,
      website: a.link && /^https?:\/\//.test(a.link) ? a.link : null,
      email: (contact.match(EMAIL) || [null])[0],
      phone: (contact.match(PHONE) || [null])[0],
      follower_count: a.followers,
      description: (viewsLine + (a.bio ? a.bio.trim() + '\n\n' : '') + 'Post: ' + show.caption.replace(/\s+/g, ' ').trim()).slice(0, 900),
      post_url: show.url,
      event_date: ev,
      source: a.platform,
      status: 'new',
      score,
    });
  }
  return out;
}

// New accounts are added. Known ones only get their latest upcoming event (if it's newer and the
// owner hasn't started on the lead yet), so nothing they've worked on is overwritten.
async function save(leads, refresh) {
  let added = 0, updated = 0, same = 0;
  for (const l of leads) {
    const col = l.instagram ? 'instagram' : 'tiktok', handle = l[col];
    const { data: old } = await sb.from('scraped_leads').select('id,status,event_date,email').ilike(col, handle).maybeSingle();
    if (!old) {
      const { error } = await sb.from('scraped_leads').insert(l);
      if (error) { if (error.code === '23505') same++; else console.error('insert', handle, error.message); }
      else added++;
    } else if (refresh && old.status === 'new') {
      // TikTok scans: fresh followers + views on leads nobody has started on yet
      const { error } = await sb.from('scraped_leads').update({ follower_count: l.follower_count, description: l.description, post_url: l.post_url, score: l.score, ...(l.email && !old.email ? { email: l.email } : {}), updated_at: new Date().toISOString() }).eq('id', old.id);
      if (error) console.error('update', handle, error.message); else updated++;
    } else if (old.status === 'new' && l.event_date && (!old.event_date || l.event_date > old.event_date)) {
      const { error } = await sb.from('scraped_leads').update({ event_date: l.event_date, post_url: l.post_url, description: l.description, updated_at: new Date().toISOString() }).eq('id', old.id);
      if (error) console.error('update', handle, error.message); else updated++;
    } else same++;
  }
  return { added, updated, same };
}

if (require.main !== module) { module.exports = { eventDate, leadsFrom }; return; }

(async () => {
  const more = SCAN === 'instagram', ttOnly = SCAN === 'tiktok' || SCAN === 'profiles';
  console.log(`scan: ${SCAN}`);
  if (SCAN === 'profiles' && !PROFILES.length) { console.error('No TikTok accounts given (PROFILES)'); process.exit(1); }
  const TT_OPTS = { shouldDownloadVideos: false, shouldDownloadCovers: false, shouldDownloadAvatars: false };
  const ttInput = SCAN === 'tiktok' ? { hashtags: TAGS.length ? TAGS : TT_TAGS_CREATORS, resultsPerPage: TT_PER_TAG_CREATORS, ...TT_OPTS }
    : SCAN === 'profiles' ? { profiles: PROFILES, resultsPerPage: TT_PER_PROFILE, ...TT_OPTS }
    : { hashtags: TT_TAGS, resultsPerPage: TT_PER_TAG, ...TT_OPTS };
  const [ig, tt] = await Promise.all([
    ttOnly ? [] : run('Instagram', 'apify~instagram-hashtag-scraper', more
      ? { hashtags: IG_TAGS_MORE, resultsType: 'posts', resultsLimit: IG_PER_TAG_MORE }
      : { hashtags: IG_TAGS, resultsType: 'posts', resultsLimit: IG_PER_TAG }),
    more ? [] : run('TikTok', 'clockworks~tiktok-scraper', ttInput),
  ]);
  const posts = [...ig.map(igPost), ...tt.map(ttPost)].filter(Boolean);
  const leads = leadsFrom(posts, { creators: SCAN === 'tiktok', manual: SCAN === 'profiles' });
  const kinds = leads.reduce((m, l) => (m[l.category] = (m[l.category] || 0) + 1, m), {});
  console.log(`posts: instagram ${ig.length}, tiktok ${tt.length} -> leads ${leads.length} ${JSON.stringify(kinds)}`);
  // No email in the bio: try their link in bio (Linktree, own site) for a public contact email.
  const look = leads.filter(l => !l.email && l.website);
  for (let i = 0; i < look.length; i += 6) {
    await Promise.all(look.slice(i, i + 6).map(async l => { const e = await emailFromSite(l.website); if (e) { l.email = e; l.description = `Email from their link in bio.\n${l.description}`.slice(0, 900); } }));
  }
  console.log(`link in bio: ${look.length} checked, ${look.filter(l => l.email).length} emails found`);
  const r = await save(leads, ttOnly);
  console.log(`saved: ${r.added} new, ${r.updated} updated with a newer event, ${r.same} already known`);
  if (!ig.length && !tt.length) process.exit(1); // both platforms failed: show the run as failed
})();
