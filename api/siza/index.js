const crypto = require('crypto');
const { sb, sbAs, corsHeaders, verifyToken, rateLimited, captureError, validate, flagEnabled } = require('../../lib/shared');
const { groqChat, groqEmbed, groqVisionModels, buildLumiSystemPrompt, buildPartnerPrompt, lastGroqModel } = require('../../lib/groq');
const { forecastAt, dayForecast } = require('../../lib/weather');

/* ─── Lumi context helpers ─────────────────────────────────── */
// Dates are handled as SA-local YYYY-MM-DD strings (events.date_local is too).
const saToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const fmtDay  = iso => new Date(iso + 'T12:00:00Z').toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const todayLine = () => {
  const t = saToday();
  const long = new Date(t + 'T12:00:00Z').toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  return `\n\nTODAY IS ${long} (South Africa). Use it to interpret "tonight", "this weekend", "next week", and say dates naturally ("this Saturday", "tomorrow night") instead of raw dates.`;
};

// Dates ("tonight", "this weekend", isiZulu/Afrikaans words) and near-spellings: shared with the search bar (lib/query.js)
const { detectDateRange, WEEKDAYS, closeWord, fixTypos } = require('../../lib/query');

const CITY_ALIASES = [
  [/\b(durban|dbn|durbs|ethekwini|umhlanga|ballito|berea|glenwood|morningside|kzn|kwazulu)\b/, 'Durban'],
  [/\b(pietermaritzburg|pmb|maritzburg)\b/, 'Pietermaritzburg'],
  [/\b(johannesburg|joburg|jozi|jhb|egoli|sandton|rosebank|soweto|braamfontein|maboneng|midrand|fourways|randburg|melville|parkhurst)\b/, 'Johannesburg'],
  [/\b(pretoria|pta|tshwane|centurion|hatfield|menlyn|brooklyn)\b/, 'Pretoria'],
  [/\b(cape town|cpt|kaapstad|ikapa|camps bay|woodstock|sea point|green point|observatory|long street)\b/, 'Cape Town'],
  [/\b(stellenbosch|stellies)\b/, 'Stellenbosch'],
  [/\b(gqeberha|port elizabeth|nelson mandela bay)\b/, 'Gqeberha'],
  [/\b(east london|buffalo city)\b/, 'East London'],
  [/\b(bloemfontein|bloem|mangaung)\b/, 'Bloemfontein'],
  [/\b(polokwane)\b/, 'Polokwane'],
  [/\b(mbombela|nelspruit)\b/, 'Mbombela'],
];
const CITY_CENTERS = {
  Durban: [-29.86, 31.03], Johannesburg: [-26.20, 28.05], Pretoria: [-25.75, 28.19], 'Cape Town': [-33.92, 18.42],
  Gqeberha: [-33.96, 25.60], 'East London': [-33.02, 27.91], Bloemfontein: [-29.12, 26.21],
  Pietermaritzburg: [-29.60, 30.38], Polokwane: [-23.90, 29.45], Mbombela: [-25.47, 30.97], Stellenbosch: [-33.93, 18.86],
};
function nearestCity(lat, lon) {
  if (!(lat >= -35 && lat <= -22 && lon >= 16 && lon <= 33)) return null; // SA bounds
  let best = null, bestKm = 80;
  for (const [city, [clat, clon]] of Object.entries(CITY_CENTERS)) {
    const km = Math.hypot((lat - clat) * 111, (lon - clon) * 111 * Math.cos(lat * Math.PI / 180));
    if (km < bestKm) { best = city; bestKm = km; }
  }
  return best;
}

// Same vibe → genre mapping as the home-feed vibe chips (VIBE_MAP in index.html).
const VIBES = [
  [/\b(party|turn ?up|jol|dance|dancing|lit|rave|club(bing)?|groove)\b/, 'party', ['nightlife', 'gqom', 'amapiano', 'house', 'club', 'festival', 'student']],
  [/\b(chill|relax(ed|ing)?|laid ?back|calm|mellow|low[- ]key)\b/, 'chill', ['jazz', 'wellness', 'outdoor', 'comedy', 'art']],
  [/\b(luxury|upmarket|classy|fancy|vip|bougie|exclusive|premium)\b/, 'luxury', ['nightlife', 'festival', 'food']],
  [/\b(social|meet (new )?people|date night|with friends|squad)\b/, 'social', ['food', 'market', 'sport', 'comedy', 'social']],
  [/\b(cultur(e|al)|heritage|traditional)\b/, 'cultural', ['cultural', 'gospel', 'art']],
];
const GENRES = [
  [/\bamapiano|\bpiano\b/, 'amapiano'], [/\bgqom\b/, 'gqom'], [/\bafro ?beats?\b/, 'afrobeats'],
  [/\b(deep |afro |soulful )?house\b/, 'house'], [/\bhip[- ]?hop|\btrap\b|\brap\b/, 'hip-hop'], [/\bjazz\b/, 'jazz'],
  [/\bgospel|\bworship\b/, 'gospel'], [/\bkwaito\b/, 'kwaito'], [/\br ?(&|n) ?b\b|\brnb\b|\bneo ?soul\b/, 'r&b'],
  [/\bfestival/, 'festival'], [/\bconcert|\blive music\b|\bgig\b/, 'concert'], [/\bcomedy|stand[- ]?up\b/, 'comedy'],
  [/\bmarket\b/, 'market'], [/\b(art|exhibition|gallery)\b/, 'art'], [/\btheat(re|er)|\bplay\b/, 'theatre'],
  [/\bsport|\bmarathon|\brugby|\bsoccer|\bfootball|\bpsl\b|\bcricket|\bnetball|\bgolf|\bpadel|\btennis|\bboxing\b(?! day)|\bmma\b|\bfight night|\bhorse ?rac|\bdurban july|\bfun run|\bparkrun|\btrail run|\bcycl(ing|e race|e tour)|\btriathlon|\bderby\b/, 'sport'], [/\bwellness|\byoga\b/, 'wellness'],
  [/\bfamily|\bkids\b/, 'family'], [/\bstudent/, 'student'], [/\bnightlife\b/, 'nightlife'],
  [/\b(u)?maskh?andi\b/, 'maskandi'], [/\bfood\b|\bbraai\b|\bshisa ?nyama|\bbrunch\b/, 'food'], [/\boutdoors?\b|\bhik(e|es|ing)\b|\bpicnic/, 'outdoor'],
  [/\bfilm\b|\bmovies?\b|\bcinema\b/, 'film'],
];

// First match wins, scanning the newest user message first, then older ones.
function firstHit(texts, fn) { for (const t of texts) { const v = fn(t); if (v) return v; } return null; }

// A city means its metro — same idea as the events API's province lists.
const METROS = {
  Durban: ['Durban', 'Umhlanga', 'Ballito', 'Pinetown', 'Westville', 'Hillcrest', 'La Lucia', 'Umdloti', 'Tongaat', 'Salt Rock', 'Amanzimtoti'],
  Johannesburg: ['Johannesburg', 'Joburg', 'Sandton', 'Midrand', 'Soweto', 'Randburg', 'Roodepoort', 'Fourways', 'Rosebank', 'Germiston', 'Benoni', 'Boksburg', 'Tembisa'],
  'Cape Town': ['Cape Town', 'Bellville', 'Tygervalley', 'Somerset West', 'Mitchells Plain', 'Sea Point', 'Camps Bay', 'Woodstock', 'Paarl'],
  Pretoria: ['Pretoria', 'Centurion', 'Hatfield', 'Menlyn'],
  Gqeberha: ['Gqeberha', 'Port Elizabeth'],
};

// Quicket events — the same list the home feed shows. quicket-proxy keeps it in
// quicket_cache (service role only); read it straight from there, kept 10 min per instance.
let _qkt = { at: 0, events: [], fetchedAt: null };
async function quicketEvents() {
  if (Date.now() - _qkt.at < 10 * 60e3) return _qkt.events;
  const { data, error } = await sb().from('quicket_cache').select('events,fetched_at').eq('key', 'all').maybeSingle();
  if (error) { console.error('[lumi] quicket cache:', error.message); return _qkt.events; }
  _qkt = { at: Date.now(), events: Array.isArray(data?.events) ? data.events : [], fetchedAt: data?.fetched_at || null };
  return _qkt.events;
}
// When the stored Quicket list is more than 2 days old, Lumi says to check times on the event page.
const quicketStale = () => _qkt.fetchedAt && Date.now() - Date.parse(_qkt.fetchedAt) > 2 * 864e5;
const SA_PROVINCES = ['Western Cape', 'Gauteng', 'KwaZulu-Natal', 'Eastern Cape', 'Limpopo', 'Mpumalanga', 'North West', 'Free State', 'Northern Cape'];
const CITY_KM = { Durban: 35, Johannesburg: 30, 'Cape Town': 40, Pretoria: 25 }; // others 20
const kmBetween = (a, b, c, d) => Math.hypot((c - a) * 111, (d - b) * 111 * Math.cos(a * Math.PI / 180));
const inSA = e => e.venue_lat != null || SA_PROVINCES.includes(e.province); // the proxy drops non-SA coordinates
function quicketInCity(e, city) {
  const c = CITY_CENTERS[city];
  if (c && e.venue_lat != null) return kmBetween(c[0], c[1], e.venue_lat, e.venue_lon) <= (CITY_KM[city] || 20);
  const vc = String(e.venue_city || '').toLowerCase();
  return (METROS[city] || [city]).some(n => vc.includes(n.toLowerCase()));
}
// Our genre words → the proxy's tags (a "party"-type ask also matches plain music events, like the feed)
const QKT_TAG = { 'hip-hop': 'hiphop', family: 'kids', concert: 'music', club: 'nightlife' };
const MUSICY = new Set(['nightlife', 'club', 'festival', 'house', 'music', 'concert']);
// Sport words in a Quicket event's name count as the sport tag (keep identical: quicket-proxy NAME_TAGS, index.html _SPORT_NAME, lib/seo-pages.js SPORT_NAME, api/siza SPORT_NAME).
const SPORT_NAME = /\b(soccer|football|futsal|psl|rugby(?! club)|cricket(?! club)|netball|hockey(?! club)|basketball|volleyball|tennis(?! club)|padel|squash(?! club)|golf (day|classic|tournament|open)|marathon|parkrun|park run|fun run|trail run|colou?r run|walk ?[\/&] ?run|run ?[\/&] ?walk|run and walk|\d+ ?km|triathlon|duathlon|cycle tour|cycling|mtb|(fun|tube|road|cycle|bike|boat|green|trail|charity|relay|obstacle|horse|motor|drag) race|race ?day|race meeting|racing|durban july|sevens|boxing(?! day)|mma|fight (league|night)|wrestling|karate|jiu.?jitsu|derby)\b/i;
function quicketGenre(e, genres) {
  const tags = SPORT_NAME.test(e.name || '') ? [...(e.tags || []), 'sport'] : (e.tags || []);
  return genres.some(g => tags.includes(QKT_TAG[g] || g) || (MUSICY.has(g) && tags.includes('music')));
}
// "Which place has events?" — upcoming Quicket events per province.
async function eventsByArea() {
  const today = saToday(), n = {};
  for (const e of await quicketEvents()) if (e.date_local >= today && SA_PROVINCES.includes(e.province)) n[e.province] = (n[e.province] || 0) + 1;
  const hub = { 'Western Cape': 'Cape Town', Gauteng: 'Joburg & Pretoria', 'KwaZulu-Natal': 'Durban', 'Eastern Cape': 'Gqeberha & East London', 'Free State': 'Bloemfontein', Limpopo: 'Polokwane', Mpumalanga: 'Mbombela' };
  const top = Object.entries(n).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([p, c]) => `${p}${hub[p] ? ' (mostly ' + hub[p] + ')' : ''} with ${c}`);
  return top.length ? `the busiest is ${top[0]} events; then ${top.slice(1).join('; ')}` : '';
}

