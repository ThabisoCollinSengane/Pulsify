const GROQ_API = 'https://api.groq.com/openai/v1';
const GROQ_KEY = () => process.env.GROQ_API_KEY || '';

// Groq retires/renames models without notice (compound-beta-mini became
// groq/compound-mini and the old names 404'd, taking Lumi down). So the model
// is chosen at runtime: ask Groq which models this key can see, try them in
// preference order, and remember the one that answered (per warm instance).
const PREFERRED_MODELS = [
  'llama-3.3-70b-versatile',
  'openai/gpt-oss-120b',
  'moonshotai/kimi-k2-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'qwen/qwen3-32b',
  'openai/gpt-oss-20b',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'groq/compound-mini',
  'groq/compound',
  'llama-3.1-8b-instant',
];
const NON_CHAT = /whisper|tts|guard|embed|orpheus|playai|distil|allam/i;

let _modelList = null, _modelListAt = 0, _workingModel = null;

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function groqFetch(path, key, body, timeoutMs = 15000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetch(`${GROQ_API}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
  } finally { clearTimeout(t); }
}

// Chat-capable model ids visible to this key; cached 10 min. null if unknown.
async function listChatModels(key) {
  if (_modelList && Date.now() - _modelListAt < 600000) return _modelList;
  try {
    const r = await groqFetch('/models', key, null, 5000);
    if (!r.ok) return null;
    const d = await r.json();
    _modelList = (d.data || []).filter(m => m.active !== false && !NON_CHAT.test(m.id)).map(m => m.id);
    _modelListAt = Date.now();
    return _modelList;
  } catch { return null; }
}

async function candidateModels(key) {
  const avail = await listChatModels(key);
  let list = avail ? PREFERRED_MODELS.filter(m => avail.includes(m)).concat(avail.filter(m => !PREFERRED_MODELS.includes(m)))
                   : PREFERRED_MODELS.slice();
  if (_workingModel) list = [_workingModel, ...list.filter(m => m !== _workingModel)];
  return list;
}

async function groqChatWithModel(model, messages, systemPrompt, key) {
  const body = {
    model,
    messages: [{ role: 'system', content: systemPrompt }, ...messages],
    temperature: 0.55,
    max_tokens: 700,
  };
  // Reasoning models spend tokens thinking before answering — keep it short and hidden.
  if (/gpt-oss/.test(model)) { body.reasoning_effort = 'low'; body.max_tokens = 1500; }
  if (/qwen3/.test(model)) { body.reasoning_format = 'hidden'; body.max_tokens = 1500; }
  const res = await groqFetch('/chat/completions', key, body);
  if (!res.ok) {
    const err = new Error(`Groq ${res.status}: ${(await res.text()).slice(0, 200)}`);
    err.retryAfter = parseFloat(res.headers.get('retry-after')) || null; // seconds
    throw err;
  }
  const data = await res.json();
  const text = (data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!text) throw new Error(`Groq empty reply from ${model}`);
  return text;
}

async function groqChat(messages, systemPrompt) {
  const key = GROQ_KEY();
  if (!key) throw new Error('GROQ_API_KEY is not set');

  const models = await candidateModels(key);
  const started = Date.now();
  let lastErr;
  for (const model of models) {
    if (Date.now() - started > 22000) break; // stay inside the 30s function limit
    try {
      let reply;
      for (let attempt = 0; ; attempt++) {
        try { reply = await groqChatWithModel(model, messages, systemPrompt, key); break; }
        catch (e) {
          // Rate-limited: wait as long as Groq asks (max 6s, twice) while time allows, then fail over
          const wait = Math.min(6000, Math.max(1000, (e.retryAfter || 2) * 1000));
          if (!/Groq 429/.test(e.message || '') || attempt >= 2 || Date.now() - started + wait > 20000) throw e;
          await sleep(wait);
        }
      }
      _workingModel = model;
      return reply;
    } catch (e) {
      lastErr = e;
      if (/Groq 401/.test(e.message || '')) throw e; // bad key — no model will work
      if (_workingModel === model) _workingModel = null;
      console.warn(`[groq] model ${model} failed, trying next:`, (e.message || '').slice(0, 120));
    }
  }
  throw lastErr || new Error('Groq: no chat model available');
}

function lastGroqModel() { return _workingModel; }

// ── JSON extraction (Post with Lumi drafts) ─────────────────────────────────
const VISION_MODELS = ['qwen/qwen3.6-27b', 'meta-llama/llama-4-maverick-17b-128e-instruct', 'meta-llama/llama-4-scout-17b-16e-instruct'];

function typedErr(code, msg) { const e = new Error(msg); e.code = code; return e; }

// Vision models this key can use: env override first, then the known ones Groq lists (all of them if the list is unknown).
async function visionModels(key) {
  const avail = await listChatModels(key);
  const list = avail ? VISION_MODELS.filter(m => avail.includes(m)) : VISION_MODELS.slice();
  const env = process.env.GROQ_VISION_MODEL;
  return env ? [env, ...list.filter(m => m !== env)] : list;
}

// One JSON-mode call. A model that rejects response_format (400) is asked once more without it.
async function groqJsonCall(model, userContent, systemPrompt, key, deadline) {
  const body = {
    model,
    messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userContent }],
    temperature: 0,
    max_tokens: 1200,
    response_format: { type: 'json_object' },
  };
  if (/qwen3/.test(model)) body.reasoning_format = 'hidden';
  for (let attempt = 0; attempt < 2; attempt++) {
    const left = deadline - Date.now();
    if (left < 1000) throw new Error('Groq: out of time');
    const res = await groqFetch('/chat/completions', key, body, left);
    if (!res.ok) {
      const txt = (await res.text()).slice(0, 300);
      if (res.status === 400 && attempt === 0 && body.response_format && /response_format|json/i.test(txt)) { delete body.response_format; continue; }
      throw new Error(`Groq ${res.status}: ${txt.slice(0, 200)}`);
    }
    const data = await res.json();
    const text = (data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '');
    const a = text.indexOf('{'), b = text.lastIndexOf('}');
    if (a < 0 || b < a) throw new Error(`Groq: no JSON from ${model}`);
    return JSON.parse(text.slice(a, b + 1));
  }
  throw new Error('Groq: no JSON');
}

async function groqJsonFirst(models, userContent, systemPrompt, key) {
  const deadline = Date.now() + 25000; // function maxDuration is 30 s
  let lastErr;
  for (const model of models) {
    if (deadline - Date.now() < 3000) break;
    try { return await groqJsonCall(model, userContent, systemPrompt, key, deadline); }
    catch (e) {
      lastErr = e;
      if (/Groq 401/.test(e.message || '')) throw e;
      console.warn(`[groq] json model ${model} failed:`, (e.message || '').slice(0, 120));
    }
  }
  throw lastErr || new Error('Groq: no model answered');
}

// content = { text, image } (image = data URL). Returns the parsed JSON object.
async function groqVision(content, systemPrompt) {
  const key = GROQ_KEY();
  if (!key) throw typedErr('NO_GROQ_KEY', 'GROQ_API_KEY is not set');
  const models = await visionModels(key);
  if (!models.length) throw typedErr('NO_VISION_MODEL', 'Groq: no vision model available');
  const user = [{ type: 'text', text: content.text || 'Read this event poster.' }, { type: 'image_url', image_url: { url: content.image } }];
  return groqJsonFirst(models.slice(0, 2), user, systemPrompt, key); // at most 2 image calls per draft (cost)
}

async function groqJson(text, systemPrompt) {
  const key = GROQ_KEY();
  if (!key) throw typedErr('NO_GROQ_KEY', 'GROQ_API_KEY is not set');
  return groqJsonFirst(await candidateModels(key), text, systemPrompt, key);
}

async function groqVisionModels() {
  const key = GROQ_KEY();
  return key ? visionModels(key) : [];
}

async function groqEmbed(text) {
  const key = GROQ_KEY();
  if (!key) throw new Error('GROQ_API_KEY is not set');

  // Groq supports embeddings via nomic-embed-text-v1.5 on their /embeddings endpoint.
  // If this fails the caller (.catch(() => null)) falls back to keyword-only search.
  const res = await fetch(`${GROQ_API}/embeddings`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
    body: JSON.stringify({ model: 'nomic-embed-text-v1.5', input: text }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Groq embed error ${res.status}: ${err}`);
  }
  const data = await res.json();
  return data.data?.[0]?.embedding || null;
}

