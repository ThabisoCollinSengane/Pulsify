/* ─── Weather at events: MET Norway Locationforecast (free, CC BY 4.0, credit "MET Norway") ───
   Their terms: identify the app in the User-Agent and reuse an answer for at least 3 hours
   outside the Nordics. Answers are kept per ~1 km point (2 decimals) in memory and in
   public.weather_cache (service role only), so a busy event costs one call per 3 hours.
   Used by GET /events/weather (map card, event page) and by Lumi. */
const { sb } = require('./shared');

const MET_UA = 'Pulsefy/1.0 https://pulsefy.co.za';
const WX_TTL = 3 * 3600e3;
const _wxMem = new Map();   // key → { at, series } (series null = recent failure, kept 10 min)
const _wxPending = new Map(); // key → in-flight promise, so a cold point costs one MET call
let _wxWin = 0, _wxCalls = 0; // at most 20 MET calls a minute per instance (MET can ban apps that hammer it)
let _metPauseUntil = 0;       // MET said 403/429: leave them alone for 10 minutes
const WX_DAYS = 10;           // MET's forecast reaches ~9.5 days
function wxLabel(sym) {
  const s = String(sym || '').replace(/_(day|night|polartwilight)$/, '');
  if (/thunder/.test(s)) return 'Thunderstorms';
  if (/^heavyrain/.test(s)) return 'Heavy rain';
  if (/^lightrain/.test(s)) return 'Light rain';
  if (/^rain/.test(s)) return 'Rain';
  if (/sleet/.test(s)) return 'Sleet';
  if (/snow/.test(s)) return 'Snow';
  return { clearsky: 'Clear', fair: 'Mostly clear', partlycloudy: 'Partly cloudy', cloudy: 'Cloudy', fog: 'Fog' }[s] || '';
}
function metSeries(lat, lon) {
  // One forecast per ~5 km square: plenty for weather, and it keeps MET calls and cache rows few
  lat = Math.round(lat * 20) / 20; lon = Math.round(lon * 20) / 20;
  const key = lat.toFixed(2) + ',' + lon.toFixed(2);
  const mem = _wxMem.get(key);
  if (mem && Date.now() - mem.at < (mem.series ? WX_TTL : 600e3)) return Promise.resolve(mem.series);
  if (!_wxPending.has(key)) _wxPending.set(key, metFetch(lat, lon, key).finally(() => _wxPending.delete(key)));
  return _wxPending.get(key);
}
async function metFetch(lat, lon, key) {
  const now = Date.now();
  const { data: row } = await sb().from('weather_cache').select('series,fetched_at').eq('key', key).maybeSingle();
  if (row && now - Date.parse(row.fetched_at) < WX_TTL) { _wxMem.set(key, { at: Date.parse(row.fetched_at), series: row.series }); return row.series; }
  if (now - _wxWin > 60e3) { _wxWin = now; _wxCalls = 0; }
  if (++_wxCalls > 20 || now < _metPauseUntil) return row?.series || null;   // over the cap or paused: an older answer, or nothing (not remembered)
  let series = null;
  try {
    const r = await fetch(`https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${lat}&lon=${lon}`,
      { headers: { 'User-Agent': MET_UA }, signal: AbortSignal.timeout(5000) });
    if (r.ok) {
      const j = await r.json();
      series = (j?.properties?.timeseries || []).map(e => {
        const nx = e.data?.next_1_hours || e.data?.next_6_hours || e.data?.next_12_hours || {};
        return { t: e.time, temp: e.data?.instant?.details?.air_temperature, sym: nx.summary?.symbol_code || '', rain: nx.details?.precipitation_amount ?? null };
      }).filter(e => e.t && typeof e.temp === 'number');
      if (!series.length) series = null;
    } else {
      if (r.status === 403 || r.status === 429) _metPauseUntil = now + 600e3;
      console.warn('[weather] MET answered', r.status);
    }
  } catch (e) { console.warn('[weather] MET failed:', e.message); }
  if (!series && row?.series) return row.series;   // MET down: the last answer beats nothing
  if (_wxMem.size > 500) _wxMem.clear();
  _wxMem.set(key, { at: now, series });
  if (series) {
    const { error } = await sb().from('weather_cache').upsert({ key, series, fetched_at: new Date(now).toISOString() });
    if (error) console.warn('[weather] cache not saved:', error.message);
  }
  return series;
}
// The forecast step nearest the event's start (steps are 1 h, later 6 h apart); null when the date is past the forecast.
function pickForecast(series, at) {
  let best = null, bestD = Infinity;
  for (const e of series) { const d = Math.abs(Date.parse(e.t) - at); if (d < bestD) { best = e; bestD = d; } }
  if (!best || bestD > 3.5 * 3600e3) return null;
  return { temp: Math.round(best.temp), symbol: best.sym, label: wxLabel(best.sym), rain_mm: best.rain, time: best.t };
}

const inSA = (lat, lon) => lat >= -35 && lat <= -22 && lon >= 16 && lon <= 33;
const round2 = v => +(+v).toFixed(2);
// SA time (UTC+2, no daylight saving). Returns ms, or NaN.
const saAt = (date, hhmm) => Date.parse(`${date}T${hhmm}:00+02:00`);

// Forecast at a place on a date (YYYY-MM-DD) and time (HH:MM, SA time; default midday).
// null when outside SA, already over, past the forecast's reach, or MET has nothing.
async function forecastAt(lat, lon, date, time) {
  lat = round2(lat); lon = round2(lon);
  if (!inSA(lat, lon) || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  const tm = /^(\d{1,2}):(\d{2})/.exec(time || '');
  const at = saAt(date, tm && +tm[1] < 24 && +tm[2] < 60 ? tm[1].padStart(2, '0') + ':' + tm[2] : '12:00');
  if (isNaN(at) || at < Date.now() - 3 * 3600e3 || at > Date.now() + WX_DAYS * 864e5) return null;
  const series = await metSeries(lat, lon);
  return series ? pickForecast(series, at) : null;
}

// The day at a place (for Lumi): morning to night in SA time, plus the day's low and high.
// { points: [{ hh, temp, label, rain_mm }], low, high } or null.
async function dayForecast(lat, lon, date) {
  lat = round2(lat); lon = round2(lon);
  if (!inSA(lat, lon) || !/^\d{4}-\d{2}-\d{2}$/.test(date || '')) return null;
  const start = saAt(date, '00:00');
  if (isNaN(start) || start + 864e5 < Date.now() || start > Date.now() + WX_DAYS * 864e5) return null;
  const series = await metSeries(lat, lon);
  if (!series) return null;
  const points = [], seen = new Set();
  for (const hh of ['09:00', '12:00', '15:00', '18:00', '21:00']) {
    const at = saAt(date, hh);
    if (at < Date.now() - 3600e3) continue;   // already past today
    const f = pickForecast(series, at);
    if (!f || seen.has(f.time)) continue;
    seen.add(f.time);
    const local = new Date(Date.parse(f.time) + 2 * 3600e3).toISOString().slice(11, 16);
    points.push({ hh: local, temp: f.temp, label: f.label, rain_mm: f.rain_mm });
  }
  const temps = series.filter(e => { const t = Date.parse(e.t); return t >= start && t < start + 864e5; }).map(e => e.temp);
  if (!points.length && !temps.length) return null;
  return { points, low: temps.length ? Math.round(Math.min(...temps)) : null, high: temps.length ? Math.round(Math.max(...temps)) : null };
}

module.exports = { WX_DAYS, metSeries, pickForecast, forecastAt, dayForecast };
