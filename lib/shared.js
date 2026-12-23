const crypto = require('crypto');
const { createClient } = require('@supabase/supabase-js');

const SUPA_URL  = process.env.SUPABASE_URL  || 'https://cjzewfvtdayjgjdpdmln.supabase.co';
const SUPA_ANON = process.env.SUPABASE_ANON_KEY || 'sb_publishable_jjvjOAKYjkWCvzMxUcXkzA_GMJLbg93';
const SUPA_SVC  = process.env.SUPABASE_SERVICE_KEY || SUPA_ANON;

const sb = () => createClient(SUPA_URL, SUPA_SVC,
  { auth: { autoRefreshToken: false, persistSession: false } }
);

const sbAs = (token) => {
  if (!token) return sb();
  return createClient(SUPA_URL, SUPA_ANON, {
    global: { headers: { Authorization: 'Bearer ' + token } },
    auth: { autoRefreshToken: false, persistSession: false }
  });
};

const tokenFrom = (req) => (req.headers.authorization || '').replace('Bearer ', '').trim();

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type,Authorization',
};

// Production CORS: reflect the request origin only when it's an allowed origin
// (production domain, any *.vercel.app deploy/preview, or localhost for dev),
// otherwise fall back to the canonical production origin. Same-origin app
// traffic is unaffected — browsers don't enforce CORS on same-origin requests.
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://pulsefy.co.za,https://www.pulsefy.co.za')
  .split(',').map(s => s.trim()).filter(Boolean);

function corsHeaders(req) {
  const origin = (req.headers.origin || '').trim();
  const allowed = ALLOWED_ORIGINS.includes(origin)
    || /^https:\/\/[a-z0-9-]+\.vercel\.app$/i.test(origin)
    || /^http:\/\/localhost(:\d+)?$/i.test(origin);
  return {
    'Access-Control-Allow-Origin': allowed ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    'Vary': 'Origin',
  };
}

/* ─── QR ticket signing (HMAC-SHA256) ─────────────────────────
   Single source of truth so the issuing endpoints (api/index.js,
   api/payments) and the validating endpoint sign/verify with the
   same secret. Never emit an unsigned/literal sentinel — a forged
   QR must fail verification. */
const QR_SECRET = process.env.QR_SECRET || 'pulsefy-qr-fallback-secret';
if (!process.env.QR_SECRET) {
  // The fallback is in source control — anyone could forge a valid ticket QR.
  // Set QR_SECRET (a long random string) in the Vercel env to close this.
  console.warn('[security] QR_SECRET is not set — using the in-source fallback. Ticket QR codes are forgeable until QR_SECRET is configured.');
}

function signQr(bookingRef, eventId) {
  return crypto.createHmac('sha256', QR_SECRET).update(`${bookingRef}:${eventId}`).digest('hex').slice(0, 16);
}

function verifyQr(bookingRef, eventId, sig) {
  return signQr(bookingRef, eventId) === sig;
}

/* ─── Geocoding (OpenStreetMap/Nominatim primary, Mapbox fallback) ──
   Restricted to South Africa and validated against SA bounds
   (lat -35..-22, lon 16..33) so a bad lookup can never persist an
   off-map coordinate. Returns { lat, lon, label } or null.
   Only building/venue/street-level matches are accepted: a lookup that
   can only find the suburb or city returns null instead of the town
   centre, so the organiser places the pin themselves (pin picker).
   Nominatim first because its results may be stored (ODbL, credit
   OpenStreetMap); Mapbox temporary geocoding results may not be.
   One lookup per call — respect Nominatim's ~1 req/sec if batching. */
const MAPBOX_TOKEN = process.env.MAPBOX_TOKEN || 'pk.eyJ1IjoidGhhY29sbGluMiIsImEiOiJjbXU1dm1ucnIwNHFqMnhzYmlhM2hhdWF5In0.fkNIi485olS5p3JF-2fDRw';

function inSABounds(lat, lon) {
  return !isNaN(lat) && !isNaN(lon) && lat >= -35 && lat <= -22 && lon >= 16 && lon <= 33;
}

