// Understands a search the way a person types it: slang and areas ("dbn", "jozi", "kzn"), dates
// ("this weekend", "tonight", "saturday"), "free", near-spellings and plurals. Used by the home and map
// search (GET /events/search → pulse_search in db/pulse_search.sql) and by Lumi (api/siza).

const saToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const addDays = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const dowOf = iso => new Date(iso + 'T12:00:00Z').getUTCDay();

// Lower case, accents off, anything but letters/digits → one space ("Café R&B" → "cafe r b").
const fold = s => String(s || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
// "tonight", "this weekend", "saturday" … (English, Afrikaans, isiZulu, isiXhosa, Sesotho) → { from, to, label }
function detectDateRange(text) {
  const t = saToday(), dow = dowOf(t);
  if (/\b(tonight|today|this evening|right now|vanaand|vandag|namhlanje|namuhla|kusihlwa|kajeno|bosiu)\b/.test(text)) return { from: t, to: t, label: 'tonight' };
  if (/\b(tomorrow|kusasa|ngomso|hosane)\b/.test(text) || /(^|\s)môre(\s|$)/.test(text)) { const d = addDays(t, 1); return { from: d, to: d, label: 'tomorrow' }; }
  if (/\b(next weekend|volgende naweek)\b/.test(text)) { const fri = addDays(t, ((5 - dow + 7) % 7) + 7); return { from: fri, to: addDays(fri, 2), label: 'next weekend' }; }
  if (/\bnext week\b/.test(text)) { const mon = addDays(t, ((1 - dow + 7) % 7) || 7); return { from: mon, to: addDays(mon, 6), label: 'next week' }; }
  if (/\b(weekend|naweek|mpelasonto|impelaveki)\b/.test(text)) {
    const from = (dow === 6 || dow === 0) ? t : addDays(t, (5 - dow + 7) % 7);
    return { from, to: addDays(t, (7 - dow) % 7), label: 'this weekend' };
  }
  if (/\bthis week\b/.test(text)) return { from: t, to: addDays(t, (7 - dow) % 7), label: 'this week' };
  for (let i = 0; i < 7; i++) {
    if (new RegExp('\\b' + WEEKDAYS[i] + '\\b').test(text)) { const d = addDays(t, (i - dow + 7) % 7); return { from: d, to: d, label: WEEKDAYS[i] }; }
  }
  if (/\b(this month|next few weeks)\b/.test(text)) return { from: t, to: addDays(t, 30), label: 'the next month' };
  return null;
}
const DATE_WORDS = new Set(['tonight', 'today', 'this', 'evening', 'right', 'now', 'tomorrow', 'next', 'weekend', 'week', 'month', 'few', 'weeks',
  'vanaand', 'vandag', 'namhlanje', 'namuhla', 'kusihlwa', 'kajeno', 'bosiu', 'kusasa', 'ngomso', 'hosane', 'more', 'volgende', 'naweek',
  'mpelasonto', 'impelaveki', ...WEEKDAYS]);

// City words become a place filter (events within km of the centre, or venue town in `names` when an event has no pin).
// Suburbs ("umhlanga", "soweto") stay ordinary words so they match the venue town.
const CITIES = [
  { name: 'Durban', re: /\b(durban|dbn|durbs|ethekwini|thekwini)\b/, c: [-29.86, 31.02], km: 35, names: ['durban', 'umhlanga', 'ballito', 'berea', 'westville', 'pinetown', 'umlazi', 'kwamashu', 'amanzimtoti', 'bluff', 'morningside', 'glenwood', 'durban north', 'hillcrest', 'kloof'] },
  { name: 'Johannesburg', re: /\b(johannesburg|joburg|jozi|jhb|egoli|joeys)\b/, c: [-26.15, 28.04], km: 30, names: ['johannesburg', 'sandton', 'soweto', 'rosebank', 'randburg', 'midrand', 'fourways', 'braamfontein', 'melville'] },
  { name: 'Pretoria', re: /\b(pretoria|pta|tshwane|snoek ?city)\b/, c: [-25.75, 28.21], km: 25, names: ['pretoria', 'centurion', 'hatfield', 'menlyn'] },
  { name: 'Cape Town', re: /\b(cape town|capetown|cpt|kaapstad|ikapa|mother city)\b/, c: [-33.95, 18.48], km: 40, names: ['cape town', 'woodstock', 'sea point', 'camps bay', 'observatory', 'claremont'] },
  { name: 'Pietermaritzburg', re: /\b(pietermaritzburg|pmb|maritzburg|umgungundlovu)\b/, c: [-29.60, 30.38], km: 20, names: ['pietermaritzburg', 'howick', 'hilton'] },
  { name: 'Gqeberha', re: /\b(gqeberha|port elizabeth|nelson mandela bay)\b/, c: [-33.93, 25.57], km: 25, names: ['gqeberha', 'port elizabeth'] },
  { name: 'East London', re: /\b(east london|buffalo city|kwelera)\b/, c: [-33.02, 27.90], km: 20, names: ['east london'] },
  { name: 'Bloemfontein', re: /\b(bloemfontein|bloem|mangaung)\b/, c: [-29.12, 26.21], km: 20, names: ['bloemfontein'] },
  { name: 'Polokwane', re: /\b(polokwane|pietersburg)\b/, c: [-23.90, 29.45], km: 20, names: ['polokwane'] },
  { name: 'Mbombela', re: /\b(mbombela|nelspruit)\b/, c: [-25.47, 30.97], km: 20, names: ['mbombela', 'nelspruit'] },
  { name: 'Stellenbosch', re: /\b(stellenbosch|stellies)\b/, c: [-33.93, 18.86], km: 12, names: ['stellenbosch'] },
];
const PROVINCES = [
  [/\b(kzn|kwazulu natal|kwazulu|natal)\b/, 'KwaZulu-Natal'], [/\b(gauteng|gp)\b/, 'Gauteng'], [/\b(western cape|wc)\b/, 'Western Cape'],
  [/\beastern cape\b/, 'Eastern Cape'], [/\bfree state\b/, 'Free State'], [/\blimpopo\b/, 'Limpopo'], [/\bmpumalanga\b/, 'Mpumalanga'],
  [/\bnorth west\b/, 'North West'], [/\bnorthern cape\b/, 'Northern Cape'],
];

// Phrases joined before splitting into words, so "hip hop" is one word and "stand up" means comedy.
const PHRASES = [
  [/\bhip ?hop\b/g, 'hiphop'], [/\br (n )?b\b/g, 'rnb'], [/\brnb\b/g, 'rnb'], [/\bstand ?up\b/g, 'comedy'], [/\bshisa ?nyama\b/g, 'shisanyama'],
  [/\bama ?piano\b/g, 'amapiano'], [/\bafro ?beats?\b/g, 'afrobeats'], [/\bafro ?house\b/g, 'afrohouse'], [/\blive music\b/g, 'livemusic'],
  [/\bfun ?run\b/g, 'funrun'], [/\bpark ?run\b/g, 'parkrun'], [/\bpaint (and|n) sip\b|\bsip (and|n) paint\b/g, 'sippaint'], [/\bnew years? eve\b|\bnew year\b/g, 'nye'],
];
// A word → every way it shows up in names, venues, tags and categories. The word itself is always tried too.
const SYNONYMS = {
  piano: ['amapiano'], amapiano: ['amapiano', 'ama piano'], hiphop: ['hiphop', 'hip hop'], rnb: ['rnb', 'r b'],
  maskandi: ['maskandi', 'maskhandi', 'umaskandi'], maskhandi: ['maskandi', 'maskhandi'], afrobeats: ['afrobeats', 'afrobeat', 'afro beats'],
  afrohouse: ['afrohouse', 'afro house'], comedy: ['comedy', 'stand up', 'standup', 'comedian'], comedian: ['comedy', 'comedian'],
  shisanyama: ['shisanyama', 'shisa nyama', 'shisa', 'braai'], braai: ['braai', 'shisanyama', 'shisa'], shisa: ['shisa', 'shisanyama', 'braai'],
  jol: ['party', 'nightlife', 'jol'], party: ['party', 'nightlife'], club: ['club', 'nightlife'], clubbing: ['club', 'nightlife'], rave: ['rave', 'nightlife'],
  gig: ['gig', 'concert', 'live', 'music'], concert: ['concert', 'live', 'music'], livemusic: ['live music', 'live', 'concert', 'music'],
  soccer: ['soccer', 'football', 'psl'], football: ['football', 'soccer', 'psl'], footy: ['soccer', 'football', 'psl'], psl: ['psl', 'soccer', 'football'],
  funrun: ['fun run', 'run'], parkrun: ['parkrun', 'park run'], hike: ['hike', 'hiking', 'trail'], hiking: ['hike', 'hiking', 'trail'],
  kids: ['kids', 'family', 'children'], family: ['family', 'kids'], church: ['church', 'gospel', 'worship'], worship: ['worship', 'gospel', 'church'],
  market: ['market', 'flea', 'craft'], markets: ['market', 'flea', 'craft'], sippaint: ['sip and paint', 'paint and sip', 'sip n paint', 'paint n sip', 'sip paint', 'paint sip'], nye: ['nye', 'new year', 'new years'],
  food: ['food', 'restaurant', 'eatery', 'cafe', 'braai'], eat: ['restaurant', 'food', 'eatery', 'cafe'], restaurant: ['restaurant', 'eatery', 'food'],
  restaurants: ['restaurant', 'eatery', 'food'], drinks: ['bar', 'pub', 'lounge', 'drinks'], bar: ['bar', 'pub', 'lounge'], bars: ['bar', 'pub', 'lounge'],
  pub: ['pub', 'bar'], lounge: ['lounge', 'bar'], hotel: ['hotel', 'lodge', 'guesthouse', 'bnb'], stay: ['hotel', 'lodge', 'guesthouse', 'bnb'],
  bnb: ['bnb', 'b b', 'guesthouse'], coffee: ['coffee', 'cafe'], cafe: ['cafe', 'coffee'], gospel: ['gospel', 'worship'], jazz: ['jazz'],
};
const STOP = new Set(['a', 'an', 'the', 'in', 'at', 'on', 'of', 'for', 'to', 'and', 'or', 'with', 'near', 'me', 'my', 'around', 'any', 'some',
  'event', 'events', 'whats', 'what', 'is', 'are', 'happening', 'things', 'thing', 'do', 'go', 'going', 'out', 'show', 'find', 'looking', 'where',
  'i', 'we', 'us', 'want', 'need', 'please', 'there', 'stuff', 'places', 'place', 'spots', 'spot', 'good', 'best', 'nice', 'cool', 'fun', 'free', 'mahala']);

// Words one or two letters off one of these are read as it ("amapaino" → amapiano, "johanesburg" → johannesburg). Lumi uses it too.
const KNOWN_WORDS = ['amapiano', 'maskandi', 'afrobeats', 'festival', 'concert', 'comedy', 'gospel', 'market', 'theatre', 'wellness', 'nightlife',
  'student', 'kwaito', 'durban', 'johannesburg', 'pretoria', 'pietermaritzburg', 'stellenbosch', 'bloemfontein', 'polokwane', 'gqeberha',
  'umhlanga', 'ballito', 'soweto', 'sandton', 'weekend', 'tonight', 'tomorrow', 'saturday', 'sunday', 'friday', 'thursday', 'monday',
  'tuesday', 'wednesday', 'picnic', 'outdoor', 'shisanyama', 'restaurant', 'christmas'];
const fixTypos = t => String(t).replace(/[a-z]{5,}/g, w => KNOWN_WORDS.includes(w) ? w : (KNOWN_WORDS.find(k => closeWord(w, k)) || w));

// Every way one typed word may show up: synonyms, plus singular/plural.

function alternatives(w) {
  const alts = new Set([w, ...(SYNONYMS[w] || [])]);
  if (w.length > 4 && w.endsWith('s') && !/(ss|mas)$/.test(w)) alts.add(w.slice(0, -1));
  return [...alts];
}

// q → { groups: [[alts…]…] (every group must match), city, province, range, free, words }
function understand(q) {
  let t = fixTypos(fold(q).slice(0, 120));
  const range = detectDateRange(t);
  const free = /\b(free|mahala|no charge|free entry)\b/.test(t);
  let city = null, province = null;
  for (const c of CITIES) if (c.re.test(t)) { city = c; t = t.replace(new RegExp(c.re.source, 'g'), ' '); break; }
  for (const [re, p] of PROVINCES) if (re.test(t)) { province = p; t = t.replace(new RegExp(re.source, 'g'), ' '); break; }
  for (const [re, to] of PHRASES) t = t.replace(re, to);
  const words = [...new Set(t.split(/\s+/).filter(w => w && !STOP.has(w) && !(range && DATE_WORDS.has(w)) && (w.length >= 2 || /\d/.test(w))))].slice(0, 6);
  return {
    groups: words.map(alternatives), words, range, free, province,
    city: city && { name: city.name, lat: city.c[0], lon: city.c[1], km: city.km, names: city.names },
  };
}

// Two words count as the same when they're one edit apart (two for long words) — "amapaino" ≈ "amapiano".
function closeWord(a, b) {
  if (a === b) return true;
  const max = a.length >= 8 ? 2 : a.length >= 5 ? 1 : 0;
  if (!max || Math.abs(a.length - b.length) > max) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j), prev2 = null;
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev2[j - 2] + 1);   // swapped letters
    }
    if (Math.min(...cur) > max) return false;
    prev2 = prev; prev = cur;
  }
  return prev[b.length] <= max;
}

module.exports = { fold, understand, alternatives, closeWord, fixTypos, detectDateRange, WEEKDAYS, CITIES, saToday };
