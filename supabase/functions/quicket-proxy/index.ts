import "jsr:@supabase/functions-js/edge-runtime.d.ts";

// Quicket events for the home feed (called by the browser; Quicket blocks Vercel's IPs).
// Results are kept in public.quicket_cache per (city|genre): served while fresh (< 10 min) so
// a page view doesn't fire 14 Quicket requests, and served stale when Quicket is down so the
// feed never goes blank.

const QUICKET_KEY = Deno.env.get('QUICKET_API_KEY') || '203a3a6d9893a2e30cd626badb5644ec';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || 'https://cjzewfvtdayjgjdpdmln.supabase.co';
const SUPABASE_ANON = Deno.env.get('SUPABASE_ANON_KEY') || '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
const CACHE_FRESH_MS = 10 * 60 * 1000;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
};

const GENRE_MAP: Record<string, string> = {
  music:'house', concert:'house', amapiano:'amapiano', gqom:'gqom',
  hiphop:'hiphop', rap:'hiphop', house:'house',
  afrobeats:'afrobeats', afrohouse:'afrohouse', rock:'rock', gospel:'gospel',
  jazz:'jazz', maskandi:'maskandi', kwaito:'kwaito', reggae:'reggae',
  comedy:'comedy', sport:'sport', festival:'festival', nightlife:'nightlife',
  theatre:'theatre', outdoor:'outdoor', workshop:'workshop', food:'food',
  cultural:'cultural', business:'business', fashion:'fashion', wellness:'wellness',
  art:'art', market:'market', kids:'kids', tech:'tech', film:'film', dance:'dance',
};

const svcHeaders = () => ({ 'apikey': SERVICE_KEY, 'Authorization': `Bearer ${SERVICE_KEY}`, 'Content-Type': 'application/json' });