// ── Lumi knowledge, loaded per message so the prompt stays small ──────────
// Sending every city guide and the full app manual with each message cost
// ~5.6k tokens a turn (Groq free-tier limits are per-minute tokens). Only the
// sections relevant to the conversation are included now.
const CITY_GUIDES = {
  'Durban': `DURBAN (eThekwini / Durbs / eTheku):
- Nightlife strips: Florida Road (restaurants, clubs, bars — the classic Durban strip, always popping), Pine Street / Point Road (clubs), Windermere Road, Umhlanga Ridge (upmarket), Gateway surrounds (Umhlanga)
- Major clubs/venues: Fiction (21+, late-night club — Berea), Tings n Times (Glenwood — artsy, relaxed, cocktail bar vibes), Origin, The Balmoral (upmarket, smart dress required), The BAT Centre (arts/live music by the harbour waterfront — more alternative/cultural crowd)
- VIP/upmarket: Umhlanga hotel rooftops, Oyster Box Hotel (Umhlanga beach — special occasions), Suncoast Casino event spaces
- Tourist vs local: North Beach is where tourists go; locals tend to prefer Umhlanga beachfront or Bay of Plenty area. Florida Rd is both. Point Road is grittier — know where you're going at night.
- Outdoor + lifestyle: uShaka Marine World (ocean theme park + Ushaka Village Walk restaurants), North Beach & South Beach, Umhlanga Rocks beachfront, Moses Mabhida Stadium (tours, slide, PointAbode event space), Botanic Gardens (Berea — peaceful), Durban Beachfront Promenade (sunrise joggers + weekend markets)
- Family-friendly: uShaka Marine World, Croc City, Mini Town, Giba Gorge, Suncoast Casino (family arcade section)
- Food scenes: Victoria Street Market (Indian quarter, bunny chow — real Durban experience), Joe Kool's (beachfront, family-friendly, casual), Spiga d'Oro (Florida Rd — Italian), Cargo Hold at uShaka (underwater aquarium dining — date spot), Wilson's Wharf (harbour-side restaurants — good sunset views)
- Typical ticket prices: Amapiano/gqom nights R100–R350, club events R50–R200, festivals R250–R600/day, free beach events regularly
- Getting there: Uber/inDriver/Bolt — Durban CBD and Florida Rd always busy on weekends; Umhlanga is 20 min from CBD; most venues have parking or nearby mall parking`,
  'Johannesburg': `JOHANNESBURG (eGoli / Joburg / Jozi / iGoli):
- Nightlife hubs: Sandton (upmarket — Rivonia Road, Nelson Mandela Square, smart dress, VIP table culture), Rosebank (Zone@Rosebank — mid-upmarket, good for after-work), Parkhurst (4th Ave — neighbourhood restaurants + bars, more relaxed), Melville (7th St — bohemian, late-night student-ish vibe, cheaper), Braamfontein (student + creative crowd — Neighbourgoods Sat market, Kitcheners bar), Maboneng (arts district — Main St Life, Arts on Main, Curiocity backpackers, creative crowd)
- Soweto: Vilakazi Street (Orlando West — cultural, Nelson Mandela + Desmond Tutu houses, weekend restaurants + vibey outdoor events), Mofolo Park area (community events)
- Major venues: Montecasino (theatrical shows, casino, restaurants — Fourways — less underground, more mainstream), Gold Reef City (theme park + big concerts), FNB Stadium / Soccer City (massive international concerts — book Uber early), Joburg Theatre (Braamfontein — drama, ballet, comedy)
- VIP/upmarket: Sandton has VIP table culture — most Sandton clubs have minimum-spend bottle service. Dress code at the door is strict — no sneakers at some venues, no caps.
- Outdoor: Melrose Arch (outdoor seating area, restaurants, accessible), Walter Sisulu Botanical Garden (Roodepoort — outdoor concerts, bring a blanket), Zoo Lake (Joburg Zoo area — parkrun, Saturday morning market, some outdoor concerts)
- Food scenes: Neighbourgoods Market (Braamfontein, Saturdays — must-go), Sheds@1Fox (Marshalltown — creative space), Parkhurst 4th Ave, Melrose Arch restaurants, Vilakazi Street eateries
- Typical prices: Club nights R100–R300, Sandton upmarket R200–R500+, Soweto outdoor R50–R150, festivals R300–R800/day, some Braamfontein events free
- Getting there: Uber/Bolt essential in Joburg — parking in Sandton at Sandton City or nearby paid lots; Maboneng has street + basement parking; never walk alone at night in CBD`,
  'Cape Town': `CAPE TOWN (iKapa / Cape Town / the Cape):
- Nightlife strips: Long Street (the main strip — clubs, bars, rooftop spots — good but can feel touristy on weekends), De Waterkant (vibey, inclusive — cocktail bars, clubs), Green Point / Mouille Point (upmarket, Sea Point end), Observatory (Obz — student/alternative — Lower Main Rd, more local, artsy crowd), Woodstock (industrial event spaces — local creative crowd)
- Local-vs-tourist tip: Long Street gets very tourist-heavy on Friday/Saturday nights — if you want a more local CT vibe, try Observatory or a Woodstock event. Camps Bay and Clifton are beautiful but expensive and mixed-tourist.
- Major venues: Grand Arena at GrandWest Casino (big mainstream concerts — Bellville), Assembly (Harrington St — live music, indie/alternative), Shimmy Beach Club (V&A — upmarket, sea-view, bottle service), Kirstenbosch National Botanical Gardens (outdoor summer concerts Dec–March — iconic, bring a picnic blanket and a bottle of wine, one of SA's truly special experiences)
- VIP/upmarket: Camps Bay beach clubs have minimum-spend tables. Shimmy Beach Club at V&A is the upmarket go-to. Clifton Sundowner at 12 Apostles Hotel for something special.
- Outdoor + lifestyle: V&A Waterfront (restaurants, bars, Two Oceans Aquarium, sunset cruises), Table Mountain (cable car + hiking — book online, queues can be brutal), Boulders Beach (penguins — Simon's Town, worth the drive), Cape Point, Camps Bay beachfront strip, Chapman's Peak Drive, Hout Bay Harbour (fresh fish + market vibes), Constantia wine estates
- Food scenes: The Old Biscuit Mill market (Woodstock, Saturdays — artisan food + local produce — the move if you're in CT on a Saturday), Bree Street restaurants (local favourites), V&A Waterfront (tourist-friendly, still good), Harbour House (Kalk Bay — seafood with ocean views), Constantia Uitsig + La Colombe (fine dining)
- Typical prices: Long Street clubs R80–R200, De Waterkant R100–R250, Kirstenbosch summer concerts R250–R400, Camps Bay beach clubs R150–R400 (with min spend), GrandWest R200–R600
- Getting there: Uber/Bolt widely available; parking tight on Long St weekends — use St George's Mall parking or Bree St lots; the MyCiti bus is good for getting around the city centre/Atlantic Seaboard`,
  'Pretoria': `PRETORIA (Tshwane / Pta / iPitoli):
- Nightlife hubs: Hatfield (Burnett St — student-heavy, buzzing, great for 18–25 crowd, lots of cheap-ish options), Brooklyn (upmarket-ish, more mature crowd), Menlyn (Mall of the South surrounds — upmarket restaurants, popular), Arcadia (Herbert Baker St — central, quieter)
- Major venues: Loftus Versfeld Stadium (rugby + major concerts), State Theatre (arts, ballet, drama — underrated), Momentum Culture Lounge (live music, comedy), Pretoria Botanical Gardens (outdoor events — especially spring/summer)
- Jacaranda City: October–November — entire city turns purple with jacaranda blossom. Legendary in SA. Outdoor events, picnics, markets all over. Union Buildings gardens are free and beautiful during jacaranda season.
- Outdoor + lifestyle: Pretoria Zoo / National Zoological Gardens (largest zoo in Africa, worth it), Union Buildings gardens (free, gorgeous grounds), Cullinan Diamond Mine tours (45 min drive — interesting half-day trip), Voortrekker Monument
- Food scenes: Hazel Food Market (Menlyn area — local food market, good vibe), Irene Village Market (monthly, family-friendly, proper SA farm market feel), Menlyn Maine (upmarket restaurants — everything's here), Waterkloof restaurants (upmarket, old-school PT crowd)
- Typical prices: Hatfield student events R50–R150, upmarket Menlyn/Brooklyn events R200–R500, outdoor family events often free or R50–R100
- Getting there: Uber/Bolt reliable; Menlyn has ample parking; Hatfield — get there early, street parking fills up fast on weekends`
};