async function findEvents({ city, genres, range, free }, limit = 10) {
  const [db, qkt] = await Promise.all([findDbEvents({ city, genres, range, free }, limit), quicketEvents()]);
  const from = range?.from || saToday();
  const seen = new Set(db.map(e => `${String(e.name).toLowerCase()}|${e.date_local}`));
  const more = qkt.filter(e => e.date_local >= from && (!range?.to || e.date_local <= range.to)
    && (city ? quicketInCity(e, city) : inSA(e))
    && (!genres?.length || quicketGenre(e, genres))
    && (!free || e.is_free)
    && !seen.has(`${String(e.name).toLowerCase()}|${e.date_local}`));
  // Our own events first (sold on Pulsify), then Quicket's, soonest first (the cache is date-sorted)
  return [...db, ...more].slice(0, limit);
}

async function findDbEvents({ city, genres, range, free }, limit) {
  let q = sb().from('events')
    .select('id,name,genre,venue_name,venue_city,venue_lat,venue_lon,date_local,time_local,is_free,price_min,description,lineup,attendance_count,hype_score')
    .eq('is_active', true).eq('approved', true)
    .gte('date_local', range?.from || saToday())
    .order('date_local', { ascending: true })
    .limit(genres?.length ? 60 : limit); // genre is filtered below, so over-fetch
  if (range?.to) q = q.lte('date_local', range.to);
  if (city) q = q.or((METROS[city] || [city]).map(n => `venue_city.ilike.%${n}%`).join(','));
  if (free) q = q.eq('is_free', true);
  const { data, error } = await q;
  if (error) console.error('[lumi] events query:', error.message);
  let rows = data || [];
  const squash = v => String(v || '').toLowerCase().replace(/[^a-z0-9]/g, '');   // "hip-hop" = "hiphop", "r&b" = "rb"
  if (genres?.length) rows = rows.filter(e => genres.some(g => squash(e.genre).includes(squash(g))));
  return rows.slice(0, limit);
}

// events.lineup is jsonb — usually an array of names or {name} objects
function lineupText(v) {
  if (!v) return '';
  if (typeof v === 'string') return v;
  if (Array.isArray(v)) return v.map(x => (x && typeof x === 'object') ? (x.name || x.artist || x.title || '') : String(x)).filter(Boolean).join(', ');
  if (typeof v === 'object') return Object.values(v).map(lineupText).filter(Boolean).join(', ');
  return String(v);
}

// Reply-language detection for SA languages (needs 2+ hits to avoid false positives
// from slang like "lekker" in English sentences).
const LANGS = [
  ['isiZulu', /\b(ngifuna|ngicela|ngiyacela|ukujaiva|ukuzijabulisa|kule|lena|mpelasonto|sawubona|yebo|kanjani|ngiyabonga|kusasa|namuhla|namhlanje|kusihlwa|kuphi|uphi|umcimbi|imicimbi|ngiyafuna|ethekwini|egoli|ngakhona|kukhona|yini)\b/gi],
  ['isiXhosa', /\b(ndifuna|ndicela|molo|molweni|enkosi|impelaveki|ngomso|phi|ndingathanda|kukho|umsitho|imisitho|ekapa|ndiyafuna)\b/gi],
  ['Afrikaans', /\b(waar|hierdie|naweek|vanaand|asseblief|dankie|ek|jy|wat|gaan|uitgaan|wil|kan|daar|iets|geleenthede|vir|met|kaapstad|die)\b/gi],
  ['Sesotho', /\b(ke batla|kae|dumela|kea leboha|ke a leboha|beke|bosiu|hosane|kajeno|mokete|mekete)\b/gi],
];
function detectLanguage(text) {
  let best = null, bestHits = 1;
  for (const [lang, re] of LANGS) {
    const hits = (String(text).match(re) || []).length;
    if (hits > bestHits) { best = lang; bestHits = hits; }
  }
  return best;
}