async function readCache(key: string): Promise<{ events: any[]; fetched_at: string } | null> {
  if (!SERVICE_KEY) return null;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/quicket_cache?key=eq.${encodeURIComponent(key)}&select=events,fetched_at`, {
      headers: svcHeaders(), signal: AbortSignal.timeout(4000),
    });
    if (!r.ok) return null;
    const rows = await r.json();
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  } catch { return null; }
}

async function writeCache(key: string, events: any[]) {
  if (!SERVICE_KEY) return;
  try {
    await fetch(`${SUPABASE_URL}/rest/v1/quicket_cache?on_conflict=key`, {
      method: 'POST',
      headers: { ...svcHeaders(), 'Prefer': 'resolution=merge-duplicates,return=minimal' },
      body: JSON.stringify({ key, events, fetched_at: new Date().toISOString() }),
      signal: AbortSignal.timeout(4000),
    });
  } catch (e: any) { console.log(`[quicket-cache] write failed: ${e.message}`); }
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });

  const url = new URL(req.url);
  const city  = url.searchParams.get('city')  || 'all';
  const genre = url.searchParams.get('genre') || 'all';
  const free  = url.searchParams.get('free')  === '1';
  const limit = Math.min(parseInt(url.searchParams.get('limit') || '200'), 500);

  const KZN = ['Durban', 'Pietermaritzburg', 'Umhlanga'];
  const JHB = ['Johannesburg', 'Sandton', 'Pretoria'];
  const CPT = ['Cape Town'];
  let cities: string[];
  if (!city || city === 'all')                         cities = [...KZN, ...JHB, ...CPT];
  else if (city === 'kzn')                             cities = KZN;
  else if (city === 'jhb' || city === 'johannesburg')  cities = JHB;
  else if (city === 'durban')                          cities = ['Durban'];
  else                                                 cities = [city];

  const today = new Date().toISOString().split('T')[0];

  const fetchPage = async (fetchCity: string, page: number): Promise<any[]> => {
    // Quicket API: auth via api_key query param, pageSize (capital S), results array
    const p = new URLSearchParams({
      api_key: QUICKET_KEY,
      pageSize: '50',
      page: String(page),
      location: fetchCity,
      country: 'ZA',
      startDate: today,
    });
    if (genre && genre !== 'all' && genre !== 'free') p.append('search', genre);
    const apiUrl = `https://api.quicket.co.za/api/events?${p}`;
    try {
      const r = await fetch(apiUrl, {
        headers: { 'Accept': 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      const text = await r.text();
      let json: any;
      try { json = JSON.parse(text); } catch { json = null; }
      if (fetchCity === cities[0] && page === 1) {
        console.log(`[quicket] city=${fetchCity} status=${r.status} keys=${json ? Object.keys(json).join(',') : 'null'} preview=${text.slice(0, 300)}`);
      }
      if (!r.ok || !json) return [];
      // Response format: { statusCode: 0, results: [...], pages: N }
      const rows = json?.results || json?.data || json?.events || json?.items || (Array.isArray(json) ? json : []);
      if (rows.length > 0) console.log(`[quicket] city=${fetchCity} page=${page} got ${rows.length} events`);
      return rows;
    } catch (e: any) {
      console.log(`[quicket] error city=${fetchCity} page=${page}: ${e.message}`);
      return [];
    }
  };

  const normalize = (item: any, fetchCity: string) => {
    const id = item.id || item.event_id || item.EventId;
    const title = item.name || item.title || item.EventName;
    if (!id || !title) return null;
    const start = item.startDate || item.start_date || item.StartDate || '';
    // Price from tickets array — find minimum
    let priceNum = 0;
    if (Array.isArray(item.tickets) && item.tickets.length > 0) {
      const prices = item.tickets.map((t: any) => parseFloat(t.price ?? t.minPrice ?? t.Price ?? 0) || 0).filter((p: number) => p >= 0);
      if (prices.length) priceNum = Math.min(...prices);
    } else {
      const raw = item.minPrice ?? item.min_price ?? item.price ?? 0;
      priceNum = typeof raw === 'number' ? raw : parseFloat(raw) || 0;
    }
    const catRaw = (item.category || item.categories?.[0]?.name || item.genre || '').toLowerCase().replace(/\s+/g, '');
    const venue = item.venue || {};
    return {
      id: `qkt_${id}`,
      name: title,
      date_local: start ? start.split('T')[0] : '',
      venue_name: venue.name || item.venueName || item.location || '',
      venue_city: venue.locality?.name || venue.city || item.city || item.venueCity || fetchCity,
      venue_lat: parseFloat(venue.latitude || item.latitude || 0) || null,
      venue_lon: parseFloat(venue.longitude || item.longitude || 0) || null,
      image_url: item.imageUrl || item.bannerUrl || item.image_url || null,
      genre: GENRE_MAP[catRaw] || catRaw || 'other',
      is_free: priceNum === 0 || item.isFree === true,
      price_min: priceNum,
      hype_score: 65,
      organiser_name: item.organiserName || item.organiser?.name || null,
      external_url: item.url || `https://www.quicket.co.za/events/${id}`,
      source: 'quicket',
    };
  };

  const fetchSupabaseEvents = async (): Promise<any[]> => {
    if (!SUPABASE_ANON) return [];
    try {
      let q = `select=id,name,date_local,venue_name,venue_city,venue_lat,venue_lon,image_url,genre,is_free,price_min,hype_score,external_url,source,organiser_name,time_local&date_local=gte.${today}&order=date_local.asc&limit=${limit}`;
      if (genre && genre !== 'all') q += `&genre=ilike.*${encodeURIComponent(genre)}*`;
      if (city && city !== 'all' && city !== 'kzn' && city !== 'jhb') q += `&venue_city=ilike.*${encodeURIComponent(city)}*`;
      const r = await fetch(`${SUPABASE_URL}/rest/v1/events?${q}`, {
        headers: { 'apikey': SUPABASE_ANON, 'Authorization': `Bearer ${SUPABASE_ANON}`, 'Accept': 'application/json' },
        signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) return [];
      const rows = await r.json();
      console.log(`[supabase-fallback] got ${Array.isArray(rows) ? rows.length : 0} events`);
      return Array.isArray(rows) ? rows : [];
    } catch (e: any) {
      console.log(`[supabase-fallback] error: ${e.message}`);
      return [];
    }
  };

  try {
    const cacheKey = `${city}|${genre}`;
    const upcoming = (evs: any[]) => evs.filter((e: any) => !e.date_local || e.date_local >= today);
    const cached = await readCache(cacheKey);
    let events: any[] = [];
    let source = 'quicket-edge';

    if (cached && cached.events?.length && Date.now() - Date.parse(cached.fetched_at) < CACHE_FRESH_MS) {
      events = upcoming(cached.events);
      source = 'quicket-cache';
    } else {
      const tasks: Promise<any[]>[] = [];
      for (const c of cities) {
        for (let p = 1; p <= 2; p++) tasks.push(fetchPage(c, p));
      }
      const batches = await Promise.all(tasks);
      const seen = new Set<string>();
      for (const batch of batches) {
        for (const item of batch) {
          const norm = normalize(item, cities[0]);
          if (!norm || seen.has(norm.id)) continue;
          seen.add(norm.id);
          events.push(norm);
        }
      }
      if (events.length) {
        await writeCache(cacheKey, events);
      } else if (cached?.events?.length) {
        console.log(`[quicket-proxy] Quicket returned nothing — serving cache from ${cached.fetched_at}`);
        events = upcoming(cached.events);
        source = 'quicket-cache-stale';
      }
    }

    if (events.length === 0) {
      console.log('[quicket-proxy] 0 events from Quicket — falling back to Supabase');
      const sbEvents = await fetchSupabaseEvents();
      if (sbEvents.length > 0) {
        events = sbEvents;
        source = 'supabase-fallback';
      }
    }

    if (free) events = events.filter((e: any) => e.is_free);
    if (source !== 'supabase-fallback') {
      events.sort((a: any, b: any) => {
        if (a.is_free !== b.is_free) return a.is_free ? -1 : 1;
        return new Date(a.date_local).getTime() - new Date(b.date_local).getTime();
      });
    }
    events = events.slice(0, limit);

    console.log(`[quicket-proxy] returning ${events.length} events (source: ${source})`);

    return new Response(JSON.stringify({ events, total: events.length, source, cities_tried: cities }), {
      headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message, events: [], total: 0 }), {
      status: 502,
      headers: { ...CORS, 'Content-Type': 'application/json' },
    });
  }
});