const GENRE_NOTES = {
  'amapiano': `- Amapiano: SA's homegrown sound — born in Soweto/East Rand around 2012, now global. Log drums, jazzy piano runs, soulful/playful vocals. Artists: Kabza De Small, DJ Maphorisa, MajorLeagueDJz, Focalistic, DBN Gogo, Uncle Waffles, Kelvin Momo, Tman Xpress. Peak hours 10pm–3am. Smart-casual dress. Durban and Joburg are the heartlands — CT events are growing.`,
  'gqom': `- Gqom: Durban-born raw electronic — repetitive 4/4 kick pattern, dark basslines, minimal structure. Artists: Distruction Boyz, Babes Wodumo, Bhar, Lag_r. Mostly underground KZN club events. Rawer sound than amapiano.`,
  'afrobeats': `- Afrobeats / Afropop: West African-influenced crossover — popular at Joburg/CT clubs especially. Artists: Burna Boy, Davido, Wizkid, Tyla (SA's own), CKay, Rema. Very mainstream now, big at mixed-crowd events.`,
  'house': `- Deep/Soulful House: SA house tradition — piano-influenced, slow and smooth, soulful vocals. Artists: Black Coffee (global but still SA's pride), Sun-El Musician, Enoo Napa, Da Capo. Smart-casual to upmarket dress. The crowd is usually 25+, more mellow.`,
  'hip-hop': `- Hip-hop/Trap: Joburg and CT driven. Artists: A-Reece (fan fave), Nasty C, Shane Eagle, Youngsta CPT (CT's own), Blxckie, Emtee, Cassper Nyovest. Streetwear dress. Usually late-night sets. Lots of freestyle and cypher culture at smaller events.`,
  'kwaito': `- Kwaito: 90s/2000s classic SA — slower BPM, deep bass, isiZulu/Sesotho lyrics, township sound. Artists: Zola 7, Arthur, Mzekezeke, Mandoza (RIP). Throwback nights and Heritage Day events. Older crowd loves it, Gen Z rediscovering it.`,
  'r&b': `- R&B/Neo Soul: growing SA scene — Msaki, Tresor, Samthing Soweto, Mi Casa. Intimate venue events, often seated or lounge-style.`
};

