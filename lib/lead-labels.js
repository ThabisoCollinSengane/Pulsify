// Labels for a lead: hot/warm/cold, how often they run events, how they sell tickets, and the next step.
// Plain rules over what we already store, worked out each time the leads load, so they're never out of date.
// Admin only: never return these from a route a business or the public can call. Label lists: apps/shared/taxonomy.js.
const T = require('../apps/shared/taxonomy');

const DAY = 86400000;
const PLACES = ['food', 'hotel', 'bnb', 'restaurant', 'business'];   // "every day" and "book a table" there isn't about events

const TICKETING = [
  ['quicket', /\bquicket\b/i], ['howler', /\bhowler\b/i], ['webtickets', /\bweb ?tickets?\b/i],
  ['other_site', /\b(ticketpro|computicket|plankton|ticketmaster|eventbrite|tixr)/i],
  // About tickets or tables: "DM for bookings" on a DJ's page is about hiring them
  ['whatsapp', /\b(tickets?|tables?|seats?|book (now|your)|bookings? (is |are )?essential)\b[^\n]{0,60}(\bwhats ?app\b|\bw\.a|\bdm\b|\binbox\b)|(\bwhats ?app\b|\bdm\b|\binbox\b)[^\n]{0,40}\b(tickets?|tables?|seats?)\b/i],
  ['door', /\bat the (door|gate)\b/i],
  // Not "ladies free, gents R100"
  ['none', /^(?![\s\S]*\bR ?\d{2,})[\s\S]*(\bfree (entry|entrance|event|admission)\b|\b(entry|entrance|admission)( is)? free\b)/i],
];
const DAYNAME = '(mon|tues|wednes|thurs|fri|satur|sun)days?';
const FREQUENCY = [
  ['weekly', new RegExp(`\\b(every|each) (week(end)?|${DAYNAME})\\b|\\bweekly\\b(?! (guide|special|deal))|\\b(fri|satur|sun|thurs|wednes)days\\b`, 'i')],
  ['monthly', new RegExp(`\\bmonthly\\b|\\b(every|once a) month\\b|\\b(first|last) ${DAYNAME} of (the|every|each) month\\b`, 'i')],
  ['seasonal', /\bannual(ly)?\b|\bevery year\b|^[^\n]*\bfest(ival)?\b/i],   // or a festival by its name (the first line)
];
const match = (rules, text) => (rules.find(([, re]) => re.test(text)) || ['unknown'])[0];

/* l: a scraped_leads row. acts: its lead_activities [{type, created_at, summary}]. followups: its open lead_followups [{due_date}]. stopped: their address is on our do-not-email list.
   today: YYYY-MM-DD in South Africa → { heat, frequency, ticketing, next, why } (heat and next are null once they signed up or aren't a fit) */
function leadLabels(l, { acts = [], followups = [], stopped: onList = false, today, now = Date.now() }) {
  const text = [l.name, l.description, l.website].filter(Boolean).join('\n');
  const runsEvents = !PLACES.includes(l.category);
  const frequency = runsEvents ? match(FREQUENCY, text) : 'unknown';
  const ticketing = runsEvents ? match(TICKETING, text) : 'unknown';
  if (l.status === 'converted' || l.status === 'ignored') return { heat: null, frequency, ticketing, next: null, why: '' };

  const last = (...types) => Math.max(0, ...acts.filter(a => types.includes(a.type)).map(a => Date.parse(a.created_at) || 0));
  // Bulk email also logs the ones that never went out as email_sent ("Email skipped …", "Email failed …")
  acts = acts.filter(a => !(a.type === 'email_sent' && /^Email (skipped|failed)/.test(a.summary || '')));
  const sent = last('email_sent', 'whatsapp_sent'), sentCount = acts.filter(a => ['email_sent', 'whatsapp_sent'].includes(a.type)).length;
  const replied = last('email_reply');
  const stopped = onList || acts.some(a => a.type === 'unsubscribed');

  const ago = l.event_date ? Math.round((Date.parse(today) - Date.parse(String(l.event_date).slice(0, 10))) / DAY) : null;
  const eventNow = ago !== null && ago <= 30, regular = runsEvents && ['weekly', 'monthly'].includes(frequency);
  const social = l.instagram || l.tiktok || l.facebook;
  const seen = ['instagram', 'tiktok', 'facebook'].includes(l.source) && now - Date.parse(l.created_at) < 60 * DAY;   // the scan only finds recent posts
  const reach = l.email || l.phone;
  const noAnswer = !replied && sentCount >= 2 && now - sent > 5 * DAY;

  const why = [];
  if (replied) why.push('They answered us');
  if (eventNow) why.push(ago < 0 ? 'Event coming up' : ago === 0 ? 'Event today' : 'Had an event in the last 30 days');
  else if (regular) why.push('Runs events regularly');
  else if (seen) why.push('Posted recently');
  else why.push('No recent posts or events seen');
  why.push(reach ? `has ${[l.email && 'an email', l.phone && 'a phone number'].filter(Boolean).join(' and ')}` : social ? 'only reachable by DM' : 'no way to reach them');
  if (noAnswer) why.push(`no answer to ${sentCount} messages`);
  if (stopped) why.push('asked us to stop');

  const heat = stopped || noAnswer ? 'cold' : replied || (reach && (eventNow || regular)) ? 'hot' : (reach || social) && (eventNow || regular || seen) ? 'warm' : 'cold';

  const due = followups.map(f => String(f.due_date)).sort()[0];
  const contactedAt = sent || (l.status === 'contacted' ? last('status_changed') || Date.parse(l.updated_at) || 0 : 0);
  const next = stopped ? 'stop'
    : replied > sent ? 'answer'
    : due ? (due <= today ? 'follow_up' : 'wait')
    : noAnswer ? 'leave'
    : contactedAt ? (now - contactedAt < 5 * DAY ? 'wait' : 'follow_up')
    : l.email ? 'email'
    : /^(\+?27|0)[678]\d{8}$/.test(String(l.phone || '').replace(/[^\d+]/g, '')) ? 'whatsapp'
    : l.phone ? 'call'
    : social ? 'dm' : 'find_contact';
  return { heat, frequency, ticketing, next, why: why.join(', ') };
}

module.exports = { leadLabels };
