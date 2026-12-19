import "jsr:@supabase/functions-js/edge-runtime.d.ts";

// Quicket events for the home feed (called by the browser; Quicket blocks Vercel's IPs).
//
// Quicket's /api/events ignores location/date filters and returns every listing (~3000) sorted
// by start date, oldest first, so the first pages are long-running "evergreen" listings that
// started months ago. We read every page, keep events starting in the next 90 days, and keep
// that one list in public.quicket_cache (key 'all'). Requests filter it by city/province/genre.
// A copy older than 30 minutes is still served at once and refreshed in the background.

const QUICKET_KEY = Deno.env.get('QUICKET_API_KEY') || '203a3a6d9893a2e30cd626badb5644ec';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || 'https://cjzewfvtdayjgjdpdmln.supabase.co';
// New secret keys (SUPABASE_SECRET_KEYS = {"name": "sb_secret_…"}): the one named "server", else any;
// the legacy service_role key only while it still exists (legacy keys disabled 19 Dec 2026).
const SERVICE_KEY = (() => {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
    const k = keys.server || keys.default || Object.values(keys)[0];
    if (typeof k === 'string' && k) return k;
  } catch { /* fall through */ }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
})();
const CACHE_KEY = 'all';
const FRESH_MS = 30 * 60 * 1000;
const HORIZON_DAYS = 90;
const MAX_LENGTH_DAYS = 14;   // longer than this = a season pass / permit, not an event

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

// Quicket category -> app genre tokens
const CAT_TAGS: Record<string, string[]> = {
  'music': ['music'], 'food & drink': ['food'], 'arts & culture': ['art', 'cultural'],
  'health & wellness': ['wellness'], 'sports & fitness': ['sport'], 'community': ['social'],
  'charity & causes': ['charity'], 'family & education': ['kids'], 'travel & outdoor': ['outdoor'],
  'faith & spirituality': ['gospel'], 'science & technology': ['tech'],
  'business & industry': ['business'], 'film & media': ['film'], 'hobbies & interests': ['social'],
  'holiday & seasonal': ['festival'],
};
// words in the event name that add a genre token
const NAME_TAGS: [RegExp, string][] = [
  [/amapiano/i, 'amapiano'], [/gqom/i, 'gqom'], [/\bhouse\b/i, 'house'], [/jazz/i, 'jazz'],
  [/gospel/i, 'gospel'], [/comedy|stand.?up/i, 'comedy'], [/festival|fest\b/i, 'festival'],
  [/market/i, 'market'], [/\bclub\b|party|rave/i, 'nightlife'], [/hip.?hop|rap\b/i, 'hiphop'],
  [/maskandi/i, 'maskandi'], [/theatre|theater|musical/i, 'theatre'], [/braai|shisa/i, 'food'],
  // sport: matches, runs, races, fight nights, the Durban July; not "Boxing Day" or venues like "Golf Club" (keep identical: quicket-proxy NAME_TAGS, index.html _SPORT_NAME, lib/seo-pages.js SPORT_NAME, api/siza SPORT_NAME)
  [/\b(soccer|football|futsal|psl|rugby(?! club)|cricket(?! club)|netball|hockey(?! club)|basketball|volleyball|tennis(?! club)|padel|squash(?! club)|golf (day|classic|tournament|open)|marathon|parkrun|park run|fun run|trail run|colou?r run|walk ?[\/&] ?run|run ?[\/&] ?walk|run and walk|\d+ ?km|triathlon|duathlon|cycle tour|cycling|mtb|(fun|tube|road|cycle|bike|boat|green|trail|charity|relay|obstacle|horse|motor|drag) race|race ?day|race meeting|racing|durban july|sevens|boxing(?! day)|mma|fight (league|night)|wrestling|karate|jiu.?jitsu|derby)\b/i, 'sport'],
];
// The stored list keeps the tags it was saved with, so name rules are also applied when filtering.
const nameTags = (name: string) => NAME_TAGS.filter(([re]) => re.test(name || '')).map(([, tag]) => tag);
// a request for one of these also matches plain "music" events
const MUSICY = new Set(['nightlife', 'club', 'festival', 'house', 'music', 'concert']);