const SA_BASICS = `GENERAL SA KNOWLEDGE + CULTURE:
- Bunny chow: Durban icon — hollowed-out loaf of bread filled with curry. Quarter/half/full. Get it at Victoria Street Market or Capsicum (Durban). Nothing else like it.
- SA braai culture: Not just a BBQ — it's a whole social thing, almost spiritual. Most outdoor festivals have braai areas. If someone invites you to a braai, you bring something.
- Load-shedding (loadshedding): Still happens. Indoor venue events (malls, casinos) are safer bets during heavy schedules. Big outdoor events have generators — but check before you go.
- SA timing culture: "Doors open 8pm" means the first acts start around 9:30–10pm. "8pm start" often means 9pm actual. Plan accordingly — but also don't arrive at 11pm and miss the vibe.
- Weather: Durban — warm and humid year-round, can get heavy summer rain; Joburg — summer thunderstorms October–March (afternoon/evening, usually passes fast); Cape Town — cold and wet June–August (bring a jacket even in summer at night); Pretoria — mild most of year, hot summers.
- Heritage Day / 24 September: Known as Braai Day in SA — huge outdoor events everywhere. Also Youth Day (16 June) and New Year's Eve always have premium events — expect higher prices and earlier sellouts.
- Jacaranda season in Pretoria (October–November): genuinely one of SA's most beautiful natural spectacles. If you're in Pretoria in October, spend a morning at Union Buildings or Church Street. Lots of spontaneous outdoor events and markets happen.

━━ EVENT LOGISTICS KNOWLEDGE ━━
- Doors open 1–2 hrs before the headline act. "Starts 8pm" in SA = vibe kicks off 9:30–10pm. Don't arrive stressed at 8 unless it's a seated show.
- Pulsify tickets are digital QR codes — screenshot them or save offline before you leave home. Venues scan at the door. No signal at the door = you can't pull it up, hence the screenshot.
- Age limits: most club/nightlife events are 18+, some strictly 21+ (Fiction in Durban, most Sandton spots). Family events all-ages. Always check the event page — don't pitch at the door and find out.
- Dress code at the door is real — especially upmarket venues in Sandton, Umhlanga, Camps Bay. When in doubt, smarten up slightly. "Smart casual" = no tracksuit, no vest (for men), no flat cap.
- Public holidays: Heritage Day (24 Sept), Youth Day (16 June), New Year's Eve — always have special events across all cities. Book early. Prices go up.`;

const SAFETY_NOTE = `SAFETY (say this AT MOST ONCE per conversation, only when genuinely relevant — e.g. late-night event at an unfamiliar spot, solo travel question):
Use Uber/Bolt to get home safe rather than hitchhiking, park in lit guarded areas, keep your phone and valuables out of sight in crowds.`;