// JSON of a 200 answer; undefined on timeout (3 s), network error, non-200 or bad JSON.
async function _fetchJson(url, opts) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 3000);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    return r.ok ? await r.json() : undefined;
  } catch (_) { return undefined; } finally { clearTimeout(timer); }
}

async function geocodeMapbox(query) {
  if (!MAPBOX_TOKEN) return null;
  const d = await _fetchJson(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(query)}.json`
    + `?access_token=${MAPBOX_TOKEN}&country=za&types=poi,address&limit=1`);
  const f = d?.features?.[0];
  const center = f?.center;
  if (!Array.isArray(center) || (f.relevance != null && f.relevance < 0.75)) return null;
  const lon = Number(center[0]), lat = Number(center[1]);
  return inSABounds(lat, lon) ? { lat, lon, label: f.place_name || '' } : null;
}

// Nominatim result types that mean "somewhere in this area", not a venue.
const AREA_LEVEL = new Set(['country', 'state', 'region', 'province', 'county', 'municipality', 'city', 'town', 'village',
  'hamlet', 'suburb', 'quarter', 'neighbourhood', 'city_district', 'district', 'borough', 'postcode', 'isolated_dwelling']);

async function geocodeNominatim(query) {
  const results = await _fetchJson('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({
    q: query, format: 'jsonv2', limit: '1', countrycodes: 'za',
  }), { headers: { 'User-Agent': 'Pulsefy/2.0 (https://pulsefy.co.za)' } });
  if (!Array.isArray(results) || !results.length) return null;
  const top = results[0];
  if (AREA_LEVEL.has(top.addresstype) || top.category === 'boundary') return null;
  const lat = parseFloat(top.lat), lon = parseFloat(top.lon);
  return inSABounds(lat, lon) ? { lat, lon, label: top.display_name || '' } : null;
}

async function geocodeSA(query) {
  const q = (query || '').trim();
  if (!q) return null;
  return (await geocodeNominatim(q)) || (await geocodeMapbox(q));
}

/* Place search for the pin picker: a person picks from the list, so areas are allowed too.
   → up to 5 [{ lat, lon, label, area }] in SA bounds (Nominatim, Mapbox when Nominatim has none). */
async function geocodeCandidates(query) {
  const q = (query || '').trim();
  if (!q) return [];
  const split = full => {
    const parts = String(full || '').split(',').map(s => s.trim()).filter(s => s && s !== 'South Africa');
    return { first: parts[0] || '', area: parts.slice(1, 4).join(', ') };
  };
  const nom = await _fetchJson('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({
    q, format: 'jsonv2', limit: '5', countrycodes: 'za',
  }), { headers: { 'User-Agent': 'Pulsefy/2.0 (https://pulsefy.co.za)' } });
  let out = (Array.isArray(nom) ? nom : []).map(r => {
    const s = split(r.display_name);
    return { lat: parseFloat(r.lat), lon: parseFloat(r.lon), label: r.name || s.first, area: s.area };
  }).filter(r => inSABounds(r.lat, r.lon));
  if (!out.length && MAPBOX_TOKEN) {
    const d = await _fetchJson(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(q)}.json`
      + `?access_token=${MAPBOX_TOKEN}&country=za&limit=5`);
    out = (d?.features || []).map(f => {
      const s = split(f.place_name);
      return { lat: Number(f.center?.[1]), lon: Number(f.center?.[0]), label: f.text || s.first, area: s.area };
    }).filter(r => inSABounds(r.lat, r.lon));
  }
  return out.slice(0, 5).map(r => ({ lat: +r.lat.toFixed(6), lon: +r.lon.toFixed(6), label: String(r.label).slice(0, 120), area: String(r.area).slice(0, 160) }));
}

/* ─── Pin vs town: is the map pin near the town the organiser typed? ──
   townPoint(city, province) → [{ lat, lon }, …] | null (candidate town centres).
   Nominatim (settlements only), trying spelling variants because SA towns
   are spelled many ways (Nominatim knows "Mtwalume", not "Mthwalume").
   Mapbox fallback (only when the province is known). Cached per instance (max 500):
   24 h, misses 1 h; a lookup that timed out or errored is never cached. */