const PROVINCES: Record<string, string> = {
  KZN: 'KwaZulu-Natal', GP: 'Gauteng', WC: 'Western Cape', EC: 'Eastern Cape', FS: 'Free State',
  LP: 'Limpopo', MP: 'Mpumalanga', NW: 'North West', NC: 'Northern Cape',
};
// [lat, lon, radius km] for cities whose events sit in many suburbs
const CITY_AREA: Record<string, [number, number, number]> = {
  durban: [-29.86, 31.02, 35], johannesburg: [-26.15, 28.04, 30], 'cape town': [-33.95, 18.48, 40],
  pretoria: [-25.75, 28.21, 25], pietermaritzburg: [-29.60, 30.38, 20], gqeberha: [-33.93, 25.57, 25],
  'port elizabeth': [-33.93, 25.57, 25], bloemfontein: [-29.12, 26.21, 20], 'east london': [-33.02, 27.90, 20],
};

const km = (a: number, b: number, c: number, d: number) => {
  const r = Math.PI / 180, x = (d - b) * r * Math.cos(((a + c) / 2) * r), y = (c - a) * r;
  return Math.sqrt(x * x + y * y) * 6371;
};
const saToday = () => new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
// sb_ keys go on the apikey header only (they aren't JWTs, so a Bearer header with one is rejected).
const svcHeaders = () => SERVICE_KEY.startsWith('sb_')
  ? { 'apikey': SERVICE_KEY, 'Content-Type': 'application/json' }
  : { 'apikey': SERVICE_KEY, 'Authorization': `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' };

// copy kept in this worker between requests, so a warm worker skips the ~1 MB cache read
let mem: { events: any[]; fetched_at: string } | null = null;

async function readCache(): Promise<{ events: any[]; fetched_at: string } | null> {
  if (mem && Date.now() - Date.parse(mem.fetched_at) < FRESH_MS) return mem;
  if (!SERVICE_KEY) return null;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/quicket_cache?key=eq.${CACHE_KEY}&select=events,fetched_at`, {
      headers: svcHeaders(), signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) return null;
    const rows = await r.json();
    if (Array.isArray(rows) && rows[0]) mem = rows[0];
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch { return null; }
}

async function writeCache(events: any[]) {
  mem = { events, fetched_at: new Date().toISOString() };
  if (!SERVICE_KEY) return;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/quicket_cache?on_conflict=key`, {
      method: 'POST',
      headers: { ...svcHeaders(), 'Prefer': 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ key: CACHE_KEY, events, fetched_at: new Date().toISOString() }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) console.log(`[quicket-cache] write ${r.status}: ${(await r.text()).slice(0, 200)}`);
  } catch (e: any) { console.log(`[quicket-cache] write failed: ${e.message}`); }
}

// Since 2 Dec 2026 Quicket answers this list request with 404 "No HTTP resource was found" (the
// public list route is gone; single events now need a Quicket user token). The stored list keeps
// being served until Quicket gives us a working way to list events. The reply is logged.
async function fetchPage(page: number): Promise<{ results: any[]; pages: number }> {
  const p = new URLSearchParams({ api_key: QUICKET_KEY, pageSize: '500', page: String(page) });
  const r = await fetch(`https://api.quicket.co.za/api/events?${p}`, {
    headers: { 'Accept': 'application/json' }, signal: AbortSignal.timeout(60000),   // ~2 MB a page, slow
  });
  if (!r.ok) {
    console.log(`[quicket-proxy] page ${page} → ${r.status}: ${(await r.text().catch(() => '')).replace(QUICKET_KEY, '…').slice(0, 200)}`);
    throw new Error(`Quicket ${r.status} on page ${page}`);
  }
  const j = await r.json();
  return { results: Array.isArray(j?.results) ? j.results : [], pages: Number(j?.pages) || 1 };
}

