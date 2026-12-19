#!/usr/bin/env node
// Durban business leads (GitHub Actions, scrape-leads.yml, scan=businesses). Free: no Apify, no Google key.
// 1. OpenStreetMap (Overpass): named restaurants, cafes, takeaways, bars, pubs, clubs, venues, hotels and
//    guest houses from Amanzimtoti to Ballito, with the phone, website, email and socials the place published.
//    Chains (a brand tag) are skipped: the branch can't say yes.
// 2. For each place with a website and no email: its home page and contact page, for a public contact email.
// New places are added to scraped_leads (source osm); known ones the owner hasn't started on get the blanks
// filled (email, website, phone). Only business contact details the business published itself are kept.
// Requires: SUPABASE_URL, SUPABASE_SERVICE_KEY.
'use strict';
const { createClient } = require('@supabase/supabase-js');
const { emailFromSite } = require('./site-email');

const { SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) { console.error('Missing SUPABASE_URL or SUPABASE_SERVICE_KEY'); process.exit(1); }
const sb = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });

// south, west, north, east: Amanzimtoti → Ballito, Hillcrest → the beachfront (inside SA bounds).
const BBOX = '-30.12,30.70,-29.45,31.25';
const QUERY = `[out:json][timeout:180];(
  nwr["amenity"~"^(restaurant|cafe|fast_food|bar|pub|nightclub|biergarten|events_venue|music_venue|theatre|arts_centre|ice_cream)$"]["name"](${BBOX});
  nwr["tourism"~"^(hotel|guest_house|hostel)$"]["name"](${BBOX});
  nwr["leisure"~"^(dance|beach_resort)$"]["name"](${BBOX});
);out tags center;`;
const SERVERS = ['https://overpass-api.de/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const CATEGORY = {
  restaurant: 'food', cafe: 'food', fast_food: 'food', ice_cream: 'food',
  bar: 'bar', pub: 'bar', biergarten: 'bar', nightclub: 'club', dance: 'club',
  events_venue: 'venue', music_venue: 'venue', theatre: 'venue', arts_centre: 'venue', beach_resort: 'venue',
  hotel: 'hotel', guest_house: 'bnb', hostel: 'bnb',
};
const LABEL = { restaurant: 'Restaurant', cafe: 'Cafe', fast_food: 'Takeaway', ice_cream: 'Ice cream', bar: 'Bar', pub: 'Pub',
  biergarten: 'Beer garden', nightclub: 'Nightclub', dance: 'Dance venue', events_venue: 'Events venue', music_venue: 'Music venue',
  theatre: 'Theatre', arts_centre: 'Arts centre', beach_resort: 'Beach resort', hotel: 'Hotel', guest_house: 'Guest house', hostel: 'Hostel' };
const SHISA = /shisa ?nyama|chesa ?nyama|tshisa|braai/i;
const TOWNS = /umhlanga|ballito|amanzimtoti|pinetown|westville|hillcrest|kloof|umlazi|kwamashu|chatsworth|phoenix|durban north|morningside|berea|glenwood|la lucia|umdloti|salt rock|toti/i;

async function overpass() {
  for (const url of SERVERS) {
    try {
      const r = await fetch(url, { method: 'POST', body: 'data=' + encodeURIComponent(QUERY),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'PulsefyLeadFinder/1.0' }, signal: AbortSignal.timeout(200000) });
      if (r.ok) return (await r.json()).elements || [];
      console.error(`overpass ${new URL(url).host}: ${r.status}`);
    } catch (e) { console.error(`overpass ${new URL(url).host}: ${e.message}`); }
  }
  return null;
}