const PROV_FULL = { KZN: 'KwaZulu-Natal', GP: 'Gauteng', WC: 'Western Cape', EC: 'Eastern Cape', MP: 'Mpumalanga',
  LP: 'Limpopo', NW: 'North West', FS: 'Free State', NC: 'Northern Cape' };
// 'KZN' / 'kzn' / 'KwaZulu-Natal' → 'KZN'; anything else → null.
function provCode(p) {
  const s = String(p || '').trim().toLowerCase();
  if (!s) return null;
  return Object.keys(PROV_FULL).find(k => k.toLowerCase() === s || PROV_FULL[k].toLowerCase() === s) || null;
}
const METRO_KM = { durban: 35, johannesburg: 30, 'cape town': 40, pretoria: 25 };
const TOWN_TYPES = new Set(['city', 'town', 'village', 'suburb', 'hamlet', 'locality', 'neighbourhood', 'quarter', 'isolated_dwelling']);
const _townCache = new Map();

// Typed name first, then: drop a leading u/e before 'm' + consonant (uMthwalume → Mthwalume),
// then 'mth' → 'mt' (Mthwalume → Mtwalume). Max 3.
function townVariants(city) {
  const t = String(city || '').trim();
  if (!t) return [];
  const strip = t.replace(/^[ue](?=m[^aeiouh\s\W\d])/i, ''); // isiZulu u-/e- prefix only (Umtwalume, eMthwalume; not Umhlanga, Estcourt)
  const mt = s => s.replace(/(m)(t)h/gi, '$1$2');
  const out = [];
  for (const s of [t, strip, mt(strip), mt(t)]) {
    if (s && !out.some(o => o.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out.slice(0, 3);
}

async function townPoint(city, province) {
  const town = String(city || '').trim();
  if (!town) return null;
  const code = provCode(province);
  const key = (town + '|' + (code || '')).toLowerCase();
  const hit = _townCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.v;
  const prov = code ? PROV_FULL[code] : '';
  let v = null, failed = false;
  for (const name of townVariants(town)) {
    const d = await _fetchJson('https://nominatim.openstreetmap.org/search?' + new URLSearchParams({
      q: [name, prov, 'South Africa'].filter(Boolean).join(', '),
      countrycodes: 'za', format: 'json', limit: '3', featureType: 'settlement', addressdetails: '1',
    }), { headers: { 'User-Agent': 'Pulsefy/2.0 (https://pulsefy.co.za)' } });
    if (!Array.isArray(d)) { failed = true; continue; }
    // Same name can be several places (Newcastle, Richmond): keep them all, nearest to the pin wins.
    // Settlements only, and in the typed province when we know it.
    const m = d.filter(x => x.class === 'place' && TOWN_TYPES.has(x.type) && (!prov || x.address?.state === prov))
      .map(x => ({ lat: parseFloat(x.lat), lon: parseFloat(x.lon) })).filter(x => inSABounds(x.lat, x.lon));
    if (m.length) { v = m; break; }
  }
  if (!v && MAPBOX_TOKEN && prov) {
    const d = await _fetchJson(`https://api.mapbox.com/geocoding/v5/mapbox.places/${encodeURIComponent(town + ', ' + prov)}.json`
      + `?access_token=${MAPBOX_TOKEN}&types=place,locality,district&country=za&limit=1`);
    if (d === undefined) failed = true;
    const f = d?.features?.[0];
    const lon = Number(f?.center?.[0]), lat = Number(f?.center?.[1]);
    // Mapbox matches loosely: only accept it in the same province.
    const sameProv = (f?.context || []).some(c => String(c.id || '').startsWith('region') && c.text === prov);
    if (f && sameProv && inSABounds(lat, lon)) v = [{ lat, lon }];
  }
  if (v || !failed) {
    _townCache.delete(key);
    if (_townCache.size >= 500) _townCache.delete(_townCache.keys().next().value);
    _townCache.set(key, { v, exp: Date.now() + (v ? 24 : 1) * 3600000 });
  }
  return v;
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const r = Math.PI / 180;
  const a = Math.sin((lat2 - lat1) * r / 2) ** 2
    + Math.cos(lat1 * r) * Math.cos(lat2 * r) * Math.sin((lon2 - lon1) * r / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(a));
}

// { ok:true, km, known:true } | { ok:false, km, town } | { ok:true, known:false } (town not found)
async function checkPinVsTown(city, province, lat, lon) {
  const pts = await townPoint(city, province);
  if (!pts) return { ok: true, known: false };
  const town = String(city).trim();
  const dist = Math.min(...pts.map(p => haversineKm(p.lat, p.lon, Number(lat), Number(lon))));
  const km = Math.round(dist);
  return dist <= (METRO_KM[town.toLowerCase()] || 25) ? { ok: true, km, known: true } : { ok: false, km, town };
}

function haverBox(lat, lon, km) {
  const R = 111, d = km / R, dl = km / (R * Math.cos(lat * Math.PI / 180));
  return { minLat: lat - d, maxLat: lat + d, minLon: lon - dl, maxLon: lon + dl };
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

async function authUser(req) {
  const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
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

/* ─── Rate limiting ───────────────────────────────────────────
   In-memory sliding window. NOTE: state lives in a single warm
   serverless instance, so limits are per-instance, not globally
   exact. Good enough to blunt bursts/abuse; for hard global limits
   move to Vercel KV / Upstash Redis. */
const _rlHits = new Map();
// `key` gives a route its own bucket so a strict per-route limit doesn't share counts with the global one.
function rateLimit(req, { limit = 100, windowMs = 60000, key = '' } = {}) {
  const ip = (key ? key + ':' : '') + ((req.headers['x-forwarded-for'] || '').split(',')[0].trim()
           || req.socket?.remoteAddress || 'unknown');
  const now = Date.now();
  const rec = _rlHits.get(ip);
  if (!rec || now > rec.reset) {
    _rlHits.set(ip, { count: 1, reset: now + windowMs });
    if (_rlHits.size > 5000) for (const [k, v] of _rlHits) if (now > v.reset) _rlHits.delete(k);
    return { ok: true };
  }
  rec.count++;
  if (rec.count > limit) return { ok: false, retryAfter: Math.ceil((rec.reset - now) / 1000) };
  return { ok: true };
}
// Applies the limit and writes a 429 if exceeded. Returns true if the request was blocked.
function rateLimited(req, res, opts) {
  const r = rateLimit(req, opts);
  if (r.ok) return false;
  res.setHeader('Retry-After', r.retryAfter);
  res.status(429).json({ error: 'Too many requests — slow down.' });
  return true;
}

/* ─── Request body validation ─────────────────────────────────
   Tiny declarative validator so endpoints stop hand-rolling inline
   `if (!x) return 400` checks. Spec is { field: rule } where rule =
   { type, required, default, min, max, minLen, maxLen, enum }.
   type ∈ 'string' | 'int' | 'number' | 'email' | 'bool' (default 'string').
   Returns { ok, errors, value } — value holds trimmed/coerced/defaulted
   fields. Empty string / null / undefined count as "missing". */
function validateBody(body, spec) {
  const src = body || {};
  const value = {}, errors = [];
  for (const [key, rule] of Object.entries(spec)) {
    const raw = src[key];
    if (raw === undefined || raw === null || raw === '') {
      if (rule.default !== undefined) value[key] = rule.default;
      else if (rule.required)         errors.push(`${key} is required`);
      continue;
    }
    switch (rule.type) {
      case 'int':
      case 'number': {
        const n = rule.type === 'int' ? parseInt(raw, 10) : Number(raw);
        if (Number.isNaN(n))                              { errors.push(`${key} must be a ${rule.type === 'int' ? 'whole number' : 'number'}`); break; }
        if (rule.min !== undefined && n < rule.min)       { errors.push(`${key} must be at least ${rule.min}`); break; }
        if (rule.max !== undefined && n > rule.max)       { errors.push(`${key} must be at most ${rule.max}`); break; }
        value[key] = n; break;
      }
      case 'email': {
        const s = String(raw).trim();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) { errors.push(`${key} must be a valid email`); break; }
        value[key] = s.slice(0, rule.maxLen || 254); break;
      }
      case 'bool':
        value[key] = raw === true || raw === 'true' || raw === 1 || raw === '1';
        break;
      default: { // 'string'
        let s = String(raw).trim();
        if (rule.enum && !rule.enum.includes(s)) { errors.push(`${key} must be one of: ${rule.enum.join(', ')}`); break; }
        if (rule.minLen && s.length < rule.minLen) { errors.push(`${key} must be at least ${rule.minLen} characters`); break; }
        if (rule.maxLen) s = s.slice(0, rule.maxLen);
        value[key] = s; break;
      }
    }
  }
  return { ok: errors.length === 0, errors, value };
}

// Validate req.body against spec; on failure writes a 400 and returns null.
// On success returns the coerced value object. Usage:
//   const v = validate(req, res, { event_id: { required: true } });
//   if (!v) return;            // 400 already sent
function validate(req, res, spec) {
  const r = validateBody(req.body, spec);
  if (!r.ok) { res.status(400).json({ error: r.errors[0], errors: r.errors }); return null; }
  return r.value;
}

/* ─── Feature flags ───────────────────────────────────────────
   DB-backed toggle table. Short in-process cache (30s) so a flag
   check doesn't add a DB round-trip to every request. Cache is
   per warm serverless instance — not globally consistent, but good
   enough for gradual rollouts. Defaults to false on any error so
   flags fail closed (feature off) rather than open. */
const _flagCache = new Map(); // key → { enabled, exp }
async function flagEnabled(key) {
  const now = Date.now();
  const hit = _flagCache.get(key);
  if (hit && now < hit.exp) return hit.enabled;
  try {
    const { data } = await sb().from('feature_flags').select('enabled').eq('key', key).maybeSingle();
    const enabled = data?.enabled ?? false;
    _flagCache.set(key, { enabled, exp: now + 30000 });
    return enabled;
  } catch (_) { return false; }
}

/* ─── Error monitoring (Sentry, optional) ─────────────────────
   Inert unless SENTRY_DSN is set in the environment. */
let _sentry = null, _sentryInit = false;
function captureError(err, context) {
  const dsn = process.env.SENTRY_DSN;
  if (!dsn) { console.error('[error]', err?.message || err); return; }
  try {
    if (!_sentryInit) { _sentry = require('@sentry/node'); _sentry.init({ dsn, tracesSampleRate: 0.1 }); _sentryInit = true; }
    _sentry.captureException(err, context ? { extra: context } : undefined);
  } catch (e) { console.error('[error]', err?.message || err); }
}

// Cron endpoints: with CRON_SECRET set (recommended) the request must carry it — Vercel's
// scheduler sends it automatically. Without it, only the Vercel scheduler's user agent passes.
function cronAuthorized(req) {
  const secret = process.env.CRON_SECRET;
  const auth = req.headers.authorization || '';
  if (secret) return auth === 'Bearer ' + secret;
  console.warn('[cron] CRON_SECRET is not set — set it in Vercel to lock cron endpoints');
  return /^vercel-cron\//.test(req.headers['user-agent'] || '');
}

/* ─── Drops (db/drops.sql) ─── status moves, shared by the admin routes and the creator routes in api/index.js. */
const DROP_MOVES = {
  LEAD: ['PITCHED', 'REJECTED'],
  PITCHED: ['ACCEPTED', 'REJECTED'],
  ACCEPTED: ['BRIEFED', 'REJECTED'],
  BRIEFED: ['SCHEDULED', 'REJECTED'],
  SCHEDULED: ['IN_PROGRESS', 'NO_SHOW', 'SKIP_ATTEMPT', 'REJECTED'],
  IN_PROGRESS: ['CONTENT_SUBMITTED', 'NO_SHOW', 'SKIP_ATTEMPT'],
  CONTENT_SUBMITTED: ['IN_REVIEW'],
  IN_REVIEW: ['APPROVED', 'REJECTED'],
  APPROVED: ['POSTED'],
  POSTED: ['COMPLETED'],
  COMPLETED: [], REJECTED: [], SKIP_ATTEMPT: [], NO_SHOW: [],
};

// Drop results for the business / organiser (and the snapshot saved on COMPLETED, since page views go after
// 90 days): Pulsefy visitors who came through the Drop (its ?drop= link or the crate on the map) per action,
// by random device id from page_views, plus the place's likes and saves in the 14 days after the Drop
// started vs the 14 days before. Counts only, never who.
const DROP_TRACK = ['view', 'pin', 'directions', 'tickets'];
async function dropResults(db, d) {
  const DAY = 86400000, t0 = new Date(d.scheduled_for || d.created_at).getTime(), iso = ms => new Date(ms).toISOString();
  const pv = [];
  for (let from = 0; from < 20000; from += 1000) {   // PostgREST returns at most 1000 rows per request
    const { data, error } = await db.from('page_views').select('visitor,target').eq('action', 'drop').like('target', d.id + ':%')
      .order('id').range(from, from + 999);
    if (error) throw new Error(error.message);
    pv.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  const seen = Object.fromEntries(DROP_TRACK.map(k => [k, new Set()]));
  pv.forEach(r => { const k = String(r.target || '').split(':')[1]; if (seen[k]) seen[k].add(r.visitor); });
  const out = { counted_at: new Date().toISOString() };
  DROP_TRACK.forEach(k => { out[k] = seen[k].size; });
  out.visits = (await dropVisitCounts(db, [d.id]))[d.id] || 0;   // people who said the visit code at the place
  const n = async (table, filters, from, to) => {
    let q = db.from(table).select('created_at', { count: 'exact', head: true }).gte('created_at', iso(from)).lt('created_at', iso(to));
    for (const [c, v] of filters) q = q.eq(c, v);
    const { count, error: e } = await q;
    if (e) throw new Error(e.message);
    return count || 0;
  };
  const saves = d.event_id ? [['entity_type', 'ev'], ['entity_id', d.event_id]] : [['entity_type', 'biz'], ['entity_id', d.business_id]];
  [out.saves_before, out.saves_after] = await Promise.all([n('saved_items', saves, t0 - 14 * DAY, t0), n('saved_items', saves, t0, t0 + 14 * DAY)]);
  if (d.event_id) [out.likes_before, out.likes_after] = await Promise.all([
    n('event_likes', [['event_id', d.event_id]], t0 - 14 * DAY, t0), n('event_likes', [['event_id', d.event_id]], t0, t0 + 14 * DAY)]);
  return out;
}

// Visit-code taps per Drop (db/drops.sql drop_visits): ids → { [drop_id]: count }. Counts only, never who.
async function dropVisitCounts(db, ids) {
  const out = {};
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    for (let from = 0; from < 50000; from += 1000) {
      const { data, error } = await db.from('drop_visits').select('drop_id').in('drop_id', chunk).order('id').range(from, from + 999);
      if (error) throw new Error(error.message);
      (data || []).forEach(r => { out[r.drop_id] = (out[r.drop_id] || 0) + 1; });
      if (!data || data.length < 1000) break;
    }
  }
  return out;
}

// Drop email to a user (their sign-in address). Best effort: a failed email never stops the move.
async function dropEmail(db, userId, title, body, url, cta) {
  try {
    const { sendDropEmail } = require('./email');
    const [{ data: u }, { data: p }] = await Promise.all([db.auth.admin.getUserById(userId), db.from('profiles').select('display_name').eq('id', userId).maybeSingle()]);
    const to = u?.user?.email;
    if (to) await sendDropEmail(to, p?.display_name || '', title, body, url, cta);
  } catch (e) { console.error('[drops] email', e.message); }
}

// Tell the creator what happened and what's next when Pulsefy moves their Drop (admin moves; the creator's own
// check-in / send-video moves don't notify them; their accept gets a TAKEN confirmation). Opens My Drops (/?drops=mine). Never names the business owner.
async function notifyDropCreator(db, d, to) {
  try {
    if (!d.creator_id) return;
    const when = d.scheduled_for ? new Date(d.scheduled_for).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    const t = `"${d.title}"`;
    const MSG = {
      TAKEN: ["It's yours: you accepted a Drop", `You accepted ${t}. Nothing to do yet: Pulsefy emails you the brief (what to film), then your date. After your visit, you paste your video link in My Drops.`],
      ACCEPTED: ["You're on a Drop", `Pulsefy picked you for ${t}. Nothing to do yet: Pulsefy emails you the brief (what to film), then your date.`],
      BRIEFED: ['Your Drop brief is ready', `Read what to film for ${t} in My Drops. Next: Pulsefy sets the date.`],
      SCHEDULED: ['Your Drop is booked', `${t} is booked${when ? ' for ' + when : ''}. On the day: 1) at the place, open My Drops and tap Check in. 2) Film your video, say your visit code and post it. 3) Paste the video link in My Drops.`],
      APPROVED: ['Your video is approved ✓', `Post it with your visit code and tag Pulsefy. Next: ${t} goes live on the map.`],
      POSTED: ['Your Drop is live ✓', `${t} is on the Pulsefy map as a Drop box. Keep the video up.`],
      COMPLETED: ['Drop done ✓', `Thanks for ${t}! It counts on your creator record, and reliable creators get first pick of new Drops.`],
      REJECTED: ['Drop cancelled', `${t} won't go ahead. Pulsefy will let you know about the next one.`],
      NO_SHOW: ['Drop marked as missed', `${t} was marked as missed. If that's wrong, email hello@pulsefy.co.za.`],
      SKIP_ATTEMPT: ['Drop marked as missed', `${t} was marked as missed. If that's wrong, email hello@pulsefy.co.za.`],
    }[to];
    if (!MSG) return;
    await db.from('notifications').insert({ user_id: d.creator_id, type: 'system', title: MSG[0], body: MSG[1],
      data: { drop_id: d.id, for: 'creator', url: '/?drops=mine&d=' + d.id }, read: false });
    await dropEmail(db, d.creator_id, MSG[0], MSG[1], '/?drops=mine&d=' + d.id, 'Open this Drop');
  } catch (e) { console.error('[drops] notify creator', e.message); }
}

// Tell the business owner / event organiser when their Drop reaches a step they care about (never names the creator).
async function notifyDropPartner(db, d, to) {
  try {
    const when = d.scheduled_for ? ' for ' + new Date(d.scheduled_for).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
    const MSG = {
      ACCEPTED: ['A creator picked your Drop', `A Pulsefy creator accepted "${d.title}". Pulsefy will brief them and set the date.`],
      SCHEDULED: ['Your Drop is booked', `"${d.title}" is booked${when}. The creator checks in at your door on the day.`],
      POSTED: ['Your Drop video is live', `The video for "${d.title}" is posted. Watch the results on your dashboard.`],
      COMPLETED: ['Your Drop results are ready', `See how "${d.title}" did: visits, taps and saves from Pulsefy.`],
    }[to];
    if (!MSG) return;
    const { data: o } = d.business_id
      ? await db.from('businesses').select('owner:owner_id').eq('id', d.business_id).maybeSingle()
      : await db.from('events').select('owner:organiser_id').eq('id', d.event_id).maybeSingle();
    if (!o?.owner) return;
    const url = d.business_id ? '/business#drops' : '/organizer#drops';
    await db.from('notifications').insert({ user_id: o.owner, type: 'system', title: MSG[0], body: MSG[1],
      data: { drop_id: d.id, url }, read: false });
    await dropEmail(db, o.owner, MSG[0], MSG[1], url, 'See your Drop');
  } catch (e) { console.error('[drops] notify partner', e.message); }
}

// Starts a GitHub Actions workflow on main (GH_ACTIONS_TOKEN, server only) → the HTTP status, 0 = unreachable, null = not set up.
async function startWorkflow(file, inputs) {
  const token = process.env.GH_ACTIONS_TOKEN;
  if (!token) return null;
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), 8000);
  try {
    const r = await fetch('https://api.github.com/repos/ThabisoCollinSengane/Pulsify/actions/workflows/' + file + '/dispatches', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'Pulsefy-admin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: 'main', inputs }),
      signal: ac.signal,
    });
    return r.status;
  } catch (_) { return 0; }
  finally { clearTimeout(timer); }
}

module.exports = { startWorkflow, sb, sbAs, tokenFrom, CORS, corsHeaders, haverBox, geocodeSA, geocodeCandidates, townPoint, townVariants, checkPinVsTown, provCode, signQr, verifyQr, verifyToken, authUser, logAdminAction, rateLimit, rateLimited, captureError, validateBody, validate, flagEnabled, cronAuthorized, DROP_MOVES, DROP_TRACK, dropResults, dropVisitCounts, notifyDropPartner, notifyDropCreator, dropEmail };