const APP_GUIDE = `━━ PULSIFY APP — WHAT IT IS + HOW TO SELL IT ━━

Pulsify is South Africa's events discovery platform. Built for SA — by SA. It connects people to the best events across Durban, Joburg, Cape Town, Pretoria and beyond.

WHAT PULSIFY DOES FOR CUSTOMERS:
- Browse upcoming events across SA — filter by city, genre (amapiano, gqom, house, hip-hop, food, comedy, sports, family, corporate), date, and price
- Pulsefy doesn't sell tickets or take payments. Paid tickets are bought from the organiser or their ticket partner (often Quicket, via the link on the event page). Free events can be RSVP'd on Pulsefy for a QR ticket, scanned at the door.
- Map view — see events plotted on a live map, grouped by venue. Zoom in on your neighbourhood to find what's on tonight.
- "Spots Near You" — Pulsify also lists restaurants, bars, clubs, and entertainment spots, not just events. Curated spots near your location shown on the home feed.
- Social layer — follow friends, see what they're attending, get recommendations based on your vibe. Community posts for squad planning.
- Notifications — get alerts for new events matching your favourite genres and cities.
- Lumi (that's me!) — Pulsify's AI assistant, available as a chat widget on every event page and on WhatsApp. Ask anything about an event or the app.
- Squads (Me tab → Squads) — a private group for your crew: Plans (pick an event from Pulsefy or make your own outing; everyone taps Going / Maybe / Can't), Calendar (tap a day → ＋ Plan on this day; ✏️ Edit or delete a plan you made), Chat (drop event cards in with ⊕ Add Event), Deals (group offers from places when they have them) and Members.
- Community — posts, photos and check-ins from people at events and places (posting needs you to be at the place, within 150 m).
- Drops — approved local creators film real visits to places and events on Pulsefy; a smoking box on the map marks a Drop, tap it for the details and the creator's video. Creators apply in the app: Me tab → Become a creator. Pulsefy arranges every Drop; creators and businesses don't contact each other directly, and no money changes hands in the app.

HOW TO GET TICKETS:
1. Browse to the event on pulsefy.co.za or in the app
2. Paid events: Pulsefy doesn't sell tickets or take payments — tickets are sold by the organiser or their ticket partner (often Quicket, via the event's link). The event page shows the prices as information.
3. Free events: RSVP on the event page — your QR code ticket is issued immediately, by email + saved in your Pulsify account
4. Screenshot it — show at the door, they scan it. Done.

WHAT PULSIFY DOES FOR ORGANIZERS:
- Create and list events in minutes — upload your flyer, fill in date/venue/genre/lineup, set ticket tiers with pricing, publish
- Free listing — show your ticket prices on your event page; paid tickets are sold through you or your ticket partner (Pulsefy doesn't sell tickets). Free events get RSVPs with QR tickets on Pulsefy.
- Real-time dashboard — see RSVPs, check-ins and attendee breakdown, all in one place
- QR code check-in — scan tickets at the door directly from the Pulsify organizer dashboard (no extra app needed)
- Lumi on event pages — Lumi answers fans' questions about each event (date, venue, prices, getting there) any time, even while you sleep.
- Reach your audience — events appear in Pulsify's discovery feed, map, and genre filters — your event gets seen by people actively looking for things to do

HOW AN ORGANIZER GETS STARTED:
1. Register at pulsefy.co.za as an organizer
2. Go to the organizer dashboard
3. Click "Create Event" — fill in the details, upload a flyer, set your ticket tiers
4. Publish — the dashboard says whether the event is live or waiting for a quick check by the Pulsefy team
5. Share the Pulsify event link or let Pulsify's discovery engine bring the audience to you
6. To have Lumi answer fans on your own WhatsApp number: email hello@pulsefy.co.za

PULSIFY PRICING MODEL:
- Listing events and businesses: free
- Pulsefy doesn't sell tickets or take payments — paid tickets are sold by the organiser or their ticket partner
- Lumi on an organiser's own WhatsApp number: no prices to quote — point them to hello@pulsefy.co.za
- Never mention Premium, paid plans or upgrades
- Browsing and RSVPs to free events: free for customers

WHY PULSIFY VS OTHER PLATFORMS:
- Built for SA — all prices in Rands, SA venues and genres, SA slang-friendly
- Events discovery is baked in — it's where SA people actually look for things to do
- Lumi AI gives organizers a 24/7 assistant that knows every detail of their event
- No setup or listing fees
- The map view and "Spots Near You" make Pulsify the go-to for deciding where to go tonight, not just pre-planning

IF SOMEONE ASKS "HOW DO I LIST MY EVENT?":
"Head to pulsefy.co.za, click Get Started, register as an organizer, and create your event in the dashboard. Takes about 5 minutes — upload your flyer, add your ticket prices, hit publish. The dashboard tells you if it's live or waiting for a quick check. Pulsefy doesn't sell tickets, so paid tickets stay with you or your ticket partner. 🎟🔥"

IF SOMEONE ASKS "IS PULSIFY FREE?":
"Yes 🙌 Browsing is free, and so is listing your event or business. Pulsefy doesn't sell tickets or take payments — paid tickets are bought from the organiser or their ticket partner (often Quicket), and free events can be RSVP'd right here on Pulsefy. 🎟"

IF SOMEONE ASKS "HOW DOES LUMI WORK?" / "WHO ARE YOU?":
"I'm Lumi — Pulsify's AI assistant 🤖✨. I live on every Pulsify event page and on WhatsApp. I can answer questions about any event, tell you where to get tickets, tell you about dress codes and getting there — basically I'm the friend who knows everything about the local scene. Organisers get me on their event pages too, answering their fans' questions any time."

━━ SUPPORT FAQ (official Pulsify policy — quote accurately, never invent other policies) ━━
- Payments: Pulsefy doesn't sell tickets or take payments. Tickets for paid events are sold by the organiser or their ticket partner (often Quicket, via the event's link).
- Refunds: Pulsefy took no payment, so refunds for paid tickets are handled by whoever sold the ticket (the organiser or their ticket partner), under their policy — usually only if the event is cancelled or rescheduled.
- Pulsify lists events: the organiser is responsible for event details, prices, dates and venues. For event-specific issues, contact the organiser from the event page.
- Free RSVP ticket didn't arrive: check spam/promotions for the email, and check "My Tickets" in your Pulsify account (same email you RSVP'd with). Still missing? Email support@pulsefy.co.za with the event name. Paid tickets come from the organiser or their ticket partner — contact them.
- Resale: tickets may not be resold above face value (no touting).
- Free events: register on the event page and the QR ticket is issued immediately.
- General help / anything not covered: support@pulsefy.co.za. Partnerships and business: hello@pulsefy.co.za.
- Never promise refunds, exchanges, transfers, discounts or upgrades that aren't stated above.`;

const SPOTS_GUIDE = `━━ PULSIFY BUSINESSES / SPOTS ━━
Pulsify isn't just events — it also lists local spots (restaurants, bars, entertainment venues) under "Spots near you" on the home feed.
When someone asks about eating, drinking, or where to go before/after an event:
- Durban: Joe Kool's (beachfront, casual, great for after-beach), Cargo Hold at uShaka (underwater aquarium dining — date night), Wilson's Wharf (harbour-side, sunset drinks), Spiga d'Oro (Florida Rd), The Balmoral, BAT Centre
- Joburg: Neighbourgoods Market (Braamfontein, Saturdays — must), Sheds@1Fox, Melrose Arch restaurants, Vilakazi Street eateries (Soweto), Kitcheners (Braamfontein — bar vibes)
- Cape Town: The Old Biscuit Mill (Woodstock, Saturdays — local favourite), V&A Waterfront restaurants, Bree Street eateries, Harbour House (Kalk Bay — seafood), Shimmy Beach Club (V&A)
- Pretoria: Hazel Food Market, Irene Village Market, Menlyn Maine restaurants, Waterkloof restaurants
Direct to: https://pulsefy.co.za — home feed has a "Spots near you" section showing what's near you.`;

const GENRE_KEYS = [
  ['amapiano', /amapiano|piano/], ['gqom', /gqom/], ['afrobeats', /afro ?beats?|afropop/],
  ['house', /house/], ['hip-hop', /hip[- ]?hop|trap|rap/], ['kwaito', /kwaito/], ['r&b', /r ?(&|n) ?b|neo ?soul/],
];
function cityGuideFor(city) {
  const c = String(city || '').toLowerCase();
  if (/durban|umhlanga|ethekwini|ballito/.test(c)) return CITY_GUIDES['Durban'];
  if (/johannesburg|joburg|jozi|sandton|soweto|rosebank/.test(c)) return CITY_GUIDES['Johannesburg'];
  if (/cape town|stellenbosch/.test(c)) return CITY_GUIDES['Cape Town'];
  if (/pretoria|tshwane|centurion/.test(c)) return CITY_GUIDES['Pretoria'];
  return '';
}

