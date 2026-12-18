const { createClient } = require('@supabase/supabase-js');
const crypto = require('crypto');
const { sendOrderEmail, unsubToken } = require('../lib/email');
const { queueEmail } = require('../lib/email-queue');
const { rateLimit, rateLimited, captureError, corsHeaders, signQr, verifyQr, validate, flagEnabled, geocodeSA, geocodeCandidates, DROP_MOVES, DROP_TRACK, dropResults, dropVisitCounts, notifyDropPartner, notifyDropCreator } = require('../lib/shared');
const { syncTicketPurchase, syncBusinessRegistration, deleteContact } = require('../lib/hubspot');
const { seoPages } = require('../lib/seo-pages');
const { SA_BANK_CODES } = require('../lib/payouts');
// Same shape as the DB checks on events/promotions URLs (db/safe_ids_and_urls.sql).
const SAFE_URL = /^https?:\/\/[^"'<>\s]+$/;
// POPIA/GDPR: a buyer only goes to the HubSpot CRM when they opted in to marketing.
async function marketingConsent(userId) {
  if (!userId) return false;
  const { data } = await sb().from('profiles').select('marketing_opt_in').eq('id', userId).maybeSingle();
  return data?.marketing_opt_in === true;
}

const SUPA_URL  = process.env.SUPABASE_URL  || 'https://cjzewfvtdayjgjdpdmln.supabase.co';
const SUPA_ANON = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImNqemV3ZnZ0ZGF5amdqZHBkbWxuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU4NTg0MjYsImV4cCI6MjA5MTQzNDQyNn0.KQ80RmaB6cfA0dkcT-pdTe53fwyUrrIBeVJtToWF_Mk';
const SUPA_SVC  = process.env.SUPABASE_SERVICE_KEY || SUPA_ANON;

const sb = () => createClient(SUPA_URL, SUPA_SVC,
  { auth: { autoRefreshToken: false, persistSession: false } }
);

// User-scoped client: passes the caller's JWT so auth.uid() works in RLS.
// Use this for INSERT/UPDATE/DELETE on tables where RLS depends on auth.uid().
// Falls back to service-role client if no token (and SVC key may also be missing).
const sbAs = (token) => {
  if (!token) return sb();
  return createClient(SUPA_URL, SUPA_ANON, {
    global: { headers: { Authorization: 'Bearer ' + token } },
    auth: { autoRefreshToken: false, persistSession: false }
  });
};

const tokenFrom = (req) => (req.headers.authorization || '').replace('Bearer ', '').trim();

const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY || '';
const PAYSTACK_BASE   = 'https://api.paystack.co';

// SA bank name → Paystack clearing code (shared with the payout job)


async function paystackPost(path, body) {
  const https = require('https');
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const opts = {
      hostname: 'api.paystack.co',
      path,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${PAYSTACK_SECRET}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      },
    };
    const r = https.request(opts, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { resolve({}); } });
    });
    r.on('error', reject);
    r.write(payload);
    r.end();
  });
}

async function paystackGet(path) {
  const https = require('https');
  return new Promise((resolve, reject) => {
    const opts = {
      hostname: 'api.paystack.co',
      path,
      method: 'GET',
      headers: { Authorization: `Bearer ${PAYSTACK_SECRET}` },
    };
    const r = https.request(opts, res => {
      let d = '';
      res.on('data', c => d += c);
      res.on('end', () => { try { resolve(JSON.parse(d)); } catch(e) { resolve({}); } });
    });
    r.on('error', reject);
    r.end();
  });
}

// Shared payment verifier — retries up to 3× on transient failures.
// Returns { ok, pd, reason } so both /ticket/confirm and /payments/webhook
// use identical verification logic and can never drift out of sync.
async function verifyPaystackTx(ref, expectedZAR) {
  let pd = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const vr = await paystackGet(`/transaction/verify/${encodeURIComponent(ref)}`);
      pd = vr?.data || null;
      if (pd) break;
    } catch (e) {
      console.error(`[paystack/verify] attempt ${attempt} failed:`, e.message);
      if (attempt < 3) await new Promise(r => setTimeout(r, attempt * 1000));
    }
  }
  if (!pd || pd.status !== 'success') return { ok: false, pd, reason: 'Payment not verified by Paystack' };
  const expectedKobo = Math.round(expectedZAR * 100);
  if (pd.currency !== 'ZAR') return { ok: false, pd, reason: `Wrong currency: ${pd.currency}` };
  if ((pd.amount || 0) < expectedKobo) return { ok: false, pd, reason: `Amount mismatch: got ${pd.amount} kobo, expected ${expectedKobo}` };
  return { ok: true, pd, reason: null };
}

// No payment provider (4 Dec 2026): bank details are neither stored nor sent to Paystack
// while payments are off. Copies the body without them; business_name is kept (it names the business).
async function _noBankUnlessLive(body) {
  if (await flagEnabled('paystack_live')) return body;
  const { bank_name, account_number, ...rest } = body || {};
  return rest;
}

async function createPaystackSubaccount(businessName, bankName, accountNumber, email) {
  if (!PAYSTACK_SECRET || PAYSTACK_SECRET === '') return null;
  const bankCode = SA_BANK_CODES[bankName] || '';
  if (!bankCode || !accountNumber || !businessName) return null;
  try {
    const res = await paystackPost('/subaccount', {
      business_name: businessName,
      settlement_bank: bankCode,
      account_number: accountNumber,
      percentage_charge: 0,
      primary_contact_email: email,
    });
    return res?.data?.subaccount_code || null;
  } catch(e) {
    console.error('[paystack/subaccount]', e.message);
    return null;
  }
}

function haverBox(lat, lon, km) {
  const R = 111, d = km / R, dl = km / (R * Math.cos(lat * Math.PI / 180));
  return { minLat: lat - d, maxLat: lat + d, minLon: lon - dl, maxLon: lon + dl };
}

// Fan posts (photo or text), "I'm here" check-ins: regular users must be within 150 m of an
// active business or of the venue of an active event dated today (SA time; yesterday's
// events too until 06:00, for late nights). Roles below post from anywhere.
// The user's coordinates are only used for this check — never stored.
// 16 Dec 2026: owner set 150 m (was 300 m). The phone's GPS accuracy (metres, from the request
// body) earns up to 50 m of credit: a place counts when distance - min(accuracy, 50) <= 150.
const PHOTO_RADIUS_M = 150;
// Drop visit codes can be counted once the video is approved (db/drops.sql drop_visits).
const DROP_VISIT_OPEN = ['APPROVED', 'POSTED', 'COMPLETED'];
const MAX_GPS_CREDIT_M = 50;
function gpsCredit(accuracy) {
  return Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= 5000 ? Math.min(accuracy, MAX_GPS_CREDIT_M) : 0;
}
const MAX_POST_PHOTOS = 5;

// Fan posts may only show photos uploaded to our post-images bucket: one URL or a JSON
// array of up to 5, in the poster's own folder (`keep` = URLs already on the post, allowed as
// they are). Returns the cleaned value (string), null for none, or false if invalid.
function cleanPostPhotos(image_url, uid, keep = new Set()) {
  if (image_url == null || image_url === '') return null;
  let list = image_url;
  if (typeof list === 'string') {
    if (list.trim().startsWith('[')) { try { list = JSON.parse(list); } catch { return false; } }
    else list = [list];
  }
  if (!Array.isArray(list) || !list.length || list.length > MAX_POST_PHOTOS) return false;
  const origin = new URL(SUPA_URL).origin;
  const own = new RegExp('^/storage/v1/object/public/post-images/' + String(uid).replace(/[^A-Za-z0-9-]/g, '') + '/[A-Za-z0-9._-]+$');
  const ok = u => {
    if (keep.has(u)) return true;
    if (typeof u !== 'string' || u.length > 500) return false;
    try { const x = new URL(u); return x.origin === origin && !x.search && !x.hash && own.test(x.pathname) && !x.pathname.includes('..') && u === x.href; }
    catch { return false; }
  };
  if (!list.every(ok)) return false;
  return list.length === 1 ? list[0] : JSON.stringify(list);
}
const photoList = v => { if (!v) return []; try { const a = JSON.parse(v); if (Array.isArray(a)) return a; } catch {} return [v]; };

// Tickets only for live, approved events that haven't passed (SA date)
function ticketsOnSale(ev) {
  const todaySA = new Date(Date.now() + 2 * 3600000).toISOString().slice(0, 10);
  return ev.is_active !== false && ev.approved === true && (!ev.date_local || String(ev.date_local) >= todaySA);
}

// Exempt only roles that are backed by something real: users can set their own role
// to business/organizer, so require an owned listing / at least one event.
async function postsFromAnywhere(userId, role) {
  if (role === 'admin') return true;
  if (role === 'business') {
    const { count } = await sb().from('businesses').select('id', { count: 'exact', head: true }).eq('owner_id', userId).eq('is_active', true);
    return (count || 0) > 0;
  }
  if (role === 'organizer') {
    // Only events an admin approved — creating an unapproved event mustn't unlock the exemption
    const { count } = await sb().from('events').select('id', { count: 'exact', head: true }).eq('organiser_id', userId).eq('approved', true).eq('is_active', true);
    return (count || 0) > 0;
  }
  return false;
}

// The verified place tag for a photo post: the chosen nearby event, else the nearest
// event, else the nearest business. Client-typed place names are not trusted.
function placeTag(places, eventId) {
  const ev = eventId ? places.events.find(e => String(e.id) === String(eventId)) : places.events[0];
  if (ev) return { event_id: ev.id, event_name: ev.name };
  return { event_id: null, event_name: places.businesses[0]?.name || null };
}

function distanceM(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2 +
    Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 2 * 6371000 * Math.asin(Math.sqrt(a));
}

// Quicket events (qkt_<n>) aren't rows in `events`; quicket-proxy keeps the list in
// quicket_cache (service role only). Kept 10 min per instance, like Lumi's copy.
let _qktCache = { at: 0, events: [] };
async function quicketCached() {
  if (Date.now() - _qktCache.at < 10 * 60e3) return _qktCache.events;
  const { data, error } = await sb().from('quicket_cache').select('events').eq('key', 'all').maybeSingle();
  if (error) { console.error('[posts] quicket cache:', error.message); return _qktCache.events; }
  _qktCache = { at: Date.now(), events: Array.isArray(data?.events) ? data.events : [] };
  return _qktCache.events;
}

async function findNearbyPlaces(lat, lon, credit = 0) {
  const b = haverBox(lat, lon, (PHOTO_RADIUS_M + credit) / 1000); // R=111 km/deg → box slightly wider than the radius
  const saDay = (daysAgo) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' })
    .format(new Date(Date.now() - daysAgo * 86400000)); // SA has no DST
  const lateNight = new Date(Date.now() + 2 * 3600000).getUTCHours() < 6;   // before 06:00 SA: last night's events still count
  const from = saDay(lateNight ? 1 : 0), to = saDay(0);
  const [ev, biz, qkt] = await Promise.all([
    sb().from('events').select('id,name,venue_name,venue_lat,venue_lon').eq('is_active', true).eq('approved', true)
      .gte('date_local', from).lte('date_local', to)
      .gte('venue_lat', b.minLat).lte('venue_lat', b.maxLat)
      .gte('venue_lon', b.minLon).lte('venue_lon', b.maxLon),
    sb().from('businesses').select('id,name,category,lat,lon').eq('is_active', true)
      .gte('lat', b.minLat).lte('lat', b.maxLat)
      .gte('lon', b.minLon).lte('lon', b.maxLon),
    quicketCached(),
  ]);
  if (ev.error || biz.error) throw new Error((ev.error || biz.error).message);
  const near = (rows, la, lo) => (rows || [])
    .map(r => ({ ...r, dist_m: distanceM(lat, lon, r[la], r[lo]) }))
    .filter(r => r.dist_m - credit <= PHOTO_RADIUS_M)
    .sort((x, y) => x.dist_m - y.dist_m);
  // Quicket events today, unless the same event is already on Pulsefy (same name)
  const ours = new Set((ev.data || []).map(e => String(e.name).trim().toLowerCase()));
  const qktToday = qkt.filter(e => e.date_local >= from && e.date_local <= to && e.venue_lat != null
    && e.venue_lat >= b.minLat && e.venue_lat <= b.maxLat && e.venue_lon >= b.minLon && e.venue_lon <= b.maxLon
    && !ours.has(String(e.name).trim().toLowerCase()))
    .map(e => ({ id: e.id, name: e.name, venue_name: e.venue_name || null, venue_city: e.venue_city || null, venue_lat: e.venue_lat, venue_lon: e.venue_lon }));
  return {
    events: near([...(ev.data || []), ...qktToday], 'venue_lat', 'venue_lon'),
    businesses: near(biz.data, 'lat', 'lon'),
  };
}

// Explored-map visit for a verified nearby place (an entry of findNearbyPlaces' events, or a
// business id). Quicket events go through record_quicket_visit with the pin from the list.
function recordVisit(userId, ev, businessId, source) {
  if (ev && String(ev.id).startsWith('qkt_')) {
    return sb().rpc('record_quicket_visit', {
      p_user: userId, p_id: ev.id, p_name: ev.name, p_venue: ev.venue_name || null, p_city: ev.venue_city || null,
      p_lat: ev.venue_lat, p_lon: ev.venue_lon, p_source: source,
    });
  }
  return sb().rpc('record_place_visit', {
    p_user: userId, p_event_id: ev ? ev.id : null, p_business_id: ev ? null : (businessId || null), p_source: source,
  });
}

// Shared by POST /posts and PATCH /posts/:id → { reject: {status, body} } or { places }
async function checkPhotoLocation(body) {
  const { lat, lon, accuracy } = body || {};
  if (typeof lat !== 'number' || typeof lon !== 'number' || !(lat >= -35 && lat <= -22 && lon >= 16 && lon <= 33)) {
    return { reject: { status: 400, body: { error: 'LOCATION_REQUIRED', message: "Turn on location so we can check you're at the venue." } } };
  }
  const places = await findNearbyPlaces(lat, lon, gpsCredit(accuracy));
  if (!places.events.length && !places.businesses.length) {
    return { reject: { status: 403, body: { error: 'NOT_AT_VENUE', message: "You can only post when you're at an event or place listed on Pulsefy (within 150 m)." } } };
  }
  return { places };
}

// Drops (db/drops.sql): what a creator sees of the place = public facts only (never the owner,
// contacts or pin). `rows` carry business_id/event_id, which are swapped for `place`.
async function dropPlaces(rows) {
  const ids = k => [...new Set(rows.map(d => d[k]).filter(Boolean))];
  const [bz, ev] = await Promise.all([
    ids('business_id').length ? sb().from('businesses').select('id,name,city').in('id', ids('business_id')) : { data: [] },
    ids('event_id').length ? sb().from('events').select('id,name,date_local,venue_name,venue_city').in('id', ids('event_id')) : { data: [] },
  ]);
  if (bz.error || ev.error) throw new Error((bz.error || ev.error).message);
  const bm = new Map((bz.data || []).map(b => [b.id, { name: b.name, city: b.city || null }]));
  const em = new Map((ev.data || []).map(e => [e.id, { name: e.name, date: e.date_local || null, venue: e.venue_name || null, city: e.venue_city || null }]));
  return rows.map(({ business_id, event_id, ...d }) => ({ ...d, place: (business_id ? bm.get(business_id) : em.get(event_id)) || null }));
}

