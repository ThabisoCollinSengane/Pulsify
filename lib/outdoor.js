/* Map "Outdoors" layer — beaches, parks, nature reserves and viewpoints from
   OpenStreetMap (Overpass API), stored in public.pois (source 'osm').
   Data © OpenStreetMap contributors, ODbL — the map card credits it.
   Called from the daily hype-score cron; only refreshes when the last import is
   older than 7 days. One Overpass request, capped at 20 s, so it fits the 30 s function. */
const { sb } = require('./shared');

// [south, west, north, east] boxes. Parks are limited to well-known ones (wikidata tag)
// so city-wide park lists don't flood the map.
const KZN_COAST = '-31.1,30.1,-29.2,31.5', CAPE = '-34.4,18.3,-33.6,18.9';
const DURBAN = '-30.1,30.7,-29.6,31.2', GAUTENG = '-26.4,27.8,-25.6,28.4';
const FILTERS = [
  ['["natural"="beach"]["name"]',              [KZN_COAST, CAPE]],
  ['["tourism"="viewpoint"]["name"]',          [DURBAN, CAPE, GAUTENG]],
  ['["leisure"="park"]["name"]["wikidata"]',   [DURBAN, CAPE, GAUTENG]],
  ['["leisure"="nature_reserve"]["name"]',     [DURBAN, CAPE, GAUTENG]],
];
const BOXES = [[KZN_COAST, 'KZN'], [DURBAN, 'KZN'], [CAPE, 'WC'], [GAUTENG, 'GP']]
  .map(([b, prov]) => ({ b: b.split(',').map(Number), prov }));
const inSA = (la, lo) => la >= -35 && la <= -22 && lo >= 16 && lo <= 33;
const categoryOf = t => t.natural === 'beach' ? 'beach' : t.tourism === 'viewpoint' ? 'viewpoint' : 'park';

async function refreshOutdoorPois({ force = false } = {}) {
  if (!force) {
    const { data: last } = await sb().from('pois').select('refreshed_at').eq('source', 'osm')
      .order('refreshed_at', { ascending: false }).limit(1).maybeSingle();
    if (last?.refreshed_at && Date.now() - new Date(last.refreshed_at).getTime() < 7 * 864e5) return { skipped: 'fresh' };
  }
  const query = '[out:json][timeout:18];(' +
    FILTERS.flatMap(([f, boxes]) => boxes.map(b => `nwr${f}(${b});`)).join('') + ');out center tags;';
  const r = await fetch('https://overpass-api.de/api/interpreter', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Pulsefy/2.0 (https://pulsefy.co.za)' },
    body: 'data=' + encodeURIComponent(query),
    signal: AbortSignal.timeout(20000),
  });
  if (!r.ok) throw new Error('Overpass ' + r.status);
  const { elements = [] } = await r.json();
  const now = new Date().toISOString();
  const rows = new Map();
  for (const el of elements) {
    const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon, t = el.tags || {};
    if (!t.name || !inSA(lat, lon)) continue;
    const box = BOXES.find(({ b: [s, w, n, e] }) => lat >= s && lat <= n && lon >= w && lon <= e);
    rows.set(el.type + '/' + el.id, {
      osm_id: el.type + '/' + el.id, name: String(t.name).slice(0, 120), category: categoryOf(t),
      lat, lon, city: t['addr:city'] || null, province: box?.prov || null,
      source: 'osm', refreshed_at: now,   // is_active left alone so a hidden spot stays hidden
    });
  }
  const list = [...rows.values()];
  for (let i = 0; i < list.length; i += 500) {
    const { error } = await sb().from('pois').upsert(list.slice(i, i + 500), { onConflict: 'osm_id' });
    if (error) throw new Error(error.message);
  }
  return { imported: list.length };
}

module.exports = { refreshOutdoorPois };
