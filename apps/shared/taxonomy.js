/* Pulsefy taxonomy: the ONE list of labels the whole app uses (docs/taxonomy.md).
   Browser: <script src="/apps/shared/taxonomy.js"> → window.PulsefyTaxonomy. Server: require('../apps/shared/taxonomy').
   Labels are fixed: nobody (organiser, admin, Lumi) can add one by typing it. Unknown words are dropped.
   Ids are stored in the database, so never rename one: add an alias instead.
   After changing GENRES or VIBES run `node scripts/taxonomy-sql.js` and apply the SQL it prints (the database checks labels too).
   Row = [id, name, what it means, examples, when NOT to use it, other spellings] */
(function (root, make) {
  if (typeof module === 'object' && module.exports) module.exports = make();
  else root.PulsefyTaxonomy = make();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  const L = rows => rows.map(([id, name, desc, examples, not, aliases]) =>
    ({ id, name, desc, examples, not, aliases: aliases ? aliases.split('|') : [] }));

  /* ── Events: what kind of music or event (events.genre, comma list of ids) ── */
  const GENRES = L([
    // music
    ['amapiano', 'Amapiano', 'Log drum, piano-led SA house', 'Piano Hub, Kabza De Small', 'A live piano recital: use music', 'ama piano|yanos|piano|private school piano'],
    ['gqom', 'Gqom', 'Raw Durban bass and drums', 'Gqom Takeover, DJ Lag', 'Amapiano line-ups with no gqom act', 'igqomu|qgom|sgubhu'],
    ['hiphop', 'Hip Hop', 'Hip hop, rap and trap', 'Rap battle, cypher', 'R&B only: use rnb', 'hip hop|hip-hop|rap|trap|hip'],
    ['house', 'House', 'Deep, soulful or tech house', 'Deep house Sunday', 'A venue called "House" or a house party', 'deep house|soulful house|tech house'],
    ['afrohouse', 'Afro House', 'Afro house, afro tech and 3-step', 'Black Coffee, 3-step night', 'Afrobeats or amapiano', 'afro house|afro tech|afrotech|3 step|three step'],
    ['afrobeats', 'Afrobeats', 'West African pop and afrobeats', 'Burna Boy, Afro Nation', 'Afro house', 'afrobeat|afro beats|afropop|afro pop'],
    ['electronic', 'Electronic', 'Techno, trance, drum & bass, EDM', 'Techno warehouse, psytrance', 'House or amapiano', 'edm|techno|trance|psytrance|dnb|drum and bass|electro|dance music'],
    ['rock', 'Rock & Metal', 'Rock, metal, punk and indie bands', 'Rock tribute show', 'A place called "Rocks"', 'metal|punk|indie|alternative'],
    ['pop', 'Pop', 'Pop concerts', 'Pop tribute', 'Pop-up markets', 'pop music'],
    ['rnb', 'R&B & Soul', 'R&B, soul and neo-soul', 'R&B brunch, soul session', 'Hip hop', 'r&b|r n b|r and b|rhythm and blues|soul|neo soul'],
    ['jazz', 'Jazz', 'Jazz and blues, usually live', 'Jazz brunch', 'A food event with background music', 'blues|jazz blues|afro jazz'],
    ['gospel', 'Gospel & Worship', 'Gospel, worship, church events and carols', 'Carols by Candlelight', 'Wellness or meditation', 'worship|praise|church|carols|christian|religion|spirituality|religion & spirituality|faith & spirituality'],
    ['kwaito', 'Kwaito', '90s and 2000s kwaito', 'Old school kwaito night', 'Amapiano', 'old school kwaito'],
    ['maskandi', 'Maskandi', 'Zulu guitar music', 'Khuzani live', 'Other traditional events: use cultural', 'maskanda|umaskandi|maskhandi'],
    ['reggae', 'Reggae & Dancehall', 'Reggae, dub and dancehall', 'Dancehall night', 'Afrobeats', 'dancehall|dub|ragga'],
    ['music', 'Live Music', 'A concert or gig when no closer genre fits', 'Acoustic night, tribute band', 'When a genre above is clear', 'live music|live|concert|gig|band|acoustic|classical'],
    // kinds of event
    ['nightlife', 'Nightlife', 'Club nights and parties', 'Ladies night, all black party', 'Daytime or family events', 'club|party|clubbing|night life|rave'],
    ['festival', 'Festival', 'Several acts or stages, a day or longer', 'Durban July after party fest', 'A single-act show', 'fest|music festival|holiday & seasonal'],
    ['comedy', 'Comedy', 'Stand-up and comedy shows', 'Open mic comedy', 'Plays: use theatre', 'stand up|stand-up|standup'],
    ['sport', 'Sport', 'Matches, races, runs and fight nights', 'Soweto Derby, parkrun', '"Boxing Day" or "Golf Club" as a venue', 'sports|sports & fitness|soccer|football|rugby|cricket|netball|boxing|mma|marathon|running'],
    ['food', 'Food & Drink', 'Food, wine, gin and beer events', 'Wine tasting, food festival', 'Any event that only sells food', 'food & drink|food and drink|cuisine|dining|tasting|wine|beer|brunch'],
    ['shisanyama', 'Shisanyama', 'Braai and grilled meat with music', 'Sunday chisanyama', 'A restaurant dinner', 'shisa nyama|chisa nyama|chisanyama|braai'],
    ['market', 'Market', 'Craft, food and flea markets', 'Night market, I Heart Market', 'Marketing workshops', 'markets|flea|flea market|craft|craft market|night market'],
    ['cultural', 'Cultural & Heritage', 'Heritage and traditional events', 'Heritage Day, umemulo', 'Church events: use gospel', 'culture|heritage|traditional|diwali'],
    ['art', 'Art', 'Exhibitions, galleries, poetry', 'Gallery opening', 'Plays: use theatre', 'arts|arts & culture|arts and culture|exhibition|gallery|poetry'],
    ['theatre', 'Theatre', 'Plays, musicals, drama', 'Sarafina!', 'Comedy or film', 'theater|play|musical|drama'],
    ['film', 'Film', 'Screenings and film festivals', 'Open-air cinema', 'Photo shoots', 'movie|movies|cinema|film & media'],
    ['dance', 'Dance', 'Dance shows, classes, competitions', 'Pantsula battle, ballet', 'Club nights: use nightlife', 'ballet|salsa|pantsula'],
    ['fashion', 'Fashion & Beauty', 'Fashion shows, beauty and pageants', 'Miss Durban', 'All-white parties', 'style|beauty|pageant|fashion & beauty'],
    ['student', 'Student', 'Made for students', 'Fresher\'s ball', 'Any event students may attend', 'students|varsity|campus|freshers'],
    ['kids', 'Kids & Family', 'Made for children', 'Santa\'s grotto', 'Adult events that allow children', 'family|children|kiddies|family & education|kids and family'],
    ['outdoor', 'Outdoor', 'Hikes, beach days, picnics, cruises', 'Sunrise hike, boat cruise', 'A club with an outside area', 'outdoors|adventure|hiking|hike|camping|picnic|cruise|boat|beach|travel & outdoor'],
    ['wellness', 'Wellness', 'Yoga, health and meditation', 'Beach yoga', 'Races: use sport', 'yoga|fitness|health|meditation|health & wellness'],
    ['workshop', 'Workshop & Class', 'Learn something', 'Paint and sip, DJ class', 'Conferences: use business', 'class|course|training|seminar|masterclass|classes'],
    ['business', 'Business', 'Conferences, expos, networking', 'SME expo', 'Social mixers', 'business & industry|conference|networking|expo|corporate|summit'],
    ['tech', 'Tech', 'Technology and gaming', 'Hackathon', 'Tech house', 'technology|gaming|science & technology'],
    ['charity', 'Charity', 'Fundraisers and causes', 'Charity golf day', 'Any event with a sponsor', 'fundraiser|cause|charity & causes'],
    ['ceremonies', 'Ceremonies', 'Weddings, awards, graduations', 'Awards evening', 'Birthday parties: use social', 'ceremony|wedding|weddings|awards|graduation'],
    ['march', 'March', 'Marches and rallies', 'Women\'s Day march', 'Marching bands', 'protest|rally'],
    ['social', 'Social', 'Mixers, galas, birthdays, meet-ups', 'NYE gala, singles mixer', 'Club nights: use nightlife', 'gala|lifestyle|experience|birthday|mixer|meetup|hobbies|hobbies & interests|community'],
    ['other', 'Other', 'Nothing above fits', '', 'When any label above fits', ''],
  ]);

  /* ── Events: how it feels (events.vibes) ── */
  const VIBES = L([
    ['party', 'Party', 'Loud, late and lively', 'Club takeover', 'Seated shows', 'lit|turn up|groove'],
    ['dancing', 'Dancing', 'People come to dance', 'Amapiano night', 'Seated concerts', 'dance floor'],
    ['chill', 'Chill', 'Relaxed, easy pace', 'Sunday jazz', 'Club nights', 'relaxed|laid back|calm|mellow'],
    ['luxury', 'Upmarket', 'Smart, exclusive, VIP', 'All White Affair', 'A high price alone', 'upmarket|upscale|classy|premium|vip'],
    ['dress_up', 'Dress up', 'People dress to a theme', 'All white, masquerade', 'No theme or dress code given', 'themed|dress to impress'],
    ['social', 'Social', 'Easy to meet people', 'Mixer, market', 'Seated theatre', 'meet people'],
    ['romantic', 'Date night', 'Good for two', 'Candlelight concert', 'Big festivals', 'date night|date_night|intimate'],
    ['cultural', 'Cultural', 'Heritage, art or tradition at its heart', 'Heritage Day', 'Any SA event', 'heritage|traditional'],
    ['family', 'Family', 'Children welcome and catered for', 'Carols in the park', '18+ events', 'kids|family friendly'],
    ['active', 'Active', 'You move: run, hike, play', 'parkrun, beach yoga', 'Watching sport', 'fitness|adventure'],
  ]);
  // Vibe chip → the genres that usually have it, for events nobody has given a vibe yet.
  const VIBE_GENRES = {
    party: ['nightlife', 'gqom', 'amapiano', 'house', 'festival', 'student'],
    dancing: ['nightlife', 'gqom', 'amapiano', 'house', 'afrobeats', 'dance'],
    chill: ['jazz', 'wellness', 'outdoor', 'comedy', 'art'],
    luxury: ['nightlife', 'festival', 'food'],
    dress_up: ['nightlife', 'fashion', 'ceremonies'],
    social: ['food', 'market', 'sport', 'comedy', 'ceremonies', 'social'],
    romantic: ['jazz', 'food', 'film', 'theatre'],
    cultural: ['cultural', 'gospel', 'art', 'march', 'charity'],
    family: ['kids', 'market', 'outdoor'],
    active: ['sport', 'outdoor', 'wellness'],
    sport: ['sport'], // home chip "Sport" sits in the vibe row
  };
  // Home chips that cover several genres.
  const CHIP_GENRES = {
    nightlife: ['gqom', 'amapiano', 'house', 'nightlife', 'festival'],
    food: ['food', 'shisanyama', 'market', 'cultural', 'social'],
    student: ['student', 'social', 'outdoor', 'comedy', 'sport', 'cultural'],
  };

  const SETTINGS = L([
    ['indoor', 'Indoor', 'Under a roof', 'Club, theatre', 'Roof only over the stage', 'inside'],
    ['outdoor', 'Outdoor', 'Open air', 'Park, beach, stadium', 'A club with a smoking area', 'outside|open air'],
    ['both', 'Indoor and outdoor', 'Real space in both', 'Shisanyama with a dance floor', 'When unsure: leave it empty', 'mixed'],
  ]);
  const DRESS_CODES = L([
    ['all_white', 'All White', 'White only', 'All White Picnic', '"White" in a name only', 'white'],
    ['all_black', 'All Black', 'Black only', 'All Black party', 'Black Friday', 'black'],
    ['smart_casual', 'Smart Casual', 'Neat, no slops or vests', 'Rooftop bar', '', 'smart'],
    ['formal', 'Formal', 'Suits and gowns', 'Gala, black tie', '', 'black tie|cocktail'],
    ['traditional', 'Traditional', 'Heritage wear', 'Heritage Day', '', 'traditional wear|african'],
    ['themed', 'Themed', 'A costume or theme', 'Masquerade, 90s', '', 'costume|fancy dress|masquerade'],
    ['casual', 'Casual', 'Come as you are', 'Market', 'When no dress code is given: leave it empty', ''],
  ]);
  const AGE_LIMITS = L([
    ['all', 'All ages', 'Everyone', 'Family day', 'When no limit is given: leave it empty', 'all ages|family'],
    ['13+', '13+', '13 and older', '', '', '13'],
    ['16+', '16+', '16 and older', '', '', '16'],
    ['18+', '18+', '18 and older', 'Club night', 'Guessing from the music', '18|no under 18|over 18'],
    ['21+', '21+', '21 and older', '', '', '21|no under 21|over 21'],
    ['25+', '25+', '25 and older', '', '', '25|over 25'],
  ]);
  // Price level is worked out from the cheapest ticket, never guessed (priceLevel below).
  const PRICE_LEVELS = L([
    ['free', 'Free', 'No ticket needed or R0', '', 'Price unknown', ''],
    ['budget', 'Budget', 'Under R100', '', '', ''],
    ['standard', 'Standard', 'R100 to R299', '', '', ''],
    ['premium', 'Premium', 'R300 and up', '', '', ''],
  ]);

  /* ── Businesses ── */
  const BUSINESS_TYPES = L([ // businesses.category
    ['shisanyama', 'Shisanyama', 'Braai spot', 'Eyadini', 'A steakhouse', 'shisa nyama|chisanyama|braai'],
    ['restaurant', 'Restaurant', 'Sit-down meals', 'Cargo Hold', 'Coffee shops', 'food|eatery'],
    ['cafe', 'Café', 'Coffee and light meals', 'Truth Coffee', 'Full restaurants', 'coffee|coffee shop'],
    ['lounge', 'Lounge', 'Seated drinks and music', 'Eve\'s Lounge', 'Dance clubs', ''],
    ['bar', 'Bar', 'Drinks first', 'Joe Cools', 'Dance clubs', 'pub|tavern'],
    ['club', 'Club', 'Dance floor, late night', 'Galaxy', 'Lounges', 'nightclub'],
    ['hotel', 'Hotel', 'Hotel rooms', 'Oyster Box', 'Guest houses', ''],
    ['bnb', 'Guest house / B&B', 'Small stays', 'Beach lodge', 'Hotels', 'guest house|guesthouse|lodge|accommodation|b&b'],
    ['activity', 'Activity', 'Things to do', 'uShaka, go-karts', 'Event venues', 'attraction|experience'],
    ['venue', 'Venue', 'Hosts events, stadiums, malls', 'Moses Mabhida', 'Restaurants', 'events venue|dance_venue|stadium|mall'],
    ['other', 'Other', 'Nothing above fits', '', '', ''],
  ]);
  const BUSINESS_TAGS = L([ // businesses.tags: picked by the owner, or approved by an admin. Never put on by Lumi alone.
    ['date_night', 'Date night', 'Good for two', 'Quiet table, sea view', 'Loud clubs', 'romantic|date'],
    ['group_friendly', 'Good for groups', 'Tables for 8 or more', 'Birthday tables', 'Small cafés', 'groups|group friendly'],
    ['family', 'Family friendly', 'Children welcome and catered for', 'Kids menu, play area', 'Clubs', 'kids|family'],
    ['live_music', 'Live music', 'DJs or bands most weeks', 'Sunday DJ', 'Background music', 'dj|live dj|live band'],
    ['party', 'Party', 'Dancing, late night', 'Weekend DJ till late', 'Restaurants that close early', 'nightlife'],
    ['chill', 'Chill', 'Relaxed, easy pace', 'Sunday lounging', 'Dance clubs', 'relaxed|laid back'],
    ['luxury', 'Upmarket', 'Smart and special', 'Fine dining', 'High prices alone', 'upmarket|upscale|fine dining'],
    ['loud', 'Loud', 'Hard to talk over the music', '', 'Together with Quiet', ''],
    ['quiet', 'Quiet', 'Easy to talk', '', 'Together with Loud', ''],
  ]);
  // Pickup isn't a label: it depends on whether orders are switched on and the place has a menu.
  // Place chips that cover more than one type.
  const PLACE_CHIPS = { restaurant: ['restaurant', 'cafe'], bar: ['bar', 'lounge'], food: ['restaurant', 'shisanyama', 'cafe'],
    drinks: ['bar', 'lounge', 'club'], nightlife: ['club', 'bar', 'lounge'], outdoor: ['venue', 'bar', 'shisanyama', 'activity'] };
  // Any spelling → known tags, at most 5; loud and quiet together cancel out.
  function businessTags(v) {
    const ids = toIds(BUSINESS_TAGS, v || [], 9);
    return (ids.includes('loud') && ids.includes('quiet') ? ids.filter(t => t !== 'loud' && t !== 'quiet') : ids).slice(0, 5);
  }
  // Words in a place's NAME that say what it is
  const TYPE_WORDS = [['shisanyama', /\b(shisa|chisa)[\s-]?nyama\b|\bbraai\b/i], ['cafe', /\bcoffee\b/i], ['bnb', /\b(guest\s?house|b&b|bnb|lodge)\b/i],
    ['hotel', /\bhotel\b/i], ['club', /\bnight\s?club\b/i], ['activity', /\b(casino|marine world|aquarium|theme park|go[\s-]?karts?)\b/i],
    ['venue', /\b(stadium|arena|mall|shopping cent(re|er))\b/i], ['restaurant', /\b(restaurant|osteria|pizzeria)\b/i], ['lounge', /\blounge\b/i], ['cafe', /\bcaf[eé](?!\w)/i]];
  const detectType = name => (TYPE_WORDS.find(([, re]) => re.test(String(name || ''))) || [null])[0];
  /* ── Creators (Drops) ── */
  const CREATOR_NICHES = L([
    ['nightlife', 'Nightlife', 'Clubs and events', '', '', ''], ['food', 'Food', 'Food reviews', '', '', ''],
    ['fashion', 'Fashion', 'Outfits and style', '', '', ''], ['lifestyle', 'Lifestyle', 'Daily life, travel', '', 'When a closer niche fits', ''],
    ['comedy', 'Comedy', 'Skits', '', '', ''], ['music', 'Music & Dance', 'DJs, dancers', '', '', ''],
  ]);
  const CREATOR_STYLES = L([
    ['review', 'Review', 'Honest opinion to camera', '', '', ''], ['cinematic', 'Cinematic', 'Edited visuals', '', '', ''],
    ['vlog', 'Vlog', 'Follows the night', '', '', ''], ['skit', 'Skit', 'Acted', '', '', ''],
  ]);
  const CREATOR_RELIABILITY = L([ // from finished Drops, never from opinion
    ['new', 'New', 'No finished Drop yet', '', '', ''], ['reliable', 'Reliable', 'Finished every Drop on time', '', '', ''],
    ['late', 'Often late', 'Missed a deadline', '', 'One Drop only', ''],
  ]);

  /* ── Leads (admin only: never shown to businesses) ── */
  const LEAD_HEAT = L([
    ['hot', 'Hot', 'Runs events now and can be reached', '', 'No contact details', ''],
    ['warm', 'Warm', 'Active, but not sure they need us', '', '', ''],
    ['cold', 'Cold', 'Quiet or no way to reach them', '', '', ''],
  ]);
  const LEAD_FREQUENCY = L([
    ['weekly', 'Weekly', 'An event most weeks', '', '', ''], ['monthly', 'Monthly', 'One or two a month', '', '', ''],
    ['seasonal', 'Seasonal', 'A few a year', '', '', ''], ['unknown', 'Unknown', 'Can\'t tell', '', '', ''],
  ]);
  const LEAD_TICKETING = L([
    ['quicket', 'Quicket', '', '', '', ''], ['howler', 'Howler', '', '', '', ''], ['webtickets', 'Webtickets', '', '', '', ''], ['other_site', 'Another ticket site', '', 'Ticketpro, Computicket', '', ''],
    ['whatsapp', 'WhatsApp / DM', '', '', '', ''], ['door', 'At the door', '', '', '', ''], ['none', 'Free events', '', '', '', ''],
    ['unknown', 'Unknown', '', '', '', ''],
  ]);
  const LEAD_NEXT = L([ // worked out in lib/lead-labels.js
    ['answer', 'Answer them', 'They replied last', '', '', ''], ['follow_up', 'Follow up', 'Due today, or 5 days without an answer', '', '', ''],
    ['email', 'Send an email', '', '', '', ''], ['whatsapp', 'Send a WhatsApp', '', '', '', ''], ['call', 'Phone them', 'Only a landline', '', '', ''],
    ['dm', 'Send a DM', 'Only a social profile', '', '', ''], ['find_contact', 'Find contact details', '', '', '', ''],
    ['wait', 'Wait for an answer', 'Contacted in the last 5 days', '', '', ''], ['leave', 'Leave them', 'Two messages, no answer', '', '', ''],
    ['stop', "Don't contact", 'They asked us to stop', '', '', ''],
  ]);

  /* ── Things people post, and events that look wrong ── */
  const CONTENT_CHECKS = L([
    ['genuine', 'Genuine', 'A real event or post', '', '', ''],
    ['spam', 'Spam', 'Selling something else, gibberish or a test', 'Forex signals, "test test"', 'Badly written but real events', ''],
    ['unsafe', 'Unsafe', 'Hate, violence, drugs or a scam', '', 'Normal 18+ nightlife', ''],
    ['duplicate', 'Duplicate', 'Already on Pulsefy', '', 'A weekly event on a new date', ''],
    ['wrong_location', 'Wrong location', 'Not where it says', '', '', ''],
    ['finished', 'Finished event', 'The date has passed', '', '', ''],
  ]);

  /* ── Pickup orders ── */
  const ORDER_PREP = L([['quick', 'Quick', 'Under 10 minutes', 'Drinks', '', ''], ['normal', 'Normal', '10 to 30 minutes', 'Plates', '', ''], ['long', 'Long', 'Over 30 minutes', 'Platters', '', '']]);
  const ORDER_RISK = L([['new', 'First order', 'No history', '', '', ''], ['repeat', 'Repeat customer', 'Collected before', '', '', ''], ['no_show', 'No-show risk', 'Missed a pickup before', '', 'One late pickup', '']]);

  /* ── Areas ── */
  const DURBAN_AREAS = L([
    ['umhlanga', 'Umhlanga', 'Umhlanga Rocks, Ridge, Gateway', '', '', 'umhlanga rocks|umhlanga ridge|gateway'],
    ['florida_road', 'Florida Road / Morningside', 'Florida Rd, Windermere', '', '', 'florida rd|florida road|morningside|windermere'],
    ['beachfront', 'Beachfront', 'Golden Mile, North and South Beach', '', '', 'golden mile|north beach|south beach|marine parade|suncoast'],
    ['point', 'Point', 'Point Waterfront, uShaka', '', '', 'point waterfront|point road|ushaka'],
    ['cbd', 'Durban CBD', 'City centre, Wilson\'s Wharf', '', '', 'durban central|city centre'],
    ['berea', 'Berea / Glenwood', 'Berea, Glenwood, Musgrave', '', '', 'berea|glenwood|musgrave'],
    ['stamford_hill', 'Stamford Hill', 'Moses Mabhida, Kings Park', '', '', 'moses mabhida|kings park'],
    ['umlazi', 'Umlazi', '', '', '', ''], ['kwamashu', 'KwaMashu', '', '', '', 'kwa mashu|inanda|ntuzuma'],
    ['chatsworth', 'Chatsworth', '', '', '', ''], ['phoenix', 'Phoenix', '', '', '', ''], ['pinetown', 'Pinetown', '', '', '', 'new germany'],
    ['westville', 'Westville', '', '', '', ''], ['hillcrest', 'Hillcrest', '', '', '', 'kloof|gillitts'],
    ['ballito', 'Ballito', 'Ballito, Salt Rock', '', '', 'salt rock|umdloti'], ['south_coast', 'South Coast', 'Amanzimtoti to Margate', '', '', 'amanzimtoti|margate|scottburgh'],
  ]);

  /* ── Confidence lanes (0 to 1) ── */
  const LANES = { publish: 0.9, review: 0.7 };
  const lane = c => (c >= LANES.publish ? 'auto' : c >= LANES.review ? 'review' : 'held');

  /* ── Words in an event's text that prove a genre. Only clear ones: a wrong hit is worse than none. ── */
  const SPORT_NAME = /\b(soccer|football|futsal|psl|rugby(?! club)|cricket(?! club)|netball|hockey(?! club)|basketball|volleyball|tennis(?! club)|padel|squash(?! club)|golf (day|classic|tournament|open)|marathon|parkrun|park run|fun run|trail run|colou?r run|walk ?[\/&] ?run|run ?[\/&] ?walk|run and walk|\d+ ?km|triathlon|duathlon|cycle tour|cycling|mtb|(fun|tube|road|cycle|bike|boat|green|trail|charity|relay|obstacle|horse|motor|drag) race|race ?day|race meeting|racing|durban july|sevens|boxing(?! day)|mma|fight (league|night)|wrestling|karate|jiu.?jitsu|derby)\b/i;
  const EVIDENCE = {
    amapiano: /\bama-?\s?piano\b|\byanos\b/i, gqom: /\bi?gqom/i, hiphop: /\bhip[\s-]?hop\b|\brap battle\b|\bcypher\b/i,
    house: /\b(deep|soulful|tech)[\s-]?house\b|\bhouse music\b/i, afrohouse: /\bafro[\s-]?(house|tech)\b|\b3[\s-]?step\b/i,
    afrobeats: /\bafro[\s-]?beats?\b/i, electronic: /\b(techno|psy-?trance|trance|drum (and|&|n) bass|dnb|edm)\b/i,
    rnb: /\br\s?(&|n|and)\s?b\b|\bneo[\s-]?soul\b/i, jazz: /\bjazz\b/i, gospel: /\b(gospel|worship|carols)\b/i, kwaito: /\bkwaito\b/i,
    maskandi: /\b(u)?maskh?and[ia]\b/i, reggae: /\b(reggae|dancehall)\b/i, comedy: /\b(comedy|comedian|stand[\s-]?up)\b/i,
    festival: /\bfestival\b/i, shisanyama: /\b(shisa|chisa)[\s-]?nyama\b/i, market: /\b(craft|flea|night|food|farmers'?|christmas) market\b/i,
    food: /\b(wine|gin|beer|whisky|food) (tasting|festival|pairing)\b/i, theatre: /\btheat(re|er) (show|production)\b|\bstage play\b/i,
    film: /\b(film|movie) (screening|night|festival)\b|\bopen[\s-]?air cinema\b/i, wellness: /\b(yoga|pilates|sound bath)\b/i, sport: SPORT_NAME,
    outdoor: /\b(hike|hiking|picnic|boat cruise|beach party)\b/i, business: /\b(conference|networking|expo|summit)\b/i,
    workshop: /\b(workshop|masterclass)\b/i, nightlife: /\b(ladies night|after ?party|club night|all[\s-]black party)\b/i,
  };
  // These words are only proof in the event's NAME ("5 km from the airport" in a description isn't a race).
  const NAME_ONLY = ['sport', 'festival', 'business', 'workshop', 'market', 'outdoor', 'nightlife'];
  const detectGenres = (name, text) => Object.keys(EVIDENCE).filter(id =>
    EVIDENCE[id].test(NAME_ONLY.includes(id) ? String(name || '') : String(name || '') + ' \n ' + String(text || '')));
  function detectAge(text) {
    const m = String(text || '').match(/\b(13|16|18|21|25)\s?\+(?!\s?(?:\d|djs?\b|artists|acts|stalls|vendors|performers|years))|\b(?:no under|over|strictly)[\s-]?(13|16|18|21|25)s?\b/i);
    return m ? (m[1] || m[2]) + '+' : /\ball ages\b/i.test(String(text || '')) ? 'all' : null;
  }
  function detectDress(text) {
    const t = String(text || '');
    if (/\ball[\s-]?white\b|\bdress(ed)?( code)?[:\s]+(in )?(all )?white\b/i.test(t)) return 'all_white';
    if (/\ball[\s-]?black\b|\bdress code[:\s]+(all )?black(?! tie)\b/i.test(t)) return 'all_black';
    if (/\bblack[\s-]tie\b|\bformal (wear|dress|attire)\b|\bdress code[:\s]+formal\b/i.test(t)) return 'formal';
    if (/\bsmart[\s-]casual\b/i.test(t)) return 'smart_casual';
    if (/\bmasquerade\b|\bfancy dress\b|\bcostume party\b/i.test(t)) return 'themed';
    if (/\btraditional (wear|attire|dress)\b/i.test(t)) return 'traditional';
    return null;
  }

  /* ── Any spelling → id ── */
  const key = v => String(v == null ? '' : v).toLowerCase().replace(/[^a-z0-9+]/g, '');
  const indexOf = list => { const m = new Map(); list.forEach(l => [l.id, l.name, ...l.aliases].forEach(w => { const k = key(w); if (k && !m.has(k)) m.set(k, l.id); })); return m; };
  const _ix = new Map();
  function toId(list, v) {
    if (!_ix.has(list)) _ix.set(list, indexOf(list));
    return _ix.get(list).get(key(v)) || null;
  }
  // 'Hip-Hop, gqom' or ['r&b'] → ['hiphop','gqom'] / ['rnb']; unknown words are dropped.
  function toIds(list, v, max) {
    const parts = (Array.isArray(v) ? v : [v]).flatMap(p => (toId(list, p) ? [p] : String(p == null ? '' : p).split(/[,;|/]/)));
    return [...new Set(parts.map(p => toId(list, p)).filter(Boolean))].slice(0, max || 5);
  }
  // events.genre value: 'other' only when nothing else is left.
  function genres(v) {
    const ids = toIds(GENRES, v), real = ids.filter(g => g !== 'other');
    return real.length ? real : ids;
  }
  const nameOf = (list, id) => (list.find(l => l.id === id) || {}).name || '';
  // 'hiphop,rnb' → 'Hip Hop, R&B & Soul' (for showing; unknown text is shown as it is)
  const genreNames = v => genres(v).map(g => nameOf(GENRES, g)).join(', ') || String(v || '');
  function priceLevel(ev) {
    if (!ev) return null;
    if (ev.is_free) return 'free';
    const p = ev.price_min == null || ev.price_min === '' ? NaN : Number(ev.price_min);
    return !Number.isFinite(p) ? null : p <= 0 ? 'free' : p < 100 ? 'budget' : p < 300 ? 'standard' : 'premium';
  }

  return { GENRES, VIBES, VIBE_GENRES, CHIP_GENRES, SETTINGS, DRESS_CODES, AGE_LIMITS, PRICE_LEVELS, BUSINESS_TYPES, BUSINESS_TAGS, PLACE_CHIPS, businessTags, detectType,
    CREATOR_NICHES, CREATOR_STYLES, CREATOR_RELIABILITY, LEAD_HEAT, LEAD_FREQUENCY, LEAD_TICKETING, LEAD_NEXT, CONTENT_CHECKS, ORDER_PREP, ORDER_RISK,
    DURBAN_AREAS, LANES, lane, SPORT_NAME, detectGenres, detectAge, detectDress, key, toId, toIds, genres, genreNames, nameOf, priceLevel };
});
