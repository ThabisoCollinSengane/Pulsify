/* Map "Outdoors" layer — beaches, parks, nature reserves and viewpoints from
   OpenStreetMap (Overpass API), stored in public.pois (source 'osm').
   Data © OpenStreetMap contributors, ODbL — the map card credits it.
   Called from the daily event-cleanup cron; only refreshes when the last import
   is older than 7 days, so Overpass is hit about once a week. */
const { sb } = require('./shared');

// [south, west, north, east] boxes. Parks are limited to well-known ones (wikidata tag)
// so city-wide park lists don't flood the map.
const KZN_COAST = '-31.1,30.1,-29.2,31.5', CAPE = '-34.4,18.3,-33.6,18.9';
const DURBAN = '-30.1,30.7,-29.6,31.2', GAUTENG = '-26.4,27.8,-25.6,28.4';
const QUERIES = [
  { category: 'beach',     filter: '["natural"="beach"]["name"]',                    boxes: [KZN_COAST, CAPE] },
  { category: 'viewpoint', filter: '["tourism"="viewpoint"]["name"]',                boxes: [DURBAN, CAPE, GAUTENG] },
  { category: 'park',      filter: '["leisure"="park"]["name"]["wikidata"]',         boxes: [DURBAN, CAPE, GAUTENG] },
  { category: 'park',      filter: '["leisure"="nature_reserve"]["name"]',           boxes: [DURBAN, CAPE, GAUTENG] },
];
const PROVINCE = { [KZN_COAST]: 'KZN', [DURBAN]: 'KZN', [CAPE]: 'WC', [GAUTENG]: 'GP' };
const inSA = (la, lo) => la >= -35 && la <= -22 && lo >= 16 && lo <= 33;

async function refreshOutdoorPois({ force = false } = {}) {
  if (!force) {
    const { data: last } = await sb().from('pois').select('refreshed_at').eq('source', 'osm')
      .order('refreshed_at', { ascending: false }).limit(1).maybeSingle();
    if (last?.refreshed_at && Date.now() - new Date(last.refreshed_at).getTime() < 7 * 864e5) return { skipped: 'fresh' };
  }
  const now = new Date().toISOString();
  const rows = new Map();
  for (const q of QUERIES) {
    const body = '[out:json][timeout:20];(' + q.boxes.map(b => `nwr${q.filter}(${b});`).join('') + ');out center tags;';
    const r = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Pulsefy/2.0 (https://pulsefy.co.za)' },
      body: 'data=' + encodeURIComponent(body),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok) throw new Error('Overpass ' + r.status);
    const { elements = [] } = await r.json();
    for (const el of elements) {
      const lat = el.lat ?? el.center?.lat, lon = el.lon ?? el.center?.lon;
      const name = el.tags?.name;
      if (!name || !inSA(lat, lon)) continue;
      const box = q.boxes.find(b => { const [s, w, n, e] = b.split(',').map(Number); return lat >= s && lat <= n && lon >= w && lon <= e; });
      rows.set(el.type + '/' + el.id, {
        osm_id: el.type + '/' + el.id, name: String(name).slice(0, 120), category: q.category,
        lat, lon, city: el.tags['addr:city'] || null, province: PROVINCE[box] || null,
        source: 'osm', refreshed_at: now,   // is_active left alone so a hidden spot stays hidden
      });
    }
  }
  const list = [...rows.values()];
  for (let i = 0; i < list.length; i += 200) {
    const { error } = await sb().from('pois').upsert(list.slice(i, i + 200), { onConflict: 'osm_id' });
    if (error) throw new Error(error.message);
  }
  return { imported: list.length };
}

module.exports = { refreshOutdoorPois };