function normalize(item: any, today: string, horizon: string) {
  const id = item.id, title = item.name, start = String(item.startDate || '');
  if (!id || !title || !start) return null;
  const date = start.slice(0, 10);
  if (date < today || date > horizon) return null;
  const end = Date.parse(item.endDate || start);
  if (end - Date.parse(start) > MAX_LENGTH_DAYS * 864e5) return null;

  const prices = (Array.isArray(item.tickets) ? item.tickets : [])
    .filter((t: any) => !t.donation)
    .map((t: any) => Number(t.price)).filter((n: number) => Number.isFinite(n) && n >= 0);
  const priceMin = prices.length ? Math.min(...prices) : 0;
  const venue = item.venue || {}, loc = item.locality || {};
  let lat = Number(venue.latitude) || null, lon = Number(venue.longitude) || null;
  if (lat == null || lon == null || lat < -35 || lat > -22 || lon < 16 || lon > 33) { lat = null; lon = null; }
  const cat = String(item.categories?.[0]?.name || '').toLowerCase();
  const tags = new Set(CAT_TAGS[cat] || []);
  for (const [re, tag] of NAME_TAGS) if (re.test(title)) tags.add(tag);
  const tagList = [...tags];
  return {
    id: `qkt_${id}`,
    name: String(title).trim(),
    date_local: date,
    time_local: start.slice(11, 16) || null,
    venue_name: String(venue.name || '').trim(),
    venue_city: loc.levelThree || '',
    province: loc.levelTwo || '',
    venue_lat: lat,
    venue_lon: lon,
    image_url: item.imageUrl ? String(item.imageUrl).replace(/^\/\//, 'https://') : null,
    genre: tagList.find(t => t !== 'music') || tagList[0] || 'other',
    tags: tagList,
    is_free: priceMin === 0,
    price_min: priceMin,
    hype_score: 65,
    organiser_name: item.organiser?.name || null,
    external_url: item.url || `https://www.quicket.co.za/events/${id}`,
    source: 'quicket',
  };
}

// One refresh at a time per worker; concurrent callers share it.
let refreshing: Promise<any[]> | null = null;
let failedAt = 0;   // after a failed refresh this worker waits 10 min before asking Quicket again
function refresh(): Promise<any[]> {
  refreshing ??= doRefresh().finally(() => { refreshing = null; });
  return refreshing;
}

// Reads every Quicket page and returns the upcoming events, soonest first.
async function doRefresh(): Promise<any[]> {
  const first = await fetchPage(1);
  const pages = Math.min(first.pages, 12);
  const rest = await Promise.all(Array.from({ length: pages - 1 }, (_, i) => fetchPage(i + 2)));
  const today = saToday();
  const horizon = new Date(Date.parse(today) + HORIZON_DAYS * 864e5).toISOString().slice(0, 10);
  // Yesterday's events stay in the stored list (every list request filters >= today) so fans
  // at last night's party can still post from it until 06:00 (api/index.js findNearbyPlaces).
  const yesterday = new Date(Date.parse(today) - 864e5).toISOString().slice(0, 10);
  const seen = new Set<string>(), events: any[] = [];
  for (const item of [first, ...rest].flatMap(p => p.results)) {
    const ev = normalize(item, yesterday, horizon);
    if (!ev || seen.has(ev.id)) continue;
    seen.add(ev.id);
    events.push(ev);
  }
  events.sort((a, b) => (a.date_local + (a.time_local || '')).localeCompare(b.date_local + (b.time_local || '')));
  console.log(`[quicket-proxy] refreshed: ${events.length} upcoming of ${first.pages} pages`);
  if (events.length) await writeCache(events);
  return events;
}

function matchesPlace(ev: any, city: string, province: string) {
  if (province && province !== 'all') {
    const name = (PROVINCES[province.toUpperCase()] || province).toLowerCase();
    if (String(ev.province).toLowerCase() !== name) return false;
  }
  if (!city || city === 'all') return true;
  const c = city.toLowerCase();
  if (c === 'kzn') return String(ev.province).toLowerCase() === 'kwazulu-natal';
  if (c === 'jhb') return String(ev.province).toLowerCase() === 'gauteng';
  const area = CITY_AREA[c];
  if (area && ev.venue_lat != null) return km(area[0], area[1], ev.venue_lat, ev.venue_lon) <= area[2];
  return String(ev.venue_city).toLowerCase() === c;
}

function matchesGenre(ev: any, genre: string) {
  if (!genre || genre === 'all') return true;
  const want = genre.toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  const tags: string[] = [...(ev.tags || []), ...nameTags(ev.name)];
  return want.some(w => tags.includes(w) || (MUSICY.has(w) && tags.includes('music')));
}

// Text search (?q=): every word must appear in the name, venue, area, organiser or tags.
const fold = (v: string) => v.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
function matchesQuery(ev: any, words: string[]) {
  const hay = fold([ev.name, ev.venue_name, ev.venue_city, ev.province, ev.organiser_name, ...(ev.tags || [])].join(' '));
  return words.every(w => hay.includes(w));
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });

  const url = new URL(req.url);
  const city = url.searchParams.get('city') || 'all';
  const province = url.searchParams.get('province') || 'all';
  const genre = url.searchParams.get('genre') || 'all';
  const free = url.searchParams.get('free') === '1';
  const limit = Math.min(parseInt(url.searchParams.get('limit') || '200') || 200, 500);
  const words = fold((url.searchParams.get('q') || '').slice(0, 80)).split(/\s+/).filter(Boolean);

  try {
    const cached = await readCache();
    let all: any[] = [];
    let source = 'quicket-cache';
    const age = cached ? Date.now() - Date.parse(cached.fetched_at) : Infinity;

    if (cached?.events?.length && age < FRESH_MS) {
      all = cached.events;
    } else if (cached?.events?.length) {
      // serve the old copy now, refresh after the response is sent
      all = cached.events;
      source = 'quicket-cache-stale';
      if (!refreshing && Date.now() - failedAt > 10 * 60e3) {
        // @ts-ignore EdgeRuntime is provided by Supabase
        EdgeRuntime.waitUntil(refresh().catch((e: any) => { failedAt = Date.now(); console.log(`[quicket-proxy] refresh failed: ${e.message}`); }));
      }
    } else {
      all = await refresh();
      source = 'quicket';
    }

    const today = saToday();
    let events: any[];
    const id = url.searchParams.get('id');
    if (id) {
      // One event by id (?id=qkt_123) — opens Lumi and shared links outside the loaded feed
      events = all.filter(e => e.id === id);
    } else if (words.length) {
      // A search looks at all of SA; events in the chosen city/province come first (sort is stable, so by date within each group).
      events = all.filter(e => e.date_local >= today && matchesQuery(e, words) && matchesGenre(e, genre));
      events.sort((a, b) => Number(!matchesPlace(a, city, province)) - Number(!matchesPlace(b, city, province)));
    } else {
      events = all.filter(e => e.date_local >= today && matchesPlace(e, city, province) && matchesGenre(e, genre));
    }
    if (free) events = events.filter(e => e.is_free);
    events = events.slice(0, limit);

    console.log(`[quicket-proxy] city=${city} province=${province} genre=${genre}${words.length ? ' q' : ''}: ${events.length} events (${source})`);
    return new Response(JSON.stringify({ events, total: events.length, source }), {
      headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  } catch (e: any) {
    console.log(`[quicket-proxy] failed: ${e.message}`);
    return new Response(JSON.stringify({ error: e.message, events: [], total: 0 }), {
      status: 502,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    });
  }
});