// Removes any event the model mentions that isn't backed by the data it was given.
// A line with a Pulsify event link must point at an event we supplied and name it
// (on that line or the line above); a sentence that bolds an unknown name next to a
// date/time is an invented event. The current event page's own link is always fine.
const NAME_STOP = new Set(['live', 'tour', 'world', 'festival', 'concert', 'night', 'party', 'show', 'event', 'with', 'from', 'summer', 'edition', 'presents', 'sessions', 'session', '2025', '2026', '2027', 'the', 'and']);
const nameWords = n => String(n).toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 3 && !NAME_STOP.has(w));
const EV_LINK = /https?:\/\/(?:www\.)?pulsefy\.co\.za\/\?[^\s)]*?\bev=([A-Za-z0-9_\-]+)/g;
const DATEISH = /\b\d{1,2}[:h]\d{2}\b|\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*,? \d{1,2}\b|\b\d{1,2} (jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|\btonight\b/i;
function guardReply(reply, allowed, currentId) {
  const known = new Set([...allowed.values()].flatMap(nameWords));
  const out = [];
  let removed = 0;
  for (const line of String(reply).split('\n')) {
    const lineN = line.toLowerCase().normalize('NFKD');
    const prevN = line.includes('**') ? '' : out.slice(-2).join(' ').toLowerCase().normalize('NFKD');
    const links = [...line.matchAll(EV_LINK)];
    const isFake = sn => [...sn.matchAll(/\*\*([^*]+)\*\*/g)].find(([, b]) => {
      const w = nameWords(b);
      return w.length && !w.some(x => known.has(x)) && DATEISH.test(sn);
    });
    const badLink = links.find(([, id]) => {
      if (id === currentId && allowed.has(id)) return false;
      if (!allowed.has(id)) return true;
      const w = nameWords(allowed.get(id));
      if (!w.length || w.some(x => lineN.includes(x))) return false;
      // Line names a different event of ours → link belongs to that one, not this
      const other = [...allowed].some(([oid, n]) => oid !== id && nameWords(n).filter(x => !w.includes(x)).some(x => lineN.includes(x)));
      return other || !w.some(x => prevN.includes(x));
    });
    if (badLink && allowed.has(badLink[1]) && !isFake(line)) {
      // Link points at the wrong one of our events: repoint it if the line names exactly one
      const named = [...allowed].filter(([, n]) => { const w = nameWords(n); return w.length && w.every(x => lineN.includes(x)); });
      if (named.length === 1) {
        removed++; console.warn('[lumi] repointed event link', badLink[1], '->', named[0][0]);
        out.push(line.replace(badLink[0], badLink[0].replace(`ev=${badLink[1]}`, `ev=${named[0][0]}`)));
        continue;
      }
    }
    if (badLink || (links.length && isFake(line))) {
      removed++; console.warn('[lumi] removed unverified event line', badLink ? badLink[1] : '(invented name)');
      if (/^\s*\*\*[^*]+\*\*\s*$/.test(out[out.length - 1] || '')) out.pop();
      continue;
    }
    const sents = line.split(/(?<=[.!?])\s+(?=\S)/).filter(sn => {
      const fake = isFake(sn);
      if (fake) { removed++; console.warn('[lumi] removed invented event', fake[1]); }
      return !fake;
    });
    if (sents.length || !line.trim()) out.push(sents.join(' '));
  }
  return { text: out.join('\n').replace(/\n{3,}/g, '\n\n').trim(), removed };
}

const clip = (s, n) => { s = (s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// "Sunday chillas function", "I'm in umtwalume": events whose name or town matches what
// they typed. Cities, genres and vibes are already handled above, so they're cut out first.
const TYPED_STOP = new Set(['looking', 'look', 'event', 'events', 'what', 'whats', 'about', 'anything', 'something', 'where', 'there', 'this', 'that', 'have', 'want', 'with', 'from', 'near', 'around', 'some', 'tonight', 'today', 'tomorrow', 'weekend', 'week', 'next', 'free', 'cheap', 'find', 'know', 'please', 'tell', 'going', 'still', 'when', 'which', 'will', 'would', 'could', 'should', 'like', 'just', 'also', 'more', 'other', 'here', 'does', 'happening', 'good', 'nice', 'hello', 'howzit', 'thanks', 'need', 'place', 'places', 'area', 'town', 'city', 'show', 'shows', 'them', 'they', 'your', 'month', 'night', 'nights', 'things', 'stuff', 'recommend', 'suggest', 'options', 'south', 'north', 'africa', 'african', 'central']);
const WEAK_WORDS = new Set([...NAME_STOP, ...WEEKDAYS, ...WEEKDAYS.map(d => d + 's'), 'function', 'functions']);
const typedWords = t => String(t).toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean);
// Mthwalume = Umtwalume = eMthwalume: drop the isiZulu u-/e- prefix and the h in "mth"
const placeKey = w => { w = String(w).toLowerCase().replace(/[^a-z]/g, '').replace(/mth/g, 'mt'); return /^[ue][^aeiou]/.test(w) ? w.slice(1) : w; };
function matchTyped(text, events, limit = 5) {
  let t = String(text).toLowerCase();
  const all = typedWords(t);
  // sport words stay: they are often part of the event's name ("Padel Day", "Soweto Derby")
  for (const [re, tag] of [...CITY_ALIASES, ...VIBES, ...GENRES]) if (tag !== 'sport') t = t.replace(new RegExp(re.source, 'g'), ' ');
  const words = [...new Set(typedWords(t).filter(w => w.length >= 4 && !TYPED_STOP.has(w)))];
  if (!words.length) return [];
  const phrase = all.join(' ');
  const strong = words.filter(w => !WEAK_WORDS.has(w));
  const places = strong.map(placeKey).filter(k => k.length >= 5);
  const scored = [];
  for (const e of events) {
    const name = typedWords(e.name || '').join(' ');
    const hay = new Set(typedWords(`${e.name || ''} ${e.venue_name || ''}`));
    const hits = words.filter(w => hay.has(w) || (w.length >= 5 && [...hay].some(h => closeWord(w, h))));
    const named = (all.length >= 2 && strong.length && (' ' + name + ' ').includes(' ' + phrase + ' '))
      || (hits.length >= 2 && hits.some(w => !WEAK_WORDS.has(w)));
    const inPlace = places.length && typedWords(e.venue_city || '').some(w => places.includes(placeKey(w)));
    if (named || inPlace) scored.push({ e, score: (named ? 10 + hits.length : 0) + (inPlace ? 1 : 0) });
  }
  // Best match first; our own events before Quicket's; then soonest (both lists are date-sorted)
  return scored.sort((a, b) => b.score - a.score || (a.e.source === 'quicket') - (b.e.source === 'quicket'))
    .slice(0, limit).map(s => s.e);
}
async function findTypedEvents(texts) {
  const today = saToday();
  const [{ data, error }, qkt] = await Promise.all([
    sb().from('events')
      .select('id,name,genre,venue_name,venue_city,venue_lat,venue_lon,date_local,time_local,is_free,price_min,description,lineup,attendance_count,hype_score')
      .eq('is_active', true).eq('approved', true).gte('date_local', today)
      .order('date_local', { ascending: true }).limit(300),
    quicketEvents(),
  ]);
  if (error) console.error('[lumi] typed events query:', error.message);
  const pool = [...(data || []), ...qkt.filter(e => e.date_local >= today && inSA(e))];
  return firstHit(texts, t => { const m = matchTyped(t, pool); return m.length ? m : null; }) || [];
}

// Weather (MET Norway, lib/weather.js) — only fetched when they ask about it.
const WEATHER_ASK = /\b(weather|forecast|rain(s|y|ing|ed)?|showers|thunderstorms?|storms?|sunny|umbrella|jacket|temperature|degrees|(hot|cold|warm|windy) (outside|out there|day|night|weather))\b/;
const WX_HEAD = '\n\nWEATHER FORECAST (from MET Norway, the Norwegian weather service. A forecast, not a promise: it can change):\n';
const wxRain = mm => mm == null ? '' : Number(mm) > 0 ? ', rain expected' : ', no rain expected';
const wxDayText = d => d.points.map(p => `${p.hh} ${p.temp}°C${p.label ? ' ' + p.label.toLowerCase() : ''}${wxRain(p.rain_mm)}`).join('; ')
  + (d.low != null ? ` (low ${d.low}°C, high ${d.high}°C)` : '');


module.exports = async (req, res) => {
  Object.entries(corsHeaders(req)).forEach(([k, v]) => res.setHeader(k, v));
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (rateLimited(req, res, { limit: 30, windowMs: 60000 })) return;

  const url = (req.url || '/').split('?')[0].replace(/^\/api/, '') || '/';

  try {

    /* ─── GET /siza/health ───────────────────────────────────── */
    if (url === '/siza/health' && req.method === 'GET') {
      // Spends Groq quota on every call — admins only.
      const hUser = await verifyToken((req.headers.authorization || '').replace('Bearer ', ''));
      const { data: hProf } = hUser ? await sb().from('profiles').select('role').eq('id', hUser.id).maybeSingle() : { data: null };
      if (hProf?.role !== 'admin') return res.status(403).json({ error: 'Admin only' });
      const groqKey = process.env.GROQ_API_KEY || '';
      const results = {};

      // Test Groq chat
      if (!groqKey) {
        results.groq_chat = 'GROQ_API_KEY not set';
      } else {
        try {
          await groqChat([{ role: 'user', content: 'Reply with exactly: pong' }], 'You are a test assistant. Reply with exactly: pong');
          results.groq_chat = 'OK';
        } catch (e) {
          results.groq_chat = `ERR: ${(e.message || '').slice(0, 100)}`;
        }
      }

      // Test Groq embeddings
      if (!groqKey) {
        results.groq_embed = 'GROQ_API_KEY not set';
      } else {
        try {
          const r = await fetch('https://api.groq.com/openai/v1/embeddings', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${groqKey}` },
            body: JSON.stringify({ model: 'nomic-embed-text-v1.5', input: 'test' }),
          });
          results.groq_embed = r.ok ? 'OK' : `${r.status}`;
        } catch (e) {
          results.groq_embed = `ERR: ${(e.message || '').slice(0, 80)}`;
        }
      }

      // Vision models for "Post with Lumi" poster reading
      results.vision_models = groqKey ? await groqVisionModels().catch(e => `ERR: ${(e.message || '').slice(0, 80)}`) : 'GROQ_API_KEY not set';

      const ok = results.groq_chat === 'OK';
      return res.status(200).json({ ok, model: lastGroqModel() || null, results });
    }

    /* ─── GET /siza/whatsapp/webhook — Meta verification ─────── */
    if (url === '/siza/whatsapp/webhook' && req.method === 'GET') {
      const q = Object.fromEntries(new URL(req.url, 'http://x').searchParams);
      const verifyTok = process.env.WHATSAPP_VERIFY_TOKEN || '';
      if (!verifyTok || q['hub.verify_token'] !== verifyTok) {
        return res.status(403).send('Forbidden');
      }
      return res.status(200).send(q['hub.challenge']);
    }

    /* ─── POST /siza/ingest/:eventId ─────────────────────────── */
    const ingestMatch = url.match(/^\/siza\/ingest\/([^/]+)$/);
    if (ingestMatch && req.method === 'POST') {
      const eventId = ingestMatch[1];
      const token = (req.headers.authorization || '').replace('Bearer ', '');
      const user = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      // Verify organizer owns this event
      const { data: event } = await sb().from('events')
        .select('id,name,genre,organiser_id')
        .eq('id', eventId).single();
      if (!event) return res.status(404).json({ error: 'Event not found' });
      if (event.organiser_id !== user.id) return res.status(403).json({ error: 'Forbidden' });

      if (!validate(req, res, { text: { required: true, type: 'string', minLength: 20 } })) return;
      const { text } = req.body || {};

      // Ask Groq to extract structured knowledge + FAQ from free-text
      const extractPrompt = `You are an event data extractor. Given the following event description, extract all useful information and return it as a JSON array of knowledge items.

Each item must have:
- kind: one of "product" (tickets/pricing), "faq" (question & answer), "policy" (rules/restrictions), "hours" (schedule/timing)
- title: short label (e.g. "General Admission", "Dress Code", "Gates Open", "Is parking available?")
- body: full answer or description
- price_cents: integer in cents (e.g. 15000 for R150) if this item is about a ticket price; null otherwise

Extract EVERY piece of useful information: prices, date, time, venue, address, lineup, dress code, age limit, parking, capacity, gates open/close, FAQs, contact info, etc. Also generate 3–5 likely customer FAQ items based on the event.

Return ONLY valid JSON — an array of objects. No explanation, no markdown, no code block.

Event description:
${text.slice(0, 4000)}`;

      let items;
      try {
        const raw = await groqChat([{ role: 'user', content: extractPrompt }], 'You are a structured data extractor. Return only valid JSON.');
        const cleaned = raw.replace(/```json|```/g, '').trim();
        items = JSON.parse(cleaned);
        if (!Array.isArray(items)) throw new Error('Not an array');
      } catch (e) {
        return res.status(422).json({ error: 'Could not parse event details. Please try rephrasing or adding more information.', detail: e.message });
      }

      // Delete old knowledge for this event (re-ingest replaces)
      await sb().from('event_siza_knowledge').delete().eq('event_id', eventId);

      // Embed + store each item
      const stored = [];
      for (const item of items.slice(0, 40)) {
        if (!item.title || !item.body || !item.kind) continue;
        const embeddingText = `${item.title}: ${item.body}`;
        const embedding = await groqEmbed(embeddingText).catch(() => null);

        const { data: row, error: insErr } = await sb().from('event_siza_knowledge').insert({
          event_id: eventId,
          organizer_id: user.id,
          kind: ['product','faq','policy','hours'].includes(item.kind) ? item.kind : 'faq',
          title: item.title,
          body: item.body,
          price_cents: item.price_cents || null,
          in_stock: true,
          embedding: embedding ? `[${embedding.join(',')}]` : null,
        }).select().single();

        if (!insErr && row) stored.push(row);
      }

      return res.status(200).json({ items: stored });
    }

    /* ─── POST /siza/partner-chat ── Lumi inside the organizer/business dashboards ─ */
    // Stateless: the dashboard keeps the conversation and sends the last few turns.
    if (url === '/siza/partner-chat' && req.method === 'POST') {
      const token = (req.headers.authorization || '').replace('Bearer ', '').trim();
      const user = await verifyToken(token);
      if (!user) return res.status(401).json({ error: 'Please sign in again.' });
      const { message, history } = req.body || {};
      if (!message || typeof message !== 'string' || message.length > 1000)
        return res.status(400).json({ error: 'Message is required (max 1000 characters).' });

      const { data: profile } = await sb().from('profiles')
        .select('display_name,role,city').eq('id', user.id).single();
      const role = profile?.role === 'business' ? 'business' : profile?.role === 'organizer' ? 'organizer' : profile?.role === 'admin' ? 'organizer' : null;
      if (!role) return res.status(403).json({ error: 'Lumi for partners is available to organizer and business accounts.' });

      // No plan in here: the model turned it into "you're on a premium plan" (Premium isn't offered).
      const lines = [`Account: ${profile.display_name || 'Unnamed'} (${role})${profile.city ? ', ' + profile.city : ''}`];
      const since = addDays(saToday(), -30);
      const { data: evs } = await sb().from('events')
        .select('id,name,date_local,time_local,venue_name,venue_city,approved,is_active,like_count')
        .eq('organiser_id', user.id).gte('date_local', since)
        .order('date_local', { ascending: true }).limit(15);
      if (evs?.length) {
        const { data: bks } = await sb().from('bookings')
          .select('event_id,quantity,checked_in').eq('status', 'confirmed').in('event_id', evs.map(e => e.id));
        const agg = {};
        for (const b of bks || []) {
          const a = agg[b.event_id] || (agg[b.event_id] = { tickets: 0, checkedIn: 0 });
          a.tickets += b.quantity || 0;
          if (b.checked_in) a.checkedIn += b.quantity || 0;
        }
        const today = saToday();
        lines.push('Events (last 30 days + upcoming):');
        for (const e of evs) {
          const a = agg[e.id] || { tickets: 0, checkedIn: 0 };
          const state = !e.is_active ? 'inactive' : e.approved === false ? 'awaiting admin approval' : e.date_local < today ? 'past' : 'live';
          lines.push(`- ${e.name} — ${fmtDay(e.date_local)} ${e.date_local}${e.time_local ? ' ' + String(e.time_local).slice(0, 5) : ''} @ ${e.venue_name || 'venue TBA'}${e.venue_city ? ', ' + e.venue_city : ''} | ${state} | ${a.tickets} RSVPs/tickets on Pulsefy, ${a.checkedIn} checked in | ${e.like_count || 0} likes | https://pulsefy.co.za/?ev=${e.id}`);
        }
      } else {
        lines.push('Events: none in the last 30 days or upcoming.');
      }
      if (role === 'business') {
        const { data: biz } = await sb().from('businesses')
          .select('id,name,category,city,rating,is_active').eq('owner_id', user.id).limit(1).maybeSingle();
        if (biz) {
          const [{ count: items }, { data: orders }] = await Promise.all([
            sb().from('menu_items').select('id', { count: 'exact', head: true }).eq('business_id', biz.id),
            sb().from('pickup_orders').select('status').eq('business_id', biz.id).gte('created_at', since + 'T00:00:00Z'),
          ]);
          const byStatus = {};
          for (const o of orders || []) byStatus[o.status || 'unknown'] = (byStatus[o.status || 'unknown'] || 0) + 1;
          lines.push(`Business: ${biz.name} (${biz.category || 'spot'}, ${biz.city || 'SA'})${biz.rating ? ' ★' + biz.rating : ''}${biz.is_active === false ? ' — not active/listed' : ''} | ${items || 0} menu items | pickup orders last 30 days: ${Object.entries(byStatus).map(([k, v]) => `${v} ${k}`).join(', ') || 'none'}`);
        } else {
          lines.push('Business listing: not found for this account yet.');
        }
      }

      const msgs = (Array.isArray(history) ? history : []).slice(-8)
        .filter(h => h && typeof h.text === 'string' && h.text.trim())
        .map(h => ({ role: h.dir === 'in' ? 'user' : 'assistant', content: clip(h.text, 800) }));
      msgs.push({ role: 'user', content: message });
      const system = buildPartnerPrompt(role, profile.display_name, lines.join('\n')) + todayLine();
      try {
        if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY_MISSING');
        let reply = (await groqChat(msgs, system)).replace(/\\n/g, '\n');
        reply = reply.replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (m, label, href) => label.trim() === href ? href : `${label} ${href}`);
        return res.status(200).json({ reply });
      } catch (e) {
        console.error('[siza/partner-chat]', e.message);
        const busy = /429|rate/i.test(e.message);
        return res.status(200).json({ reply: busy
          ? "Lumi is getting a lot of messages right now — give me a moment and try again."
          : "I couldn't reach my brain just now — try again in a moment, or email support@pulsefy.co.za." });
      }
    }

    /* ─── POST /siza/chat ─────────────────────────────────────── */
    if (url === '/siza/chat' && req.method === 'POST') {
      const { eventId, conversationId, message, channel = 'web', sessionId } = req.body || {};
      if (!message) return res.status(400).json({ error: 'message required' });
      if (String(message).length > 1000) return res.status(400).json({ error: 'message too long (max 1000 characters)' });

      // Load event (optional — null for discovery mode)
      let event = null;
      if (eventId) {
        const { data: ev } = await sb().from('events')
          .select('id,name,genre,organiser_id,organiser_name,description,date_local,time_local,end_date_local,end_time_local,venue_name,venue_address,venue_city,venue_lat,venue_lon,is_free,lineup,dress_code,age_restriction,attendance_count')
          .eq('id', eventId).single();
        if (!ev) return res.status(404).json({ error: 'Event not found' });
        event = ev;
      }

      // Get or create conversation (non-fatal — Lumi responds even without DB tracking)
      let convId = conversationId;
      if (convId) {
        // Only continue a conversation that belongs to this browser session and event —
        // otherwise a guessed/leaked id would pull someone else's history into the prompt.
        const { data: owned } = await sb().from('siza_conversations')
          .select('customer_session_id,event_id').eq('id', convId).maybeSingle();
        if (!owned || !sessionId || owned.customer_session_id !== sessionId
            || (owned.event_id || null) !== (eventId || null)) convId = null;
      }
      if (!convId) {
        const { data: conv, error: convErr } = await sb().from('siza_conversations').insert({
          event_id: eventId || null,
          customer_session_id: sessionId || null,
          channel,
          state: 'bot',
          last_message_at: new Date().toISOString(),
        }).select('id').single();
        if (convErr) console.error('[siza/chat] conv insert error', convErr.code, convErr.message);
        convId = conv?.id || null;
      } else {
        await sb().from('siza_conversations')
          .update({ last_message_at: new Date().toISOString() })
          .eq('id', convId);
      }

      // Store inbound message (only when conversation tracking is working)
      if (convId) {
        await sb().from('siza_messages').insert({
          conversation_id: convId,
          direction: 'in',
          body: message,
          is_ai: false,
        });
      }

      // Retrieve top-3 knowledge items by semantic similarity (event mode only)
      let knowledgeContext = '';
      if (eventId) {
        const queryEmbedding = await groqEmbed(message).catch(() => null);
        if (queryEmbedding) {
          const { data: items } = await sb().rpc('siza_match_knowledge', {
            p_event_id: eventId,
            p_embedding: `[${queryEmbedding.join(',')}]`,
            p_limit: 3,
          });
          if (items && items.length > 0) {
            knowledgeContext = '\n\nKNOWLEDGE BASE:\n' + items.map(i =>
              `[${i.kind.toUpperCase()}] ${i.title}: ${i.body}` +
              (i.price_cents ? ` (Price: R${(i.price_cents / 100).toFixed(2)})` : '')
            ).join('\n');
          }
        } else {
          // Fallback: fetch all knowledge for this event (no vector search)
          const { data: items } = await sb().from('event_siza_knowledge')
            .select('kind,title,body,price_cents')
            .eq('event_id', eventId)
            .eq('in_stock', true)
            .limit(10);
          if (items && items.length > 0) {
            knowledgeContext = '\n\nKNOWLEDGE BASE:\n' + items.map(i =>
              `[${i.kind.toUpperCase()}] ${i.title}: ${i.body}` +
              (i.price_cents ? ` (Price: R${(i.price_cents / 100).toFixed(2)})` : '')
            ).join('\n');
          }
        }
      }

      // Load last 6 messages for context
      let recentMsgs = [];
      if (convId) {
        const { data: history } = await sb().from('siza_messages')
          .select('direction,body')
          .eq('conversation_id', convId)
          .order('created_at', { ascending: false })
          .limit(7);
        recentMsgs = (history || []).reverse().slice(0, -1); // exclude the message we just inserted
      }
      // Fallback memory: the widget also sends its recent transcript, used when the
      // DB has no history for this conversation (new/failed conversation record).
      if (!recentMsgs.length && Array.isArray(req.body?.history)) {
        recentMsgs = req.body.history.slice(-10)
          .filter(m => m && (m.dir === 'in' || m.dir === 'out') && typeof m.text === 'string' && m.text.trim())
          .map(m => ({ direction: m.dir, body: m.text.slice(0, 1500) }));
      }
      const userTextsAll = [message, ...recentMsgs.filter(m => m.direction === 'in').map(m => m.body).reverse()].map(t => String(t || '').toLowerCase());
      const topics = {
        app: /\b(pulsi?fy|pulsefy|the app|website|account|sign ?up|log ?in|register\w*|list(ing)? (my|an?) events?|organi[sz]\w*|sell\w* tickets?|refund\w*|cancel\w*|reschedul\w*|my tickets?|tickets? (didn'?t|not|never|missing)|didn'?t (get|receive)|qr( code)?|payment\w*|pay(ing)?|card|eft|fees?|commission|support|help ?desk|contact (you|pulsi?fy|pulsefy)|resell\w*|transfer\w*|lumi|squads?|drops?|creators?|community|calendar|who are you|what are you|how (does|do|can) (it|this|i|you))\b/.test(userTextsAll[0]),
        food: /\b(eat|drink|restaurant|food|bar|spot|place to go|where to go|pub|cafe|coffee|lunch|dinner|breakfast|brunch|sushi|braai|cocktail|shisa ?nyama|lounge|before|after ?party)\b/.test(userTextsAll[0]),
      };

      const { customer_name, lat, lon, city: feedCity } = req.body || {};
      const firstName = clip(String(customer_name || '').split(' ')[0], 30);
      const personLine = firstName ? `\n\nYou're chatting with ${firstName} — use their name now and then, not every message.` : '';

      let systemPrompt;
      const allowedEvents = new Map(); // id -> name of events Lumi may link to
      const altLines = []; // real events to fall back on if the guard strips invented ones
      let nearCity = null;  // city we inferred (not typed) and found nothing in
      const wantsWeather = WEATHER_ASK.test(userTextsAll[0]);
      let wxContext = '', wxGiven = false;
      let ageUnknown = false;
      if (eventId) {
        allowedEvents.set(event.id, event.name);
        ageUnknown = !event.age_restriction;
        // Event mode — ground Lumi in the event's real data, so it can answer the basics
        // (when/where/how much/who's playing) even if the organiser never pasted a knowledge doc.
        const { data: tiers } = await sb().from('ticket_tiers')
          .select('name,price,sold_out,description').eq('event_id', eventId).order('sort_order', { ascending: true });
        const e = event;
        const facts = [
          e.date_local && `When: ${fmtDay(e.date_local)} ${e.date_local}${e.time_local ? ' from ' + String(e.time_local).slice(0, 5) : ''}${e.end_date_local && e.end_date_local !== e.date_local ? ' until ' + fmtDay(e.end_date_local) : ''}${e.end_time_local ? ' (ends ' + String(e.end_time_local).slice(0, 5) + ')' : ''}`,
          (e.venue_name || e.venue_city) && `Where: ${[e.venue_name, e.venue_address, e.venue_city].filter(Boolean).join(', ')}`,
          e.genre && `Genre: ${e.genre}`,
          e.organiser_name && `Organiser: ${e.organiser_name}`,
          lineupText(e.lineup) && `Lineup: ${clip(lineupText(e.lineup), 300)}`,
          e.dress_code ? `Dress code: ${e.dress_code}` : 'Dress code: not listed — say so; do not guess typical dress codes',
          e.age_restriction ? `Age restriction: ${e.age_restriction}` : 'Age restriction: not listed — say so; do not guess (no "usually 18+")',
          tiers?.length ? `Tickets: ${tiers.map(t => `${t.name || 'Ticket'} ${Number(t.price) > 0 ? 'R' + t.price : 'FREE'}${t.sold_out ? ' (SOLD OUT)' : ''}`).join('; ')} — event page: https://pulsefy.co.za/?ev=${e.id}`
            : (e.is_free ? 'Tickets: FREE entry' : 'Tickets: price not listed on Pulsify yet — tell them to check the event page or contact the organiser'),
          e.attendance_count > 0 && `${e.attendance_count} people on Pulsify are going`,
          e.description && `About: ${clip(e.description, 600)}`,
        ].filter(Boolean);
        if (wantsWeather) {
          const [atStart, day] = e.venue_lat != null && e.date_local
            ? await Promise.all([forecastAt(e.venue_lat, e.venue_lon, e.date_local, e.time_local), dayForecast(e.venue_lat, e.venue_lon, e.date_local)])
            : [null, null];
          const lines = [
            atStart && `- At the venue when it starts (${fmtDay(e.date_local)} ${e.time_local ? String(e.time_local).slice(0, 5) : 'midday'}): ${atStart.temp}°C${atStart.label ? ', ' + atStart.label.toLowerCase() : ''}${wxRain(atStart.rain_mm)}`,
            day && day.points.length && `- Through the day at the venue: ${wxDayText(day)}`,
          ].filter(Boolean);
          if (lines.length) { wxGiven = true; wxContext = WX_HEAD + lines.join('\n'); }
          else wxContext = '\n\nWEATHER: no forecast for this event (no map pin, more than about 9 days away, or already over). Say you don\'t have a forecast for it yet, and that the event page shows MET Norway\'s forecast from about 9 days before.';
        }
        systemPrompt = buildLumiSystemPrompt(event, channel, { city: e.venue_city, genres: [e.genre], topics })
          + '\nEVENT FACTS (from Pulsify — reliable):\n' + facts.join('\n')
          + knowledgeContext + wxContext + todayLine() + personLine
          + (channel === 'web' ? `\nTICKETS: Pulsefy doesn't sell tickets or take payments right now. Paid tickets are bought from the organiser or their ticket partner — send them to the event page https://pulsefy.co.za/?ev=${e.id} for the details or to contact the organiser. Free events can be RSVP'd on that page. Never ask for their name, email or phone in chat.` : '')
          + '\nEVENT-PAGE RULES (these override any general knowledge above):'
          + '\n- Answer ONLY from EVENT FACTS, the KNOWLEDGE BASE (the organiser\'s own info) and any WEATHER FORECAST lines. The city guide, genre notes and dress-code knowledge are general background, never this event\'s rules.'
          + '\n- If something isn\'t in them (food or drink rules, what you may bring, directions, parking, dress code, security, refunds, age limit), say plainly it isn\'t listed and suggest they contact the organiser (Contact Organiser). Never guess what is "usual" or "typical".'
          + '\n- Directions: give only the listed venue and address, and suggest they open it in their maps app or find the event on the Pulsefy map. Never describe roads, landmarks or how to spot the venue.'
          + '\n- If they want to report this event, tell them to tap 🚩 Report on the event page: the Pulsefy team reviews reports (not the organiser).';
      } else {
        // Discovery mode — work out what the person wants, then query real events.
        const userTexts = userTextsAll.map(fixTypos);
        const allText = userTexts.join(' ');

        let city = firstHit(userTexts, t => { for (const [re, c] of CITY_ALIASES) if (re.test(t)) return c; return null; });
        let citySource = city ? 'what they said' : null;
        if (!city && lat != null && lon != null) { city = nearestCity(Number(lat), Number(lon)); if (city) citySource = 'their location'; }
        if (!city && feedCity && feedCity !== 'all') { city = String(feedCity); citySource = 'their feed filter'; }

        const vibe = firstHit(userTexts, t => { for (const [re, name, genres] of VIBES) if (re.test(t)) return { name, genres }; return null; });
        const genre = firstHit(userTexts, t => { for (const [re, g] of GENRES) if (re.test(t)) return g; return null; });
        const genres = genre ? [genre] : (vibe ? vibe.genres : null);
        const range = firstHit(userTexts, detectDateRange);
        const free = /\bfree\b/.test(userTexts[0]);
        const isPriceQuery = /cheap|affordable|budget|price|how much|cost|free/.test(allText);
        const isFoodQuery = topics.food;

        // Try the full ask, then relax one constraint at a time so Lumi always has
        // something real to offer — and is told honestly when it's not an exact match.
        const attempts = [
          { f: { city, genres, range, free }, note: null },
          // the vibe matters more than the day: a party on Friday beats a workshop tonight
          range && genres && { f: { city, genres, free }, note: `nothing ${range.label}` },
          genres && { f: { city, range, free }, note: `nothing matching the ${genre || vibe.name} vibe` },
          range && !genres && { f: { city, free }, note: `nothing ${range.label}` },
          range && genres && { f: { city, free }, note: `nothing matching the ${genre || vibe.name} vibe ${range.label}` },
          city && { f: { genres, range }, note: `nothing in ${city}` },
          city && { f: {}, note: `nothing matching in ${city}` },
        ].filter(Boolean);
        let events = [], fallbackNote = null;
        for (const a of attempts) {
          events = await findEvents(a.f);
          if (events.length) { fallbackNote = a.note; break; }
        }
        // Events they named, or in a town they named that isn't one of our cities, go first
        const typed = await findTypedEvents(userTexts);
        if (!typed.length && city && citySource !== 'what they said' && fallbackNote && fallbackNote.includes(city)) nearCity = city;
        const evKey = e => `${String(e.name).toLowerCase()}|${e.date_local}`;
        const typedKeys = new Set(typed.map(evKey));
        events = events.filter(e => !typedKeys.has(evKey(e)));

        let eventsContext = '';
        for (const e of [...typed, ...events]) {
          allowedEvents.set(e.id, e.name);
          altLines.push(`**${e.name}** — ${fmtDay(e.date_local)}${e.time_local ? ' ' + String(e.time_local).slice(0, 5) : ''} @ ${e.venue_name || 'venue TBA'}, ${e.venue_city || 'SA'} https://pulsefy.co.za/?ev=${e.id}`);
        }
        if (typed.length || events.length) {
          const { data: tiers } = await sb().from('ticket_tiers')
            .select('event_id,price,sold_out').in('event_id', [...typed, ...events].map(e => e.id)).order('price', { ascending: true });
          const cheapest = {};
          for (const t of tiers || []) if (!t.sold_out && cheapest[t.event_id] == null) cheapest[t.event_id] = Number(t.price);
          const evLine = e => {
            const p = cheapest[e.id];
            const price = p === 0 || (p == null && e.is_free) ? 'FREE' : p != null ? `from R${p}` : Number(e.price_min) > 0 ? `from R${Number(e.price_min)}` : 'price on event page';
            const when = `${fmtDay(e.date_local)}${e.time_local ? ' ' + String(e.time_local).slice(0, 5) : ''}`;
            const going = e.attendance_count > 0 ? ` | ${e.attendance_count} going` : '';
            const sold = e.source === 'quicket' ? ' | tickets via Quicket (button on the event page)' : '';
            const extra = clip(lineupText(e.lineup) ? 'Lineup: ' + lineupText(e.lineup) : e.description || (e.organiser_name && 'By ' + e.organiser_name), 140);
            return `- ${e.name} — ${when} @ ${e.venue_name || 'venue TBA'}, ${e.venue_city || 'SA'} | ${e.genre || 'event'} | ${price}${going}${sold} → https://pulsefy.co.za/?ev=${e.id}${extra ? `\n  (${extra})` : ''}`;
          };
          if (typed.length) eventsContext = '\n\nEVENTS MATCHING WHAT THEY TYPED (name or place):\n' + typed.map(evLine).join('\n');
          if (events.length) eventsContext += (fallbackNote
            ? `\n\nNone of these is an exact match (${fallbackNote}). Closest alternatives on Pulsify:\n`
            : `\n\n${typed.length ? 'MORE ' : ''}MATCHING EVENTS ON PULSIFY:\n`) + events.map(evLine).join('\n');
          if (quicketStale() && [...typed, ...events].some(e => e.source === 'quicket'))
            eventsContext += '\n\nNOTE: the "tickets via Quicket" events above come from a list that has not been updated for a few days. When you suggest one, say to check the time and price on the event page (Quicket button) before going.';
        }

        // Spots (restaurants/bars) when they ask about food, drinks or where to go.
        let bizContext = '';
        if (isFoodQuery || !(typed.length || events.length)) {
          let bq = sb().from('businesses')
            .select('name,category,suburb,city,tagline,price_range,rating')
            .eq('is_active', true)
            .order('is_frontline', { ascending: false })
            .order('rating', { ascending: false, nullsFirst: false })
            .limit(6);
          if (city) bq = bq.ilike('city', `%${city}%`);
          const { data: spots, error: bErr } = await bq;
          if (bErr) console.error('[lumi] spots query:', bErr.message);
          if (spots?.length) {
            bizContext = '\n\nSPOTS ON PULSIFY (places, not events — they have no dates or showtimes):\n' + spots.map(b =>
              `- ${b.name} (${b.category || 'spot'}, ${[b.suburb, b.city].filter(Boolean).join(', ') || 'SA'})${b.price_range ? ' ' + b.price_range : ''}${b.rating ? ' ★' + b.rating : ''}${b.tagline ? ' — ' + clip(b.tagline, 80) : ''}`
            ).join('\n') + '\nMore spots: https://pulsefy.co.za ("Spots near you" on the home feed)';
          }
        }

        if (wantsWeather) {
          const days = [];
          for (let d = range?.from || saToday(); days.length < 3 && d <= (range?.to || range?.from || saToday()); d = new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)) days.push(d);
          const c = city && Object.hasOwn(CITY_CENTERS, city) ? CITY_CENTERS[city] : null;
          // No city known: only events they named (else ask where, rather than give a random event's weather)
          const picks = (c ? [...typed, ...events] : typed).filter(e => e.venue_lat != null && e.date_local).slice(0, 2);
          const [cityDays, evWx] = await Promise.all([
            c ? Promise.all(days.map(d => dayForecast(c[0], c[1], d))) : [],
            Promise.all(picks.map(e => forecastAt(e.venue_lat, e.venue_lon, e.date_local, e.time_local))),
          ]);
          const lines = [
            ...cityDays.map((d, i) => d && d.points.length && `- ${city}${citySource !== 'what they said' ? ` (from ${citySource}; they can name another place)` : ''} on ${fmtDay(days[i])}: ${wxDayText(d)}`),
            ...evWx.map((f, i) => f && `- At ${picks[i].name} (${fmtDay(picks[i].date_local)} ${picks[i].time_local ? String(picks[i].time_local).slice(0, 5) : 'midday'}): ${f.temp}°C${f.label ? ', ' + f.label.toLowerCase() : ''}${wxRain(f.rain_mm)}`),
          ].filter(Boolean);
          if (lines.length) { wxGiven = true; wxContext = WX_HEAD + lines.join('\n'); }
          else wxContext = c || picks.length
            ? '\n\nWEATHER: no forecast for that (more than about 9 days away, or the forecast is unavailable). Say you don\'t have one yet.'
            : '\n\nWEATHER: you don\'t know which place they mean. Ask which city or event, then you can share the forecast.';
        }

        const areaLine = (citySource !== 'what they said' || /\b(where|which|what (place|city|area))\b/.test(userTexts[0])) ? await eventsByArea() : '';
        const qs = [genre && `genre=${encodeURIComponent(genre)}`, city && `city=${encodeURIComponent(city)}`].filter(Boolean).join('&');
        const browseLine = `Browse more: https://pulsefy.co.za${qs ? '/?' + qs : ''}`;
        const understood = [
          city && `city: ${city} (from ${citySource})`,
          (genre || vibe) && `vibe: ${genre || vibe.name}`,
          range && `when: ${range.label} (${range.from}${range.to !== range.from ? ' to ' + range.to : ''})`,
          free && 'wants free events',
          isPriceQuery && 'price-conscious',
          typed.length && 'named an event or place (see EVENTS MATCHING WHAT THEY TYPED)',
        ].filter(Boolean).join('; ') || 'nothing specific yet — vague ask';

        systemPrompt = buildLumiSystemPrompt(null, channel, { city, genres: genres || [], topics })
          + '\n\nMODE: DISCOVERY — help this person decide what to do, using real events and spots on Pulsify.'
          + `\nWHAT THEY WANT (so far): ${understood}`
          + '\nDISCOVERY RULES:'
          + '\n1. Recommend ONLY events from the list below — never invent events, dates, venues, lineups or prices.'
          + '\n2. Pick the 2–3 best fits, not the whole list, and say in a few words WHY each fits (vibe, lineup, price, how soon). Put each event\'s Pulsify link right after its name.'
          + '\n3. If the list says none is an exact match, say so honestly in one line, then offer the alternatives.'
          + '\n4. If the ask is vague (no city and no vibe), tease ONE standout event from the list and ask one short question to narrow it down (city, vibe or when).'
          + '\n5. Your job is to get them to an event they\'ll love. Never say there are no events or send them off to browse when the list below has events — recommend from it. If they ask where or which area has the most going on, answer from the ranking per province below, in that order (the first one has the most), then recommend events.'
          + '\n6. If there are no events at all, say so warmly, suggest a spot if any are listed, and share: ' + browseLine
          + '\n7. If location came from their device/feed rather than their words, mention the city lightly ("near you in Durban") so they can correct you.'
          + '\n8. Events marked "tickets via Quicket" are bought through the Quicket button on their Pulsify event page — send them to that page.'
          + '\n9. EVENTS MATCHING WHAT THEY TYPED are the event or place they named: recommend those first, before anything else.'
          + '\n10. Never say which province, region or city a town is in unless the event data shows it — never guess geography. If they name a town with nothing in the list, say you have nothing listed there yet.'
          + (areaLine ? `\n\nEVENTS ON PULSIFY PER PROVINCE, RANKED (next 3 months): ${areaLine}` : '')
          + (eventsContext || '\n\nNO UPCOMING EVENTS FOUND on Pulsify for this right now.')
          + bizContext + wxContext
          + '\n\n' + browseLine
          + todayLine() + personLine;
      }

      const replyLang = detectLanguage(message);
      systemPrompt += '\n\nBEFORE YOU ANSWER — CHECK:'
        + '\n- Only events, dates, weekdays, times, venues, prices, age limits, dress codes and lineups that appear in the data above. If a detail isn\'t there, say you don\'t have it — never guess.'
        + '\n- Never describe a price as cheap, modest, affordable, early-bird or expensive unless an actual price is listed.'
        + '\n- You have no live traffic, load-shedding schedules or news: say you can\'t check those, never make them up.'
        + '\n- Weather: use ONLY the WEATHER FORECAST lines above, never your own idea of the weather. Whenever you give weather, say plainly that it\'s a forecast from MET Norway and can change, so they should check again closer to the time. Mention rain or storms and suggest an umbrella or jacket only when the forecast shows them. Without forecast lines, say you don\'t have a forecast for that.'
        + '\n- Clubs, bars and restaurants from the city guide or spots list are places, not events: never give them a day, time, lineup or "tonight" — only events from the event list have dates.'
        + '\n- Give dates as listed (e.g. "Sat 17 Oct"). Only say "tonight", "tomorrow" or "this Saturday" when the date really is that, counting from today.'
        + '\n- Don\'t re-ask anything already answered in this conversation.'
        + '\n- Never copy labels, headings or raw list lines (with | separators or arrows) from these instructions — rewrite each pick in your own words.'
        + (replyLang ? `\n- LANGUAGE: they wrote in ${replyLang}. Write your ENTIRE reply in ${replyLang} (keep event names, venues and links exactly as given).` : '\n- Reply in the language of their latest message.');

      const chatMessages = recentMsgs.map(m => ({
        role: m.direction === 'in' ? 'user' : 'assistant',
        content: m.body,
      }));
      chatMessages.push({ role: 'user', content: message });

      // Detect purchase intent
      const buyIntent = /buy|ticket|purchase|book|how many|want \d|get \d/i.test(message);

      let reply;
      let suggestPurchase = false;
      let suggestContact = false;

      try {
        if (!process.env.GROQ_API_KEY) throw new Error('GROQ_API_KEY_MISSING');
        reply = (await groqChat(chatMessages, systemPrompt)).replace(/\\n/g, '\n');
        reply = reply.replace(/\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g, (m, label, href) => label.trim() === href ? href : `${label} ${href}`);
        const g = guardReply(reply, allowedEvents, eventId);
        if (g.removed) {
          reply = g.text;
          if (!/pulsefy\.co\.za\/\?\S*\bev=/.test(reply) && altLines.length) reply = (reply ? reply + '\n\n' : '') + "Here's what's actually on Pulsify:\n" + altLines.slice(0, 2).join('\n');
          if (!reply) reply = "I couldn't find a matching event on Pulsify right now — browse everything here: https://pulsefy.co.za";
        }
        if (ageUnknown && /\b(18|21)\s?\+/.test(reply)) {
          // No age limit in the data: drop any guessed one
          reply = reply.split('\n').map(l => l.split(/(?<=[.!?])\s+(?=\S)/).filter(sn => !/\b(18|21)\s?\+/.test(sn)).join(' ')).join('\n').trim();
          if (/\bage\b/i.test(message)) reply += "\n\nThe age limit isn't listed yet — check the event page before you go.";
        }
        // Same link twice → keep the first
        const seenLinks = new Set();
        reply = reply.replace(/https?:\/\/(?:www\.)?pulsefy\.co\.za\/\?\S*\bev=[^\s)]+/g, u => {
          const k = u.replace(/[.,!?]+$/, '');
          if (seenLinks.has(k)) return '';
          seenLinks.add(k); return u;
        }).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n');
        // Bolded event names from our data that came without a link get their link
        reply = reply.split('\n').map(l => {
          if (/pulsefy\.co\.za\/\?\S*\bev=/.test(l)) return l;
          for (const [, b] of l.matchAll(/\*\*([^*]+)\*\*/g)) {
            const w = nameWords(b);
            const hit = [...allowedEvents].find(([id, n]) => id !== eventId && w.length && nameWords(n).filter(x => w.includes(x)).length >= Math.min(2, w.length));
            if (hit) return `${l.trimEnd()} https://pulsefy.co.za/?ev=${hit[0]}`;
          }
          return l;
        }).join('\n');
        if (wxGiven && /°|\b(weather|forecast|rain|sunny|cloud|storm|thunder)/i.test(reply) && !(/MET Norway/i.test(reply) && /chang/i.test(reply)))
          reply += '\n\nWeather is a forecast by MET Norway and can change, so check again closer to the time.';
        if (nearCity && !reply.toLowerCase().includes(nearCity.toLowerCase())) {
          reply = `Nothing's listed near you in ${nearCity} right now — here's the closest on Pulsify.\n\n` + reply;
          if (!/pulsefy\.co\.za\/\?\S*\bev=/.test(reply) && altLines.length) reply += '\n\n' + altLines.slice(0, 2).join('\n');
        }
        if (channel === 'whatsapp') reply = reply.replace(/\*\*(.+?)\*\*/g, '*$1*');
        // Buy / contact-organiser buttons only make sense when chatting about one event
        suggestPurchase = !!eventId && (buyIntent || /how much|price|cost|r\d/i.test(message));
        suggestContact = !!eventId && /don't have|contact|organis|not sure|I can't/i.test(reply);
      } catch (e) {
        const msg = e.message || '';
        console.error('[siza/chat] groq error:', msg);
        let reply;
        if (msg === 'GROQ_API_KEY_MISSING' || msg.includes('GROQ_API_KEY is not set')) {
          reply = "Lumi is still being set up — please contact the organiser directly for now.";
        } else if (/Groq 401/.test(msg)) {
          reply = "Lumi's connection needs attention — please contact the organiser directly for now.";
        } else if (/Groq 429/.test(msg)) {
          reply = "Eish, Lumi is getting a LOT of messages right now! Give me a moment and try again.";
        } else if (/Groq 400/.test(msg)) {
          reply = "Eish, something went sideways on my side. Try again in a sec!";
        } else if (/Groq 404/.test(msg)) {
          reply = "Lumi's AI is updating — please try again in a moment or contact the organiser.";
        } else if (/Groq [45]\d\d|overload|unavailable/i.test(msg)) {
          reply = "Lumi is a bit overloaded right now. Try again in a moment!";
        } else {
          reply = "Eish, something went sideways on my side. Try again in a sec!";
        }
        // Discovery chat with real events already found: show them instead of only saying sorry
        if (!eventId && altLines.length && !/GROQ_API_KEY/.test(msg)) {
          reply = "My thinking cap is off for a moment, but here's what I found on Pulsefy:\n\n" + altLines.slice(0, 5).map(l => '• ' + l).join('\n') + '\n\nTap one for the details, or ask me again in a minute.';
          if (channel === 'whatsapp') reply = reply.replace(/\*\*(.+?)\*\*/g, '*$1*');
        }
        return res.status(200).json({ reply, conversationId: convId, suggestPurchase: false, suggestContact: !!eventId, _debug: msg });
      }

      // Store AI reply
      if (convId) {
        await sb().from('siza_messages').insert({
          conversation_id: convId,
          direction: 'out',
          body: reply,
          is_ai: true,
        });
      }

      return res.status(200).json({ reply, conversationId: convId, suggestPurchase, suggestContact });
    }

    /* ─── POST /siza/order ────────────────────────────────────── */
    if (url === '/siza/order' && req.method === 'POST') {
      const { eventId, conversationId, customerName, customerEmail, customerPhone, quantity } = req.body || {};
      if (!await flagEnabled('paystack_live')) return res.status(503).json({ error: 'PAYMENTS_NOT_LIVE', message: "Payments aren't live yet. Pulsefy is in beta, so no real payments are taken. Tickets and subscriptions will open once payments go live." });
      if (!eventId || !customerEmail || !quantity) {
        return res.status(400).json({ error: 'eventId, customerEmail and quantity required' });
      }
      const qtyN = parseInt(quantity, 10);
      if (!Number.isInteger(qtyN) || qtyN < 1 || qtyN > 10) return res.status(400).json({ error: 'quantity must be 1 to 10' });
      // Only for live, approved events that have Lumi switched on
      const { data: sizaEv } = await sb().from('events').select('id').eq('id', eventId)
        .eq('siza_enabled', true).eq('approved', true).eq('is_active', true).maybeSingle();
      if (!sizaEv) return res.status(404).json({ error: "Tickets aren't available for this event." });

      // Load ticket price from knowledge base
      const { data: priceItem } = await sb().from('event_siza_knowledge')
        .select('price_cents,title')
        .eq('event_id', eventId)
        .eq('kind', 'product')
        .eq('in_stock', true)
        .order('price_cents', { ascending: true })
        .limit(1).single();

      if (!priceItem || !priceItem.price_cents) {
        return res.status(422).json({ error: 'No ticket price found for this event. Please contact the organiser.' });
      }

      const totalCents = priceItem.price_cents * parseInt(quantity, 10);

      // Create siza_order record
      const { data: order, error: ordErr } = await sb().from('siza_orders').insert({
        event_id: eventId,
        conversation_id: conversationId || null,
        customer_name: customerName || null,
        customer_phone: customerPhone || null,
        customer_email: customerEmail,
        quantity: parseInt(quantity, 10),
        total_cents: totalCents,
        state: 'pending',
      }).select().single();
      if (ordErr) throw ordErr;

      // Generate Paystack payment link
      const paystackKey = process.env.PAYSTACK_SECRET_KEY;
      if (!paystackKey) return res.status(500).json({ error: 'Payment system not configured' });

      const paystackRes = await fetch('https://api.paystack.co/transaction/initialize', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${paystackKey}`,
        },
        body: JSON.stringify({
          email: customerEmail,
          amount: totalCents,
          currency: 'ZAR',
          reference: order.id,
          metadata: {
            siza_order_id: order.id,
            event_id: eventId,
            quantity: parseInt(quantity, 10),
            customer_name: customerName || '',
          },
          channels: ['card', 'bank'],
        }),
      });

      const paystackData = await paystackRes.json();
      if (!paystackData.status) {
        return res.status(502).json({ error: 'Could not generate payment link. Please try again.' });
      }

      // Store reference
      await sb().from('siza_orders')
        .update({ paystack_reference: paystackData.data?.reference })
        .eq('id', order.id);

      return res.status(200).json({
        orderId: order.id,
        paymentUrl: paystackData.data?.authorization_url,
        totalCents,
        quantity,
        ticketName: priceItem.title,
      });
    }

    /* ─── POST /siza/whatsapp/webhook — Meta Cloud API ──────── */
    if (url === '/siza/whatsapp/webhook' && req.method === 'POST') {
      // Verify Meta signature
      const sig = req.headers['x-hub-signature-256'] || '';
      const appSecret = process.env.WHATSAPP_APP_SECRET || '';
      // No secret = no way to tell Meta from a forger, so refuse rather than reply.
      if (!appSecret) return res.status(503).json({ error: 'WhatsApp webhook not configured' });
      const expected = 'sha256=' + crypto.createHmac('sha256', appSecret)
        .update(JSON.stringify(req.body)).digest('hex');
      if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected)))
        return res.status(401).json({ error: 'Invalid signature' });

      const entry = req.body?.entry?.[0];
      const change = entry?.changes?.[0];
      if (change?.field !== 'messages') return res.status(200).json({ received: true });

      const msg = change?.value?.messages?.[0];
      if (!msg || msg.type !== 'text') return res.status(200).json({ received: true });

      const from = msg.from; // WhatsApp phone number
      const text = msg.text?.body || '';
      const token = process.env.WHATSAPP_TOKEN;

      // Route by phone_number_id: find which organizer owns this number
      const incomingPhoneId = change.value?.metadata?.phone_number_id;
      const phoneId = incomingPhoneId || process.env.WHATSAPP_PHONE_ID;

      // Look up organizer by their registered phone_number_id
      let organizerId = null;
      if (incomingPhoneId) {
        const { data: orgProfile } = await sb().from('profiles')
          .select('id').eq('whatsapp_phone_id', incomingPhoneId).single();
        organizerId = orgProfile?.id || null;
      }

      // Find active conversation scoped to this WhatsApp number (prevents cross-organizer leakage)
      let { data: conv } = await sb().from('siza_conversations')
        .select('*')
        .eq('customer_phone', from)
        .eq('channel', 'whatsapp')
        .eq('state', 'bot')
        .eq('customer_session_id', phoneId)
        .order('created_at', { ascending: false })
        .limit(1).single();

      // If no active conversation, handle event selection
      if (!conv) {
        // Look for active siza-enabled events; scope to organizer if matched
        let evQuery = sb().from('events')
          .select('id,name')
          .eq('siza_enabled', true)
          .gte('date_local', new Date().toISOString().split('T')[0])
          .order('date_local', { ascending: true })
          .limit(9);
        if (organizerId) evQuery = evQuery.eq('organiser_id', organizerId);
        const { data: activeEvents } = await evQuery;

        if (!activeEvents || activeEvents.length === 0) {
          await sendWhatsApp(from, phoneId, token, "Hi! There are no active events right now. Please check back soon.");
          return res.status(200).json({ received: true });
        }

        if (activeEvents.length === 1) {
          // Only one active event — start conversation for it
          const { data: newConv } = await sb().from('siza_conversations').insert({
            event_id: activeEvents[0].id,
            customer_phone: from,
            customer_session_id: phoneId,
            channel: 'whatsapp',
            state: 'bot',
            last_message_at: new Date().toISOString(),
          }).select().single();
          conv = newConv;
        } else {
          // Check if this message is a number selection from a previous list
          const isNumberReply = /^[1-9]$/.test(text.trim());
          if (isNumberReply) {
            const idx = parseInt(text.trim(), 10) - 1;
            if (idx >= 0 && idx < activeEvents.length) {
              // Valid selection — start conversation for chosen event
              const { data: newConv } = await sb().from('siza_conversations').insert({
                event_id: activeEvents[idx].id,
                customer_phone: from,
                customer_session_id: phoneId,
                channel: 'whatsapp',
                state: 'bot',
                last_message_at: new Date().toISOString(),
              }).select().single();
              conv = newConv;
            } else {
              // Out of range — re-send list
              const list = activeEvents.map((e, i) => `${i + 1}. ${e.name}`).join('\n');
              await sendWhatsApp(from, phoneId, token, `Please reply with a number between 1 and ${activeEvents.length}:\n\n${list}`);
              return res.status(200).json({ received: true });
            }
          } else {
            // Multiple events — ask which one
            const list = activeEvents.map((e, i) => `${i + 1}. ${e.name}`).join('\n');
            await sendWhatsApp(from, phoneId, token, `Hi! Which event are you asking about?\n\n${list}\n\nReply with the number.`);
            return res.status(200).json({ received: true });
          }
        }
      }

      if (!conv?.event_id) return res.status(200).json({ received: true });

      let chatReply = "I'm having trouble right now. Please try again shortly.";
      let suggestContact = false;
      try {
        const { data: event } = await sb().from('events')
          .select('id,name,genre,siza_enabled')
          .eq('id', conv.event_id).single();

        await sb().from('siza_messages').insert({ conversation_id: conv.id, direction: 'in', body: text, is_ai: false });

        // Load last 6 messages for context
        const { data: history } = await sb().from('siza_messages')
          .select('direction,body')
          .eq('conversation_id', conv.id)
          .order('created_at', { ascending: false })
          .limit(7);
        const recentMsgs = (history || []).reverse().slice(0, -1);

        const queryEmb = await groqEmbed(text).catch(() => null);
        let ctx = '';
        if (queryEmb) {
          const { data: items } = await sb().rpc('siza_match_knowledge', {
            p_event_id: conv.event_id,
            p_embedding: `[${queryEmb.join(',')}]`,
            p_limit: 3,
          });
          if (items?.length) ctx = '\n\nKNOWLEDGE BASE:\n' + items.map(i =>
            `[${i.kind.toUpperCase()}] ${i.title}: ${i.body}` +
            (i.price_cents ? ` (Price: R${(i.price_cents / 100).toFixed(2)})` : '')
          ).join('\n');
        } else {
          // Fallback: table scan when embed fails
          const { data: items } = await sb().from('event_siza_knowledge')
            .select('kind,title,body,price_cents')
            .eq('event_id', conv.event_id)
            .eq('in_stock', true)
            .limit(10);
          if (items?.length) ctx = '\n\nKNOWLEDGE BASE:\n' + items.map(i =>
            `[${i.kind.toUpperCase()}] ${i.title}: ${i.body}` +
            (i.price_cents ? ` (Price: R${(i.price_cents / 100).toFixed(2)})` : '')
          ).join('\n');
        }

        const systemPrompt = buildLumiSystemPrompt(event, 'whatsapp') + ctx;
        const chatMessages = recentMsgs.map(m => ({
          role: m.direction === 'in' ? 'user' : 'assistant',
          content: m.body,
        }));
        chatMessages.push({ role: 'user', content: text });
        chatReply = await groqChat(chatMessages, systemPrompt);
        suggestContact = /don't have|contact|organis|not sure|I can't/i.test(chatReply);

        await sb().from('siza_messages').insert({ conversation_id: conv.id, direction: 'out', body: chatReply, is_ai: true });
        await sb().from('siza_conversations').update({ last_message_at: new Date().toISOString() }).eq('id', conv.id);
      } catch (e) {
        console.error('[siza/whatsapp] chat error:', e.message);
        chatReply = "I'm having trouble right now. Please contact the organiser for help.";
      }

      const finalMsg = suggestContact ? chatReply + '\n\nNeed more help? Reply CONTACT to be connected to the organiser.' : chatReply;
      await sendWhatsApp(from, phoneId, token, finalMsg);
      return res.status(200).json({ received: true });
    }

    // POST /siza/whatsapp/register — start OTP flow for organizer's dedicated number
    if (req.method === 'POST' && url === '/siza/whatsapp/register') {
      const authHeader = (req.headers.authorization || '').replace('Bearer ', '');
      const user = await verifyToken(authHeader);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      if (rateLimited(req, res, { key: 'wa-reg', limit: 5, windowMs: 3600000 })) return;
      const { data: waProf } = await sb().from('profiles').select('role').eq('id', user.id).maybeSingle();
      if (!['organizer', 'business', 'admin'].includes(waProf?.role))
        return res.status(403).json({ error: 'Only organizer or business accounts can connect WhatsApp' });
      const { phone_number } = req.body || {};
      if (!phone_number) return res.status(400).json({ error: 'phone_number required' });

      const waToken = process.env.WHATSAPP_TOKEN;
      const bizId = process.env.WHATSAPP_BUSINESS_ID;
      if (!waToken || !bizId) return res.status(503).json({ error: 'WhatsApp not configured' });

      // Register the number with Meta (triggers OTP to that number)
      const regRes = await fetch(`https://graph.facebook.com/v18.0/${bizId}/phone_numbers`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${waToken}` },
        body: JSON.stringify({ cc: '27', phone_number: phone_number.replace(/^\+/, ''), migrate_phone_number: false }),
      });
      const regData = await regRes.json();
      if (!regRes.ok) return res.status(400).json({ error: regData.error?.message || 'Meta registration failed' });

      // Store the pending phone_number_id on the profile (not yet verified)
      await sb().from('profiles').update({
        whatsapp_phone_id: regData.id,
        whatsapp_display_number: phone_number,
        whatsapp_verified: false,
      }).eq('id', user.id);

      // Trigger OTP delivery
      await fetch(`https://graph.facebook.com/v18.0/${regData.id}/request_code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${waToken}` },
        body: JSON.stringify({ code_method: 'SMS', language: 'en_US' }),
      });

      return res.status(200).json({ ok: true, phone_number_id: regData.id });
    }

    // POST /siza/whatsapp/verify — confirm OTP, mark number as verified
    if (req.method === 'POST' && url === '/siza/whatsapp/verify') {
      const authHeader = (req.headers.authorization || '').replace('Bearer ', '');
      const user = await verifyToken(authHeader);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });
      const { code } = req.body || {};
      if (!code) return res.status(400).json({ error: 'code required' });

      const waToken = process.env.WHATSAPP_TOKEN;
      const { data: profile } = await sb().from('profiles').select('whatsapp_phone_id').eq('id', user.id).single();
      if (!profile?.whatsapp_phone_id) return res.status(400).json({ error: 'No pending number — call /register first' });

      const verRes = await fetch(`https://graph.facebook.com/v18.0/${profile.whatsapp_phone_id}/verify_code`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${waToken}` },
        body: JSON.stringify({ code }),
      });
      if (!verRes.ok) {
        const err = await verRes.json();
        return res.status(400).json({ error: err.error?.message || 'OTP verification failed' });
      }

      await sb().from('profiles').update({ whatsapp_verified: true }).eq('id', user.id);
      return res.status(200).json({ ok: true });
    }

    // DELETE /siza/whatsapp/disconnect — deregister number from Meta, clear profile fields
    if (req.method === 'DELETE' && url === '/siza/whatsapp/disconnect') {
      const authHeader = (req.headers.authorization || '').replace('Bearer ', '');
      const user = await verifyToken(authHeader);
      if (!user) return res.status(401).json({ error: 'Unauthorized' });

      const token = process.env.WHATSAPP_TOKEN;
      const { data: profile } = await sb().from('profiles').select('whatsapp_phone_id').eq('id', user.id).single();

      if (profile?.whatsapp_phone_id && token) {
        await fetch(`https://graph.facebook.com/v18.0/${profile.whatsapp_phone_id}/deregister`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({}),
        }).catch(e => console.warn('[siza/whatsapp] deregister error:', e.message));
      }

      await sb().from('profiles').update({
        whatsapp_phone_id: null,
        whatsapp_display_number: null,
        whatsapp_verified: false,
      }).eq('id', user.id);

      return res.status(200).json({ ok: true });
    }

    return res.status(404).json({ error: 'Not found' });
  } catch (err) {
    console.error('[siza]', err);
    captureError && captureError(err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

async function sendWhatsApp(to, phoneId, token, text) {
  if (!phoneId || !token) {
    console.warn('[siza/whatsapp] WHATSAPP_PHONE_ID or WHATSAPP_TOKEN not set');
    return;
  }
  await fetch(`https://graph.facebook.com/v18.0/${phoneId}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to,
      type: 'text',
      text: { body: text.slice(0, 1024) },
    }),
  }).catch(e => console.error('[siza/whatsapp] send error:', e.message));
}