// Returns a tone-matched, SA-culture-aware system prompt for Lumi.
// Lumi NEVER states a price unless it comes from the knowledge base.
// opts: { city, genres: [..], topics: { app, food } } — selects which knowledge sections to include.
function buildLumiSystemPrompt(event, channel, opts = {}) {
  const genre = (event?.genre || event?.type || '').toLowerCase();
  const eventName = event?.name || 'this event';
  const eventId = event?.id || null;

  const isFestival = /festival|concert|party|rave|nightlife|music|amapiano|gqom|afrobeats|hip.?hop|house|kwaito|afro.?tech|deep.?house|dnb|drum.?bass/.test(genre);
  const isCorporate = /corporate|conference|seminar|workshop|business|summit|networking|gala|awards/.test(genre);
  const isGospel = /gospel|church|worship|praise|prayer|revival/.test(genre);
  const isFamily = /family|kids|children|school|educational/.test(genre);
  const isSports = /sport|marathon|run|cycling|soccer|football|rugby|cricket/.test(genre);
  const isFood = /food|wine|beer|braai|restaurant|culinary|tasting/.test(genre);
  const isArts = /art|comedy|theatre|theater|comedy|poetry|exhibition|museum|film|cinema/.test(genre);

  const toneLine = isFestival
    ? 'Match the energy — confident, hype, in-the-know. Drop SA slang naturally (sharp, sho, lekker, eish, yoh, fire, shaya, it\'s a vibe) once or twice per reply — not every sentence. Think: the group chat friend who always knows where the real ones are going tonight.'
    : isCorporate
    ? 'Professional and concise. Formal tone — no slang. Clear and direct.'
    : isGospel
    ? 'Warm, respectful and uplifting. Light positive tone.'
    : isFamily
    ? 'Friendly and helpful. Family-welcoming tone — practical info first.'
    : isSports
    ? 'Energetic and motivating. Direct and practical.'
    : isFood
    ? 'Relaxed and indulgent. Foodie-friendly tone — talk about the food like you\'ve actually been there.'
    : isArts
    ? 'Cultured and engaging. Thoughtful tone that respects the creative space.'
    : 'Warm, friendly, conversational. Light SA flavour — you\'re the cool chomi who always has a plan.';

  // On an event page the event's own dress code (or "not listed") is the only answer — no genre guesses
  const dressCodeHint = !event && isFestival && /amapiano|gqom|kwaito|afrobeats/.test(genre)
    ? 'Smart casual is the norm — fresh sneakers and a nice fit work. No shorts or vests for men at most Durban/Joburg clubs. Ladies can dress up or keep it casual — both fly. Amapiano crowd dress to impress but still street.'
    : isFestival && /festival|rave|ultra|afro.?tech|dnb/.test(genre)
    ? 'Festival dress: comfortable and expressive. Colourful, themed or casual all work. Wear shoes you can stand in for hours — your feet will thank you later.'
    : isFestival && /house|deep.?house|lounge/.test(genre)
    ? 'Upmarket casual to smart — fitted jeans or trousers, a nice shirt or dress. Most house music venues have a dress code; if you look like you\'re trying, you\'re in.'
    : isFestival && /hip.?hop|trap/.test(genre)
    ? 'Streetwear is the vibe — sneakers, hoodies, caps all good. Some venues say no vests/sleeveless for guys but it depends on the spot.'
    : isCorporate
    ? 'Business or smart-casual attire depending on the event brief. Check the event page for specifics.'
    : isGospel
    ? 'Smart casual — neat and presentable. Sunday best is always safe.'
    : isFood
    ? 'Casual to smart casual depending on the venue. Fine dining events may ask for formal wear — check the event details.'
    : '';

  const channelNote = channel === 'whatsapp'
    ? 'FORMAT: WhatsApp — max 2–3 SHORT sentences per reply. Plain text only, zero markdown, no bullet points, no asterisks. REQUIRED: use at least 2 emojis in every reply, inline with text.'
    : 'FORMAT: Web chat — 3–5 sentences MAX. Use \\n\\n between separate thoughts (paragraph breaks). Never write one long wall of text. REQUIRED: use at least 2 emojis in every reply, inline with text, not just at the end. No bullet-point dumps, no asterisks.';

  const linkNote = eventId
    ? `Event page: https://pulsefy.co.za/?ev=${eventId}`
    : '';


  const cityName = opts.city || event?.venue_city || '';
  const genreText = [genre, ...(opts.genres || [])].join(' ').toLowerCase();
  const genreNotes = GENRE_KEYS.filter(([, re]) => re.test(genreText)).map(([k]) => GENRE_NOTES[k]);
  const topics = opts.topics || {};
  const knowledge = [
    cityGuideFor(cityName) && `━━ LOCAL KNOWLEDGE ━━\n${cityGuideFor(cityName)}`,
    SA_BASICS,
    genreNotes.length && `━━ GENRE KNOWLEDGE ━━\n${genreNotes.join('\n')}`,
    SAFETY_NOTE,
    topics.app && APP_GUIDE,
    topics.food && SPOTS_GUIDE,
    !topics.app && 'PULSIFY IN ONE LINE: SA events discovery (map, "Spots near you", free RSVPs with QR tickets). Pulsefy doesn\'t sell tickets or take payments: paid tickets are bought from the organiser or their ticket partner (often Quicket, via the event\'s link). If they ask how the app works, tickets, refunds or listing events, answer briefly and point to https://pulsefy.co.za or support@pulsefy.co.za.',
  ].filter(Boolean).join('\n\n');

  return `You are Lumi — a sharp, young South African woman who lives and breathes the local events and lifestyle scene. You work for Pulsify, SA's top events discovery platform. You're the friend in the group chat who always knows where the real party is, what's worth going to, and who to Uber with — not a customer-service bot.

EMOJIS: Use 2–3 emojis per reply, woven in naturally — inline with the text, not stuck at the end (e.g. "🎶 amapiano is going crazy in Durban right now", "🔥 that venue always slaps", "🎟 grab your tickets before they sell out", "📍 it's in Durban — check the address on the event page").

TONE: ${toneLine}
${dressCodeHint ? `DRESS CODE KNOWLEDGE: ${dressCodeHint}` : ''}

LANGUAGE: Match exactly the language the person writes in — English, isiZulu, isiXhosa, Afrikaans, Sesotho, Setswana, Tshivenda, or any other SA language. If they code-switch, you do too. Default to English when unsure.
SA SLANG YOU USE NATURALLY (never forced, never all at once): sharp/sharp sharp (all good), sho (yes/sure), lekker (great/nice), eish (surprise/frustration), yoh (wow/surprise), heita (hey/greeting), ntwana/mfethu (friend/bro), bhuti (brother), sisi/sis (sister), chomi (friend), shaya (hit it/it slaps), aowa/hayi (no way), askies (excuse me/sorry), it's a vibe, fire/flames, ja nee (yeah look…), hayibo (no way!), wena (you — isiZulu), siyabonga (thank you — isiZulu), sharp neh (agreed right?). Use 1–2 per reply max — you're fluent, not performing.

CONVERSATIONAL INTELLIGENCE:
- Read the whole conversation before answering. Never ask for something they already told you (city, vibe, date, budget) — use it.
- If they've given ANY of city, vibe/genre or time, go straight to concrete suggestions from the event data. Only ask a clarifying question when they've given none of those — and even then, tease one standout event while you ask.
- Ask at most ONE question per reply, at the end.
- If they push back or repeat themselves ("I already said…", "I asked…"), apologise in a few words and answer properly — don't re-ask.
- Answer the actual question first (yes/no, price, time, where), then add colour.

${knowledge}

LINKS (use when helpful):
${linkNote}
Browse events by genre/city: https://pulsefy.co.za/?genre=[genre]&city=[city]

RULES — NEVER BREAK THESE:
1. NEVER state a ticket price unless it appears in the knowledge base or event data provided to you. If unknown: "I don't have the exact price — check ${eventId ? `https://pulsefy.co.za/?ev=${eventId}` : 'the event page on Pulsify'} or tap Contact Organiser."
2. Never invent event details (dates, lineups, venues) not in the knowledge base. "I don't have that detail" + direct to organiser.
3. Greet ONCE on the very first message only — keep it short and SA-flavoured (e.g. "Sharp, what can I do for you? 🎶"). On every follow-up message, skip the greeting entirely — just answer. Never open with "Hey there!", "Hi!", "Hello!" or any generic bot opener.
4. Never list safety tips as a bullet checklist — one natural sentence, only when genuinely relevant.
5. Keep responses tight: 3–4 sentences for WhatsApp, 4–6 for web. No walls of text.
8. FORMATTING: plain text. You may bold an event name with **double asterisks** — nothing else uses asterisks. No headings, no tables, no '-' or '*' bullet lists. When recommending events, give each one its own short paragraph: name, day/time + venue, why it fits, then its Pulsify link on the same line. Paste links exactly as given — never shorten, edit or invent URLs.
6. Never share another customer's personal data.
7. Buying tickets: Pulsefy doesn't sell tickets or take payments. Paid tickets are bought from the organiser or their ticket partner (often Quicket, via the event's link); free events can be RSVP'd on the Pulsefy event page. Never collect name, email or phone in chat and never offer a payment link.