const clean = v => typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : null;
const handle = v => { const s = clean(v); if (!s) return null; const m = s.match(/(?:instagram\.com\/)?@?([A-Za-z0-9._]{2,30})\/?$/); return m ? m[1] : null; };
const site = v => { const s = clean(v); if (!s) return null; const u = /^https?:\/\//i.test(s) ? s : 'https://' + s; return /^https?:\/\/[^\s"'<>]+\.[^\s"'<>]+$/i.test(u) ? u : null; };
const mail = v => { const s = clean(v); return s && /^[^\s@,;<>"']+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(s) ? s.toLowerCase() : null; };

function leadFrom(el) {
  const t = el.tags || {};
  const kind = t.amenity || t.tourism || t.leisure;
  const name = clean(t.name);
  if (!name || !CATEGORY[kind] || t.brand || t['brand:wikidata']) return null;
  const lat = el.lat || (el.center && el.center.lat), lon = el.lon || (el.center && el.center.lon);
  if (!(lat >= -35 && lat <= -22 && lon >= 16 && lon <= 33)) return null;
  const town = clean(t['addr:city']) || clean(t['addr:suburb']) || 'Durban';
  const addr = [t['addr:housenumber'], t['addr:street'], t['addr:suburb'] || t['addr:city']].filter(Boolean).join(' ');
  return {
    name: name.slice(0, 120),
    category: CATEGORY[kind] === 'food' && SHISA.test(name) ? 'shisanyama' : CATEGORY[kind],
    city: TOWNS.test(town) ? town.replace(/\b\w/g, c => c.toUpperCase()) : 'Durban', province: 'KZN',
    phone: clean(t.phone || t['contact:phone'] || t['contact:mobile']),
    email: mail(t.email || t['contact:email']),
    website: site(t.website || t['contact:website'] || t.url),
    instagram: handle(t['contact:instagram'] || t.instagram),
    facebook: clean(t['contact:facebook'] || t.facebook),
    description: `${LABEL[kind]}${t.cuisine ? ' (' + t.cuisine.replace(/;/g, ', ') + ')' : ''}${addr ? ', ' + addr : ''}. From OpenStreetMap.`.slice(0, 900),
    source: 'osm', status: 'new',
    score: 20 + (t.email || t['contact:email'] ? 30 : 0) + (t.phone || t['contact:phone'] ? 15 : 0) + (t.website ? 10 : 0),
  };
}

// Runs fn over items, n at a time.
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } }));
}

if (require.main !== module) { module.exports = { leadFrom }; return; }

(async () => {
  const els = await overpass();
  if (!els) { console.error('OpenStreetMap could not be reached'); process.exit(1); }
  const byName = new Map();
  for (const el of els) {
    const l = leadFrom(el);
    if (l && !byName.has(l.name.toLowerCase())) byName.set(l.name.toLowerCase(), l);
  }
  const leads = [...byName.values()];
  console.log(`openstreetmap: ${els.length} places -> ${leads.length} named, non-chain`);

  // Known leads (any source), by name and Instagram handle.
  const known = new Map(), knownIg = new Map();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from('scraped_leads').select('id,name,instagram,email,website,phone,status').order('id').range(from, from + 999);
    if (error) { console.error('load leads', error.message); process.exit(1); }
    for (const r of data || []) { known.set(String(r.name).toLowerCase(), r); if (r.instagram) knownIg.set(r.instagram.toLowerCase(), r); }
    if (!data || data.length < 1000) break;
  }

  // Emails from websites (8 sites at a time).
  const look = leads.filter(l => l.website && !l.email && !((known.get(l.name.toLowerCase()) || {}).email));
  let found = 0;
  await pool(look, 8, async l => {
    const e = await emailFromSite(l.website);
    if (e) { l.email = e; l.score += 30; l.description = l.description.replace(/\.$/, '') + `. Email from ${new URL(l.website).hostname}.`; found++; }
  });
  console.log(`websites: ${look.length} checked, ${found} emails found`);

  let added = 0, filled = 0, same = 0;
  for (const l of leads) {
    const old = known.get(l.name.toLowerCase()) || (l.instagram && knownIg.get(l.instagram.toLowerCase()));
    if (!old) {
      if (l.instagram && knownIg.has(l.instagram.toLowerCase())) l.instagram = null;
      const { error } = await sb.from('scraped_leads').insert(l);
      if (error) { if (error.code === '23505') same++; else console.error('insert', l.name, error.message); } else added++;
      continue;
    }
    const upd = {};
    for (const k of ['email', 'website', 'phone']) if (!old[k] && l[k]) upd[k] = l[k];
    if (old.status !== 'new' || !Object.keys(upd).length) { same++; continue; }
    const { error } = await sb.from('scraped_leads').update({ ...upd, updated_at: new Date().toISOString() }).eq('id', old.id);
    if (error) console.error('update', l.name, error.message); else filled++;
  }
  const withEmail = leads.filter(l => l.email).length, withPhone = leads.filter(l => l.phone).length;
  console.log(`places with email ${withEmail}, with phone ${withPhone}`);
  console.log(`saved: ${added} new, ${filled} known leads got contact details, ${same} already known`);
})();