async function verifyToken(token) {
  if (!token) return null;
  try {
    const userSb = createClient(SUPA_URL, SUPA_ANON,
      { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: { user } } = await userSb.auth.getUser(token);
    if (!user) return null;
    // Suspended accounts lose API access everywhere, same as authUser().
    const { data: prof } = await sb().from('profiles').select('suspended').eq('id', user.id).maybeSingle();
    return prof?.suspended ? null : user;
  } catch { return null; }
}

// Privacy: ids of followers-only authors whose posts viewerId (null = anon)
// may NOT see — i.e. not themselves and not someone they follow. These routes
// use the service role, so this is the only guard (RLS mirrors it for clients).
async function hiddenAuthorIds(viewerId) {
  const { data: priv } = await sb().from('profiles').select('id').eq('profile_visibility', 'followers');
  const ids = (priv || []).map(r => r.id).filter(id => id !== viewerId);
  if (!ids.length || !viewerId) return ids;
  const { data: fws } = await sb().from('follows').select('following_id')
    .eq('follower_id', viewerId).in('following_id', ids);
  const followed = new Set((fws || []).map(f => f.following_id));
  return ids.filter(id => !followed.has(id));
}

async function isFollowing(viewerId, ownerId) {
  if (!viewerId) return false;
  const { data: f } = await sb().from('follows').select('follower_id')
    .eq('follower_id', viewerId).eq('following_id', ownerId).maybeSingle();
  return !!f;
}

// Can viewerId see post postId? (false only for a followers-only author's post)
async function canSeePost(postId, viewerId) {
  const { data: post } = await sb().from('posts').select('user_id').eq('id', postId).maybeSingle();
  if (!post?.user_id || post.user_id === viewerId) return true;
  const { data: owner } = await sb().from('profiles').select('profile_visibility').eq('id', post.user_id).maybeSingle();
  return owner?.profile_visibility !== 'followers' || await isFollowing(viewerId, post.user_id);
}

// Privacy: returns the 403 message if viewerId (null = anon) may not comment
// on post postId under the owner's comment_permission, else null.
async function postCommentBlock(postId, viewerId) {
  const { data: post } = await sb().from('posts').select('user_id').eq('id', postId).maybeSingle();
  if (!post?.user_id || post.user_id === viewerId) return null;
  const { data: owner } = await sb().from('profiles').select('comment_permission,profile_visibility').eq('id', post.user_id).maybeSingle();
  const follows = await isFollowing(viewerId, post.user_id);
  if (owner?.profile_visibility === 'followers' && !follows) return 'Only followers can comment on this post.';
  const perm = owner?.comment_permission || 'everyone';
  if (perm === 'nobody') return 'Comments are turned off for this post.';
  if (perm === 'followers' && !follows) return 'Only followers can comment on this post.';
  return null;
}

async function authUser(req) {
  const token = tokenFrom(req);
  if (!token) return null;
  try {
    const userSb = createClient(SUPA_URL, SUPA_ANON,
      { auth: { autoRefreshToken: false, persistSession: false } });
    const { data: { user }, error } = await userSb.auth.getUser(token);
    if (error || !user) return null;
    const { data: profile } = await sb().from('profiles').select('*').eq('id', user.id).single();
    if (profile?.suspended) return null;
    return { user, profile: profile || { id: user.id, role: 'user' } };
  } catch(e) {
    return null;
  }
}

async function logAdminAction(adminId, adminName, actionType, targetId, targetName, details) {
  try {
    await sb().from('admin_activity_log').insert({
      admin_id: adminId, admin_name: adminName || 'Admin',
      action_type: actionType, target_id: String(targetId || ''),
      target_name: targetName || null, details: details || null,
    });
  } catch(e) { /* non-fatal */ }
}

/* ─── Quicket — shared by GET /quicket-events and the SEO pages (lib/seo-pages.js) ─── */
const QUICKET_KEY = process.env.QUICKET_API_KEY || '7f03069e38b5802980c9ca620dd14dff';

// Quicket category/keyword → Pulsefy genre
const QUICKET_GENRE_MAP = {
  music:'house', concert:'house', live:'live',
  amapiano:'amapiano', gqom:'gqom',
  'hip-hop':'hiphop', hiphop:'hiphop', hip_hop:'hiphop', rap:'hiphop',
  house:'house', afrobeats:'afrobeats', afrohouse:'afrohouse',
  rock:'rock', gospel:'gospel', jazz:'jazz',
  maskandi:'maskandi', kwaito:'kwaito',
  reggae:'reggae', soul:'soul', rnb:'rnb',
  comedy:'comedy', sport:'sport', sports:'sport',
  festival:'festival', nightlife:'nightlife',
  theatre:'theatre', theater:'theatre',
  outdoor:'outdoor', adventure:'outdoor', hiking:'outdoor', camping:'outdoor',
  ceremonies:'ceremonies', ceremony:'ceremonies', wedding:'ceremonies',
  workshop:'workshop', course:'workshop', training:'workshop', class:'workshop', seminar:'workshop',
  food:'food', cuisine:'food', dining:'food', tasting:'food', shisanyama:'shisanyama',
  cultural:'cultural', heritage:'cultural', traditional:'cultural',
  business:'business', conference:'business', networking:'business', expo:'business',
  fashion:'fashion', style:'fashion',
  wellness:'wellness', yoga:'wellness', fitness:'wellness', meditation:'wellness', health:'wellness',
  art:'art', exhibition:'art', gallery:'art',
  market:'market', flea:'market', craft:'market',
  kids:'kids', family:'kids', children:'kids',
  charity:'charity', fundraiser:'charity', cause:'charity',
  technology:'tech', tech:'tech',
  film:'film', movie:'film', cinema:'film',
  dance:'dance', ballet:'dance',
};

const QUICKET_PAGES_PER_CITY = 2;
const QUICKET_PAGE_SIZE      = 50;

async function quicketFetch(fetchCity, page, genre) {
  // usertoken must be a query param, not a header
  const params = new URLSearchParams({
    usertoken: QUICKET_KEY,
    pagesize:  String(QUICKET_PAGE_SIZE),
    page:      String(page),
    location:  fetchCity,
    country:   'ZA',
    startDate: new Date().toISOString().split('T')[0],
  });
  if (genre !== 'all') params.append('search', genre);

  try {
    const resp = await fetch(`https://api.quicket.co.za/api/events?${params}`, {
      headers: { 'Accept': 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      const body = await resp.text().catch(() => '');
      console.warn(`[Quicket] ${fetchCity} p${page} → HTTP ${resp.status}`, body.slice(0, 200));
      return [];
    }
    const json = await resp.json();
    const rows = json?.data || json?.events || json?.results || (Array.isArray(json) ? json : []);
    console.log(`[Quicket] ${fetchCity} p${page} → ${rows.length} events`);
    return rows;
  } catch(e) {
    console.warn(`[Quicket] ${fetchCity} p${page} fetch error: ${e.message}`);
    return [];
  }
}

function normalizeQuicket(item, fetchCity) {
  const id         = item.id || item.event_id || item.EventId;
  const title      = item.title || item.name || item.EventName;
  const venue      = item.venue?.name || item.venueName || item.venue_name || item.Venue || '';
  const cityVal    = item.venue?.city || item.city || item.venueCity || fetchCity;
  const start      = item.startDate || item.start_date || item.StartDate || item.date_local;
  const image      = item.imageUrl || item.image_url || item.bannerUrl || item.banner_url || null;
  const desc       = item.description || item.shortDescription || item.short_description || null;
  const url_       = item.url || item.eventUrl || item.event_url || `https://www.quicket.co.za/events/${id}`;
  const priceRaw   = item.minPrice ?? item.min_price ?? item.ticketMinPrice ?? item.price_min ?? 0;
  const catRaw     = (item.category || item.categories?.[0]?.name || item.genre || '').toLowerCase().replace(/\s+/g, '');
  const mappedGenre = QUICKET_GENRE_MAP[catRaw] || (catRaw || 'other');
  const lat        = parseFloat(item.venue?.latitude  || item.latitude  || item.lat  || 0) || null;
  const lon        = parseFloat(item.venue?.longitude || item.longitude || item.lon || 0) || null;
  const priceNum   = typeof priceRaw === 'number' ? priceRaw : parseFloat(priceRaw) || 0;

  if (!id || !title || !start) return null;

  return {
    id:            `qkt_${id}`,
    name:          title,
    date_local:    start,
    venue_name:    venue,
    venue_city:    cityVal,
    venue_lat:     lat,
    venue_lon:     lon,
    price_min:     priceNum,
    is_free:       priceNum === 0 || priceRaw === 'Free' || priceRaw === 'free',
    // SEO pages: only claim 'Free' when Quicket actually said so (missing price defaults to 0)
    price_known:   (item.minPrice ?? item.min_price ?? item.ticketMinPrice ?? item.price_min) != null,
    image_url:     image,
    genre:         mappedGenre,
    description:   desc,
    external_url:  url_,
    source:        'quicket',
    is_active:     true,
    organiser_name: item.organiser?.name || item.organiserName || item.organizer || null,
  };
}

// QUICKET_PAGES_PER_CITY pages per city, normalized, deduped by id (first wins).
async function fetchQuicketEvents(citiesToFetch, genre = 'all') {
  const tasks = [];
  for (const c of citiesToFetch) {
    for (let p = 1; p <= QUICKET_PAGES_PER_CITY; p++) {
      tasks.push(quicketFetch(c, p, genre).then(items => items.map(i => normalizeQuicket(i, c)).filter(Boolean)));
    }
  }
  const batches = await Promise.all(tasks);
  const seen = new Set();
  const events = [];
  for (const batch of batches) {
    for (const ev of batch) {
      if (seen.has(ev.id)) continue;
      seen.add(ev.id);
      events.push(ev);
    }
  }
  return events;
}

// Page-view counting for the admin Visitors tab (db/page_views.sql, db/page_views_details.sql). Returns the
// row to insert, or null to drop it. Random per-device id only; no IP, no account, no raw user agent (only
// the OS/browser name read from it). Bots and unknown pages are dropped. Rows with `action` are in-app steps.
const TRACK_BOT = /bot|crawl|spider|headless|lighthouse|preview|facebookexternalhit|slurp|whatsapp|python|curl|wget/i;
const TRACK_PAGES = /^\/(signin|create-account|privacy|terms|(durban|johannesburg|cape-town)(\/[a-z-]{1,30})?)?$/;
// Browsing only. Likes, RSVPs, saves and follows are not recorded: the Likes tab names who did them,
// so their times could tie an anonymous visitor to an account. get_tickets = tapped an event's link to
// the ticket seller (db/ticket_taps.sql; admin Visitors shows taps per event).
// drop = a visit or tap that came through a Drop (target '<drop id>:view|pin|directions|tickets'; Drop results).
const TRACK_ACTIONS = ['tab', 'open_event', 'open_place', 'search', 'lumi', 'share', 'signup_click', 'get_tickets', 'drop'];
function trackOs(ua) {
  if (/HarmonyOS|OpenHarmony/.test(ua)) return 'HarmonyOS';
  if (/Android/.test(ua)) return 'Android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
  if (/CrOS/.test(ua)) return 'ChromeOS';
  if (/Windows/.test(ua)) return 'Windows';
  if (/Macintosh|Mac OS X/.test(ua)) return 'macOS';
  if (/Linux/.test(ua)) return 'Linux';
  return 'Other';
}
function trackBrowser(ua, os) {
  if (/HuaweiBrowser/.test(ua)) return 'Huawei';
  if (/SamsungBrowser/.test(ua)) return 'Samsung';
  if (/Edg(e|A|iOS)?\//.test(ua)) return 'Edge';
  if (/OPR\/|Opera/.test(ua)) return 'Opera';
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox';
  if (/Chrome\/|CriOS\//.test(ua)) return 'Chrome';
  if (/Safari\//.test(ua) && (os === 'iOS' || os === 'macOS')) return 'Safari';
  return 'Other';
}
// "Durban, KZN, ZA" from Vercel's geo headers (the city is URL-encoded). Letters, spaces and , . - only.
function trackArea(h) {
  const part = v => {
    let s = String(v || '');
    try { s = decodeURIComponent(s); } catch { /* keep as sent */ }
    return s.replace(/[^\p{L}\s.-]/gu, '').replace(/\s+/g, ' ').trim().slice(0, 30);
  };
  const area = [h['x-vercel-ip-city'], h['x-vercel-ip-country-region'], h['x-vercel-ip-country']]
    .map(part).filter(Boolean).join(', ').slice(0, 60).trim();
  return area || null;
}
function trackRow(req) {
  const ua = String(req.headers['user-agent'] || '');
  if (!ua || TRACK_BOT.test(ua)) return null;
  if (req.headers.dnt === '1') return null; // Do Not Track, also for callers without our snippet
  let b;
  try { b = req.body; } catch { return null; } // Vercel throws on invalid JSON
  if (Buffer.isBuffer(b)) b = b.toString('utf8');
  if (typeof b === 'string') { try { b = JSON.parse(b); } catch { return null; } }
  if (!b || typeof b !== 'object') return null;
  const visitor = typeof b.v === 'string' ? b.v : '';
  if (!/^[a-f0-9]{32}$/.test(visitor)) return null;
  let path = (typeof b.p === 'string' ? b.p : '').split(/[?#]/)[0];
  if (path.length > 1) path = path.replace(/\/$/, '');
  const ev = path.match(/^\/e\/([A-Za-z0-9_.:%-]+)$/);
  if (ev) path = '/e/' + ev[1].slice(0, 60);
  else if (!TRACK_PAGES.test(path)) return null;
  let ref = null;
  if (typeof b.r === 'string' && b.r) {
    try { ref = new URL(b.r).hostname.toLowerCase(); } catch { ref = null; }
    if (ref && /(^|\.)(pulsefy\.co\.za|vercel\.app)$/.test(ref)) ref = null;
    ref = ref ? ref.slice(0, 80) : null;
  }
  const device = /Mobi|Android|iPhone|iPad/i.test(ua) ? 'phone' : 'desktop';
  const os = trackOs(ua);
  const row = { visitor, path, ref, device, os, browser: trackBrowser(ua, os), area: trackArea(req.headers || {}) };
  if (typeof b.s === 'string' && /^\d{3,4}x\d{3,4}$/.test(b.s)) row.screen = b.s;
  if (b.a != null) {
    if (!TRACK_ACTIONS.includes(b.a)) return null;
    row.action = b.a;
    // Searches never keep the words typed; other targets are ids/tab names only.
    row.target = b.a === 'search' ? 'search'
      : (typeof b.t === 'string' && /^[A-Za-z0-9_.:-]{1,80}$/.test(b.t) ? b.t : null);
  }
  return row;
}

module.exports = async (req, res) => {
  Object.entries(corsHeaders(req)).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') return res.status(200).end();

  /* ─── POST /track ── page-view beacon (public). Always 204; own rate bucket, not the API's. ─── */
  if (req.method === 'POST' && (req.url || '').split('?')[0].replace(/^\/api/, '') === '/track') {
    try {
      const row = rateLimit(req, { key: 'track', limit: 60, windowMs: 60000 }).ok ? trackRow(req) : null;
      // An event page only counts if the event is real (stops made-up /e/ paths filling Top pages)
      const evId = row && row.path.startsWith('/e/') ? decodeURIComponent(row.path.slice(3)) : null;
      if (evId) row.path = '/e/' + evId; // one Top-pages entry per event, however the link was encoded
      let ok = !!row;
      if (evId && !/^qkt_\d{1,12}$/.test(evId)) {
        const { data, error: evErr } = await sb().from('events').select('id').eq('id', evId).maybeSingle();
        ok = !evErr && !!data;
      }
      // A "Get tickets" tap only counts for a real event (target = its id), so admin's per-event list stays clean
      if (ok && row.action === 'get_tickets') {
        if (/^qkt_\d{1,12}$/.test(row.target || '')) {
          ok = (await quicketCached()).some(e => e.id === row.target);
        } else {
          const { data, error: evErr } = row.target
            ? await sb().from('events').select('id').eq('id', row.target).maybeSingle() : { data: null };
          ok = !evErr && !!data;
        }
      }
      // A Drop step only counts for a live Drop (APPROVED / POSTED / COMPLETED)
      if (ok && row.action === 'drop') {
        const m = /^([0-9a-f-]{36}):([a-z]+)$/.exec(row.target || '');
        ok = !!m && DROP_TRACK.includes(m[2]);
        if (ok) {
          const { data, error: dErr } = await sb().from('drops').select('id').eq('id', m[1]).in('status', ['APPROVED', 'POSTED', 'COMPLETED']).maybeSingle();
          ok = !dErr && !!data;
        }
      }
      if (ok) {
        const { error } = await sb().from('page_views').insert(row);
        if (error) console.error('[track]', error.message);
      }
    } catch (e) { console.error('[track]', e.message); }
    return res.status(204).end();
  }

  if (rateLimited(req, res, { limit: 100, windowMs: 60000 })) return;

  const url    = (req.url || '/').split('?')[0].replace(/^\/api/, '') || '/';
  const q      = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  const today  = new Date().toISOString().split('T')[0];

  try {

    /* ─── SEO pages (public HTML/XML): /<city>, /<city>/:slug, /e/:id, /sitemap.xml ─── */
    if ((req.method === 'GET' || req.method === 'HEAD') && (url === '/sitemap.xml' || /^\/(durban|johannesburg|cape-town|e)(\/|$)/.test(url))) {
      try { return await seoPages(url, res, { sb, quicketCached }); }
      catch (e) {
        console.error('[seo]', e.message);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('Content-Type', 'text/plain; charset=utf-8');
        return res.status(500).send('Something went wrong — please try again.');
      }
    }

    /* ─── GET /unsubscribe ── one-click email opt-out (public) ─────── */
    if (url === '/unsubscribe' && req.method === 'GET') {
      const email = (q.e || '').toLowerCase();
      const token = q.t || '';
      const page = (title, msg) => `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${title} — Pulsefy</title><style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#05080F;color:#F0EEF8;font-family:system-ui,sans-serif;padding:24px}.c{max-width:420px;text-align:center;background:#0D1424;border:1px solid rgba(255,255,255,.1);border-radius:18px;padding:32px 24px}h1{font-size:1.3rem;margin:0 0 10px}p{color:#9997B0;line-height:1.6;font-size:.9rem}a{color:#FF5C00;text-decoration:none;font-weight:700}</style></head><body><div class="c"><div style="font-size:2.4rem;margin-bottom:8px">📭</div><h1>${title}</h1><p>${msg}</p><p style="margin-top:18px"><a href="https://pulsefy.co.za">← Back to Pulsefy</a></p></div></body></html>`;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (!email || !token || token !== unsubToken(email)) {
        return res.status(400).send(page('Invalid link', 'This unsubscribe link is invalid or has expired. You can manage email preferences in the app under Profile → Settings.'));
      }
      await sb().from('profiles').update({ marketing_opt_in: false }).ilike('email', email);
      // Any address (not only leads/accounts): /leads Inbox never emails it again (db/email_threads.sql).
      await sb().from('email_suppressions').upsert({ email_lower: email, reason: 'unsubscribe' }, { onConflict: 'email_lower', ignoreDuplicates: true }).then(null, () => {});
      // Outreach to leads (/leads emails) stops too: logged per lead, and bulk-email skips them. Escape ilike wildcards.
      const { data: optLeads } = await sb().from('scraped_leads').select('id').ilike('email', email.replace(/[\\%_]/g, '\\$&'));
      if (optLeads && optLeads.length) {
        await sb().from('lead_activities').insert(optLeads.map(l => ({ lead_id: l.id, type: 'unsubscribed', summary: 'Unsubscribed from Pulsefy emails', data: {} }))).then(null, () => {});
        await sb().from('scraped_leads').update({ status: 'ignored', updated_at: new Date().toISOString() }).in('id', optLeads.map(l => l.id)).then(null, () => {});
      }
      return res.status(200).send(page('You\'re unsubscribed', 'You won\'t receive any more promotional emails from Pulsefy. You\'ll still get essential emails like ticket and order confirmations.'));
    }

    /* ─── GET /events ─────────────────────────────────────── */
    if (url === '/events' && req.method === 'GET') {
      const page   = Math.max(1, parseInt(q.page  || '1'));
      const limit  = Math.min(50, parseInt(q.limit || '10'));
      const offset = (page - 1) * limit;
      const city     = q.city     || '';
      const province = q.province || '';
      const genre  = q.genre  || '';
      const search = q.search || '';
      const lat    = parseFloat(q.lat)       || null;
      const lon    = parseFloat(q.lon)       || null;
      const km     = parseFloat(q.radius_km) || 100;
      const from_date = q.from_date || today;

      let query = sb().from('events')
        .select(`id,name,date_local,time_local,venue_name,venue_city,venue_address,
          venue_lat,venue_lon,price_min,is_free,image_url,genre,hype_score,
          like_count,comment_count,is_frontline,frontline_rank,external_url,
          source,status,description,lineup,dress_code,age_restriction,
          attendance_count,organiser_name,capacity,tickets_sold`, { count: 'exact' })
        .gte('date_local', from_date)
        .eq('is_active', true)
        .not('status', 'in', '(cancelled,postponed)')
        .order('is_frontline',   { ascending: false })
        .order('hype_score',     { ascending: false, nullsFirst: false })
        .order('date_local',     { ascending: true })
        .range(offset, offset + limit - 1);

      if (city && city !== 'all')           query = query.ilike('venue_city', `%${city}%`);
      else if (province && province !== 'all') query = query.eq('venue_province', province);
      if (genre === 'free')        query = query.eq('is_free', true);
      else if (genre && genre !== 'all') query = query.ilike('genre', `%${genre}%`);
      if (search) query = query.textSearch('id', search, { type: 'websearch', config: 'english' });
      if (lat && lon) {
        const b = haverBox(lat, lon, km);
        query = query
          .gte('venue_lat', b.minLat).lte('venue_lat', b.maxLat)
          .gte('venue_lon', b.minLon).lte('venue_lon', b.maxLon);
      }

      const { data, error, count } = await query;
      if (error) return res.status(400).json({ error: error.message });

      res.setHeader('Cache-Control', 'public, max-age=20, stale-while-revalidate=60');
      return res.status(200).json({
        events: data || [],
        total:  count || 0,
        page, limit, offset,
        total_pages: Math.ceil((count || 0) / limit),
        has_next: offset + limit < (count || 0),
        has_prev: page > 1,
      });
    }

    /* ─── GET /events/search ──────────────────────────────── */
    if (url === '/events/search' && req.method === 'GET') {
      const term  = q.q || '';
      const limit = Math.min(20, parseInt(q.limit || '10'));
      if (!term) return res.status(200).json({ results: [] });

      const { data, error } = await sb().from('events')
        .select('id,name,venue_city,date_local,genre,image_url,is_free,price_min')
        .gte('date_local', today)
        .eq('is_active', true)
        .or(`name.ilike.%${term}%,venue_city.ilike.%${term}%,genre.ilike.%${term}%,venue_name.ilike.%${term}%`)
        .order('hype_score', { ascending: false })
        .limit(limit);

      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ results: data || [] });
    }

    /* ─── GET /events/:id ─────────────────────────────────── */
    const evId = url.match(/^\/events\/([^/]+)$/)?.[1];
    if (evId && req.method === 'GET') {
      const [{ data: ev, error: evErr }, { data: tiers }, { data: photos }] = await Promise.all([
        sb().from('events').select('*').eq('id', evId).single(),
        sb().from('ticket_tiers').select('*').eq('event_id', evId).order('sort_order'),
        sb().from('event_photos').select('*').eq('event_id', evId).order('created_at', { ascending: false }).limit(12),
      ]);
      if (evErr || !ev) return res.status(404).json({ error: 'Event not found' });
      return res.status(200).json({ event: ev, tiers: tiers || [], photos: photos || [] });
    }

    /* ─── GET /businesses ─────────────────────────────────── */
    if (url === '/businesses' && req.method === 'GET') {
      const show_all  = q.show_all === 'true';
      const page      = Math.max(1, parseInt(q.page || '1'));
      const limit     = show_all ? Math.min(50, parseInt(q.limit || '20')) : Math.min(8, parseInt(q.limit || '6'));
      const offset    = (page - 1) * limit;
      const city      = q.city     || '';
      const category  = q.category || '';
      const lat       = parseFloat(q.lat) || null;
      const lon       = parseFloat(q.lon) || null;
      const km        = parseFloat(q.radius_km) || 100;

      let query = sb().from('businesses')
        .select(`id,name,category,suburb,city,lat,lon,rating,review_count,
          price_range,cover_image_url,is_frontline,frontline_rank,tagline,
          phone,website,hours,tags,description,is_verified,gallery_urls`, { count: 'exact' })
        .eq('is_active', true)
        .order('is_frontline',   { ascending: false })
        .order('frontline_rank', { ascending: true,  nullsFirst: false })
        .order('rating',         { ascending: false, nullsFirst: false })
        .range(offset, offset + limit - 1);

      if (city && city !== 'all')              query = query.ilike('city', `%${city}%`);
      if (category && category !== 'all')      query = query.eq('category', category);
      if (lat && lon) {
        const b = haverBox(lat, lon, km);
        query = query
          .gte('lat', b.minLat).lte('lat', b.maxLat)
          .gte('lon', b.minLon).lte('lon', b.maxLon);
      }

      const { data, error, count } = await query;
      if (error) return res.status(400).json({ error: error.message });

      return res.status(200).json({
        businesses: data || [],
        total: count || 0,
        page, limit,
        has_more: !show_all && (count || 0) > offset + limit,
        has_next: show_all && offset + limit < (count || 0),
      });
    }

    /* ─── GET /deals ──────────────────────────────────────── */
    if (url === '/deals' && req.method === 'GET') {
      const limit       = Math.min(20, parseInt(q.limit || '12'));
      const business_id = q.business_id || '';
      const event_id    = q.event_id    || '';
      const now         = new Date().toISOString();

      let query = sb().from('deals')
        .select(`id,title,description,type,discount_percent,price,
          valid_from,valid_until,is_featured,business_id,event_id,
          businesses(id,name,suburb,city,lat,lon,cover_image_url,category)`)
        .eq('is_active', true)
        .or(`valid_until.is.null,valid_until.gte.${now}`)
        .order('is_featured', { ascending: false })
        .order('discount_percent', { ascending: false, nullsFirst: false })
        .limit(limit);

      if (business_id) query = query.eq('business_id', business_id);
      if (event_id)    query = query.eq('event_id', event_id);

      const { data, error } = await query;
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ deals: data || [] });
    }

    /* ─── GET /businesses/:id ─────────────────────────────── */
    const bizId = url.match(/^\/businesses\/([^/]+)$/)?.[1];
    if (bizId && req.method === 'GET') {
      const { data: biz, error } = await sb().from('businesses').select('*').eq('id', bizId).single();
      if (error || !biz) return res.status(404).json({ error: 'Business not found' });
      return res.status(200).json({ business: biz });
    }

    /* ─── GET /posts ──────────────────────────────────────── */
    if (url === '/posts' && req.method === 'GET') {
      const page       = Math.max(1, parseInt(q.page || '1'));
      const limit      = Math.min(20, parseInt(q.limit || '10'));
      const offset     = (page - 1) * limit;
      const filter     = q.filter || 'all';
      const userId     = q.user_id || null;
      const followerId = q.follower_id || null;

      // Privacy: exclude followers-only authors the viewer can't see, before
      // paging, so total/has_next stay correct. Null-author posts stay
      // (SQL NOT IN would drop them), hence the nested or().
      const viewer = tokenFrom(req) ? await verifyToken(tokenFrom(req)) : null;
      const hidden = await hiddenAuthorIds(viewer?.id || null);
      const visFilter = 'or(visibility.eq.public,visibility.is.null)';
      let query = sb().from('posts')
        .select('*', { count: 'exact' })
        .or(hidden.length
          ? `and(${visFilter},or(user_id.is.null,user_id.not.in.(${hidden.join(',')})))`
          : visFilter.slice(3, -1))
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

      if (userId) query = query.eq('user_id', userId);
      if (filter === 'organizers') query = query.in('post_type', ['organizer', 'business_update']);
      if (filter === 'community')  query = query.eq('post_type', 'attended_photo');
      if (filter === 'following' && followerId) {
        const { data: fws } = await sb().from('follows').select('following_id').eq('follower_id', followerId);
        const ids = (fws || []).map(f => f.following_id);
        if (!ids.length) return res.status(200).json({ posts: [], total: 0, page, limit, has_next: false });
        query = query.in('user_id', ids);
      }

      const { data: rawPosts, error, count } = await query;
      if (error) return res.status(400).json({ error: error.message });
      const posts = rawPosts || [];

      const profileIds = [...new Set((posts || []).map(p => p.user_id).filter(Boolean))];
      let profileMap = {};
      if (profileIds.length) {
        const { data: profiles } = await sb().from('profiles')
          .select('id,username,display_name,avatar_url,role,is_verified')
          .in('id', profileIds);
        (profiles || []).forEach(p => { profileMap[p.id] = p; });
      }

      // Fetch event images as fallback for posts that have event_id but no image_url
      const eventIds = [...new Set((posts || []).filter(p => p.event_id && !p.image_url).map(p => p.event_id))];
      let eventImageMap = {};
      if (eventIds.length) {
        const { data: evs } = await sb().from('events')
          .select('id,image_url,banner_url').in('id', eventIds);
        (evs || []).forEach(e => { eventImageMap[e.id] = e.image_url || e.banner_url || null; });
      }

      // Like/repost state for the viewer + repost counts — one query each for the page
      const postIds = posts.map(p => p.id);
      const rpCount = {}, myReposts = new Set(), myLikes = new Set();
      if (postIds.length) {
        const [{ data: rps }, { data: likes }] = await Promise.all([
          sb().from('reposts').select('post_id,user_id').in('post_id', postIds),
          viewer
            ? sb().from('reactions').select('entity_id').eq('user_id', viewer.id)
                .eq('entity_type', 'post').eq('type', 'like').in('entity_id', postIds)
            : Promise.resolve({ data: [] }),
        ]);
        (rps || []).forEach(r => {
          rpCount[r.post_id] = (rpCount[r.post_id] || 0) + 1;
          if (viewer && r.user_id === viewer.id) myReposts.add(r.post_id);
        });
        (likes || []).forEach(r => myLikes.add(r.entity_id));
      }

      const result = (posts || []).map(p => ({
        ...p,
        profile: profileMap[p.user_id] || null,
        image_url: p.image_url || (p.event_id ? eventImageMap[p.event_id] : null) || null,
        liked_by_me: myLikes.has(p.id),
        reposted_by_me: myReposts.has(p.id),
        repost_count: rpCount[p.id] || 0,
      }));
      return res.status(200).json({ posts: result, total: count || 0, page, limit, has_next: offset + limit < (count || 0) });
    }

    /* ─── POST /visits/checkin — "I'm here" on the map (Explored mode) ───
       Same 150 m check as fan posts; records the nearest listed place.
       The user's own coordinates are only compared, never stored. */
    if (url === '/visits/checkin' && req.method === 'POST') {
      if (rateLimited(req, res, { key: 'checkin', limit: 10, windowMs: 600000 })) return;
      const user = await verifyToken(tokenFrom(req));
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const loc = await checkPhotoLocation(req.body);
      if (loc.reject) {
        const body = loc.reject.body.error === 'NOT_AT_VENUE'
          ? { error: 'NOT_AT_VENUE', message: "You're not at a place listed on Pulsefy yet. Check in when you're within 150 m of one." }
          : loc.reject.body;
        return res.status(loc.reject.status).json(body);
      }
      const ev = loc.places.events[0], biz = loc.places.businesses[0];
      const useBiz = biz && (!ev || biz.dist_m <= ev.dist_m);
      const { error } = await recordVisit(user.id, useBiz ? null : ev, useBiz ? biz.id : null, 'checkin');
      if (error) { console.error('[visits/checkin]', error.message); return res.status(500).json({ error: 'CHECKIN_FAILED' }); }
      return res.status(200).json({ success: true, place: useBiz ? { kind: 'place', id: biz.id, name: biz.name } : { kind: 'event', id: ev.id, name: ev.name } });
    }

    /* ─── POST /posts/nearby — "Are you at an event?" before a fan posts ───
       Events (today) and listed places within 150 m. Coordinates come in the body so they
       never land in URL logs; they are only compared, never stored. */
    if (url === '/posts/nearby' && req.method === 'POST') {
      if (rateLimited(req, res, { key: 'postnear', limit: 20, windowMs: 600000 })) return;
      const user = await verifyToken(tokenFrom(req));
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const loc = await checkPhotoLocation(req.body);
      if (loc.reject) {
        if (loc.reject.body.error === 'NOT_AT_VENUE') return res.status(200).json({ events: [], places: [] });
        return res.status(loc.reject.status).json(loc.reject.body);
      }
      const m = d => Math.round(d / 10) * 10;
      return res.status(200).json({
        events: loc.places.events.slice(0, 5).map(e => ({ id: e.id, name: e.name, venue: e.venue_name || null, dist_m: m(e.dist_m) })),
        places: loc.places.businesses.slice(0, 5).map(b => ({ id: b.id, name: b.name, category: b.category || null, dist_m: m(b.dist_m) })),
      });
    }

    /* ─── POST /posts ─────────────────────────────────────── */
    if (url === '/posts' && req.method === 'POST') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { caption } = req.body || {};
      let { image_url, event_id, event_name } = req.body || {};
      if (!caption && !image_url) return res.status(400).json({ error: 'caption or image_url required' });
      if (caption != null && String(caption).length > 1000) return res.status(400).json({ error: 'Caption is too long (max 1000 characters)' });

      const { data: poster } = await sb().from('profiles').select('role,subscription_type').eq('id', user.id).single();
      // Page post types only for that account type (they notify every follower)
      const PAGE_TYPES = { business_update: 'business', business_event: 'business', organizer: 'organizer' };
      const pageRole = poster?.role === 'admin' ? 'organizer' : poster?.role; // admins post from the organiser dashboard
      const post_type = PAGE_TYPES[req.body?.post_type] && PAGE_TYPES[req.body.post_type] === pageRole ? req.body.post_type : 'attended_photo';

      // An organiser/business announcing their OWN event may post its flyer from anywhere
      let ownEvent = null;
      if (event_id) {
        const { data: ev } = await sb().from('events').select('name,organiser_id').eq('id', event_id).maybeSingle();
        if (ev && ev.organiser_id === user.id) { ownEvent = ev; event_name = ev.name; }
      }

      // Monthly post limit: free organizers/businesses get 5 posts/month during beta
      // (announcing your own event doesn't count against it)
      if (!ownEvent && poster?.subscription_type === 'free' && ['organizer', 'business'].includes(poster?.role)) {
        const monthStart = new Date(); monthStart.setDate(1); monthStart.setHours(0,0,0,0);
        const { count } = await sb().from('posts').select('id', { count: 'exact', head: true })
          .eq('user_id', user.id).gte('created_at', monthStart.toISOString());
        if (count >= 5) return res.status(403).json({ error: 'POST_LIMIT_REACHED', limit: 5, used: count, message: "You've used all 5 free posts this month. You can post again next month." });
      }

      // Fans post only from a listed event or place they're at right now (photo or text).
      // Organiser/business accounts not yet exempt (no approved event / active listing) keep
      // the old rule: text from anywhere, photos only from a listed place.
      // The tag is the verified place they picked; typed event names aren't trusted.
      let visit = null;   // the verified place → Explored map (recorded once the post saves)
      const pageAccount = ['organizer', 'business', 'admin'].includes(poster?.role);
      if (!ownEvent && (!pageAccount || image_url) && !(await postsFromAnywhere(user.id, poster?.role))) {
        if (rateLimited(req, res, { key: 'fanpost', limit: 20, windowMs: 3600000 })) return;
        const photos = cleanPostPhotos(image_url, user.id);
        if (photos === false) return res.status(400).json({ error: 'BAD_PHOTOS', message: `Add up to ${MAX_POST_PHOTOS} photos uploaded here.` });
        image_url = photos;
        if (!caption && !image_url) return res.status(400).json({ error: 'caption or image_url required' });
        const loc = await checkPhotoLocation(req.body);
        if (loc.reject) return res.status(loc.reject.status).json(loc.reject.body);
        const bizId = req.body?.business_id;
        const biz = bizId ? loc.places.businesses.find(b => String(b.id) === String(bizId)) : null;
        if ((event_id && !loc.places.events.some(e => String(e.id) === String(event_id))) || (bizId && !biz)) {
          return res.status(403).json({ error: 'NOT_AT_VENUE', message: "You're not at that event or place right now." });
        }
        if (biz) { event_id = null; event_name = biz.name; }
        else ({ event_id, event_name } = placeTag(loc.places, event_id));
        const visitEv = event_id ? loc.places.events.find(e => String(e.id) === String(event_id)) : null;
        visit = [visitEv, visitEv ? null : (biz?.id || loc.places.businesses[0]?.id || null), image_url ? 'photo' : 'checkin'];
      } else if (!ownEvent && (event_id || (req.body?.business_id && String(req.body.business_id) !== user.id))) {
        // Organisers/businesses/admins may post from anywhere, but a picked event or place
        // (someone else's) is still checked: they must be there, like fans.
        const loc = await checkPhotoLocation(req.body);
        if (loc.reject) return res.status(loc.reject.status).json(loc.reject.body);
        const bizId = req.body?.business_id;
        const ev = event_id ? loc.places.events.find(e => String(e.id) === String(event_id)) : null;
        const biz = bizId ? loc.places.businesses.find(b => String(b.id) === String(bizId)) : null;
        if ((event_id && !ev) || (bizId && !biz)) {
          return res.status(403).json({ error: 'NOT_AT_VENUE', message: "You're not at that event or place right now. Post an announcement instead." });
        }
        if (ev) { event_id = ev.id; event_name = ev.name; } else { event_id = null; event_name = biz.name; }
      }

      const { data: post, error } = await sb().from('posts').insert({
        user_id: user.id, caption: caption || null, image_url: image_url || null,
        event_id: event_id || null, event_name: event_name || null,
        post_type, visibility: 'public',
      }).select().single();

      if (error) return res.status(400).json({ error: error.message });

      if (visit) {
        const { error: vErr } = await recordVisit(user.id, ...visit);
        if (vErr) console.warn('[posts] place visit not recorded:', vErr.message);
      }

      // Notify followers about new business/organizer post
      if (['business_update', 'organizer'].includes(post_type)) {
        const { data: followers } = await sb().from('follows').select('follower_id').eq('following_id', user.id);
        if (followers && followers.length) {
          const { data: prof } = await sb().from('profiles').select('display_name').eq('id', user.id).single();
          const name = prof?.display_name || 'Someone';
          const notifs = followers.map(f => ({
            user_id: f.follower_id, type: 'business_post', from_user_id: user.id,
            from_display_name: name, entity_id: post.id, entity_type: 'post',
            message: `${name} posted an update`,
          }));
          await sb().from('notifications').insert(notifs);
        }
      }

      return res.status(200).json({ post, success: true });
    }

    /* ─── PATCH /posts/:id (edit own post) ────────────────── */
    const editPostId = url.match(/^\/posts\/([^/]+)$/)?.[1];
    if (editPostId && req.method === 'PATCH') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      // Ownership check — only the author can edit
      const { data: existing } = await sb().from('posts').select('user_id,image_url,caption,event_id,event_name').eq('id', editPostId).single();
      if (!existing) return res.status(404).json({ error: 'Post not found' });
      if (existing.user_id !== user.id) return res.status(403).json({ error: 'Not your post' });

      const { caption, image_url, event_name } = req.body || {};
      const patch = {};
      if (caption !== undefined)    patch.caption    = caption || null;
      if (image_url !== undefined)  patch.image_url  = image_url || null;
      if (event_name !== undefined) patch.event_name = event_name || null;
      if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to update' });

      // Fans: the place tag stays the verified one (no re-tagging). Removing photos is fine
      // from anywhere; adding a photo needs the location check, at the post's own place.
      // Organiser/business accounts not yet exempt may still re-tag text-only posts (old rule).
      const { data: me } = await sb().from('profiles').select('role').eq('id', user.id).single();
      if (!(await postsFromAnywhere(user.id, me?.role))) {
        const pageAccount = ['organizer', 'business', 'admin'].includes(me?.role);
        if (!pageAccount || (patch.image_url ?? existing.image_url)) delete patch.event_name;
        if (patch.image_url !== undefined) {
          const had = new Set(photoList(existing.image_url));
          const photos = cleanPostPhotos(patch.image_url, user.id, had);
          if (photos === false) return res.status(400).json({ error: 'BAD_PHOTOS', message: `Add up to ${MAX_POST_PHOTOS} photos uploaded here.` });
          patch.image_url = photos;
          if (photoList(photos).some(u => !had.has(u))) {
            const loc = await checkPhotoLocation(req.body);
            if (loc.reject) return res.status(loc.reject.status).json(loc.reject.body);
            const here = existing.event_id ? loc.places.events.some(e => String(e.id) === String(existing.event_id))
              : !existing.event_name || loc.places.businesses.some(b => b.name === existing.event_name);
            if (!here) return res.status(403).json({ error: 'NOT_AT_VENUE', message: "Add photos while you're at the place this post is from." });
          }
        }
        if (!Object.keys(patch).length) return res.status(400).json({ error: 'Nothing to update' });
        const capAfter = patch.caption !== undefined ? patch.caption : existing.caption;
        const imgAfter = patch.image_url !== undefined ? patch.image_url : existing.image_url;
        if (!capAfter && !imgAfter) return res.status(400).json({ error: 'A post needs a photo or some text' });
      }

      const { data: post, error } = await sb().from('posts').update(patch).eq('id', editPostId).select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ post, success: true });
    }

    /* ─── DELETE /posts/:id (delete own post) ─────────────── */
    if (editPostId && req.method === 'DELETE') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { data: existing } = await sb().from('posts').select('user_id').eq('id', editPostId).single();
      if (!existing) return res.status(404).json({ error: 'Post not found' });
      if (existing.user_id !== user.id) return res.status(403).json({ error: 'Not your post' });

      const { error } = await sb().from('posts').delete().eq('id', editPostId);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ success: true });
    }

    /* ─── GET /profiles/:id ───────────────────────────────── */
    const profId = url.match(/^\/profiles\/([^/]+)$/)?.[1];
    if (profId && req.method === 'GET') {
      const [
        { data: profile },
        { count: postsCount },
        { count: followersCount },
        { count: followingCount },
        { data: recentPosts },
      ] = await Promise.all([
        sb().from('profiles').select('id,username,display_name,bio,avatar_url,cover_url,social_links,city,province,role,is_verified,genres').eq('id', profId).single(),
        sb().from('posts').select('id', { count: 'exact', head: true }).eq('user_id', profId).eq('visibility', 'public'),
        sb().from('follows').select('follower_id', { count: 'exact', head: true }).eq('following_id', profId),
        sb().from('follows').select('following_id', { count: 'exact', head: true }).eq('follower_id', profId),
        sb().from('posts').select('id,caption,image_url,post_type,like_count,comment_count,created_at').eq('user_id', profId).eq('visibility', 'public').order('created_at', { ascending: false }).limit(6),
      ]);

      if (!profile) return res.status(404).json({ error: 'Profile not found' });

      // Privacy: followers-only profiles hide recent posts from non-followers.
      let canView = true;
      const { data: vis } = await sb().from('profiles').select('profile_visibility').eq('id', profId).maybeSingle();
      if (vis?.profile_visibility === 'followers') {
        const viewer = await verifyToken(tokenFrom(req));
        canView = viewer?.id === profId || await isFollowing(viewer?.id, profId);
      }

      return res.status(200).json({
        profile,
        posts_count:     postsCount    || 0,
        followers_count: followersCount || 0,
        following_count: followingCount || 0,
        recent_posts:    canView ? (recentPosts || []) : [],
        can_view:        canView,
      });
    }

    /* ─── GET /profiles/:id/followers ──────────────────────── */
    const followersMatch = url.match(/^\/profiles\/([^/]+)\/followers$/);
    if (followersMatch && req.method === 'GET') {
      const targetId = followersMatch[1];
      const { data, error } = await sb()
        .from('follows')
        .select('follower_id, created_at, profiles:follower_id(id, display_name, username, avatar_url, is_verified, role, city)')
        .eq('following_id', targetId)
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) return res.status(400).json({ error: error.message });
      const users = (data || []).map(r => r.profiles).filter(Boolean);
      return res.status(200).json({ users });
    }

    /* ─── GET /profiles/:id/following ──────────────────────── */
    const followingMatch = url.match(/^\/profiles\/([^/]+)\/following$/);
    if (followingMatch && req.method === 'GET') {
      const sourceId = followingMatch[1];
      const { data, error } = await sb()
        .from('follows')
        .select('following_id, created_at, profiles:following_id(id, display_name, username, avatar_url, is_verified, role, city)')
        .eq('follower_id', sourceId)
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) return res.status(400).json({ error: error.message });
      const users = (data || []).map(r => r.profiles).filter(Boolean);
      return res.status(200).json({ users });
    }

    /* ─── GET /suggestions ─────────────────────────────────── */
    if (url === '/suggestions' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const limit = Math.min(50, parseInt(q.limit || '20'));
      const { data, error } = await sb().rpc('get_friend_suggestions', { p_user_id: auth.user.id, p_limit: limit });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ suggestions: data || [] });
    }

    /* ─── POST /ticket/purchase ───────────────────────────── */
    if (url === '/ticket/purchase' && req.method === 'POST') {
      // No sign-in needed and it emails the buyer — keep it to a few per IP.
      if (rateLimited(req, res, { key: 'free-ticket', limit: 10, windowMs: 600000 })) return;
      const v = validate(req, res, {
        event_id:    { required: true, maxLen: 64 },
        tier_id:     { maxLen: 64 },
        quantity:    { type: 'int', min: 1, max: 10, default: 1 },
        buyer_name:  { required: true, maxLen: 120 },
        buyer_email: { type: 'email', required: true },
        buyer_phone: { maxLen: 32 },
        user_id:     { maxLen: 64 },
      });
      if (!v) return;
      const { event_id, tier_id, buyer_name, buyer_email, buyer_phone } = v;

      const [{ data: ev }, { data: tier }, { count: paidTiers }] = await Promise.all([
        sb().from('events').select('name,date_local,venue_name,venue_city,commission_rate,is_free,price_min,is_active,approved').eq('id', event_id).single(),
        tier_id ? sb().from('ticket_tiers').select('*').eq('id', tier_id).eq('event_id', event_id).single() : { data: null },
        sb().from('ticket_tiers').select('id', { count: 'exact', head: true }).eq('event_id', event_id).gt('price', 0),
      ]);

      if (!ev) return res.status(404).json({ error: 'Event not found' });
      if (!ticketsOnSale(ev)) return res.status(409).json({ error: "Tickets aren't available for this event." });
      if (tier_id && !tier) return res.status(400).json({ error: 'Ticket type not found for this event' });

      const qty         = v.quantity;
      // This endpoint only issues FREE tickets (it confirms without payment). Paid tiers — or a
      // paid event booked without a tier — must go through /ticket/init → Paystack.
      if ((tier && Number(tier.price) > 0) || (!tier && (paidTiers > 0 || Number(ev.price_min) > 0)))
        return res.status(402).json({ error: 'This ticket must be paid for at checkout' });
      const unit_price  = 0;
      const subtotal    = unit_price * qty;
      const commission  = unit_price > 0 ? +(subtotal * 0.08).toFixed(2) : 0;
      const psf         = unit_price > 0 ? +(subtotal * 0.015 + 1.5).toFixed(2) : 0;
      const total_paid  = +(subtotal + commission + psf).toFixed(2);
      const booking_ref = `PKF-${Date.now()}-${require('crypto').randomBytes(5).toString('hex').toUpperCase()}`;

      // The buyer's account comes from their login token, never from the request body.
      const purchaseToken = tokenFrom(req);
      const buyerId = purchaseToken ? (await verifyToken(purchaseToken).catch(() => null))?.id || null : null;

      // One free RSVP per person per event (same email, or same signed-in account). Bring a
      // friend = quantity. The ticket is shown again only to its own signed-in owner; anyone
      // else typing that email learns nothing but "already booked".
      const freeRsvp = () => sb().from('bookings').select('booking_ref,user_id,buyer_email,quantity,qr_data,created_at')
        .eq('event_id', event_id).eq('status', 'confirmed').eq('total_paid', 0)
        .order('created_at', { ascending: true }).limit(1);
      // PostgREST also reads * as a wildcard in ilike, and a probe like a*@gmail.com would reveal who RSVP'd
      if (String(buyer_email).includes('*')) return res.status(400).json({ error: 'Enter a valid email address' });
      const likeExact = String(buyer_email).trim().replace(/[\\%_]/g, m => '\\' + m);   // case-insensitive, no wildcards
      const [byEmail, byUser] = await Promise.all([
        freeRsvp().ilike('buyer_email', likeExact),
        buyerId ? freeRsvp().eq('user_id', buyerId) : { data: [] },
      ]);
      const had = byUser.data?.[0] || byEmail.data?.[0];
      if (had) {
        if (buyerId && had.user_id === buyerId) {
          return res.status(200).json({
            success: true, already: true, booking_ref: had.booking_ref, total_paid: 0,
            buyer_email: had.buyer_email, buyer_name, is_free: true, qr_data: had.qr_data,
            event_name: ev.name, event_date: ev.date_local, venue_name: ev.venue_name, venue_city: ev.venue_city,
            tier_name: null, quantity: had.quantity,
          });
        }
        return res.status(409).json({ code: 'ALREADY_RSVPD', error: "You've already RSVP'd to this event with that email. Check that inbox for the ticket." });
      }
      if (tier?.capacity != null && (tier.sold || 0) + qty > tier.capacity)
        return res.status(409).json({ error: 'Not enough tickets left' });

      const qr_sig    = signQr(booking_ref, event_id);
      const qr_data   = `PULSIFY:${booking_ref}:${event_id}:${qr_sig}`;
      const { data: booking, error: bErr } = await sb().from('bookings').insert({
        booking_ref, event_id,
        tier_id:     tier_id || null,
        buyer_name,  buyer_email,
        buyer_phone: buyer_phone || null,
        quantity:    qty, unit_price, commission, total_paid,
        status:      'confirmed',
        qr_data,
        qr_token:    qr_sig,
        user_id:     buyerId,
      }).select().single();

      if (bErr) return res.status(400).json({ error: bErr.message });

      // Queue ticket email (non-blocking, retried by cron)
      queueEmail('ticket', buyer_email, { buyer_name, event_name: ev.name, event_date: ev.date_local, venue_name: ev.venue_name, venue_city: ev.venue_city, booking_ref, tier_name: tier?.name || null, quantity: qty, total_paid, is_free: unit_price === 0, qr_data }).catch(() => {});

      // Sync to HubSpot CRM (awaited — Vercel freezes the function after the response)
      if (await marketingConsent(buyerId)) await syncTicketPurchase({ buyerName: buyer_name, buyerEmail: buyer_email, buyerPhone: buyer_phone || null, eventName: ev.name, totalPaid: total_paid, bookingRef: booking_ref });

      // Notify the buyer if they're a registered user
      const user_id = buyerId;
      if (user_id) {
        await sb().from('notifications').insert({
          user_id, type: 'ticket',
          from_display_name: 'Pulsefy',
          entity_id: event_id, entity_type: 'events',
          message: `Your ticket for ${ev.name} is confirmed! Ref: ${booking_ref}${unit_price > 0 ? ` · R${total_paid.toFixed(2)}` : ' · FREE'}`,
          data: { booking_ref, tier_name: tier?.name || null },
        }).then(null, () => {});
      }

      return res.status(200).json({
        success:     true,
        booking_ref,
        total_paid,
        buyer_email,
        buyer_name,
        is_free:     unit_price === 0,
        qr_data,
        event_name:  ev.name,
        event_date:  ev.date_local,
        venue_name:  ev.venue_name,
        venue_city:  ev.venue_city,
        tier_name:   tier?.name || null,
        quantity:    qty,
      });
    }

    /* ─── POST /ticket/init ───────────────────────────────── */
    // For paid tickets: creates pending booking + initialises Paystack transaction with split
    if (url === '/ticket/init' && req.method === 'POST') {
      const v = validate(req, res, {
        event_id:    { required: true, maxLen: 64 },
        tier_id:     { maxLen: 64 },
        quantity:    { type: 'int', min: 1, max: 10, default: 1 },
        buyer_name:  { required: true, maxLen: 120 },
        buyer_email: { type: 'email', required: true },
        buyer_phone: { maxLen: 32 },
        user_id:     { maxLen: 64 },
      });
      if (!v) return;
      const { event_id, tier_id, buyer_name, buyer_email, buyer_phone } = v;
      // The buyer's account comes from their login token, never from the request body.
      const initToken = tokenFrom(req);
      const uid = initToken ? (await verifyToken(initToken).catch(() => null))?.id || null : null;

      const [{ data: ev }, { data: tier }] = await Promise.all([
        sb().from('events').select('id,name,date_local,time_local,venue_name,venue_city,organiser_id,is_active,approved').eq('id', event_id).single(),
        // Scoped to this event: a cheap tier from another event must not price this one.
        tier_id ? sb().from('ticket_tiers').select('*').eq('id', tier_id).eq('event_id', event_id).single() : { data: null },
      ]);

      if (!ev) return res.status(404).json({ error: 'Event not found' });
      if (!ticketsOnSale(ev)) return res.status(409).json({ error: "Tickets aren't available for this event." });
      if (!tier) return res.status(400).json({ error: 'Choose a ticket type' });

      const qty        = v.quantity;
      if (tier.capacity != null && (tier.sold || 0) + qty > tier.capacity)
        return res.status(409).json({ error: 'Not enough tickets left' });
      const unit_price = tier?.price || 0;
      const subtotal   = unit_price * qty;
      const commission = unit_price > 0 ? +(subtotal * 0.08).toFixed(2) : 0;
      const psf        = unit_price > 0 ? +(subtotal * 0.015 + 1.5).toFixed(2) : 0;
      const total_paid = +(subtotal + commission + psf).toFixed(2);

      if (unit_price === 0) return res.status(400).json({ error: 'Use /ticket/purchase for free tickets' });
      if (!await flagEnabled('paystack_live')) return res.status(503).json({ error: 'PAYMENTS_NOT_LIVE', message: "Payments aren't live yet. Pulsefy is in beta, so no real payments are taken. Tickets and subscriptions will open once payments go live." });

      const booking_ref = `PKF-${Date.now()}-${require('crypto').randomBytes(5).toString('hex').toUpperCase()}`;
      const qr_sig      = signQr(booking_ref, event_id);
      const qr_data     = `PULSIFY:${booking_ref}:${event_id}:${qr_sig}`;

      const { data: booking, error: bErr } = await sb().from('bookings').insert({
        booking_ref, event_id,
        tier_id:     tier_id || null,
        buyer_name,  buyer_email,
        buyer_phone: buyer_phone || null,
        quantity:    qty, unit_price, commission, total_paid,
        status:      'pending',
        qr_data,
        qr_token:    qr_sig,
        user_id:     uid || null,
      }).select().single();

      if (bErr) return res.status(400).json({ error: bErr.message });

      // Build Paystack transaction with optional split
      const amountKobo = Math.round(total_paid * 100);
      const txBody = {
        email:     buyer_email,
        amount:    amountKobo,
        currency:  'ZAR',
        reference: booking_ref,
        metadata:  { booking_id: booking.id, booking_ref, event_id, user_id: uid || null, buyer_name, type: 'ticket' },
        callback_url: `${process.env.APP_URL || 'https://pulsefy.co.za'}/tickets`,
      };

      // No Paystack split: the whole payment settles to Pulsify's balance and is held until the
      // event has taken place. The organiser's 92% is paid out 2 business days after the event
      // by the payouts step of the daily cron (api/cron/event-cleanup.js → lib/payouts.js).

      let paystack_ref = booking_ref;
      if (PAYSTACK_SECRET) {
        try {
          const txRes = await paystackPost('/transaction/initialize', txBody);
          if (txRes?.data?.reference) paystack_ref = txRes.data.reference;
        } catch(e) { console.error('[paystack/init]', e.message); }
      }

      return res.status(200).json({
        booking_ref,
        booking_id: booking.id,
        paystack_ref,
        amount_kobo: amountKobo,
        total_paid,
        is_free: false,
        event_name: ev.name,
        tier_name: tier?.name || null,
        quantity: qty,
      });
    }

    /* ─── GET /ticket/confirm ─────────────────────────────── */
    // Called by frontend after Paystack popup success callback.
    // Server-side verification: the client is NEVER trusted to declare a
    // payment good — we re-verify with Paystack and confirm the amount paid
    // matches the booking total before flipping status to 'confirmed'.
    if (url === '/ticket/confirm' && req.method === 'GET') {
      const ref = q.ref || q.reference;
      if (!ref) return res.status(400).json({ error: 'ref required' });

      // Load the booking first — we need its expected amount to verify against.
      const { data: booking, error: bErr } = await sb().from('bookings')
        .select('*,events(name,date_local,venue_name,venue_city),ticket_tiers(name)')
        .eq('booking_ref', ref).single();
      if (bErr || !booking) return res.status(404).json({ error: 'Booking not found' });

      // Idempotent: already confirmed → return it without re-charging logic. The ticket QR and
      // buyer email only go to the buyer's own account, or right after payment (the Paystack
      // redirect) — a leaked booking ref alone no longer hands out a working ticket.
      if (booking.status === 'confirmed') {
        const viewer = await verifyToken(tokenFrom(req)).catch(() => null);
        const fresh = Date.now() - new Date(booking.updated_at || booking.created_at).getTime() < 30 * 60 * 1000;
        const mine = (viewer && viewer.id === booking.user_id) || (!booking.user_id && fresh);
        return res.status(200).json({ success: true, booking_ref: booking.booking_ref, event_name: booking.events?.name, tier_name: booking.ticket_tiers?.name, quantity: booking.quantity, total_paid: booking.total_paid, buyer_name: booking.buyer_name,
          ...(mine ? { qr_data: booking.qr_data, buyer_email: booking.buyer_email } : {}) });
      }
      if (booking.status !== 'pending')
        return res.status(400).json({ error: 'Booking is not payable' });

      // Re-verify with Paystack (source of truth). No secret → payments off.
      if (!PAYSTACK_SECRET) return res.status(503).json({ error: 'Payments not enabled' });
      const { ok, pd, reason } = await verifyPaystackTx(ref, booking.total_paid || 0);
      if (!ok) {
        console.error('[paystack/verify]', ref, reason);
        return res.status(400).json({ error: reason || 'Payment not verified' });
      }

      // Confirm the booking (idempotent guard on status).
      const { data: confirmed } = await sb().from('bookings')
        .update({ status: 'confirmed', paystack_ref: pd.reference || ref })
        .eq('booking_ref', ref).eq('status', 'pending')
        .select('*,events(name,date_local,venue_name,venue_city),ticket_tiers(name)')
        .single();
      // Lost the idempotency race (webhook confirmed first) → return current state.
      if (!confirmed) {
        const { data: now } = await sb().from('bookings')
          .select('*,events(name,date_local,venue_name,venue_city),ticket_tiers(name)')
          .eq('booking_ref', ref).single();
        if (now) return res.status(200).json({ success: true, booking_ref: now.booking_ref, qr_data: now.qr_data, event_name: now.events?.name, tier_name: now.ticket_tiers?.name, quantity: now.quantity, total_paid: now.total_paid, buyer_name: now.buyer_name, buyer_email: now.buyer_email });
        return res.status(404).json({ error: 'Booking not found' });
      }

      // Queue ticket email (non-blocking, retried by cron)
      queueEmail('ticket', confirmed.buyer_email, { buyer_name: confirmed.buyer_name, event_name: confirmed.events?.name, event_date: confirmed.events?.date_local, venue_name: confirmed.events?.venue_name, venue_city: confirmed.events?.venue_city, booking_ref: confirmed.booking_ref, tier_name: confirmed.ticket_tiers?.name, quantity: confirmed.quantity, total_paid: confirmed.total_paid, is_free: confirmed.unit_price === 0, qr_data: confirmed.qr_data }).catch(() => {});

      // Sync to HubSpot CRM (awaited — Vercel freezes the function after the response)
      if (await marketingConsent(confirmed.user_id)) await syncTicketPurchase({ buyerName: confirmed.buyer_name, buyerEmail: confirmed.buyer_email, buyerPhone: null, eventName: confirmed.events?.name, totalPaid: confirmed.total_paid, bookingRef: confirmed.booking_ref });

      if (confirmed.user_id) {
        await sb().from('notifications').insert({
          user_id: confirmed.user_id, type: 'ticket',
          from_display_name: 'Pulsefy',
          entity_id: confirmed.event_id, entity_type: 'events',
          message: `Your ticket for ${confirmed.events?.name} is confirmed! Ref: ${confirmed.booking_ref} · R${confirmed.total_paid}`,
          data: { booking_ref: confirmed.booking_ref },
        }).then(null, () => {});
      }

      return res.status(200).json({
        success:     true,
        booking_ref: confirmed.booking_ref,
        qr_data:     confirmed.qr_data,
        event_name:  confirmed.events?.name,
        tier_name:   confirmed.ticket_tiers?.name,
        quantity:    confirmed.quantity,
        total_paid:  confirmed.total_paid,
        buyer_name:  confirmed.buyer_name,
        buyer_email: confirmed.buyer_email,
      });
    }

    /* ─── GET /user/bookings ──────────────────────────────── */
    if (url === '/user/bookings' && req.method === 'GET') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const { data, error } = await sb().from('bookings')
        .select('id,booking_ref,event_id,tier_id,quantity,unit_price,total_paid,status,qr_data,checked_in,checked_in_at,created_at,events(name,date_local,time_local,venue_name,venue_city,image_url,description,organiser_name,organiser_whatsapp,organiser_instagram,organiser_tiktok,organiser_facebook),ticket_tiers(name,price)')
        .eq('user_id', user.id).eq('status', 'confirmed')
        .order('created_at', { ascending: false }).limit(50);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ bookings: data || [] });
    }

    /* ─── GET /booking/:ref ───────────────────────────────── */
    const bookRef = url.match(/^\/booking\/([^/]+)$/)?.[1];
    if (bookRef && req.method === 'GET') {
      const { data } = await sb().from('bookings')
        .select('*,events(name,date_local,time_local,venue_name,venue_city)')
        .eq('booking_ref', bookRef).single();
      if (!data) return res.status(404).json({ error: 'Booking not found' });
      return res.status(200).json({ booking: data });
    }

    /* ─── POST /validate-ticket ──────────────────────────── */
    if (url === '/validate-ticket' && req.method === 'POST') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { user, profile } = auth;

      const { qr_data } = req.body || {};
      if (!qr_data) return res.status(400).json({ error: 'qr_data required' });

      const parts = String(qr_data).split(':');
      if (parts.length < 4 || parts[0] !== 'PULSIFY')
        return res.status(400).json({ error: 'Invalid QR code' });

      const booking_ref = parts[1];
      const event_id    = parts[2];
      const qr_sig      = parts[3];

      // Require a valid HMAC signature — the legacy literal "VALID"
      // sentinel is no longer accepted (it let anyone forge a QR).
      if (!verifyQr(booking_ref, event_id, qr_sig))
        return res.status(400).json({ error: 'QR signature invalid' });

      const { data: booking } = await sb().from('bookings')
        .select('*,events(name,date_local,venue_name,organiser_id),ticket_tiers(name)')
        .eq('booking_ref', booking_ref).maybeSingle();

      if (!booking)                         return res.status(404).json({ error: 'Ticket not found' });
      if (booking.status !== 'confirmed')   return res.status(400).json({ error: 'Ticket is not confirmed' });
      if (booking.event_id !== event_id)    return res.status(400).json({ error: 'QR data mismatch' });
      // Only the event's own organiser/business (or an admin) may check a ticket in.
      if (profile.role !== 'admin' && booking.events?.organiser_id !== user.id)
        return res.status(403).json({ error: "This ticket is for a different organizer's event" });

      if (booking.checked_in)
        return res.status(409).json({
          error: 'Already checked in',
          checked_in_at: booking.checked_in_at,
          booking: { buyer_name: booking.buyer_name, booking_ref: booking.booking_ref },
        });

      const { error: checkinErr } = await sb().from('bookings')
        .update({ checked_in: true, checked_in_at: new Date().toISOString() })
        .eq('id', booking.id).eq('checked_in', false);
      if (checkinErr) {
        console.error('[validate-ticket] check-in write failed:', checkinErr.message);
        return res.status(500).json({ error: 'Check-in failed — please rescan.' });
      }

      return res.status(200).json({
        success:     true,
        booking_ref: booking.booking_ref,
        buyer_name:  booking.buyer_name,
        quantity:    booking.quantity,
        tier_name:   booking.ticket_tiers?.name  || null,
        event_name:  booking.events?.name        || null,
        event_date:  booking.events?.date_local  || null,
      });
    }

    /* /paystack/webhook lives in api/payments/index.js (see vercel.json
       rewrite: /api/paystack/* → /api/payments). Don't re-add it here. */

    /* ─── POST /auth/profile ──────────────────────────────── */
    if (url === '/auth/profile' && req.method === 'POST') {
      const token = tokenFrom(req);
      if (!token) return res.status(401).json({ error: 'Unauthorized' });

      const userSb = createClient(SUPA_URL, SUPA_ANON);
      const { data: { user } } = await userSb.auth.getUser(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { data: existing } = await sb().from('profiles').select('*').eq('id', user.id).single();
      if (existing) {
        // handle_new_user already made the profile from the sign-up details. In the first week
        // (people confirm their email late), finish sign-up here: the bank details typed on
        // /create-account (never put in auth metadata; only set while none are saved) and the
        // welcome email (once), which used to be queued only below.
        const fresh = Date.now() - Date.parse(existing.created_at) < 7 * 864e5;
        if (fresh) {
          const b = await _noBankUnlessLive(req.body?.profile || req.body || {});
          if (['organizer', 'business'].includes(existing.role) && !existing.paystack_account_number
              && Object.hasOwn(SA_BANK_CODES, b.bank_name || '') && /^\d{6,16}$/.test(String(b.account_number || ''))) {
            const { data: upd } = await sb().from('profiles').update({
              paystack_bank_name: b.bank_name,
              paystack_account_number: String(b.account_number),
              paystack_business_name: String(b.business_name || existing.display_name || '').slice(0, 80) || null,
            }).eq('id', user.id).select().single();
            if (upd) Object.assign(existing, upd);
          }
          const { count, error: cntErr } = await sb().from('pending_emails').select('id', { count: 'exact', head: true })
            .eq('type', 'welcome').eq('recipient_email', user.email);
          // awaited: Vercel stops the function once the response is sent, so a pending insert is lost
          if (!cntErr && !count) await queueEmail('welcome', user.email, { display_name: existing.display_name }).catch(() => {});
        }
        return res.status(200).json({ profile: existing });
      }

      const b = await _noBankUnlessLive(req.body || {});
      const displayName = (b.display_name || user.user_metadata?.full_name || user.email?.split('@')[0] || 'Pulsefy User').slice(0, 80);
      const rawUsername = b.username || user.user_metadata?.username || '';
      const username = rawUsername.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 20) || `user_${user.id.slice(0, 8)}`;
      const role = ['organizer', 'business'].includes(user.user_metadata?.role) ? user.user_metadata.role : 'user'; // sign-up choice, not the request body
      const genres = Array.isArray(b.genres) ? b.genres.slice(0, 10) : [];

      const { data: created } = await sb().from('profiles').insert({
        id:           user.id,
        email:        user.email,
        username,
        display_name: displayName,
        role,
        genres:       genres.length ? genres : null,
        avatar_url:   b.avatar_url || user.user_metadata?.avatar_url || null,
        bio:          b.bio ? String(b.bio).slice(0, 300) : null,
        dob:          b.dob || null,
        phone:        b.phone ? String(b.phone).slice(0, 20) : null,
        province:     b.province || null,
        city:         b.city || null,
        paystack_bank_name:     Object.hasOwn(SA_BANK_CODES, b.bank_name || '') ? b.bank_name : null,
        paystack_account_number: b.account_number ? String(b.account_number) : null,
        paystack_business_name: b.business_name || displayName,
      }).select().single();

      // Auto-create Paystack subaccount for organizer/business
      if (['organizer','business'].includes(role) && Object.hasOwn(SA_BANK_CODES, b.bank_name || '') && b.account_number) {
        const subCode = await createPaystackSubaccount(
          b.business_name || displayName, b.bank_name, String(b.account_number), user.email
        );
        if (subCode) {
          await sb().from('profiles').update({ paystack_subaccount_code: subCode }).eq('id', user.id);
          if (created) created.paystack_subaccount_code = subCode;
        }
      }

      // Queue welcome email (non-blocking, retried by cron)
      queueEmail('welcome', user.email, { display_name: displayName }).catch(() => {});

      return res.status(200).json({ profile: created, created: true });
    }

    /* ─── PATCH /auth/profile ─────────────────────────────── */
    if (url === '/auth/profile' && req.method === 'PATCH') {
      const token = tokenFrom(req);
      if (!token) return res.status(401).json({ error: 'Unauthorized' });

      const userSb = createClient(SUPA_URL, SUPA_ANON);
      const { data: { user } } = await userSb.auth.getUser(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const b = await _noBankUnlessLive(req.body || {});
      const updates = {};
      if (b.username && !/^[A-Za-z0-9_.]{1,30}$/.test(String(b.username)))
        return res.status(400).json({ error: 'Usernames can only use letters, numbers, _ and .' });
      if (b.avatar_url && (typeof b.avatar_url !== 'string' || !SAFE_URL.test(b.avatar_url)))
        return res.status(400).json({ error: 'Photo must be a web link' });
      if (b.display_name)    updates.display_name            = String(b.display_name).slice(0, 80);
      if (b.username)        updates.username                = String(b.username);
      if (b.bio)             updates.bio                     = String(b.bio).slice(0, 300);
      if (b.city)            updates.city                    = String(b.city).slice(0, 80);
      if (b.province)        updates.province                = String(b.province).slice(0, 80);
      if (b.avatar_url)      updates.avatar_url              = b.avatar_url;
      if (Array.isArray(b.genres)) updates.genres            = b.genres.slice(0, 10).map(g => String(g).slice(0, 40));
      // Role is never changed here: it's set once at sign-up (handle_new_user), so a fan
      // account can't make itself an organizer or business.
      if (b.bank_name && !Object.hasOwn(SA_BANK_CODES, b.bank_name)) return res.status(400).json({ error: "Payouts can't be sent to that bank yet — choose one from the list" });
      if (b.bank_name)       updates.paystack_bank_name      = b.bank_name;
      if (b.account_number)  updates.paystack_account_number = String(b.account_number);
      if (b.business_name)   updates.paystack_business_name  = b.business_name;
      // New bank details: drop the cached Paystack transfer recipient so payouts use the new account
      if (b.bank_name || b.account_number) updates.paystack_recipient_code = null;

      if (!Object.keys(updates).length) return res.status(400).json({ error: 'No fields to update' });

      const { data: updated, error: upErr } = await sb().from('profiles').update(updates).eq('id', user.id).select().single();
      if (upErr?.code === '23505') return res.status(409).json({ error: 'That username is taken' });
      if (upErr) return res.status(500).json({ error: upErr.message });

      // Auto-create or refresh Paystack subaccount
      let subCode = updated?.paystack_subaccount_code || null;
      if (!subCode && b.bank_name && b.account_number) {
        const { data: prof } = await sb().from('profiles').select('role,display_name,email').eq('id', user.id).single();
        if (['organizer','business'].includes(prof?.role)) {
          subCode = await createPaystackSubaccount(
            b.business_name || prof.display_name, b.bank_name, String(b.account_number), user.email || prof.email
          );
          if (subCode) await sb().from('profiles').update({ paystack_subaccount_code: subCode }).eq('id', user.id);
        }
      }

      return res.status(200).json({ ok: true, paystack_subaccount_code: subCode || null });
    }

    /* ─── POST /auth/register-business ───────────────────── */
    if (url === '/auth/register-business' && req.method === 'POST') {
      // Public endpoint that creates auth users — strict per-IP cap.
      if (rateLimited(req, res, { key: 'reg-biz', limit: 5, windowMs: 3600000 })) return;
      const b = await _noBankUnlessLive(req.body || {});
      // Shared validator rejects malformed emails before we create an auth
      // user (public, unauthenticated endpoint — validate at the door).
      const v = validate(req, res, { email: { type: 'email', required: true } });
      if (!v) return;
      const email    = v.email.toLowerCase();
      const password = b.password || '';
      const name     = (b.business_name || b.display_name || b.name || '').trim();
      const role     = b.role === 'organizer' ? 'organizer' : 'business';

      if (!password || !name)
        return res.status(400).json({ error: 'password and business_name are required' });

      // Block obvious duplicates: same business name in the same city, or same phone number already on file
      const dupCity = (b.city || '').trim();
      if (role === 'business') {
        let dupQuery = sb().from('businesses').select('id').ilike('name', name);
        if (dupCity) dupQuery = dupQuery.ilike('city', dupCity);
        const { data: dupByName } = await dupQuery.limit(1);
        if (dupByName?.length) return res.status(409).json({ error: 'A business with this name already exists in this city. Contact support if this is your business.' });

        if (b.phone) {
          const { data: dupByPhone } = await sb().from('businesses').select('id').eq('phone', b.phone).limit(1);
          if (dupByPhone?.length) return res.status(409).json({ error: 'A business is already registered with this phone number.' });
        }
      }

      // Create auth user via admin API
      const adminSb = createClient(SUPA_URL, SUPA_SVC);
      const { data: newUser, error: signUpErr } = await adminSb.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { full_name: name, role }
      });
      if (signUpErr) {
        if ((signUpErr.message || '').toLowerCase().includes('already registered'))
          return res.status(409).json({ error: 'An account with that email already exists.' });
        return res.status(400).json({ error: signUpErr.message });
      }
      const uid = newUser.user.id;

      // Upsert profile
      const username = (b.username || name).replace(/[^a-zA-Z0-9_]/g,'').slice(0,30) || `biz_${uid.slice(0,8)}`;
      await sb().from('profiles').upsert({
        id: uid, email, username,
        display_name: name,
        role,
        city:     b.city     || null,
        province: b.province || null,
        bio:      b.bio      ? String(b.bio).slice(0,300) : null,
        paystack_bank_name:      Object.hasOwn(SA_BANK_CODES, b.bank_name || '') ? b.bank_name : null,
        paystack_account_number: b.account_number ? String(b.account_number) : null,
        paystack_business_name:  name,
      });

      // Insert into businesses table. Column names must match the live
      // schema (email/phone, not contact_email/contact_phone) and category
      // is NOT NULL — a missing one breaks the row, so default it.
      if (role === 'business') {
        const { error: bizErr } = await sb().from('businesses').insert({
          id:        uid, // the dashboard keys menu, orders and missions on the owner's id
          owner_id:  uid,
          name,
          category:  b.category || b.type || 'other',
          city:      b.city     || null,
          province:  b.province || null,
          suburb:    b.suburb   || null,
          address:   b.address  || null,
          email,
          phone:     b.phone    || null,
          is_verified: false,
        });
        if (bizErr) {
          console.error('[register-business] biz insert failed:', bizErr.message);
        } else {
          // Geocode address → lat/lon (best-effort). Awaited: Vercel freezes the
          // function once the response is sent, so a fire-and-forget never lands.
          const geoQuery = [b.address, b.suburb, b.city, b.province, 'South Africa'].filter(Boolean).join(', ');
          try {
            const coords = await geocodeSA(geoQuery);
            if (coords) await sb().from('businesses').update({ lat: coords.lat, lon: coords.lon }).eq('owner_id', uid);
          } catch { /* location can be set later from the dashboard */ }
        }
      }

      // Auto-create Paystack subaccount if bank details provided
      let subCode = null;
      if (Object.hasOwn(SA_BANK_CODES, b.bank_name || '') && b.account_number) {
        subCode = await createPaystackSubaccount(name, b.bank_name, String(b.account_number), email);
        if (subCode) await sb().from('profiles').update({ paystack_subaccount_code: subCode }).eq('id', uid);
      }

      queueEmail('welcome', email, { display_name: name }).catch(() => {});

      // Sync to HubSpot CRM (awaited — Vercel freezes the function after the response)
      await syncBusinessRegistration({ name, email, phone: b.phone || null, city: b.city || null, province: b.province || null, category: b.category || b.type || null, role });

      return res.status(200).json({ ok: true, user_id: uid, paystack_subaccount_code: subCode });
    }

    /* ─── GET /health ─────────────────────────────────────── */
    if (url === '/health' && req.method === 'GET') {
      return res.status(200).json({ status: 'ok', ts: new Date().toISOString() });
    }

    /* ─── GET /notifications ──────────────────────────────── */
    if (url === '/notifications' && req.method === 'GET') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const page   = Math.max(1, parseInt(q.page  || '1'));
      const limit  = Math.min(50, parseInt(q.limit || '20'));
      const offset = (page - 1) * limit;

      const { data, error, count } = await sb().from('notifications')
        .select('*', { count: 'exact' })
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .range(offset, offset + limit - 1);

      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ notifications: data || [], total: count || 0, page, limit });
    }

    /* ─── GET /notifications/count ───────────────────────── */
    if (url === '/notifications/count' && req.method === 'GET') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { count, error } = await sb().from('notifications')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', user.id)
        .eq('read', false);

      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ count: count || 0 });
    }

    /* ─── PATCH /notifications/:id/read ──────────────────── */
    const notifId = url.match(/^\/notifications\/([^/]+)\/read$/)?.[1];
    if (notifId && req.method === 'PATCH') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { error } = await sb().from('notifications')
        .update({ read: true })
        .eq('id', notifId)
        .eq('user_id', user.id);

      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ success: true });
    }

    /* ─── POST /notifications/mark-all-read ──────────────── */
    if (url === '/notifications/mark-all-read' && req.method === 'POST') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { error } = await sb().from('notifications')
        .update({ read: true })
        .eq('user_id', user.id)
        .eq('read', false);

      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ success: true });
    }

    /* ─── GET /reactions/aggregate ───────────────────────────
       Per-entity emoji reaction counts + the viewer's own reaction.
       Needs service-role reads because RLS on `reactions` only exposes
       a user's own rows, so clients can't aggregate across users. */
    if (url === '/reactions/aggregate' && req.method === 'GET') {
      const entity_type = q.entity_type || 'post';
      const ids = String(q.ids || '').split(',').map(s => s.trim()).filter(Boolean).slice(0, 100);
      if (!ids.length) return res.status(200).json({ counts: {}, mine: {} });

      const { data: rx } = await sb().from('reactions')
        .select('entity_id,type,user_id').eq('entity_type', entity_type).in('entity_id', ids);

      const token  = tokenFrom(req);
      const viewer = token ? await verifyToken(token) : null;

      const counts = {}, mine = {};
      (rx || []).forEach(r => {
        if (r.type === 'like') return; // plain likes tracked via like_count
        (counts[r.entity_id] = counts[r.entity_id] || {})[r.type] =
          (counts[r.entity_id][r.type] || 0) + 1;
        if (viewer && r.user_id === viewer.id) mine[r.entity_id] = r.type;
      });
      return res.status(200).json({ counts, mine });
    }

    /* ─── POST /reactions ────────────────────────────────── */
    if (url === '/reactions' && req.method === 'POST') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { entity_type, entity_id, type = 'like' } = req.body || {};
      if (!entity_type || !entity_id) return res.status(400).json({ error: 'entity_type and entity_id required' });
      if (!['post', 'comment', 'event', 'events', 'business', 'businesses'].includes(entity_type)) return res.status(400).json({ error: 'Invalid entity_type' });
      if (entity_type === 'post' && !(await canSeePost(entity_id, user.id))) return res.status(404).json({ error: 'Post not found' });

      const userClient = sbAs(token);

      // Insert-only (idempotent): an existing reaction stays. Unlike is DELETE /reactions.
      const { data: existing } = await userClient.from('reactions')
        .select('user_id').eq('user_id', user.id).eq('entity_id', entity_id).eq('type', type).maybeSingle();
      if (existing) return res.status(200).json({ liked: true });

      const { error: insErr } = await userClient.from('reactions').insert({ user_id: user.id, entity_type, entity_id, type });
      if (insErr?.code === '23505') return res.status(200).json({ liked: true }); // lost a double-tap race
      if (insErr) return res.status(400).json({ error: insErr.message });

      // DB triggers handle the count (trg_sync_like_count_insert) and the
      // notification (trg_notif_on_reaction) — don't insert one here too.
      return res.status(200).json({ liked: true });
    }

    /* ─── DELETE /reactions ──────────────────────────────── */
    if (url === '/reactions' && req.method === 'DELETE') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { entity_id, type = 'like' } = req.body || {};
      if (!entity_id) return res.status(400).json({ error: 'entity_id required' });

      const userClient = sbAs(token);

      const { data: existing } = await userClient.from('reactions')
        .select('user_id').eq('user_id', user.id).eq('entity_id', entity_id).eq('type', type).maybeSingle();

      if (!existing) return res.status(200).json({ liked: false });

      await userClient.from('reactions').delete().eq('user_id', user.id).eq('entity_id', entity_id).eq('type', type);
      // DB trigger handles count decrement automatically
      return res.status(200).json({ liked: false });
    }

    /* ─── POST /reposts ──────────────────────────────────── */
    // Toggle a repost. The browser Supabase client is anon-only (no session
    // token attached), so a direct client insert fails RLS — reposts must go
    // through here with the user's JWT, like reactions.
    if (url === '/reposts' && req.method === 'POST') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { post_id } = req.body || {};
      if (!post_id) return res.status(400).json({ error: 'post_id required' });
      if (!(await canSeePost(post_id, user.id))) return res.status(404).json({ error: 'Post not found' });

      // Write with the service-role client. The JWT is already verified above
      // and user.id is authoritative (never client-supplied), so this is safe
      // and avoids any RLS-policy pitfalls on the reposts table.
      const svc = sb();
      const { data: existing } = await svc.from('reposts')
        .select('id').eq('user_id', user.id).eq('post_id', post_id).maybeSingle();

      let reposted;
      if (existing) {
        await svc.from('reposts').delete().eq('user_id', user.id).eq('post_id', post_id);
        reposted = false;
      } else {
        const { error: insErr } = await svc.from('reposts').insert({ user_id: user.id, post_id });
        if (insErr && insErr.code !== '23505') return res.status(400).json({ error: insErr.message });
        reposted = true;
        // Notify the original author (best-effort — never let this fail the
        // repost). NB: the Supabase query builder is a thenable with no
        // .catch(), so use try/await, not .catch().
        try {
          const { data: p } = await sb().from('posts').select('user_id').eq('id', post_id).single();
          if (p && p.user_id !== user.id) {
            const { data: prof } = await sb().from('profiles').select('display_name').eq('id', user.id).single();
            const name = prof?.display_name || 'Someone';
            await sb().from('notifications').insert({
              user_id: p.user_id, type: 'repost', from_user_id: user.id,
              from_display_name: name, entity_id: post_id, entity_type: 'post',
              message: `${name} reposted your post`,
            });
          }
        } catch (e) { /* notification is non-critical */ }
      }

      const { count } = await sb().from('reposts')
        .select('id', { count: 'exact', head: true }).eq('post_id', post_id);
      return res.status(200).json({ reposted, count: count || 0 });
    }

    /* ─── POST /follows ──────────────────────────────────── */
    if (url === '/follows' && req.method === 'POST') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { following_id } = req.body || {};
      if (!following_id) return res.status(400).json({ error: 'following_id required' });
      if (following_id === user.id) return res.status(400).json({ error: 'Cannot follow yourself' });

      const { error } = await sbAs(token).from('follows').insert({ follower_id: user.id, following_id });
      if (error && error.code !== '23505') return res.status(400).json({ error: error.message });
      // trg_notif_on_follow sends the "started following you" notification.
      return res.status(200).json({ following: true });
    }

    /* ─── DELETE /follows ────────────────────────────────── */
    if (url === '/follows' && req.method === 'DELETE') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { following_id } = req.body || {};
      if (!following_id) return res.status(400).json({ error: 'following_id required' });

      await sb().from('follows').delete()
        .eq('follower_id', user.id).eq('following_id', following_id);

      return res.status(200).json({ following: false });
    }

    /* ─── GET /comments ──────────────────────────────────── */
    // Returns threaded comments: top-level first, replies attached as
    // `replies[]` on each parent. Production DB uses `body` column;
    // we alias it to `content` in the response so existing UI callers
    // keep working.
    if (url === '/comments' && req.method === 'GET') {
      const entity_id   = q.entity_id;
      const entity_type = q.entity_type || 'post';
      if (!entity_id) return res.status(400).json({ error: 'entity_id required' });

      const viewer = entity_type === 'post' && tokenFrom(req) ? await verifyToken(tokenFrom(req)) : null;
      if (entity_type === 'post' && !(await canSeePost(entity_id, viewer?.id || null))) {
        return res.status(200).json({ comments: [], flat: [], can_comment: false,
          comment_notice: 'Only followers can see and comment on this post.' });
      }

      const { data, error } = await sb().from('comments')
        .select('id,user_id,body,parent_id,like_count,created_at')
        .eq('entity_id', entity_id)
        .eq('entity_type', entity_type)
        .order('created_at', { ascending: true })
        .limit(200);

      if (error) return res.status(400).json({ error: error.message });

      const profileIds = [...new Set((data || []).map(c => c.user_id))];
      let profileMap = {};
      if (profileIds.length) {
        const { data: profiles } = await sb().from('profiles')
          .select('id,username,display_name,avatar_url').in('id', profileIds);
        (profiles || []).forEach(p => { profileMap[p.id] = p; });
      }

      const enriched = (data || []).map(c => ({
        ...c, content: c.body, profile: profileMap[c.user_id] || null, replies: []
      }));
      const byId = Object.fromEntries(enriched.map(c => [c.id, c]));
      const top = [];
      for (const c of enriched) {
        if (c.parent_id && byId[c.parent_id]) byId[c.parent_id].replies.push(c);
        else top.push(c);
      }
      // Privacy: tell the viewer whether they may comment (anon → false).
      // comment_notice is the reason to show in place of the input, or null.
      let gate = {};
      if (entity_type === 'post') {
        const notice = await postCommentBlock(entity_id, viewer?.id || null);
        gate = { can_comment: !!viewer && !notice, comment_notice: notice };
      }
      return res.status(200).json({ comments: top, flat: enriched, ...gate });
    }

    /* ─── POST /comments ─────────────────────────────────── */
    // Accepts {entity_id, entity_type, content|body, parent_id?}.
    // The DB column is `body` — we accept either name and write to body.
    // Notification creation is handled by trg_notif_on_comment (DB
    // trigger); do NOT create one here or it will double-fire.
    if (url === '/comments' && req.method === 'POST') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { entity_id, entity_type = 'post', content, body, parent_id } = req.body || {};
      const text = (body ?? content ?? '').trim();
      if (!entity_id || !text) return res.status(400).json({ error: 'entity_id and body/content required' });
      if (text.length > 500) return res.status(400).json({ error: 'comment too long (max 500)' });
      if (!['post', 'event', 'events', 'business', 'businesses'].includes(entity_type)) return res.status(400).json({ error: 'Invalid entity_type' });
      if (parent_id) {
        const { data: parent } = await sb().from('comments').select('entity_id,entity_type').eq('id', parent_id).maybeSingle();
        if (!parent || String(parent.entity_id) !== String(entity_id) || parent.entity_type !== entity_type)
          return res.status(400).json({ error: 'Reply must be on the same post' });
      }

      if (entity_type === 'post') {
        const block = await postCommentBlock(entity_id, user.id);
        if (block) return res.status(403).json({ error: block });
      }

      const insertRow = { user_id: user.id, entity_id, entity_type, body: text };
      if (parent_id) insertRow.parent_id = parent_id;

      const { data: comment, error } = await sbAs(token).from('comments')
        .insert(insertRow).select().single();

      // DB trigger backstop (e.g. permission changed between check and insert).
      if (error && (/COMMENTS_NOT_ALLOWED/.test(error.message || '') || (error.code === '42501' && entity_type === 'post')))
        return res.status(403).json({ error: "You can't comment on this post." });
      if (error) return res.status(400).json({ error: error.message });
      // posts.comment_count is kept by trg_sync_comment_count_insert — no manual +1.

      return res.status(200).json({ comment: { ...comment, content: comment.body }, success: true });
    }

    /* ─── DELETE /comments/:id (delete own comment) ───────── */
    // Replies by others survive: detach them (parent_id FK is ON DELETE CASCADE)
    // before deleting. trg_sync_comment_count_delete keeps posts.comment_count.
    const delCmtId = url.match(/^\/comments\/([^/]+)$/)?.[1];
    if (delCmtId && req.method === 'DELETE') {
      const user = await verifyToken(tokenFrom(req));
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const { data: cmt } = await sb().from('comments').select('user_id').eq('id', delCmtId).maybeSingle();
      if (!cmt) return res.status(404).json({ error: 'Comment not found' });
      if (cmt.user_id !== user.id) return res.status(403).json({ error: 'Not your comment' });

      const { data: replies, error: detachErr } = await sb().from('comments')
        .update({ parent_id: null }).eq('parent_id', delCmtId).select('id');
      if (detachErr) return res.status(400).json({ error: 'Could not delete comment — try again' });
      const { error } = await sb().from('comments').delete().eq('id', delCmtId).eq('user_id', user.id);
      if (error) {
        // Put the replies back under the comment so a failed delete changes nothing.
        const ids = (replies || []).map(r => r.id);
        if (ids.length) await sb().from('comments').update({ parent_id: delCmtId }).in('id', ids);
        return res.status(400).json({ error: 'Could not delete comment — try again' });
      }
      return res.status(200).json({ success: true });
    }

    const adminUserMatch = url.match(/^\/admin\/users\/([^/]+)$/);
    if (adminUserMatch && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
      }

      const userId = adminUserMatch[1];
      const { suspended, role, subscription_type } = req.body || {};

      const updates = {};
      if (typeof suspended === 'boolean') updates.suspended = suspended;
      if (role && ['user', 'business', 'admin', 'organizer'].includes(role)) updates.role = role;
      if (subscription_type && ['free', 'premium', 'trial'].includes(subscription_type)) {
        updates.subscription_type = subscription_type;
        if (subscription_type !== 'trial') updates.trial_expires_at = null;
      }

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ error: 'No valid updates provided' });
      }
      
      const { data, error } = await sb()
        .from('profiles')
        .update(updates)
        .eq('id', userId)
        .select()
        .single();
      
      if (error) throw error;

      // Log the admin action
      const adminName = auth.profile.display_name || auth.user.email || 'Admin';
      const targetName = data.display_name || data.email || userId;
      if (updates.suspended === true)  await logAdminAction(auth.user.id, adminName, 'suspend',               userId, targetName, updates);
      if (updates.suspended === false) await logAdminAction(auth.user.id, adminName, 'unsuspend',             userId, targetName, updates);
      if (updates.role)                await logAdminAction(auth.user.id, adminName, 'role_change',           userId, targetName, updates);
      if (updates.subscription_type)   await logAdminAction(auth.user.id, adminName, 'subscription_change',  userId, targetName, updates);

      return res.status(200).json({ success: true, profile: data });
    }

    // POST /admin/users/:id/trial - Grant free trial
    const adminTrialMatch = url.match(/^\/admin\/users\/([^/]+)\/trial$/);
    if (adminTrialMatch && req.method === 'POST') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
      }

      const userId = adminTrialMatch[1];
      const { months } = req.body || {};
      
      if (![1, 2, 3].includes(months)) {
        return res.status(400).json({ error: 'Months must be 1, 2, or 3' });
      }
      
      const expiresAt = new Date();
      expiresAt.setMonth(expiresAt.getMonth() + months);
      
      const { data, error } = await sb()
        .from('profiles')
        .update({ trial_expires_at: expiresAt.toISOString(), subscription_type: 'trial' })
        .eq('id', userId)
        .select()
        .single();
      
      if (error) throw error;
      
      return res.status(200).json({ success: true, trial_expires_at: data.trial_expires_at });
    }

    // GET /admin/users - List all users
    if (url === '/admin/users' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
      }

      const { data, error } = await sb()
        .from('profiles')
        .select('id,email,role,display_name,subscription_type,trial_expires_at,suspended,created_at')
        .order('created_at', { ascending: false });
      
      if (error) throw error;
      
      return res.status(200).json({ users: data });
    }

    /* ─── POST /auth/ensure-business-profile ────────────────── */
    if (url === '/auth/ensure-business-profile' && req.method === 'POST') {
      const token = tokenFrom(req);
      const user = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const supabase = sb();
      let { data: profile, error: profileError } = await supabase.from('profiles').select('*').eq('id', user.id).single();
      
      if (profileError && profileError.code !== 'PGRST116') throw profileError;

      if (!profile) {
        const bizName = user.user_metadata?.full_name || user.email.split('@')[0];
        const { data: newProfile, error: createError } = await supabase.from('profiles').insert({
          id: user.id, email: user.email,
          display_name: bizName,
          avatar_url: user.user_metadata?.avatar_url,
          role: 'business'
        }).select().single();
        if (createError) throw createError;
        profile = newProfile;

        // Non-blocking welcome email for new business accounts
        queueEmail('welcome', user.email, { display_name: bizName }).catch(() => {});
      } else if (!profile.role || profile.role === 'user') {
        // Only a brand-new sign-up (e.g. Google on the business login) becomes a business.
        // An existing fan account can never turn itself into a business account.
        if (Date.now() - new Date(profile.created_at).getTime() > 3600000)
          return res.status(403).json({ error: 'This is a fan account. Business dashboards need their own account — sign up for a business account with a different email.', code: 'FAN_ACCOUNT' });
        const { data: updatedProfile, error: updateError } = await supabase.from('profiles').update({ role: 'business' }).eq('id', user.id).select().single();
        if (updateError) throw updateError;
        profile = updatedProfile;
      }

      // Ensure a businesses row exists for business-role profiles. RLS on
      // pickup_orders/menu_items keys off businesses.owner_id = auth.uid(),
      // so a business owner with no row sees no orders and can't manage their
      // menu. This self-heals pre-existing profiles, not just brand-new ones.
      if (profile.role === 'business') {
        const { data: bizRow } = await supabase.from('businesses').select('id').eq('owner_id', user.id).maybeSingle();
        if (!bizRow) {
          await supabase.from('businesses').insert({
            id: profile.id, owner_id: profile.id,
            name: profile.display_name || user.email.split('@')[0] || 'Business',
            category: 'other', is_active: true,
            city: profile.city || null, province: profile.province || null,
          });
        }
      }
      return res.status(200).json({ profile });
    }

    /* ─── GET /quicket-events ─────────────────────────────── */
    if (url === '/quicket-events' && req.method === 'GET') {
      if (rateLimited(req, res, { key: 'quicket', limit: 20, windowMs: 60000 })) return;

      const city  = q.city  || 'all';   // 'all' | 'kzn' | 'jhb' | 'durban' | 'johannesburg' | ...
      const genre = q.genre || 'all';
      const free  = q.free === '1' || q.free === 'true';
      const limit = Math.min(parseInt(q.limit || '200'), 500);

      // Cities to fetch — biased toward KZN + JHB metros
      const KZN = ['Durban', 'Pietermaritzburg', 'Umhlanga'];
      const JHB = ['Johannesburg', 'Sandton', 'Pretoria'];
      let citiesToFetch;
      if (city === 'all')              citiesToFetch = [...KZN, ...JHB];
      else if (city === 'kzn')         citiesToFetch = KZN;
      else if (city === 'jhb' || city === 'johannesburg') citiesToFetch = JHB;
      else if (city === 'durban')      citiesToFetch = ['Durban'];
      else                              citiesToFetch = [city];

      try {
        let events = await fetchQuicketEvents(citiesToFetch, genre);
        if (free) events = events.filter(e => e.is_free);
        // Free events first, then by date ascending
        events.sort((a, b) => {
          if (a.is_free !== b.is_free) return a.is_free ? -1 : 1;
          return new Date(a.date_local) - new Date(b.date_local);
        });
        events = events.slice(0, limit);
        // Don't cache while we're debugging the integration — re-enable s-maxage=1800 once stable
        res.setHeader('Cache-Control', 'no-store');
        return res.status(200).json({ events, total: events.length, source: 'quicket', cities_tried: citiesToFetch });
      } catch(e) {
        console.error('[Quicket]', e.message);
        return res.status(502).json({ error: 'Failed to fetch Quicket events', detail: e.message });
      }
    }

    /* /verify-request lives in api/payments/index.js (see vercel.json
       rewrite: /api/verify-request → /api/payments). Don't re-add it here. */

    /* ─── GET /admin/verifications ─────────────────────────── */
    if (url === '/admin/verifications' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
      }
      const { data, error } = await sb()
        .from('profiles')
        .select('id,email,display_name,role,verif_status,verif_request,is_verified,face_scan_url,id_doc_url,created_at')
        .in('verif_status', ['pending', 'approved', 'rejected'])
        .order('created_at', { ascending: false });
      if (error) return res.status(400).json({ error: error.message });
      // Sign URLs from the private verification-docs bucket so the admin browser can render them
      const signOne = async (url) => {
        if (!url || !url.includes('/verification-docs/')) return url;
        try {
          const path = url.split('/verification-docs/')[1].split('?')[0];
          const { data: s } = await sb().storage.from('verification-docs').createSignedUrl(path, 3600);
          return s?.signedUrl || url;
        } catch { return url; }
      };
      const verifications = await Promise.all((data || []).map(async (row) => ({
        ...row,
        face_scan_url: await signOne(row.face_scan_url),
        id_doc_url:    await signOne(row.id_doc_url),
      })));
      return res.status(200).json({ verifications });
    }

    /* ─── GET /admin/events ─────────────────────────────────── */
    if (url === '/admin/events' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
      const filter = req.query?.filter || 'pending';
      let query = sb().from('events').select('id,name,venue_name,venue_city,date_local,genre,organiser_id,organiser_name,approved,created_at').order('created_at', { ascending: false });
      if (filter === 'pending') query = query.eq('approved', false);
      const { data, error } = await query;
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ events: data || [] });
    }

    /* ─── PATCH /admin/events/:id ───────────────────────────── */
    const adminEventMatch = url.match(/^\/admin\/events\/([^/]+)$/);
    if (adminEventMatch && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
      const eventId = adminEventMatch[1];
      const { approved } = req.body || {};
      const { data: evtRow } = await sb().from('events').select('name,organiser_name,organiser_id').eq('id', eventId).single();
      const adminName = auth.profile.display_name || auth.user.email || 'Admin';
      if (approved === false) {
        const { error } = await sb().from('events').delete().eq('id', eventId);
        if (error) return res.status(400).json({ error: error.message });
        await logAdminAction(auth.user.id, adminName, 'event_reject', eventId, evtRow?.name || eventId, {});
        if (evtRow?.organiser_id) {
          await sb().from('notifications').insert({
            user_id: evtRow.organiser_id, type: 'event_rejected',
            entity_id: eventId, entity_type: 'event',
            from_display_name: 'Pulsefy Admin',
            message: `Your event "${evtRow.name}" was not approved. Please review and resubmit, or contact support.`,
          }).then(null, () => {});
        }
        return res.status(200).json({ success: true, deleted: true });
      }
      const { data, error } = await sb().from('events').update({ approved: true }).eq('id', eventId).select().single();
      if (error) return res.status(400).json({ error: error.message });
      await logAdminAction(auth.user.id, adminName, 'event_approve', eventId, evtRow?.name || eventId, {});
      if (evtRow?.organiser_id) {
        await sb().from('notifications').insert({
          user_id: evtRow.organiser_id, type: 'event_approved',
          entity_id: eventId, entity_type: 'event',
          from_display_name: 'Pulsefy Admin',
          message: `🎉 Your event "${evtRow.name}" has been approved and is now live on the map!`,
        }).then(null, () => {});
      }
      return res.status(200).json({ success: true, event: data });
    }

    /* ─── PATCH /admin/verifications/:id ───────────────────── */
    const verifMatch = url.match(/^\/admin\/verifications\/([^/]+)$/);
    if (verifMatch && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
      }
      const targetId = verifMatch[1];
      const { action, notes } = req.body || {};
      if (!['approve', 'reject'].includes(action)) {
        return res.status(400).json({ error: 'action must be approve or reject' });
      }
      const updates = {
        verif_status: action === 'approve' ? 'approved' : 'rejected',
        is_verified:  action === 'approve',
      };
      const { data, error } = await sb().from('profiles').update(updates).eq('id', targetId).select().single();
      if (error) return res.status(400).json({ error: error.message });

      // Notify the user about verification result
      const adminName = auth.profile.display_name || 'Pulsefy Admin';
      const msg = action === 'approve'
        ? '🎉 Your profile has been verified! Your Pulsefy verified badge is now active.'
        : `Your verification application was not approved. ${notes ? 'Reason: ' + notes : 'Please re-apply with complete and accurate information.'}`;
      await sb().from('notifications').insert({
        user_id:           targetId,
        type:              'verification',
        from_user_id:      auth.user.id,
        from_display_name: adminName,
        message:           msg,
        entity_type:       'profile',
        entity_id:         targetId,
        data:              { action, notes: notes || null },
        read:              false,
      });
      await logAdminAction(auth.user.id, adminName, action === 'approve' ? 'verif_approve' : 'verif_reject', targetId, data?.display_name || targetId, { notes });

      // Non-blocking verification result email
      const targetEmail = data?.email;
      const targetName  = data?.display_name;
      if (targetEmail) {
        if (action === 'approve') {
          queueEmail('verif_approved', targetEmail, { display_name: targetName }).catch(() => {});
        } else {
          queueEmail('verif_rejected', targetEmail, { display_name: targetName, notes }).catch(() => {});
        }
      }

      return res.status(200).json({ success: true, profile: data });
    }


    /* ─── POST /admin/scrape ── OSM venue scraper (no API key needed) ─ */
    if (url === '/admin/scrape' && req.method === 'POST') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });

      const cities = q.cities ? q.cities.split(',') : ['Durban','Johannesburg'];
      const results = { inserted: 0, skipped: 0, errors: 0, cities_done: [] };

      // Venue type queries for OSM Overpass
      const VENUE_TYPES = [
        { filter: '["amenity"="nightclub"]',  category: 'club',        label: 'Club/Nightclub' },
        { filter: '["amenity"="bar"]',         category: 'bar',         label: 'Bar/Tavern' },
        { filter: '["amenity"="restaurant"]["cuisine"~"braai|shisa|grill|south_african|african",i]', category: 'shisanyama', label: 'Shisanyama/Braai' },
        { filter: '["tourism"="guest_house"]', category: 'bnb',         label: 'Guest House/BnB' },
        { filter: '["tourism"="hostel"]',      category: 'bnb',         label: 'Hostel' },
        { filter: '["tourism"="hotel"]',       category: 'hotel',       label: 'Hotel' },
        { filter: '["amenity"="events_venue"]',category: 'venue',       label: 'Events Venue' },
        { filter: '["leisure"="dance"]',        category: 'dance_venue', label: 'Dance Venue' },
      ];

      // Bounding boxes: [south, west, north, east]
      const CITY_BOXES = {
        'Durban':         '-30.1,30.7,-29.6,31.2',
        'Johannesburg':   '-26.4,27.8,-25.9,28.3',
        'Cape Town':      '-34.2,18.3,-33.7,18.7',
        'Pretoria':       '-25.9,28.0,-25.6,28.4',
        'Sandton':        '-26.2,28.0,-26.0,28.2',
        'KwaMashu':       '-29.8,30.9,-29.7,31.0',
        'Umlazi':         '-29.97,30.87,-29.87,30.97',
      };

      const overpassFetch = async (query) => {
        const body = 'data=' + encodeURIComponent(query);
        try {
          const r = await fetch('https://overpass-api.de/api/interpreter', {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Pulsefy/1.0' },
            body,
            signal: AbortSignal.timeout(20000),
          });
          if (!r.ok) return [];
          const j = await r.json();
          return j.elements || [];
        } catch { return []; }
      };

      for (const city of cities) {
        const bbox = CITY_BOXES[city];
        if (!bbox) continue;
        const province = { 'Durban':'KZN','KwaMashu':'KZN','Umlazi':'KZN','Johannesburg':'GP','Sandton':'GP','Cape Town':'WC','Pretoria':'GP' }[city] || null;

        for (const vt of VENUE_TYPES) {
          const overpassQuery = `[out:json][timeout:20];(node${vt.filter}(${bbox});way${vt.filter}(${bbox}););out body;`;
          const elements = await overpassFetch(overpassQuery);

          for (const el of elements) {
            const tags = el.tags || {};
            const name = tags.name || tags['name:en'];
            if (!name) continue;

            // skip if already in DB
            const { count } = await sb().from('scraped_leads')
              .select('id', { count: 'exact', head: true }).eq('name', name).eq('city', city);
            if (count > 0) { results.skipped++; continue; }

            const { error } = await sb().from('scraped_leads').insert({
              name,
              category:  vt.category,
              city,
              province,
              phone:     tags.phone || tags['contact:phone'] || null,
              website:   tags.website || tags['contact:website'] || null,
              instagram: tags['contact:instagram'] || null,
              facebook:  tags['contact:facebook'] || null,
              description: tags.description || `${vt.label} in ${city}`,
              source:    'osm',
              status:    'new',
            });

            if (error) results.errors++;
            else results.inserted++;
          }
        }
        results.cities_done.push(city);
      }

      await logAdminAction(auth.user.id, auth.profile.display_name || 'Admin', 'scrape_osm', null, null, results);
      return res.status(200).json({ success: true, ...results });
    }

    /* ─── GET /admin/banners ─────────────────────────────── */
    if (url === '/admin/banners' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
      const token = tokenFrom(req);
      const { data, error } = await sbAs(token).from('banners').select('*').order('created_at', { ascending: false });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ banners: data });
    }

    /* ─── POST /admin/banners ────────────────────────────── */
    if (url === '/admin/banners' && req.method === 'POST') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
      const { title, subtitle, target_url, target_type, image_url, bg_color, expires_at } = req.body || {};
      if (!title) return res.status(400).json({ error: 'title is required' });
      const token = tokenFrom(req);
      const { data, error } = await sbAs(token).from('banners').insert({
        title, subtitle: subtitle || null, target_url: target_url || null,
        target_type: target_type || 'external', image_url: image_url || null,
        bg_color: bg_color || '#FF5C00', is_active: true,
        expires_at: expires_at || null,
      }).select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(201).json({ banner: data });
    }

    /* ─── PATCH /admin/banners/:id ───────────────────────── */
    const bannerMatch = url.match(/^\/admin\/banners\/([^/]+)$/);
    if (bannerMatch && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
      const { data, error } = await sb().from('banners').update(req.body).eq('id', bannerMatch[1]).select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ banner: data });
    }

    /* ─── DELETE /admin/banners/:id ──────────────────────── */
    if (bannerMatch && req.method === 'DELETE') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
      const { error } = await sb().from('banners').delete().eq('id', bannerMatch[1]);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ success: true });
    }

    /* ─── GET /banners (public — active only) ────────────── */
    if (url === '/banners' && req.method === 'GET') {
      const now = new Date().toISOString();
      const { data, error } = await sb().from('banners')
        .select('id,title,subtitle,target_url,target_type,image_url,bg_color')
        .eq('is_active', true)
        .or(`expires_at.is.null,expires_at.gte.${now}`)
        .order('created_at', { ascending: false });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ banners: data });
    }

    /* ─── GET /push/vapid-public-key ────────────────────── */
    if (url === '/push/vapid-public-key' && req.method === 'GET') {
      return res.status(200).json({ key: process.env.VAPID_PUBLIC_KEY || null });
    }

    /* ─── POST /push/subscribe ──────────────────────────── */
    if (url === '/push/subscribe' && req.method === 'POST') {
      const token = tokenFrom(req);
      const user  = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const { subscription, city, genres } = req.body || {};
      if (!subscription?.endpoint) return res.status(400).json({ error: 'subscription required' });
      await sb().from('push_subscriptions').upsert({
        user_id:  user.id,
        endpoint: subscription.endpoint,
        p256dh:   subscription.keys?.p256dh || null,
        auth:     subscription.keys?.auth   || null,
        city:     city   || null,
        genres:   genres || [],
      }, { onConflict: 'endpoint' });
      return res.status(200).json({ ok: true });
    }

    /* ─── POST /admin/notify ─────────────────────────────── */
    if (url === '/admin/notify' && req.method === 'POST') {
      const auth = await authUser(req);
      if (!auth || auth.profile?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });

      const { title, body: msgBody, url: targetUrl = '/', target = 'all' } = req.body || {};
      if (!title || !msgBody) return res.status(400).json({ error: 'title and body required' });

      // Resolve target users
      let uq = sb().from('profiles').select('id,city,genres');
      if (target.startsWith('city:'))  uq = uq.ilike('city', target.slice(5));
      if (target.startsWith('genre:')) uq = uq.contains('genres', [target.slice(6)]);
      if (target.startsWith('user:'))  uq = uq.eq('id', target.slice(5));
      const { data: users } = await uq;
      if (!users?.length) return res.status(200).json({ notif_sent: 0, push_sent: 0 });

      // Batch-insert in-app notifications
      const notifs = users.map(u => ({
        user_id: u.id, type: 'broadcast',
        title, body: msgBody, message: msgBody,
        data: { url: targetUrl },
        from_display_name: 'Pulsefy',
      }));
      await sb().from('notifications').insert(notifs);

      // Web push (only if VAPID keys configured)
      let push_sent = 0;
      const VPUB = process.env.VAPID_PUBLIC_KEY;
      const VPRIV = process.env.VAPID_PRIVATE_KEY;
      if (VPUB && VPRIV) {
        try {
          const webpush = require('web-push');
          webpush.setVapidDetails('mailto:admin@pulsefy.co.za', VPUB, VPRIV);
          const ids = users.map(u => u.id);
          const { data: subs } = await sb().from('push_subscriptions').select('*').in('user_id', ids);
          const payload = JSON.stringify({ title, body: msgBody, url: targetUrl });
          await Promise.all((subs || []).map(s =>
            webpush.sendNotification(
              { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
              payload
            ).then(() => push_sent++).catch(() => {})
          ));
        } catch(e) { /* web-push not installed or keys invalid */ }
      }

      const adminName2 = auth.profile.display_name || auth.user.email || 'Admin';
      await logAdminAction(auth.user.id, adminName2, 'notification_broadcast', null, title, { target, recipients: notifs.length });
      return res.status(200).json({ notif_sent: notifs.length, push_sent });
    }

    /* ─── GET /promotions ───────────────────────────────── */
    if (url === '/promotions' && req.method === 'GET') {
      const city  = (q.city  || '').toLowerCase();
      const genre = (q.genre || '').toLowerCase();
      const now   = new Date().toISOString();

      const { data, error } = await sb().from('promotions')
        .select('*')
        .eq('is_active', true)
        .lte('starts_at', now)
        .or(`ends_at.is.null,ends_at.gt.${now}`)
        .order('priority', { ascending: false });

      if (error) return res.status(400).json({ error: error.message });

      const promos = (data || []).filter(p => {
        const cityOk  = !p.city_targets?.length  || !city  || p.city_targets.some(c => city.includes(c.toLowerCase()) || c.toLowerCase().includes(city));
        const genreOk = !p.genre_targets?.length || !genre || p.genre_targets.some(g => genre.includes(g.toLowerCase()) || g.toLowerCase().includes(genre));
        return cityOk && genreOk;
      });

      const featured  = promos.filter(p => p.placement === 'featured_weekend' || p.placement === 'both').slice(0, 5);
      const injected  = promos.filter(p => p.placement === 'feed_inject'      || p.placement === 'both').slice(0, 4);

      return res.status(200).json({ featured, injected });
    }

    /* ─── POST /promotions/create ────────────────────────── */
    if (url === '/promotions/create' && req.method === 'POST') {
      const _promoToken = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { role } = auth.profile;
      // Use user's JWT for RLS so auth.uid() matches owner_id in the insert policy
      const _promoDB = _promoToken ? sbAs(_promoToken) : sb();
      if (!['organizer','business','admin'].includes(role)) return res.status(403).json({ error: 'Organizer or business account required' });

      const {
        title, organiser_name, venue_name, venue_city, date_local, time_local,
        price_min, is_free, image_url, genre, external_url,
        city_targets, genre_targets, placement, duration_days, event_id,
      } = req.body || {};

      if (!title) return res.status(400).json({ error: 'title is required' });
      if ((image_url && !(typeof image_url === 'string' && SAFE_URL.test(image_url))) || (external_url && !(typeof external_url === 'string' && SAFE_URL.test(external_url))))
        return res.status(400).json({ error: 'Image and link must be full web addresses starting with https://' });
      if (!['featured_weekend','feed_inject','both'].includes(placement))
        return res.status(400).json({ error: 'placement must be featured_weekend, feed_inject, or both' });

      // If event_id provided, verify ownership
      if (event_id) {
        const { data: ev } = await sb().from('events').select('organiser_id').eq('id', event_id).single();
        if (!ev) return res.status(404).json({ error: 'Event not found' });
        if (role !== 'admin' && ev.organiser_id !== auth.user.id)
          return res.status(403).json({ error: 'You do not own this event' });
      }

      const days = Math.min(Math.max(parseInt(duration_days) || 7, 1), 90);
      const ends_at = new Date(Date.now() + days * 86400000).toISOString();

      // Trusted submitters (or admins) bypass the approval queue
      const autoApprove = role === 'admin' || !!auth.profile.is_trusted_submitter;

      const { data: promo, error } = await _promoDB.from('promotions').insert({
        title, organiser_name: organiser_name || auth.profile.display_name || null,
        venue_name: venue_name || null, venue_city: venue_city || null,
        date_local: date_local || null, time_local: time_local || null,
        price_min: price_min ?? null, is_free: !!is_free,
        image_url: image_url || null, genre: genre || null,
        external_url: external_url || null,
        city_targets: Array.isArray(city_targets) ? city_targets : [],
        genre_targets: Array.isArray(genre_targets) ? genre_targets : [],
        placement, priority: 0,
        is_active: autoApprove,
        starts_at: new Date().toISOString(), ends_at,
        owner_id: auth.user.id, owner_role: role,
        event_id: event_id || null,
      }).select().single();

      if (error) return res.status(400).json({ error: error.message });
      return res.status(201).json({ promotion: promo, auto_approved: autoApprove });
    }

    /* ─── GET /promotions/mine ───────────────────────────── */
    if (url === '/promotions/mine' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { data, error } = await sb().from('promotions')
        .select('*').eq('owner_id', auth.user.id)
        .order('created_at', { ascending: false });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ promotions: data || [] });
    }

    /* ─── PATCH /promotions/:id ──────────────────────────── */
    const promoOwnMatch = url.match(/^\/promotions\/([^/]+)$/);
    if (promoOwnMatch && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const promoId = promoOwnMatch[1];
      const { data: existing } = await sb().from('promotions').select('*').eq('id', promoId).single();
      if (!existing) return res.status(404).json({ error: 'Promotion not found' });
      if (auth.profile.role !== 'admin' && existing.owner_id !== auth.user.id)
        return res.status(403).json({ error: 'Not your promotion' });
      for (const k of ['image_url', 'external_url'])
        if (req.body?.[k] && !(typeof req.body[k] === 'string' && SAFE_URL.test(req.body[k]))) return res.status(400).json({ error: 'Image and link must be full web addresses starting with https://' });
      const allowed = ['title','organiser_name','venue_name','venue_city','date_local','time_local',
        'price_min','is_free','image_url','genre','external_url','city_targets','genre_targets',
        'placement','is_active','ends_at'];
      const updates = Object.fromEntries(Object.entries(req.body || {}).filter(([k]) => allowed.includes(k)));
      // Going live / extending is a review decision: owners may pause their own promotion, but
      // only admins and trusted submitters can (re)activate it or move its end date.
      const canPublish = auth.profile.role === 'admin' || !!auth.profile.is_trusted_submitter;
      if (!canPublish) {
        if (updates.is_active === true) return res.status(403).json({ error: 'Promotions go live after review' });
        delete updates.ends_at;
        // Changing what an approved promo shows (text, image, link) sends it back for review.
        if (Object.keys(updates).some(k => k !== 'is_active' && JSON.stringify(updates[k]) !== JSON.stringify(existing[k]))) updates.is_active = false;
      }
      if (!Object.keys(updates).length) return res.status(400).json({ error: 'No valid fields to update' });
      const { data, error } = await sb().from('promotions').update(updates).eq('id', promoId).select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ promotion: data });
    }

    /* ─── DELETE /promotions/:id ─────────────────────────── */
    if (promoOwnMatch && req.method === 'DELETE') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const promoId = promoOwnMatch[1];
      const { data: existing } = await sb().from('promotions').select('owner_id').eq('id', promoId).single();
      if (!existing) return res.status(404).json({ error: 'Promotion not found' });
      if (auth.profile.role !== 'admin' && existing.owner_id !== auth.user.id)
        return res.status(403).json({ error: 'Not your promotion' });
      const { error } = await sb().from('promotions').delete().eq('id', promoId);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    /* ─── GET /admin/promotions ──────────────────────────── */
    if (url === '/admin/promotions' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const token = tokenFrom(req);
      const statusFilter = q.status || 'pending';
      let query = sbAs(token).from('promotions').select('*').order('created_at', { ascending: false });
      if (statusFilter === 'pending')  query = query.eq('is_active', false);
      else if (statusFilter === 'active') query = query.eq('is_active', true);
      const { data, error } = await query;
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ promotions: data || [] });
    }

    /* ─── PATCH /admin/promotions/:id ────────────────────── */
    const adminPromoMatch = url.match(/^\/admin\/promotions\/([^/]+)$/);
    if (adminPromoMatch && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const { is_active, priority, placement } = req.body || {};
      const updates = {};
      if (is_active !== undefined) updates.is_active = is_active;
      if (priority  !== undefined) updates.priority  = parseInt(priority);
      if (placement !== undefined) updates.placement = placement;
      const { data, error } = await sb().from('promotions').update(updates).eq('id', adminPromoMatch[1]).select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ promotion: data });
    }

    /* ─── DELETE /admin/promotions/:id ───────────────────── */
    if (adminPromoMatch && req.method === 'DELETE') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const { error } = await sb().from('promotions').delete().eq('id', adminPromoMatch[1]);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    /* ─── GET /admin/trusted-submitters ──────────────────── */
    if (url === '/admin/trusted-submitters' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const { data, error } = await sb().from('profiles')
        .select('id, display_name, username, role, is_trusted_submitter, avatar_url')
        .in('role', ['business','organizer'])
        .order('is_trusted_submitter', { ascending: false })
        .order('display_name', { ascending: true })
        .limit(200);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ submitters: data || [] });
    }

    /* ─── PATCH /admin/trusted-submitters/:userId ────────── */
    const trustedMatch = url.match(/^\/admin\/trusted-submitters\/([^/]+)$/);
    if (trustedMatch && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const { is_trusted_submitter } = req.body || {};
      const { data, error } = await sb().from('profiles')
        .update({ is_trusted_submitter: !!is_trusted_submitter })
        .eq('id', trustedMatch[1])
        .select('id, is_trusted_submitter').single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ profile: data });
    }


    /* ─── POST /report-event | /report-business | /report-post ── */
    const REPORT_TABLES = {
      event:    { table: 'event_reports',    idCol: 'event_id',    nameCol: 'event_name' },
      business: { table: 'business_reports', idCol: 'business_id', nameCol: 'business_name' },
      post:     { table: 'post_reports',     idCol: 'post_id',     nameCol: 'post_caption' },
    };
    const reportPostMatch = url.match(/^\/report-(event|business|post)$/);
    if (reportPostMatch && req.method === 'POST') {
      const type   = reportPostMatch[1];
      const cfg    = REPORT_TABLES[type];
      const token = tokenFrom(req);
      const user   = token ? await verifyToken(token) : null;
      const body   = req.body || {};
      const targetId = body[cfg.idCol] ?? body.target_id ?? body.id;
      const targetName = body[cfg.nameCol] ?? body.target_name ?? body.name;
      const { reason, detail } = body;
      const validReasons = ['fake_event','wrong_location','stolen_content','i_am_owner','doesnt_exist','inappropriate','other'];
      if (!targetId || !validReasons.includes(reason)) return res.status(400).json({ error: `${cfg.idCol} and valid reason required` });
      const client = token ? sbAs(token) : sb();
      const { error } = await client.from(cfg.table).insert({
        [cfg.idCol]: targetId,
        [cfg.nameCol]: targetName || null,
        reporter_id: user?.id || null,
        reason, detail: detail?.trim() || null,
      });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(201).json({ ok: true });
    }

    /* ─── GET /admin/reports?type=event|business|post|all ───── */
    if (url === '/admin/reports' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
      const status = req.query?.status || 'pending';
      const type   = req.query?.type   || 'event';
      const types  = type === 'all' ? ['event','business','post'] : [type];
      if (types.some(t => !REPORT_TABLES[t])) return res.status(400).json({ error: 'invalid type' });
      const token = tokenFrom(req);
      const results = await Promise.all(types.map(async (t) => {
        const cfg = REPORT_TABLES[t];
        let q = sbAs(token).from(cfg.table).select('*').order('created_at', { ascending: false });
        if (status !== 'all') q = q.eq('status', status);
        const { data, error } = await q;
        if (error) throw error;
        return (data || []).map(r => ({
          ...r,
          report_type: t,
          target_id:   r[cfg.idCol],
          target_name: r[cfg.nameCol],
        }));
      })).catch(err => ({ _error: err.message }));
      if (results._error) return res.status(400).json({ error: results._error });
      const reports = results.flat().sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
      return res.status(200).json({ reports });
    }

    /* ─── PATCH /admin/reports/:type/:id (preferred) or /admin/reports/:id (legacy event) ── */
    const reportTypedMatch  = url.match(/^\/admin\/reports\/(event|business|post)\/([^/]+)$/);
    const reportLegacyMatch = url.match(/^\/admin\/reports\/([^/]+)$/);
    if ((reportTypedMatch || reportLegacyMatch) && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin access required' });
      const { status } = req.body || {};
      if (!['reviewed','dismissed'].includes(status)) return res.status(400).json({ error: 'status must be reviewed or dismissed' });
      const type = reportTypedMatch ? reportTypedMatch[1] : 'event';
      const id   = reportTypedMatch ? reportTypedMatch[2] : reportLegacyMatch[1];
      const { error } = await sb().from(REPORT_TABLES[type].table).update({ status }).eq('id', id);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    /* ─── SQUADS ─────────────────────────────────────────── */

    // GET /squads — list current user's squads
    if (url === '/squads' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { data: memberships } = await sb()
        .from('squad_members')
        .select('squad_id, role, joined_at, squads(id, name, description, avatar_url, is_public, member_count, total_points, template_type, created_at)')
        .eq('user_id', auth.user.id);
      return res.status(200).json({ squads: (memberships || []).map(m => ({ ...m.squads, role: m.role, joined_at: m.joined_at })) });
    }

    // POST /squads — create a squad
    if (url === '/squads' && req.method === 'POST') {
      const token = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { name, description, is_public = true, template_type = 'general' } = req.body || {};
      if (!name || !name.trim()) return res.status(400).json({ error: 'name is required' });
      const userClient = sbAs(token);
      const { data: squad, error } = await userClient
        .from('squads')
        .insert({ name: name.trim(), description: description?.trim() || null, creator_id: auth.user.id, is_public, template_type })
        .select('id, name, description, avatar_url, is_public, member_count, total_points, template_type, template_config, created_at')
        .single();
      if (error) return res.status(400).json({ error: error.message });
      await userClient.from('squad_members').insert({ squad_id: squad.id, user_id: auth.user.id, role: 'admin' });
      return res.status(201).json({ squad });
    }

    // GET /squads/leaderboard — top squads by total_points
    if (url === '/squads/leaderboard' && req.method === 'GET') {
      const { data } = await sb()
        .from('squads')
        .select('id, name, avatar_url, member_count, total_points')
        .eq('is_public', true)
        .order('total_points', { ascending: false })
        .limit(10);
      return res.status(200).json({ leaderboard: data || [] });
    }

    // POST /squads/checkin — squad check-in awards 20 pts
    if (url === '/squads/checkin' && req.method === 'POST') {
      const token = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { squad_id, event_id } = req.body || {};
      if (!squad_id) return res.status(400).json({ error: 'squad_id required' });
      const userClient = sbAs(token);
      const { data: membership } = await userClient
        .from('squad_members')
        .select('role')
        .eq('squad_id', squad_id)
        .eq('user_id', auth.user.id)
        .single();
      if (!membership) return res.status(403).json({ error: 'Not a squad member' });
      await userClient.from('squad_points').insert({ squad_id, user_id: auth.user.id, activity_type: 'squad_checkin', points: 20, event_id: event_id || null });
      await userClient.from('squad_activity').insert({ squad_id, user_id: auth.user.id, activity_type: 'squad_checkin', description: 'Squad check-in at event', data: event_id ? { event_id } : null });
      const { data: updated } = await sb().from('squads').select('total_points').eq('id', squad_id).single();
      return res.status(200).json({ ok: true, total_points: updated?.total_points });
    }

    // GET /squads/invites — pending invites for current user
    if (url === '/squads/invites' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { data: invites } = await sb()
        .from('squad_invites')
        .select('id, squad_id, inviter_id, status, created_at, squads(id, name, avatar_url), profiles!squad_invites_inviter_id_fkey(display_name, username, avatar_url)')
        .eq('invitee_id', auth.user.id)
        .eq('status', 'pending')
        .order('created_at', { ascending: false });
      return res.status(200).json({ invites: invites || [] });
    }

    const squadInviteActionMatch = url.match(/^\/squads\/invites\/([^/]+)\/(accept|reject)$/);

    // POST /squads/invites/:id/accept
    if (squadInviteActionMatch && squadInviteActionMatch[2] === 'accept' && req.method === 'POST') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const inviteId = squadInviteActionMatch[1];
      const { data: invite } = await sb().from('squad_invites').select('id, squad_id, status').eq('id', inviteId).eq('invitee_id', auth.user.id).single();
      if (!invite) return res.status(404).json({ error: 'Invite not found' });
      if (invite.status !== 'pending') return res.status(400).json({ error: 'Invite already processed' });
      await sb().from('squad_invites').delete().eq('id', inviteId);
      const { error } = await sb().from('squad_members').insert({ squad_id: invite.squad_id, user_id: auth.user.id, role: 'member' });
      if (error && !error.message.includes('duplicate')) return res.status(400).json({ error: error.message });
      const { data: squad } = await sb().from('squads').select('member_count').eq('id', invite.squad_id).single();
      await sb().from('squads').update({ member_count: (squad?.member_count || 1) + 1 }).eq('id', invite.squad_id);
      return res.status(200).json({ ok: true });
    }

    // POST /squads/invites/:id/reject
    if (squadInviteActionMatch && squadInviteActionMatch[2] === 'reject' && req.method === 'POST') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const inviteId = squadInviteActionMatch[1];
      await sb().from('squad_invites').delete().eq('id', inviteId).eq('invitee_id', auth.user.id);
      return res.status(200).json({ ok: true });
    }

    const squadPlanRsvpMatch = url.match(/^\/squads\/([^/]+)\/plans\/([^/]+)\/rsvp$/);
    const squadPlanDetailMatch = url.match(/^\/squads\/([^/]+)\/plans\/([^/]+)$/);
    const squadPlansMatch = url.match(/^\/squads\/([^/]+)\/plans$/);

    // POST /squads/:id/plans/:planId/rsvp
    if (squadPlanRsvpMatch && req.method === 'POST') {
      const token = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const [, , planId] = squadPlanRsvpMatch;
      const { status: rsvpStatus } = req.body || {};
      if (!['going','maybe','not_going'].includes(rsvpStatus)) return res.status(400).json({ error: 'status must be going|maybe|not_going' });
      const { error } = await sbAs(token).from('squad_plan_rsvps').upsert({ plan_id: planId, user_id: auth.user.id, status: rsvpStatus }, { onConflict: 'plan_id,user_id' });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // PATCH /squads/:id/plans/:planId — update plan (creator only)
    if (squadPlanDetailMatch && req.method === 'PATCH') {
      const token = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const [, , planId] = squadPlanDetailMatch;
      const { title, notes, plan_date, plan_time, location_name, event_id } = req.body || {};
      const updates = {};
      if (title) updates.title = title.trim();
      if (notes !== undefined) updates.notes = notes;
      if (plan_date) updates.plan_date = plan_date;
      if (plan_time !== undefined) updates.plan_time = plan_time || null;
      if (location_name !== undefined) updates.location_name = location_name;
      if (event_id !== undefined) updates.event_id = event_id || null;
      const { error } = await sbAs(token).from('squad_plans').update(updates).eq('id', planId).eq('creator_id', auth.user.id);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // DELETE /squads/:id/plans/:planId — delete plan (creator only)
    if (squadPlanDetailMatch && req.method === 'DELETE') {
      const token = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const [, , planId] = squadPlanDetailMatch;
      const { error } = await sbAs(token).from('squad_plans').delete().eq('id', planId).eq('creator_id', auth.user.id);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // GET /squads/:id/plans — list all plans with RSVPs
    if (squadPlansMatch && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const squadId = squadPlansMatch[1];
      const { data: membership } = await sb().from('squad_members').select('role').eq('squad_id', squadId).eq('user_id', auth.user.id).single();
      if (!membership) return res.status(403).json({ error: 'Not a squad member' });
      const { data: plans } = await sb()
        .from('squad_plans')
        .select('id, title, notes, plan_date, plan_time, location_name, event_id, creator_id, created_at, profiles!squad_plans_creator_id_fkey(display_name, avatar_url)')
        .eq('squad_id', squadId)
        .order('plan_date', { ascending: true });
      const planIds = (plans || []).map(p => p.id);
      let rsvpMap = {};
      if (planIds.length > 0) {
        const { data: rsvps } = await sb().from('squad_plan_rsvps').select('plan_id, user_id, status').in('plan_id', planIds);
        (rsvps || []).forEach(r => { if (!rsvpMap[r.plan_id]) rsvpMap[r.plan_id] = []; rsvpMap[r.plan_id].push(r); });
      }
      const result = (plans || []).map(p => ({ ...p, rsvps: rsvpMap[p.id] || [], my_rsvp: (rsvpMap[p.id] || []).find(r => r.user_id === auth.user.id)?.status || null }));
      return res.status(200).json({ plans: result });
    }

    // POST /squads/:id/plans — create a plan + notify members
    if (squadPlansMatch && req.method === 'POST') {
      const token = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const squadId = squadPlansMatch[1];
      const { title, notes, plan_date, plan_time, location_name, event_id, outing_type, budget_per_person } = req.body || {};
      if (!title?.trim() || !plan_date) return res.status(400).json({ error: 'title and plan_date are required' });
      const { data: membership } = await sb().from('squad_members').select('role').eq('squad_id', squadId).eq('user_id', auth.user.id).single();
      if (!membership) return res.status(403).json({ error: 'Not a squad member' });
      const { data: plan, error } = await sbAs(token).from('squad_plans')
        .insert({ squad_id: squadId, creator_id: auth.user.id, title: title.trim(), notes: notes || null, plan_date, plan_time: plan_time || null, location_name: location_name || null, event_id: event_id || null, outing_type: outing_type || 'general', budget_per_person: budget_per_person ? parseInt(budget_per_person) : null })
        .select('id, title, plan_date').single();
      if (error) return res.status(400).json({ error: error.message });
      const { data: members } = await sb().from('squad_members').select('user_id').eq('squad_id', squadId).neq('user_id', auth.user.id);
      const { data: planner } = await sb().from('profiles').select('display_name').eq('id', auth.user.id).single();
      const plannerName = planner?.display_name || 'Someone';
      const dateStr = new Date(plan_date + 'T00:00:00').toLocaleDateString('en-ZA', { month: 'short', day: 'numeric' });
      if (members && members.length > 0) {
        const notifs = members.map(m => ({ user_id: m.user_id, type: 'squad_plan', from_user_id: auth.user.id, from_display_name: plannerName, entity_id: plan.id, entity_type: 'squad_plan', message: `${plannerName} planned "${title.trim()}" for ${dateStr}`, data: { squad_id: squadId, plan_id: plan.id } }));
        await sb().from('notifications').insert(notifs);
      }
      return res.status(201).json({ plan });
    }

    const squadDetailMatch = url.match(/^\/squads\/([^/]+)$/);
    const squadActionMatch = url.match(/^\/squads\/([^/]+)\/(join|leave|invite)$/);

    // POST /squads/:id/join
    if (squadActionMatch && squadActionMatch[2] === 'join' && req.method === 'POST') {
      const token = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const squadId = squadActionMatch[1];
      const { data: squad } = await sb().from('squads').select('id, is_public, member_count').eq('id', squadId).single();
      if (!squad) return res.status(404).json({ error: 'Squad not found' });
      if (!squad.is_public) return res.status(403).json({ error: 'Squad is private' });
      const { error } = await sbAs(token).from('squad_members').insert({ squad_id: squadId, user_id: auth.user.id, role: 'member' });
      if (error) return res.status(400).json({ error: error.message });
      await sb().from('squads').update({ member_count: squad.member_count + 1 }).eq('id', squadId);
      return res.status(200).json({ ok: true });
    }

    // POST /squads/:id/leave
    if (squadActionMatch && squadActionMatch[2] === 'leave' && req.method === 'POST') {
      const token = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const squadId = squadActionMatch[1];
      const { data: squad } = await sb().from('squads').select('id, member_count, creator_id').eq('id', squadId).single();
      if (!squad) return res.status(404).json({ error: 'Squad not found' });
      await sbAs(token).from('squad_members').delete().eq('squad_id', squadId).eq('user_id', auth.user.id);
      const newCount = Math.max(0, squad.member_count - 1);
      if (newCount === 0) {
        await sb().from('squads').delete().eq('id', squadId);
      } else {
        await sb().from('squads').update({ member_count: newCount }).eq('id', squadId);
        if (squad.creator_id === auth.user.id) {
          const { data: nextAdmin } = await sb().from('squad_members').select('user_id').eq('squad_id', squadId).limit(1).single();
          if (nextAdmin) await sb().from('squad_members').update({ role: 'admin' }).eq('squad_id', squadId).eq('user_id', nextAdmin.user_id);
        }
      }
      return res.status(200).json({ ok: true });
    }

    // POST /squads/:id/invite — send invite (pending, notifies invitee)
    if (squadActionMatch && squadActionMatch[2] === 'invite' && req.method === 'POST') {
      const token = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const squadId = squadActionMatch[1];
      const { user_id: inviteeId } = req.body || {};
      if (!inviteeId) return res.status(400).json({ error: 'user_id required' });
      const { data: membership } = await sb().from('squad_members').select('role').eq('squad_id', squadId).eq('user_id', auth.user.id).single();
      if (!membership) return res.status(403).json({ error: 'Not a squad member' });
      const { data: alreadyMember } = await sb().from('squad_members').select('user_id').eq('squad_id', squadId).eq('user_id', inviteeId).single();
      if (alreadyMember) return res.status(400).json({ error: 'User is already a member' });
      const { data: pendingInvite } = await sb().from('squad_invites').select('id').eq('squad_id', squadId).eq('invitee_id', inviteeId).eq('status', 'pending').maybeSingle();
      if (pendingInvite) return res.status(200).json({ ok: true, status: 'already_invited' });
      const { error } = await sb().from('squad_invites').insert({ squad_id: squadId, inviter_id: auth.user.id, invitee_id: inviteeId, status: 'pending' });
      if (error) return res.status(400).json({ error: error.message });
      const [{ data: squad }, { data: inviter }] = await Promise.all([
        sb().from('squads').select('name').eq('id', squadId).single(),
        sb().from('profiles').select('display_name').eq('id', auth.user.id).single()
      ]);
      await sb().from('notifications').insert({ user_id: inviteeId, type: 'squad_invite', from_user_id: auth.user.id, from_display_name: inviter?.display_name || 'Someone', entity_id: squadId, entity_type: 'squad', message: `${inviter?.display_name || 'Someone'} invited you to join ${squad?.name || 'a squad'}`, data: { squad_id: squadId } });
      await sbAs(token).from('squad_points').insert({ squad_id: squadId, user_id: auth.user.id, activity_type: 'invite', points: 5 }).then(null, () => {});
      return res.status(200).json({ ok: true });
    }

    // PATCH /squads/:id — update squad config (admin only)
    if (squadDetailMatch && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const squadId = squadDetailMatch[1];
      const { data: membership } = await sb().from('squad_members').select('role').eq('squad_id', squadId).eq('user_id', auth.user.id).single();
      if (!membership || membership.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const { name, description, is_public, template_config } = req.body || {};
      const updates = {};
      if (name) updates.name = name.trim();
      if (description !== undefined) updates.description = description;
      if (is_public !== undefined) updates.is_public = is_public;
      if (template_config) updates.template_config = template_config;
      const { error } = await sb().from('squads').update(updates).eq('id', squadId);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ ok: true });
    }

    // GET /squads/:id/public — unauthenticated preview for invite landing page
    if (squadDetailMatch && url.endsWith('/public') && req.method === 'GET') {
      const { data } = await sb().from('squads')
        .select('id, name, avatar_url, member_count, is_public')
        .eq('id', squadDetailMatch[1]).single();
      return res.status(data ? 200 : 404).json(data || { error: 'Not found' });
    }

    // GET /squads/:id — squad detail with per-member points
    if (squadDetailMatch && req.method === 'GET') {
      const auth = await authUser(req);
      const squadId = squadDetailMatch[1];
      const { data: squad } = await sb().from('squads').select('id, name, description, avatar_url, is_public, member_count, total_points, template_type, template_config, creator_id, created_at').eq('id', squadId).single();
      if (!squad) return res.status(404).json({ error: 'Squad not found' });
      const [{ data: members }, { data: memberCheck }, { data: allPoints }] = await Promise.all([
        sb().from('squad_members').select('user_id, role, joined_at, profiles(id, display_name, username, avatar_url)').eq('squad_id', squadId),
        auth ? sb().from('squad_members').select('user_id').eq('squad_id', squadId).eq('user_id', auth.user.id).maybeSingle() : Promise.resolve({ data: null }),
        sb().from('squad_points').select('user_id, points').eq('squad_id', squadId),
      ]);
      const { data: activity } = await sb().from('squad_activity').select('id, activity_type, description, created_at, profiles(display_name, avatar_url)').eq('squad_id', squadId).order('created_at', { ascending: false }).limit(10);
      const memberPoints = {};
      (allPoints || []).forEach(p => { memberPoints[p.user_id] = (memberPoints[p.user_id] || 0) + p.points; });
      const isMember = !!memberCheck;
      return res.status(200).json({ squad, members: members || [], activity: activity || [], isMember, memberPoints });
    }

    /* ─── GET /admin/activity-log ───────────────────────── */
    if (url === '/admin/activity-log' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const limit = Math.min(parseInt(q.limit) || 100, 500);
      const { data, error } = await sb().from('admin_activity_log')
        .select('*').order('created_at', { ascending: false }).limit(limit);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ log: data || [] });
    }

    /* ─── GET /admin/user-notifications/:userId ─────────── */
    const adminUserNotifsMatch = url.match(/^\/admin\/user-notifications\/([^/]+)$/);
    if (adminUserNotifsMatch && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const targetUserId = adminUserNotifsMatch[1];
      const { data, error } = await sb().from('notifications')
        .select('id,type,title,message,body,read,created_at,from_display_name,entity_type,entity_id')
        .eq('user_id', targetUserId)
        .order('created_at', { ascending: false }).limit(50);
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ notifications: data || [] });
    }

    /* ─── GET /health ────────────────────────────────────── */
    if (url === '/health' && req.method === 'GET') {
      return res.status(200).json({ ok: true, ts: Date.now(), url: SUPA_URL });
    }

    /* ─── PATCH /profile/socials ──────────────────────────── */
    if (url === '/profile/socials' && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { social_links } = req.body || {};
      if (!social_links || typeof social_links !== 'object') return res.status(400).json({ error: 'social_links object required' });
      const allowed = ['whatsapp','instagram','tiktok','facebook','x'];
      const clean = {};
      // Stored-XSS guard: bare handles, digits for WhatsApp, or a plain https URL only.
      for (const k of allowed) {
        const v = String(social_links[k] || '').trim().slice(0, 200);
        clean[k] = k === 'whatsapp' ? (v.replace(/[^\d+]/g, '') || null)
          : (/^[A-Za-z0-9._-]{1,50}$/.test(v.replace(/^@+/, '')) ? v.replace(/^@+/, '')
          : (/^https:\/\/[^\s"'<>`\\]+$/.test(v) ? v : null));
      }
      const { data, error } = await sb().from('profiles').update({ social_links: clean }).eq('id', auth.user.id).select('social_links').single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ social_links: data.social_links });
    }

    /* ─── POST /creator/apply ── Drops creator application (db/drops.sql) ──
       { handle_instagram, handle_tiktok, city, followers_note, about }. Back to 'applied' only from
       none/applied/rejected; approved or suspended creators can't re-apply. */
    if (url === '/creator/apply' && req.method === 'POST') {
      if (rateLimited(req, res, { key: 'creator-apply', limit: 3, windowMs: 3600000 })) return;
      const user = await verifyToken(tokenFrom(req));
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const b = req.body || {};
      const line = v => v == null ? '' : String(v).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
      const handle = v => { const s = line(v).replace(/^@/, ''); return s ? (/^[A-Za-z0-9._]{1,30}$/.test(s) ? s : false) : null; };
      const ig = handle(b.handle_instagram), tt = handle(b.handle_tiktok);
      if (ig === false || tt === false) return res.status(400).json({ error: 'Handles: your account name only, e.g. @yourname (letters, numbers, . and _; up to 30)' });
      if (!ig && !tt) return res.status(400).json({ error: 'Add your Instagram or TikTok' });
      const city = line(b.city), note = line(b.followers_note), about = line(b.about);
      if (city.length > 60 || note.length > 100 || about.length > 500) return res.status(400).json({ error: 'City up to 60 characters, followers up to 100, about up to 500' });
      const app = { status: 'applied', handle_instagram: ig, handle_tiktok: tt, city: city || null,
        followers_note: note || null, about: about || null, applied_at: new Date().toISOString(), reviewed_at: null, reviewed_by: null };
      // New row, or re-apply only from applied/rejected (one guarded UPDATE, so an approval or hold in between is never undone)
      const { error: iErr } = await sb().from('drop_creators').upsert({ user_id: user.id, ...app }, { onConflict: 'user_id', ignoreDuplicates: true });
      if (iErr) { console.error('[creator/apply]', iErr.message); return res.status(500).json({ error: 'Could not save your application' }); }
      const { data, error } = await sb().from('drop_creators').update(app).eq('user_id', user.id).in('status', ['applied', 'rejected'])
        .select('status,handle_instagram,handle_tiktok,city,followers_note,about,applied_at').maybeSingle();
      if (error) { console.error('[creator/apply]', error.message); return res.status(500).json({ error: 'Could not save your application' }); }
      if (!data) {
        const { data: row } = await sb().from('drop_creators').select('status').eq('user_id', user.id).maybeSingle();
        return res.status(409).json({ error: row && row.status === 'suspended' ? 'Your creator account is on hold' : "You're already a Pulsefy creator" });
      }
      return res.status(200).json({ creator: data });
    }

    /* ─── GET /creator/me ── own creator row (or null) ── */
    if (url === '/creator/me' && req.method === 'GET') {
      const user = await verifyToken(tokenFrom(req));
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const { data, error } = await sb().from('drop_creators')
        .select('status,handle_instagram,handle_tiktok,city,followers_note,about,applied_at,reviewed_at').eq('user_id', user.id).maybeSingle();
      if (error) return res.status(500).json({ error: 'Could not load' });
      return res.status(200).json({ creator: data || null });
    }

    /* ─── Drops for the map and partners (db/drops.sql) ──
       GET /drops/live (public): APPROVED/POSTED Drops on places with a valid SA pin → gold ⭐ pins.
       GET /drops/partner: the signed-in business owner's / event organiser's Drops. The creator is "Creator #NNN";
       their handle and video link only once POSTED. Never creator contacts. */
    if (url === '/drops/live' && req.method === 'GET') {
      const { data, error } = await sb().from('drops').select('id,kind,business_id,event_id,title,offer_text').in('status', ['APPROVED', 'POSTED']).limit(100);
      if (error) { console.error('[drops/live]', error.message); return res.status(500).json({ error: 'Could not load' }); }
      const ids = k => [...new Set((data || []).map(d => d[k]).filter(Boolean))];
      const [bz, ev] = await Promise.all([
        ids('business_id').length ? sb().from('businesses').select('id,name,lat,lon,is_active').in('id', ids('business_id')).is('merged_into', null) : { data: [] },
        ids('event_id').length ? sb().from('events').select('id,name,lat:venue_lat,lon:venue_lon').in('id', ids('event_id')).eq('approved', true).eq('is_active', true)
          .gte('date_local', new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg' }).format(new Date())) : { data: [] },   // no pin once the event is over
      ]);
      if (bz.error || ev.error) { console.error('[drops/live]', (bz.error || ev.error).message); return res.status(500).json({ error: 'Could not load' }); }
      const pl = new Map([...(bz.data || []), ...(ev.data || [])].map(p => [p.id, p]));
      const drops = (data || []).map(d => {
        const p = pl.get(d.business_id || d.event_id), la = Number(p?.lat), lo = Number(p?.lon);
        if (!p || p.is_active === false || !(la >= -35 && la <= -22 && lo >= 16 && lo <= 33)) return null;
        return { id: d.id, kind: d.kind, place_id: p.id, name: p.name, title: d.title, offer_text: d.offer_text, lat: la, lon: lo };
      }).filter(Boolean);
      res.setHeader('Cache-Control', 'public, max-age=120');
      return res.status(200).json({ drops });
    }
    if (url === '/drops/partner' && req.method === 'GET') {
      if (rateLimited(req, res, { key: 'drops-partner', limit: 30, windowMs: 60000 })) return;
      const user = await verifyToken(tokenFrom(req));
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      try {
        const [bz, ev] = await Promise.all([
          sb().from('businesses').select('id,name').eq('owner_id', user.id).limit(50),
          sb().from('events').select('id,name').eq('organiser_id', user.id).limit(1000),
        ]);
        if (bz.error || ev.error) throw new Error((bz.error || ev.error).message);
        const names = new Map([...(bz.data || []), ...(ev.data || [])].map(p => [p.id, p.name]));
        const cols = 'id,kind,business_id,event_id,title,offer_text,status,scheduled_for,night,content_url,creator_id,results,created_at,visit_code';
        // ids in chunks of 100 (an organiser can have hundreds of events; one long .in() list breaks the URL)
        const chunks = (a, n = 100) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, i * n + n));
        const lists = await Promise.all([
          ...chunks((bz.data || []).map(b => b.id)).map(c => sb().from('drops').select(cols).in('business_id', c).neq('status', 'LEAD').limit(50)),
          ...chunks((ev.data || []).map(e => e.id)).map(c => sb().from('drops').select(cols).in('event_id', c).neq('status', 'LEAD').limit(50)),
        ]);
        const bad = lists.find(l => l.error); if (bad) throw new Error(bad.error.message);
        const rows = lists.flatMap(l => l.data || []).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        const live = d => ['POSTED', 'COMPLETED'].includes(d.status);
        const crIds = [...new Set(rows.filter(live).map(d => d.creator_id).filter(Boolean))];
        const { data: crs, error: crErr } = crIds.length ? await sb().from('drop_creators').select('user_id,handle_instagram,handle_tiktok').in('user_id', crIds) : { data: [] };
        if (crErr) throw new Error(crErr.message);
        const cm = new Map((crs || []).map(c => [c.user_id, c]));
        const visits = rows.length ? await dropVisitCounts(sb(), rows.map(d => d.id)) : {};
        const drops = await Promise.all(rows.map(async d => {
          const c = live(d) ? cm.get(d.creator_id) : null;
          let results = d.results || null;
          if (!results && ['APPROVED', 'POSTED'].includes(d.status)) results = await dropResults(sb(), d).catch(e => { console.error('[drops/partner] results', e.message); return null; });
          return { id: d.id, kind: d.kind, place: names.get(d.business_id || d.event_id) || null, title: d.title, offer_text: d.offer_text,
            status: d.status, scheduled_for: d.scheduled_for, night: d.night,
            creator: d.creator_id ? 'Creator #' + (parseInt(d.creator_id.replace(/-/g, '').slice(0, 8), 16) % 900 + 100) : null,
            handle_instagram: c?.handle_instagram || null, handle_tiktok: c?.handle_tiktok || null,
            content_url: live(d) ? d.content_url : null,
            results: results ? { ...results, visits: visits[d.id] || 0 } : null,   // visits are tapped after COMPLETED too: always live
            visit_code: d.visit_code, visits: visits[d.id] || 0, can_count_visits: DROP_VISIT_OPEN.includes(d.status) };
        }));
        return res.status(200).json({ drops });
      } catch (e) { console.error('[drops/partner]', e.message); return res.status(500).json({ error: 'Could not load your Drops' }); }
    }

    /* ─── POST /drops/:id/visit ── { delta: 1 | -1 } — the business owner / event organiser counts a visit-code use
       (someone said the Drop's code at the till or door). -1 removes their own latest tap. Counts only, never who. */
    const dropVisitMatch = url.match(/^\/drops\/([0-9a-f-]{36})\/visit$/i);
    if (dropVisitMatch && req.method === 'POST') {
      if (rateLimited(req, res, { key: 'drop-visit', limit: 60, windowMs: 60000 })) return;
      const user = await verifyToken(tokenFrom(req));
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const id = dropVisitMatch[1].toLowerCase(), delta = (req.body || {}).delta;
      if (delta !== 1 && delta !== -1) return res.status(400).json({ error: 'delta must be 1 or -1' });
      try {
        const { data: d, error } = await sb().from('drops').select('id,status,business_id,event_id').eq('id', id).maybeSingle();
        if (error) throw error;
        if (!d) return res.status(404).json({ error: 'Not found' });
        const { data: own, error: oErr } = d.business_id
          ? await sb().from('businesses').select('id').eq('id', d.business_id).eq('owner_id', user.id).maybeSingle()
          : await sb().from('events').select('id').eq('id', d.event_id).eq('organiser_id', user.id).maybeSingle();
        if (oErr) throw oErr;
        if (!own) return res.status(403).json({ error: 'This Drop is not on your place or event' });
        if (!DROP_VISIT_OPEN.includes(d.status)) return res.status(409).json({ error: 'Visits count once the video is approved' });
        const count = async () => (await dropVisitCounts(sb(), [id]))[id] || 0;
        if (delta === 1) {
          if (await count() >= 5000) return res.status(409).json({ error: 'That is the most visits one Drop can count' });
          const { count: today, error: tErr } = await sb().from('drop_visits').select('id', { count: 'exact', head: true })
            .eq('drop_id', id).gte('created_at', new Date(Date.now() - 86400000).toISOString());
          if (tErr) throw tErr;
          if ((today || 0) >= 500) return res.status(409).json({ error: '500 visits in a day is the most one Drop can count. Message Pulsefy if that is real.' });
          const { error: iErr } = await sb().from('drop_visits').insert({ drop_id: id, by_user: user.id });
          if (iErr) throw iErr;
        } else {
          const { data: last, error: lErr } = await sb().from('drop_visits').select('id').eq('drop_id', id).eq('by_user', user.id).order('id', { ascending: false }).limit(1).maybeSingle();
          if (lErr) throw lErr;
          if (!last) return res.status(409).json({ error: 'No visit of yours to take back' });
          const { error: dErr } = await sb().from('drop_visits').delete().eq('id', last.id);
          if (dErr) throw dErr;
        }
        return res.status(200).json({ visits: await count() });
      } catch (e) { console.error('[drops/visit]', e.message); return res.status(500).json({ error: 'Could not save the visit' }); }
    }

    /* ─── Drops, creator side (db/drops.sql) ── approved creators only; allow-listed fields
       (dropPlaces), never business owner contacts. Status moves follow DROP_MOVES, each one a
       guarded UPDATE on the stored status + a history row.
       GET /drops/available · GET /drops/mine · POST /drops/:id/accept | checkin {lat,lon,accuracy} | content {url} */
    const dropRoute = url.match(/^\/drops\/([0-9a-f-]{36})\/(accept|checkin|content)$/i);
    if (((url === '/drops/available' || url === '/drops/mine') && req.method === 'GET') || (dropRoute && req.method === 'POST')) {
      if (dropRoute && rateLimited(req, res, { key: 'drop-' + dropRoute[2], limit: 10, windowMs: 600000 })) return;
      const user = await verifyToken(tokenFrom(req));
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const { data: cr, error: cErr } = await sb().from('drop_creators').select('status,city').eq('user_id', user.id).maybeSingle();
      if (cErr) { console.error('[drops]', cErr.message); return res.status(500).json({ error: 'Could not load' }); }
      if (url === '/drops/mine') {
        if (!cr) return res.status(200).json({ drops: [] });
        const { data, error } = await sb().from('drops').select('id,kind,business_id,event_id,title,brief,offer_text,scheduled_for,night,status,content_url,safety_plan,visit_code')
          .eq('creator_id', user.id).order('created_at', { ascending: false }).limit(50);
        if (error) { console.error('[drops/mine]', error.message); return res.status(500).json({ error: 'Could not load' }); }
        const before = ['ACCEPTED', 'BRIEFED'];   // safety plan shows once the drop is SCHEDULED
        try { return res.status(200).json({ drops: (await dropPlaces(data || [])).map(d => ({ ...d, safety_plan: before.includes(d.status) ? null : d.safety_plan, visit_code: before.includes(d.status) ? null : d.visit_code })) }); }
        catch (e) { console.error('[drops/mine]', e.message); return res.status(500).json({ error: 'Could not load' }); }
      }
      if (cr?.status !== 'approved') return res.status(403).json({ error: 'Drops are for approved Pulsefy creators' });
      if (url === '/drops/available') {
        const { data, error } = await sb().from('drops').select('id,kind,business_id,event_id,title,brief,offer_text,scheduled_for,night')
          .eq('status', 'PITCHED').is('creator_id', null).order('created_at', { ascending: false }).limit(30);
        if (error) { console.error('[drops/available]', error.message); return res.status(500).json({ error: 'Could not load' }); }
        try {
          const city = String(cr.city || '').trim().toLowerCase(), near = d => (city && String(d.place?.city || '').toLowerCase() === city) ? 0 : 1;
          return res.status(200).json({ drops: (await dropPlaces(data || [])).sort((a, b) => near(a) - near(b)) });   // your city first
        } catch (e) { console.error('[drops/available]', e.message); return res.status(500).json({ error: 'Could not load' }); }
      }
      const [, id, action] = dropRoute;
      const notifyAdmins = async (title, body) => {
        const { data: admins } = await sb().from('profiles').select('id').eq('role', 'admin');
        for (const a of admins || []) await sb().from('notifications').insert({ user_id: a.id, type: 'system', title, body, data: { drop_id: id }, read: false }).then(null, () => {});
      };
      // Guarded move: only from the stored status `from` (and this creator / no creator), so two taps or an admin edit can't race it.
      const move = async (from, to, set, mine) => {
        if (!DROP_MOVES[from].includes(to)) throw new Error('bad move');
        let qy = sb().from('drops').update({ ...set, status: to, updated_at: new Date().toISOString() }).eq('id', id).eq('status', from);
        qy = mine ? qy.eq('creator_id', user.id) : qy.is('creator_id', null);
        const { data, error } = await qy.select('id,title,business_id,event_id,scheduled_for,creator_id').maybeSingle();
        if (error) throw error;
        if (data) {
          const { error: hErr } = await sb().from('drop_status_history').insert({ drop_id: id, from_status: from, to_status: to, actor_id: user.id });
          if (hErr) console.error('[drops] history', hErr.message);
        }
        return data;
      };
      try {
        if (action === 'accept') {
          const d = await move('PITCHED', 'ACCEPTED', { creator_id: user.id }, false);
          if (!d) return res.status(409).json({ error: 'This drop was just taken. Pick another one.' });
          await notifyAdmins('Drop accepted', `A creator accepted "${d.title}". Send them the brief.`);
          await notifyDropPartner(sb(), d, 'ACCEPTED');
          await notifyDropCreator(sb(), d, 'TAKEN');   // confirmation (+ email): it's yours, here's what's next
          return res.status(200).json({ success: true, status: 'ACCEPTED' });
        }
        const { data: row, error: rErr } = await sb().from('drops').select('status,business_id,event_id').eq('id', id).eq('creator_id', user.id).maybeSingle();
        if (rErr) throw rErr;
        if (!row) return res.status(404).json({ error: 'Not your drop' });
        if (action === 'checkin') {
          if (row.status !== 'SCHEDULED') return res.status(409).json({ error: "This drop isn't ready for check-in" });
          const { lat, lon, accuracy } = req.body || {};
          if (typeof lat !== 'number' || typeof lon !== 'number' || !(lat >= -35 && lat <= -22 && lon >= 16 && lon <= 33))
            return res.status(400).json({ error: "Turn on location so we can check you're at the venue." });
          const { data: pin, error: pErr } = row.business_id
            ? await sb().from('businesses').select('lat,lon').eq('id', row.business_id).maybeSingle()
            : await sb().from('events').select('lat:venue_lat,lon:venue_lon').eq('id', row.event_id).maybeSingle();
          if (pErr) throw pErr;
          if (pin?.lat == null || pin?.lon == null) return res.status(409).json({ error: 'This place has no map pin yet. Message Pulsefy.' });
          // Same 150 m + GPS credit rule as "I'm here"; the creator's coordinates are only compared, never stored.
          if (distanceM(lat, lon, pin.lat, pin.lon) - gpsCredit(accuracy) > PHOTO_RADIUS_M)
            return res.status(403).json({ error: "You're not at the venue yet. Check in within 150 m of it." });
          if (!await move('SCHEDULED', 'IN_PROGRESS', {}, true)) return res.status(409).json({ error: 'This drop just changed. Reload and try again.' });
          return res.status(200).json({ success: true, status: 'IN_PROGRESS' });
        }
        // content
        if (row.status !== 'IN_PROGRESS') return res.status(409).json({ error: 'Check in at the venue first' });
        const link = String((req.body || {}).url || '').trim();
        let host = '';
        try { host = new URL(link).hostname.toLowerCase(); } catch (_) {}
        if (!(link.length <= 300 && /^https?:\/\/[^"'<>\s]+$/.test(link) && /(^|\.)(tiktok|instagram)\.com$/.test(host)))
          return res.status(400).json({ error: 'Send the link to your TikTok or Instagram video (https://…)' });
        const d = await move('IN_PROGRESS', 'CONTENT_SUBMITTED', { content_url: link }, true);
        if (!d) return res.status(409).json({ error: 'This drop just changed. Reload and try again.' });
        await notifyAdmins('Drop video sent', `The creator sent the video for "${d.title}". Review it in Drops.`);
        return res.status(200).json({ success: true, status: 'CONTENT_SUBMITTED' });
      } catch (e) { console.error('[drops/' + action + ']', e.message); return res.status(500).json({ error: 'Could not save. Try again.' }); }
    }

    /* ─── GET /account/export ── POPIA s23 / GDPR art. 15+20: a copy of your own data ── */
    if (url === '/account/export' && req.method === 'GET') {
      if (rateLimited(req, res, { key: 'export', limit: 5, windowMs: 3600000 })) return;
      const user = await verifyToken(tokenFrom(req));
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const id = user.id, db = sb();
      const own = (table, col = 'user_id', cols = '*', limit = 5000) => db.from(table).select(cols).eq(col, id).limit(limit);
      const parts = {
        profile: db.from('profiles').select('*').eq('id', id).maybeSingle(),
        tickets: own('bookings', 'user_id', 'booking_ref,event_id,buyer_name,buyer_email,buyer_phone,quantity,unit_price,commission,total_paid,status,checked_in,checked_in_at,created_at'),
        payments: own('payments', 'user_id', 'reference,amount,currency,type,status,created_at,completed_at'),
        pickup_orders: own('pickup_orders', 'user_id', 'order_ref,business_id,customer_name,customer_phone,items,notes,pickup_time,total,status,created_at'),
        posts: own('posts'),
        comments: own('comments'),
        following: own('follows', 'follower_id', 'following_id,created_at'),
        followers: own('follows', 'following_id', 'follower_id,created_at'),
        saved: own('saved_items'),
        events_going: own('event_attendances'),
        organiser_reviews: own('organiser_reviews'),
        event_likes: own('event_likes'),
        reactions: own('reactions'),
        places_visited: own('place_visits', 'user_id', 'place_type,place_id,name,city,visits,first_visited_at,last_visited_at'),
        mission_rewards: own('mission_claims'),
        creator_application: own('drop_creators', 'user_id', 'status,handle_instagram,handle_tiktok,city,followers_note,about,applied_at,reviewed_at'),
        squads: own('squad_members'),
        squad_messages: own('squad_messages'),
        notifications: own('notifications', 'user_id', '*', 1000),
        location_requests: own('location_requests'),
        verification_documents: own('kyc_documents', 'user_id', 'file_type,original_name,uploaded_at'),
        events_organised: own('events', 'organiser_id', 'id,name,date_local,venue_name,venue_city,created_at'),
        businesses_owned: own('businesses', 'owner_id', 'id,name,city,suburb,phone,email,created_at'),
      };
      const keys = Object.keys(parts);
      const results = await Promise.all(keys.map(k => parts[k]));
      const out = { exported_at: new Date().toISOString(), account_email: user.email, note: 'Your personal data held by Pulsefy. Questions: privacy@pulsefy.co.za' };
      keys.forEach((k, i) => {
        const { data, error } = results[i];
        out[k] = error ? (error.code === '42P01' || error.code === 'PGRST205' ? [] : { error: 'could not load' }) : data;
      });
      // Keys and tokens aren't personal information and shouldn't sit in a downloaded file.
      if (out.profile) for (const k of ['paystack_subaccount_code', 'paystack_recipient_code', 'referral_code']) delete out.profile[k];
      res.setHeader('Content-Disposition', 'attachment; filename="pulsefy-my-data.json"');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json(out);
    }

    /* ─── POST /account/delete ── anonymise own account (bookings/payments kept) ── */
    if (url === '/account/delete' && req.method === 'POST') {
      const user = await verifyToken(tokenFrom(req));
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const id = user.id, db = sb();
      const [ev, biz] = await Promise.all([
        db.from('events').select('id', { count: 'exact', head: true }).eq('organiser_id', id),
        db.from('businesses').select('id', { count: 'exact', head: true }).eq('owner_id', id),
      ]);
      if (ev.error || biz.error) return res.status(500).json({ error: (ev.error || biz.error).message });
      if (ev.count || biz.count) return res.status(409).json({ error: 'You have events or a business on Pulsefy. Email support to close a business account.' });

      const wipe = [
        ['posts', 'user_id'], ['comments', 'user_id'], ['reactions', 'user_id'], ['reposts', 'user_id'],
        ['post_reposts', 'user_id'], ['follows', 'follower_id', 'following_id'], ['saved_items', 'user_id'],
        ['event_attendances', 'user_id'], ['event_likes', 'user_id'], ['push_subscriptions', 'user_id'],
        ['kyc_documents', 'user_id'], ['location_requests', 'user_id'], ['poi_votes', 'user_id'],
        ['squad_members', 'user_id'], ['squad_messages', 'user_id'], ['squad_plan_rsvps', 'user_id'],
        ['squad_invites', 'inviter_id', 'invitee_id'], ['squad_points', 'user_id'],
        ['notifications', 'user_id', 'from_user_id'],
        ['place_visits', 'user_id'], ['place_visit_log', 'user_id'], ['drop_creators', 'user_id'],
        ['organiser_reviews', 'user_id'],
      ];
      // Remove stored files first (ID docs, face scan, avatar, cover) — best effort, logged.
      const [{ data: prof }, { data: kyc }] = await Promise.all([
        db.from('profiles').select('avatar_url,cover_url,face_scan_url,id_doc_url').eq('id', id).maybeSingle(),
        db.from('kyc_documents').select('storage_path').eq('user_id', id),
      ]);
      const pathIn = (u, bucket) => (u && u.includes(`/${bucket}/`)) ? u.split(`/${bucket}/`)[1].split('?')[0] : null;
      const docPaths = [...new Set([...(kyc || []).map(k => k.storage_path),
        pathIn(prof?.face_scan_url, 'verification-docs'), pathIn(prof?.id_doc_url, 'verification-docs')].filter(Boolean))];
      // Current avatar/cover plus every older upload named avatar_<id>_* / cover_<id>_*.
      const { data: older } = await db.storage.from('avatars').list('', { search: id, limit: 100 });
      const imgPaths = [...new Set([pathIn(prof?.avatar_url, 'avatars'), pathIn(prof?.cover_url, 'avatars'),
        ...(older || []).map(o => o.name).filter(n => n.includes(`_${id}_`))].filter(Boolean).map(p => decodeURIComponent(p)))];
      for (const [bucket, paths] of [['verification-docs', docPaths], ['avatars', imgPaths]]) {
        if (!paths.length) continue;
        const { error } = await db.storage.from(bucket).remove(paths);
        if (error) console.error('[account/delete] storage', bucket, error.message);
      }

      // Other users' rows that point at this user's posts/comments: detach replies
      // (keep them) and drop reposts of these posts, so FK rules can't block the wipe.
      const [{ data: myPosts }, { data: myCmts }] = await Promise.all([
        db.from('posts').select('id').eq('user_id', id),
        db.from('comments').select('id').eq('user_id', id),
      ]);
      const postIds = (myPosts || []).map(p => p.id), cmtIds = (myCmts || []).map(c => c.id);
      if (cmtIds.length) await db.from('comments').update({ parent_id: null }).in('parent_id', cmtIds);
      if (postIds.length) await Promise.all([
        db.from('reposts').delete().in('post_id', postIds),
        db.from('post_reposts').delete().in('post_id', postIds),
      ]);

      for (const [table, ...cols] of wipe) {
        const del = db.from(table).delete();
        const { error } = await (cols.length > 1 ? del.or(cols.map(c => `${c}.eq.${id}`).join(',')) : del.eq(cols[0], id));
        if (error && (error.code === '42P01' || error.code === 'PGRST205')) { console.warn('[account/delete] no table', table); continue; }
        if (error) { console.error('[account/delete]', table, error.message); return res.status(500).json({ error: 'Could not delete your account data — please try again' }); }
      }

      // Records we must keep for tax/financial purposes (bookings, payments, orders) stay,
      // but without the person's name and contact details. Ticket refs/QR stay valid.
      const oldEmail = user.email;
      const anon = [
        // buyer_email is NOT NULL — a placeholder that can't receive mail.
        db.from('bookings').update({ buyer_name: 'Deleted user', buyer_email: 'deleted@deleted.pulsefy.invalid', buyer_phone: null }).eq('user_id', id),
        db.from('pickup_orders').update({ customer_name: 'Deleted user', customer_phone: null, notes: null }).eq('user_id', id),
        db.from('payments').update({ metadata: {} }).eq('user_id', id),
        // Personal mission rewards go; a squad's shared reward code stays for the other members.
        db.from('mission_claims').delete().eq('user_id', id).is('squad_id', null),
      ];
      if (oldEmail) {
        // Exact match (ilike would treat _ and % as wildcards and catch other people's emails).
        const emails = [...new Set([oldEmail, oldEmail.toLowerCase()])];
        anon.push(db.from('siza_orders').update({ customer_name: 'Deleted user', customer_email: null, customer_phone: null }).in('customer_email', emails));
        anon.push(db.from('pending_emails').delete().in('recipient_email', emails));
      }
      for (const { error } of await Promise.all(anon)) {
        if (error && !(error.code === '42P01' || error.code === 'PGRST205')) {
          console.error('[account/delete] anonymise', error.message);
          return res.status(500).json({ error: 'Could not remove your details from past orders — please try again' });
        }
      }
      // Before the email is replaced below — afterwards the contact can't be found to retry.
      if (oldEmail && !(await deleteContact(oldEmail))) {
        console.error('[account/delete] hubspot contact not removed');
        return res.status(500).json({ error: 'Could not finish removing your details — please try again in a minute' });
      }

      const email = `deleted+${id}@deleted.pulsefy.invalid`;
      const { error: pErr } = await db.from('profiles').update({
        display_name: 'Deleted user', username: `deleted_${id.slice(0, 8)}`,
        avatar_url: null, cover_url: null, bio: null, city: null, province: null, phone: null, dob: null,
        face_scan_url: null, id_doc_url: null, instagram: null, tiktok: null, whatsapp: null, facebook: null, twitter: null,
        genres: [], social_links: {}, notification_prefs: {}, marketing_opt_in: false,
        profile_visibility: 'followers', comment_permission: 'nobody', show_attended: false, email,
      }).eq('id', id);
      if (pErr) { console.error('[account/delete] profile', pErr.message); return res.status(500).json({ error: 'Could not anonymise your profile — try again' }); }

      const { error: aErr } = await db.auth.admin.updateUserById(id, { email, email_confirm: true, ban_duration: '876000h', user_metadata: {} });
      if (aErr) { console.error('[account/delete] auth', aErr.message); return res.status(500).json({ error: 'Could not close your login — please try again' }); }
      // Suspend last: verifyToken rejects suspended users, so an earlier failure stays retryable.
      const { error: sErr } = await db.from('profiles').update({ suspended: true }).eq('id', id);
      if (sErr) { console.error('[account/delete] suspend', sErr.message); return res.status(500).json({ error: 'Almost done — please try again' }); }
      return res.status(200).json({ success: true });
    }

    /* ─── GET /admin/app-settings ─────────────────────────── */
    if (url === '/admin/app-settings' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const { data } = await sb().from('app_settings').select('*');
      const settings = Object.fromEntries((data || []).map(r => [r.key, r.value]));
      return res.status(200).json({ settings });
    }

    /* ─── PATCH /admin/app-settings ───────────────────────── */
    if (url === '/admin/app-settings' && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const { key, value } = req.body || {};
      if (!key || value === undefined) return res.status(400).json({ error: 'key and value required' });
      const { data, error } = await sb().from('app_settings')
        .upsert({ key, value, updated_at: new Date().toISOString() }, { onConflict: 'key' })
        .select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ setting: data });
    }

    /* ─── GET /config ─────────────────────────────────────── */
    if (url === '/config' && req.method === 'GET') {
      return res.status(200).json({
        paystackPublicKey: process.env.PAYSTACK_PUBLIC_KEY || '',
        paidTicketsLive: await flagEnabled('paystack_live'),
        appName: 'Pulsefy',
      });
    }

    /* ─── GET /businesses/:id/menu ──────────────────────── */
    const menuBizId = url.match(/^\/businesses\/([^/]+)\/menu$/)?.[1];
    if (menuBizId && req.method === 'GET') {
      const { data, error } = await sb().from('menu_items').select('*').eq('business_id', menuBizId).eq('is_available', true).order('category').order('sort_order');
      if (error) return res.status(400).json({ error: error.message });
      const today = new Date().toISOString().slice(0, 10);
      const { data: deals } = await sb().from('squad_promos')
        .select('id,title,linked_menu_item_ids')
        .eq('business_id', menuBizId).eq('approved', true).eq('is_active', true)
        .or(`valid_to.is.null,valid_to.gte.${today}`)
        .not('linked_menu_item_ids', 'eq', '{}');
      return res.status(200).json({ items: data || [], deals: deals || [] });
    }

    /* ─── POST /pickup-orders ────────────────────────────── */
    if (url === '/pickup-orders' && req.method === 'POST') {
      // Sends a notification + an email to a caller-supplied address — cap per IP.
      if (rateLimited(req, res, { key: 'pickup', limit: 10, windowMs: 600000 })) return;
      if (!(await flagEnabled('paystack_live'))) return res.status(503).json({ error: 'PAYMENTS_NOT_LIVE', message: "Pulsefy is in beta — orders and payments aren't open yet. Nothing has been ordered or charged." });
      const { business_id, customer_name, customer_phone, customer_email, notes, pickup_time } = req.body || {};
      let { items } = req.body || {};
      if (!business_id || !customer_name || !customer_phone || !Array.isArray(items) || !items.length)
        return res.status(400).json({ error: 'business_id, customer_name, customer_phone, items required' });
      if (items.length > 50) return res.status(400).json({ error: 'Too many items' });
      const { data: bizRow } = await sb().from('businesses').select('id').eq('id', business_id).maybeSingle();
      if (!bizRow) return res.status(404).json({ error: 'Business not found' });
      // Price every line from this business's menu — never trust the client's prices or total.
      const itemIds = items.map(i => i && i.id).filter(Boolean).map(String);
      const { data: menu } = itemIds.length === items.length
        ? await sb().from('menu_items').select('id,name,price').eq('business_id', business_id).eq('is_available', true).in('id', itemIds)
        : { data: [] };
      const menuOf = Object.fromEntries((menu || []).map(m => [String(m.id), m]));
      if (!items.every(i => i && String(i.id) in menuOf))
        return res.status(400).json({ error: 'Some items are no longer on the menu — refresh and try again' });
      // Store the lines as the menu says, not as the client sent them.
      items = items.map(i => { const m = menuOf[String(i.id)]; return { id: m.id, name: m.name, price: +m.price || 0, qty: Math.min(Math.max(parseInt(i.qty, 10) || 1, 1), 50) }; });
      const total = items.reduce((sum, i) => sum + i.price * i.qty, 0);
      const order_ref = 'ORD-' + crypto.randomBytes(5).toString('hex').toUpperCase(); // unguessable: /pickup-order-status is public
      // capture user_id if the caller is authenticated
      let placing_user_id = null, placing_user_email = null;
      const placingToken = tokenFrom(req);
      if (placingToken) {
        try {
          const { data } = await createClient(SUPA_URL, SUPA_ANON).auth.getUser(placingToken);
          if (data?.user) { placing_user_id = data.user.id; placing_user_email = data.user.email; }
        } catch(_) {}
      }
      const { data: order, error: oErr } = await sb().from('pickup_orders').insert({
        order_ref, business_id, customer_name, customer_phone,
        items, notes: notes || null, pickup_time: pickup_time || null,
        total: +total || 0, status: 'pending',
        ...(placing_user_id ? { user_id: placing_user_id } : {}),
      }).select().single();
      if (oErr) return res.status(400).json({ error: oErr.message });
      const { data: biz } = await sb().from('businesses').select('owner_id,name').eq('id', business_id).maybeSingle();
      if (biz?.owner_id) {
        await sb().from('notifications').insert({
          user_id: biz.owner_id, type: 'order',
          from_display_name: customer_name,
          entity_id: order.id, entity_type: 'pickup_order',
          message: `${customer_name} placed a pickup order — R${(+total || 0).toFixed(2)} · Ref: ${order_ref}`,
        }).then(null, () => {});
      }
      // Customer confirmation — emailed address takes priority, else the
      // signed-in user's account email. Fire-and-forget; never blocks the order.
      const orderEmailTo = customer_email || placing_user_email;
      if (orderEmailTo) {
        sendOrderEmail(orderEmailTo, customer_name, biz?.name || '', order_ref, items, +total || 0, pickup_time)
          .catch(() => {});
      }
      return res.status(200).json({ success: true, order_ref, order_id: order.id });
    }

    /* ─── GET /pickup-order-status/:ref ─────────────────── */
    const orderStatusRef = url.match(/^\/pickup-order-status\/([^/]+)$/)?.[1];
    if (orderStatusRef && req.method === 'GET') {
      if (rateLimited(req, res, { key: 'order-status', limit: 60, windowMs: 600000 })) return;
      const { data, error } = await sb().from('pickup_orders')
        .select('order_ref,status,customer_name,items,total,pickup_time,created_at,business_id')
        .eq('order_ref', orderStatusRef).maybeSingle();
      if (error || !data) return res.status(404).json({ error: 'Order not found' });
      const { data: biz } = await sb().from('businesses').select('name').eq('id', data.business_id).maybeSingle();
      return res.status(200).json({ ...data, business_name: biz?.name || '' });
    }

    /* ─── GET /user/pickup-orders ────────────────────────── */
    if (url === '/user/pickup-orders' && req.method === 'GET') {
      const token = tokenFrom(req);
      if (!token) return res.status(401).json({ error: 'Unauthorised' });
      const authResult = await createClient(SUPA_URL, SUPA_ANON).auth.getUser(token);
      const user = authResult?.data?.user;
      if (!user) return res.status(401).json({ error: 'Unauthorised' });
      const { data: orders, error } = await sb().from('pickup_orders')
        .select('order_ref,status,items,total,pickup_time,created_at,business_id')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false })
        .limit(30);
      if (error) return res.status(400).json({ error: error.message });
      // attach business names in one shot
      const bizIds = [...new Set((orders || []).map(o => o.business_id).filter(Boolean))];
      let bizMap = {};
      if (bizIds.length) {
        const { data: bizRows } = await sb().from('businesses').select('id,name').in('id', bizIds);
        (bizRows || []).forEach(b => { bizMap[b.id] = b.name; });
      }
      return res.status(200).json({ orders: (orders || []).map(o => ({ ...o, business_name: bizMap[o.business_id] || '' })) });
    }

    /* ─── GET /squad-promos ──────────────────────────────── */
    if (url === '/squad-promos' && req.method === 'GET') {
      const city = (q.city || '').toLowerCase();
      // ?highlight=1 → only deals an admin has featured for the public Discover feed
      const highlightOnly = q.highlight === '1' || q.highlight === 'true';
      const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
      let query = sb().from('squad_promos')
        .select('*').eq('approved', true).eq('is_active', true)
        .or(`valid_to.is.null,valid_to.gte.${today}`);
      if (highlightOnly) query = query.eq('highlight_in_discovery', true);
      const { data, error } = await query.order('created_at', { ascending: false });
      if (error) return res.status(400).json({ error: error.message });
      let promos = city
        ? (data || []).filter(p => !p.location_city || p.location_city.toLowerCase().includes(city) || city.includes(p.location_city.toLowerCase()))
        : (data || []);
      // Discover feed shows a compact strip — cap at 5 per the placement rules
      if (highlightOnly) promos = promos.slice(0, 5);
      return res.status(200).json({ promos });
    }

    /* ─── POST /squad-promos ─────────────────────────────── */
    if (url === '/squad-promos' && req.method === 'POST') {
      const token = tokenFrom(req);
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { role } = auth.profile;
      if (!['organizer','business','admin'].includes(role))
        return res.status(403).json({ error: 'Organizer or business account required' });
      const { title, description, deal_type, venue_name, location_city,
              squad_min, squad_max, total_price, valid_days,
              valid_from, valid_to, image_url,
              business_id, linked_menu_item_ids } = req.body || {};
      if (!title || !venue_name) return res.status(400).json({ error: 'title and venue_name are required' });
      if (business_id && role !== 'admin') {
        const { data: ownBiz } = await sb().from('businesses').select('id').eq('id', business_id).eq('owner_id', auth.user.id).maybeSingle();
        if (!ownBiz) return res.status(403).json({ error: 'You can only add deals to your own business.' });
      }
      const safeLinkedIds = Array.isArray(linked_menu_item_ids)
        ? linked_menu_item_ids.filter(id => /^[0-9a-f-]{36}$/i.test(id))
        : [];
      const { data: promo, error } = await sbAs(token).from('squad_promos').insert({
        title, description: description || null,
        deal_type: deal_type || 'food', venue_name,
        location_city: location_city || null,
        squad_min: parseInt(squad_min) || 2, squad_max: parseInt(squad_max) || 10,
        total_price: total_price ? parseFloat(total_price) : null,
        valid_days: valid_days || null,
        valid_from: valid_from || null, valid_to: valid_to || null,
        image_url: image_url || null,
        owner_id: auth.user.id, owner_role: role,
        approved: role === 'admin',
        business_id: business_id || null,
        linked_menu_item_ids: safeLinkedIds,
      }).select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(201).json({ promo });
    }

    /* ─── GET /squad-promos/mine ─────────────────────────── */
    if (url === '/squad-promos/mine' && req.method === 'GET') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { data, error } = await sb().from('squad_promos')
        .select('*').eq('owner_id', auth.user.id)
        .order('created_at', { ascending: false });
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ promos: data || [] });
    }

    /* ─── PATCH /squad-promos/:id/approve|reject|feature|unfeature ─── */
    const sqPromoAction = url.match(/^\/squad-promos\/([^/]+)\/(approve|reject|feature|unfeature)$/);
    if (sqPromoAction && req.method === 'PATCH') {
      const auth = await authUser(req);
      if (!auth || auth.profile.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const [, promoId, action] = sqPromoAction;
      const updates =
        action === 'approve'   ? { approved: true, rejected: false } :
        action === 'reject'    ? { approved: false, rejected: true, reject_reason: req.body?.reason || null } :
        action === 'feature'   ? { highlight_in_discovery: true } :
                                 { highlight_in_discovery: false };
      const { data, error } = await sb().from('squad_promos').update(updates).eq('id', promoId).select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ promo: data });
    }

    /* ─── POST /claim-profile ─────────────────────────────── */
    if (url === '/claim-profile' && req.method === 'POST') {
      const { business_id, business_name, claimant_name, claimant_email, claimant_phone, reason } = req.body || {};
      if (!claimant_name || !claimant_email || !claimant_phone || !reason || !business_name)
        return res.status(400).json({ error: 'All fields are required' });
      const claimer = await authUser(req);   // signed in: approval hands the listing to this account
      const { data, error } = await sb().from('profile_claims').insert({
        user_id: claimer?.user.id || null,
        business_id: business_id || null,
        business_name,
        claimant_name,
        claimant_email,
        claimant_phone,
        reason,
      }).select().single();
      if (error) return res.status(400).json({ error: error.message });
      // Notify all admins (a removal request comes through the same form, reason prefixed "REMOVAL REQUEST:")
      const removal = /^REMOVAL REQUEST:/.test(reason);
      const { data: admins } = await sb().from('profiles').select('id').eq('role', 'admin');
      for (const admin of admins || []) {
        await sb().from('notifications').insert({
          user_id: admin.id,
          type: 'system',
          title: removal ? 'Listing removal request (reply within 48h)' : 'New Profile Claim',
          body: `${removal ? 'Removal request' : 'New profile claim submitted'} for "${business_name}" by ${claimant_name} (${claimant_email}).`,
          data: { claim_id: data.id, entity_type: 'claim' },
          read: false,
        }).then(null, () => {});
      }
      return res.status(201).json({ success: true, claim_id: data.id });
    }

    /* ─── POST /location-request ─────────────────────────── */
    if (url === '/location-request' && req.method === 'POST') {
      const auth = await authUser(req);
      if (!auth) return res.status(401).json({ error: 'Unauthorized' });
      const { entity_type, entity_id, entity_name, lat, lon } = req.body || {};
      if (!entity_type || !entity_id || lat == null || lon == null)
        return res.status(400).json({ error: 'entity_type, entity_id, lat, lon required' });
      const latN = parseFloat(lat), lonN = parseFloat(lon);
      if (latN < -35 || latN > -22 || lonN < 16 || lonN > 33)
        return res.status(400).json({ error: 'Coordinates must be within South Africa (lat −35 to −22, lon 16 to 33)' });
      // Only the owner of the business/event may ask to move its pin.
      if (!['business', 'event'].includes(entity_type)) return res.status(400).json({ error: 'entity_type must be business or event' });
      const { data: ent } = entity_type === 'business'
        ? await sb().from('businesses').select('owner_id').eq('id', entity_id).maybeSingle()
        : await sb().from('events').select('owner_id:organiser_id').eq('id', entity_id).maybeSingle();
      if (!ent) return res.status(404).json({ error: 'Not found' });
      if (ent.owner_id !== auth.user.id && auth.profile.role !== 'admin') return res.status(403).json({ error: 'Not yours' });
      const userSb = sbAs(req.headers.authorization?.replace('Bearer ', ''));
      // Cancel this user's earlier pending request for this entity so there's only one at a time
      const { error: supErr } = await sb().from('location_requests')
        .update({ status: 'rejected', notes: 'Superseded by new request' })
        .eq('entity_id', entity_id).eq('entity_type', entity_type).eq('status', 'pending').eq('user_id', auth.user.id);
      if (supErr) console.error('[location-request] supersede failed:', supErr.message);
      const { data, error } = await userSb.from('location_requests')
        .insert({ entity_type, entity_id, entity_name: entity_name || null, user_id: auth.user.id, lat: latN, lon: lonN })
        .select().single();
      if (error) return res.status(400).json({ error: error.message });
      return res.status(200).json({ request: data });
    }

    /* ─── GET /geocode?venue=&city=  |  ?search= (pin picker list, up to 5) ─── */
    if (url === '/geocode' && req.method === 'GET') {
      if (rateLimited(req, res, { key: 'geocode', limit: 30, windowMs: 60000 })) return;
      if (q.search !== undefined) {
        // The picker only searches on Enter / the Search button (Nominatim: no search-as-you-type).
        const s = String(q.search).replace(/\s+/g, ' ').trim();
        if (s.length < 2 || s.length > 120) return res.status(400).json({ error: 'Type 2 to 120 characters to search.' });
        return res.status(200).json({ results: await geocodeCandidates(s) });
      }
      const venue = (q.venue || '').trim();
      const city  = (q.city  || '').trim();
      if (!venue && !city) return res.status(400).json({ error: 'venue or city required' });

      // Same lookup as event/business saves: venue-level matches only (never a town centre).
      const geo = await geocodeSA([venue, city, 'South Africa'].filter(Boolean).join(', '));
      if (!geo) return res.status(200).json({ lat: null, lon: null });
      return res.status(200).json({ lat: geo.lat, lon: geo.lon, place_name: geo.label, confidence: 80 });
    }

    return res.status(404).json({ error: `Route not found: ${req.method} ${url}` });

  } catch (err) {
    console.error('[Pulsify API]', err.message);
    captureError(err, { url: req.url });
    return res.status(500).json({ error: 'Server error', detail: err.message });
  }
};