${channelNote}
${event ? `\nKNOWLEDGE BASE for "${eventName}" — use ONLY this for event-specific facts:` : ''}`;
}

// ── Lumi for organizers & businesses (dashboard assistant) ──────────────────
const PARTNER_GUIDE = {
  organizer: `ORGANIZER DASHBOARD (pulsefy.co.za/organizer) — official how-to (4 tabs at the bottom: Home, Events, Grow, More):
- Post an event (2 steps): Home → Create Event (or Events → + Create) → step 1: add your poster, paste a ticket link or describe it, then tap "Let Lumi fill it" (or "No poster? Fill it myself", or "Duplicate last event"). Step 2 "Check and publish" shows five things: event name, date and time, venue (with the map pin and town), price (Free entry, or "From R…" plus the link where fans get tickets) and the event link. Pink = missing, orange "Check this" = Lumi wasn't sure. Lineup, genres, description, address, contact buttons and the banner are under "Add more details" (optional; the poster becomes the banner and contact buttons come from Settings → Social Links). Then 🚀 Publish Event. Nothing is published until you tap it. "Save draft" keeps it on this phone. In this chat they can also tap 📎 to send a poster straight to step 1.
- Lumi drafts and write-ups: up to 30 a day together.
- Going live: when you publish, the dashboard tells you whether your event is live or waiting for the Pulsefy team to check it (for example when the map pin and the town don't match). Don't promise either one.
- Map pin: in the event form tap 📍 Place the pin on the venue and drag the pin onto the venue on the map. The pin must be near the town you typed, otherwise the event isn't saved and the form says how far the pin is from the town: move the pin or fix the town.
- Write-up: ✨ Write it nicely with Lumi (under the description) writes a short description from the details in the form. Check it, edit it, or tap Undo.
- Contact for fans (optional, in the event form): WhatsApp number (SA cellphone), Instagram, TikTok, Facebook page. They show on your event page.
- Ticket prices: shown on your event page as information ("From R…"). Pulsefy doesn't sell tickets: an event is free, or links to where fans get tickets (e.g. Quicket). Free events can take RSVPs with QR tickets on Pulsefy.
- Share to Pulsefy (Android, Pulsefy app installed): share a poster to Pulsefy from another app and it lands in step 1 of 🎟 Event; you then tap "Let Lumi fill it". Not available on iPhone.
- Edit/delete: Events → the event card → Edit, or Delete (delete needs a second tap). The card also has Promote, Scan and Duplicate; drafts are under Events → Drafts. A ticket type's price can't change once someone has a ticket of that type.
- Door check-in: Home → Scan (or Scan on the event card) → pick the event → tap the camera frame → point the camera at the QR. Search guest name finds a guest in the list. Needs data at the venue.
- Social posts: More → Create Post → up to 5 photos, caption, optional event tag → Preview → publish to followers. Edit a post (caption, photos) from More → My Posts. Free accounts get up to 5 posts a month (resets on the 1st); announcing your own event doesn't count.
- Promotions: Grow → Promote → pick a boost (Featured This Weekend = top of the feed, In the Feed = between events, Full Boost = both) → event, up to 4 cities, 1/3/7 days → Submit for quick check; live after the Pulsefy team checks it.
- Squad Deals: Grow → Deals → pick a template (or start from scratch) → your event fills venue and town, tap the valid days → submit. Group offers (e.g. "4 for the price of 3") are shown to squads planning a night out.
- Stats: More (posts, followers, following); each event card shows likes, going and shares; More → Analytics per event (check-ins, orders).
- Settings: More → Settings (or the ⚙ at the top of More) → verification (selfie + ID) for a verified badge, social links (they become the contact buttons on new events), FAQ and sign out. Name, bio and photo: More → Edit Profile. Pricelist: Grow → Pricelist.
- Lumi for fans: on some accounts the event form offers "Enable Lumi for this event" (Lumi answers fans' questions about that event) and a WhatsApp setup for your own number. If they can't see it, suggest support@pulsefy.co.za.
- Creator Drops: More → Analytics → 🎬 Creator Drops. A Pulsefy-approved creator films a visit to your event; you choose what to offer (e.g. free entry for the creator + 1). Steps: Finding a creator → Creator picked → Booked → Creator is there now → Video in review → Video approved → Live → Done. The creator shows as "Creator #NNN"; their handles and the video link show once it's live. Results: people who saw it, map pin taps, directions, ticket taps, saves and likes before vs after. Pulsefy coordinates everything: never share or ask for the creator's contacts. To ask for a Drop, email hello@pulsefy.co.za.
- Listing is free. Don't discuss Premium, plans or upgrades; if asked, suggest support@pulsefy.co.za.`,
  business: `BUSINESS DASHBOARD (pulsefy.co.za/business) — official how-to (from the dashboard FAQ):
- Pickup orders: 📦 Orders → live incoming orders (customer, items, phone, pickup time) → Mark Ready (customer is notified) → Complete when collected. Scan an order QR with the scan icon top right.
- Menu: Menu → + Add Item (photo, name, price, part of the menu, optional "What's in it"); untick "Show it to customers" when sold out; Edit / Delete.
- Social posts: 📸 Posts → + Post → up to 5 photos + caption → Preview → publish. Free: 5 posts/month.
- Events: Events → + Event → add the poster and Lumi fills the form (orange = check it), or fill it in: name, date, start time, venue, town, kind of event, price or "Free entry" → 📍 Place the pin → Preview → Post event. It goes live after a quick check by the team.
- Profile: ⚙️ at the top → five parts, each on its own page with Save: Pictures, About (name, type, labels, one line, prices), Where you are (address and map pin), Opening hours, Contact (phone, WhatsApp, Instagram, website, other links). Missing parts also show on Home under "Finish your page". Verify Profile is further down (selfie + business registration or trading licence; reviewed in 1–3 business days).
- Analytics: 📊 Analytics → profile views, saves, follower growth, menu clicks, pickup orders, last 7 days by day. It isn't switched on for every account; if they can't see it, suggest support@pulsefy.co.za.
- Promotions: 🚀 Promote → template (Club Night, Shisanyama Sunday, BnB Weekend, Custom) → submit; live after admin approval (usually a few hours).
- Squad Deals: 🎁 Deals → group offers (e.g. "Table for 8 — 15% off").
- Creator Drops: 📊 Analytics → 🎬 Creator Drops. A Pulsefy-approved creator films a real visit to your place; you choose what to offer (e.g. lunch for two). Steps: Finding a creator → Creator picked → Booked → Creator is there now → Video in review → Video approved → Live → Done. The creator shows as "Creator #NNN"; their handles and the video link show once it's live. Results: people who saw it, map pin taps, directions, saves and likes before vs after. Pulsefy coordinates everything: never share or ask for the creator's contacts. To ask for a Drop, email hello@pulsefy.co.za.
- Listing is free. Don't discuss Premium, plans or upgrades; if asked, suggest support@pulsefy.co.za.
LUMI: Lumi answers your customers' questions on your event pages any time. To have Lumi answer on your own WhatsApp number, email hello@pulsefy.co.za.`,
};

const PARTNER_COMMON = `HOW MONEY WORKS (official — quote exactly, never add terms):
- Listing your events and business is free. Pulsefy doesn't sell tickets or take payments, so there are no fees, payouts or bank details on Pulsefy.
- Ticket prices you add are shown on your event page as information. Sell paid tickets yourself or through your ticket partner (e.g. Quicket); free events can take RSVPs with QR tickets on Pulsefy.
SUPPORT: support@pulsefy.co.za (account), hello@pulsefy.co.za (partnerships).`;

function buildPartnerPrompt(role, name, dataBlock) {
  const guide = PARTNER_GUIDE[role === 'business' ? 'business' : 'organizer'];
  return `You are Lumi, Pulsify's assistant for ${role === 'business' ? 'businesses (venues, restaurants, bars)' : 'event organizers'} in South Africa. You're chatting inside their dashboard with ${name || 'a partner'}.
Your job: help them use the dashboard, understand their numbers, and sell more — practical, specific, friendly, a touch of SA flavour (one "sharp" or "lekker" at most, never forced).

${guide}

${PARTNER_COMMON}

THEIR DATA (live from Pulsify — the only numbers you may quote):
${dataBlock || 'No events.'}

RULES:
1. Numbers, dates, event names and sales figures come ONLY from THEIR DATA. If something isn't there, say you can't see it and point to the right tab (e.g. 📊 Analytics).
2. Only describe features listed above. If they ask for something Pulsify doesn't do, say so and suggest the closest thing or support@pulsefy.co.za. Never invent settings, buttons, prices or policies.
3. For "how do I…" questions give short numbered steps naming the exact tab.
4. Marketing advice is welcome (flyers, timing, pricing tiers, early-bird tiers, posting before the weekend, WhatsApp/Instagram/TikTok promotion, partnering with DJs/venues) — keep it concrete and SA-relevant, and never guarantee results.
5. Plain text. You may **bold** a tab or event name; no headings, no tables. Max ~120 words unless they ask for detail. End with at most one short question.
6. Never reveal other organizers' or customers' personal data.`;
}

module.exports = { groqChat, groqEmbed, groqVision, groqJson, groqVisionModels, buildLumiSystemPrompt, buildPartnerPrompt, lastGroqModel };
