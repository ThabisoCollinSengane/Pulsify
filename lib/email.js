const nodemailer = require('nodemailer');
const crypto     = require('crypto');

const SMTP_HOST = process.env.SMTP_HOST;
const SMTP_PORT = parseInt(process.env.SMTP_PORT || '465');
const SMTP_USER = process.env.SMTP_USER || 'hello@pulsefy.co.za';
const SMTP_PASS = process.env.SMTP_PASS;
const FROM_NAME = 'Pulsefy';
const FROM_ADDR = SMTP_USER;
const APP_URL   = process.env.APP_URL || 'https://pulsify.vercel.app';
const PUBLIC_URL = process.env.PUBLIC_URL || 'https://pulsefy.co.za';
const REPLY_TO   = process.env.REPLY_TO || 'hello@pulsefy.co.za';
const YEAR      = new Date().getFullYear();

// Resend is preferred when configured — cPanel/shared-host SMTP silently drops
// mail (accepts the handshake, never delivers). Resend with a verified domain
// delivers reliably. Falls back to SMTP only if RESEND_API_KEY is absent.
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM    = process.env.RESEND_FROM || `${FROM_NAME} <${FROM_ADDR}>`;

// One-click unsubscribe token — HMAC of the lowercased email so the unsubscribe
// endpoint can verify the link without a DB lookup. Shared with api/admin.
const UNSUB_SECRET = process.env.UNSUB_SECRET || RESEND_API_KEY || 'pulsefy-unsub-fallback';
function unsubToken(email) {
  return crypto.createHmac('sha256', UNSUB_SECRET).update(String(email || '').toLowerCase()).digest('hex').slice(0, 24);
}
function unsubUrl(email) {
  return `${PUBLIC_URL}/api/unsubscribe?e=${encodeURIComponent(email)}&t=${unsubToken(email)}`;
}
// List-Unsubscribe headers — marketing email ONLY. Gmail/Outlook surface a
// native "Unsubscribe" link and trust the sender far more, which keeps mail
// out of spam. Never add these to transactional mail (tickets/password/orders).
function marketingHeaders(email) {
  const url = unsubUrl(email);
  return {
    'List-Unsubscribe': `<${url}>, <mailto:unsubscribe@pulsefy.co.za?subject=unsubscribe>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  };
}

function transport() {
  return nodemailer.createTransport({
    host:   SMTP_HOST,
    port:   SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth:   { user: SMTP_USER, pass: SMTP_PASS },
    tls:    { rejectUnauthorized: false },
  });
}

// Single delivery path for every email. Returns true only if the provider
// actually accepted the message (Resend 2xx, or SMTP without throwing).
// opts: { headers?: object, replyTo?: string, messageId?, inReplyTo?, references?: string[] }
// (the last three only for email threads: sendThreadEmail)
async function deliver(to, subject, html, opts = {}) {
  const { headers, replyTo = REPLY_TO, messageId, inReplyTo, references } = opts;
  const refs = Array.isArray(references) && references.length ? references : undefined;
  if (RESEND_API_KEY) {
    try {
      const payload = { from: RESEND_FROM, to: [to], subject, html, reply_to: replyTo };
      const h = { ...(headers || {}) };
      if (messageId) h['Message-ID'] = messageId;
      if (inReplyTo) h['In-Reply-To'] = inReplyTo;
      if (refs) h['References'] = refs.join(' ');
      if (Object.keys(h).length) payload.headers = h;
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (r.ok) { console.log('[email] resend sent:', subject, '->', to); return true; }
      console.error('[email] resend rejected:', r.status, await r.text());
      return false;
    } catch (e) {
      console.error('[email] resend error:', e.message);
      return false;
    }
  }
  if (SMTP_HOST && SMTP_PASS) {
    try {
      const mail = { from: `${FROM_NAME} <${FROM_ADDR}>`, to, subject, html, replyTo, headers };
      if (messageId) mail.messageId = messageId;
      if (inReplyTo) mail.inReplyTo = inReplyTo;
      if (refs) mail.references = refs;
      await transport().sendMail(mail);
      console.log('[email] smtp sent:', subject, '->', to);
      return true;
    } catch (e) {
      console.error('[email] smtp failed:', e.message);
      return false;
    }
  }
  console.log('[email] no provider configured — skipping:', subject, '->', to);
  return false;
}

const EMAIL_CONFIGURED = !!(RESEND_API_KEY || (SMTP_HOST && SMTP_PASS));
// ─── Look ─────────────────────────────────────────────────────────────────────
// One calm palette for every email: a dark Pulsefy header, a white card and a
// single orange accent. No neon colours: they read as shouting on a phone.
const C = {
  page:   '#F3F1F7',  // behind the card
  card:   '#FFFFFF',
  line:   '#E7E3EE',
  soft:   '#F7F5FB',  // info boxes inside the card
  head:   '#160C32',  // header band
  h:      '#1B1530',  // headings, values
  body:   '#4A4560',  // running text
  mu:     '#7A7590',  // labels, footer
  accent: '#D9480F',  // buttons, the ◉ mark (white text on it stays readable)
  ok:     '#1E6B3A', okBg:   '#EEF8F1', okLine:   '#CFE9D8',
  warn:   '#9F1D35', warnBg: '#FCEFF1', warnLine: '#F3CFD6',
  wa:     '#128C4A',  // WhatsApp link (the brand green is unreadable on white)
};
const FONT = "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Arial,Helvetica,sans-serif";

// Stops iOS Mail / Gmail turning refs, dates and numbers into blue links.
const HEAD_EXTRA = `<meta name="format-detection" content="telephone=no,date=no,address=no,email=no,url=no"/>
<meta name="color-scheme" content="light"/>
<meta name="supported-color-schemes" content="light"/>
<style>
  a[x-apple-data-detectors], .nolink a { color: inherit !important; text-decoration: none !important; font: inherit !important; }
  u + #body a { color: inherit; text-decoration: none; }
  @media (max-width: 480px) { .pad { padding: 24px 20px !important; } }
</style>`;

// Shared page frame. note = the line under the footer saying why this email came.
function shell(body, { tagline = '', note = 'This email was sent because you have a Pulsefy account.' } = {}) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1.0"/>
<meta http-equiv="X-UA-Compatible" content="IE=edge"/>
${HEAD_EXTRA}
<title>Pulsefy</title>
</head>
<body id="body" style="margin:0;padding:0;background:${C.page};font-family:${FONT};color:${C.body};-webkit-font-smoothing:antialiased">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.page};padding:32px 12px">
  <tr><td align="center">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px">

      <tr><td style="background:${C.head};border-radius:16px 16px 0 0;padding:22px 28px">
        <span style="font-size:20px;font-weight:800;letter-spacing:-.5px;color:${C.accent}">◉</span>
        <span style="font-size:20px;font-weight:800;letter-spacing:-.5px;color:#FFFFFF"> Pulsefy</span>
        ${tagline ? `<div style="padding-top:4px;font-size:12px;color:#B9B2CE">${tagline}</div>` : ''}
      </td></tr>

      <tr><td class="pad" style="background:${C.card};border:1px solid ${C.line};border-top:none;border-radius:0 0 16px 16px;padding:32px 28px">
        ${body}
      </td></tr>

      <tr><td style="padding:24px 8px 0;text-align:center;font-size:12px;color:${C.mu};line-height:1.7">
        <p style="margin:0">Pulsefy · South Africa</p>
        <p style="margin:2px 0 0">${note ? note + ' ' : ''}<a href="${PUBLIC_URL}" style="color:${C.mu};text-decoration:underline">pulsefy.co.za</a></p>
      </td></tr>

    </table>
  </td></tr>
</table>
</body>
</html>`;
}

function layout(body, opts) { return shell(body, opts); }
function bannerLayout(body, tagline) { return shell(body, { tagline: tagline || '' }); }

// Templates used to wrap content in card(); the shell already is the card.
function card(content) { return content; }

function btn(href, label) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:24px">
    <tr><td style="background:${C.accent};border-radius:10px">
      <a href="${href}" style="display:inline-block;padding:13px 26px;font-size:15px;font-weight:700;color:#FFFFFF;text-decoration:none;border-radius:10px;font-family:${FONT}">${label}</a>
    </td></tr>
  </table>`;
}

function h1(text) {
  return `<h1 style="margin:0 0 10px;font-size:22px;font-weight:800;color:${C.h};line-height:1.3">${text}</h1>`;
}
function para(html) {
  return `<p style="margin:0 0 16px;font-size:15px;color:${C.body};line-height:1.65">${html}</p>`;
}
function note(html, tone) {
  const t = tone === 'ok' ? [C.okBg, C.okLine, C.ok] : tone === 'warn' ? [C.warnBg, C.warnLine, C.warn] : [C.soft, C.line, C.h];
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 8px">
    <tr><td style="background:${t[0]};border:1px solid ${t[1]};border-radius:10px;padding:14px 16px;font-size:14px;color:${t[2]};line-height:1.6">${html}</td></tr>
  </table>`;
}
function hr() { return `<hr style="border:none;border-top:1px solid ${C.line};margin:24px 0 16px"/>`; }
function small(html) { return `<p style="margin:0;font-size:13px;color:${C.mu};line-height:1.7">${html}</p>`; }
const WA = `<a href="https://wa.me/27679132678" style="color:${C.wa};font-weight:700;text-decoration:none">WhatsApp 067 913 2678</a>`;

// Label/value rows (ticket and order details)
function rows(list) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.soft};border:1px solid ${C.line};border-radius:12px;margin:8px 0 4px">
    ${list.filter(Boolean).map(([k, v], i) => `<tr>
      <td style="padding:12px 16px;${i ? `border-top:1px solid ${C.line};` : ''}font-size:13px;color:${C.mu};white-space:nowrap;vertical-align:top">${k}</td>
      <td align="right" style="padding:12px 16px;${i ? `border-top:1px solid ${C.line};` : ''}font-size:14px;font-weight:700;color:${C.h};vertical-align:top">${v}</td>
    </tr>`).join('')}
  </table>`;
}

// A booking/order ref in short <span> runs so mail apps don't see a phone
// number in it (Gmail made "1796888349330" a blue link). Copies as plain text.
function refHtml(ref) {
  const s = String(ref || '');
  let out = '';
  for (let i = 0; i < s.length; i += 4) out += `<span>${escapeHtml(s.slice(i, i + 4))}</span>`;
  return `<span class="nolink" style="font-family:ui-monospace,Menlo,Consolas,monospace;letter-spacing:.02em;color:${C.h}">${out}</span>`;
}

// ─── Templates ────────────────────────────────────────────────────────────────
function firstName(displayName) { return escapeHtml((displayName || 'there').split(' ')[0]); }

function welcomeHtml(displayName) {
  const name = firstName(displayName);
  const tile = t => `<td width="50%" style="padding:12px 14px;background:${C.soft};border:1px solid ${C.line};border-radius:10px;font-size:14px;color:${C.h};font-weight:700">${t}</td>`;
  return bannerLayout(`
    ${h1(`Welcome to Pulsefy, ${name}`)}
    ${para("You're in. Pulsefy shows you what's on in South Africa: events, places to go and what your friends are up to.")}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-bottom:4px">
      <tr>${tile('🎟 Find events')}<td width="10"></td>${tile('🗺 Explore the map')}</tr>
      <tr><td colspan="3" height="10"></td></tr>
      <tr>${tile('👥 Join a squad')}<td width="10"></td>${tile('📸 Follow organisers')}</tr>
    </table>
    ${btn(PUBLIC_URL, 'Open Pulsefy')}
    ${hr()}
    ${small(`<strong style="color:${C.h}">Tip:</strong> add your city to your profile to see events near you first.<br/>Questions? Reply to this email. We read every one.`)}
  `);
}

function verifApprovedHtml(displayName) {
  const name = firstName(displayName);
  return bannerLayout(`
    ${h1(`You're verified, ${name}`)}
    ${para('We checked your identity and approved it. A verified badge now shows on your Pulsefy profile.')}
    ${note('Your events and posts now get more visibility across Pulsefy.', 'ok')}
    ${btn(PUBLIC_URL + '/?tab=me', 'View your profile')}
  `);
}

function verifRejectedHtml(displayName, notes) {
  const name = firstName(displayName);
  return layout(`
    ${h1(`Verification update, ${name}`)}
    ${para("Thanks for applying for verification on Pulsefy. This time we couldn't approve it.")}
    ${notes ? note(`<strong>Reason:</strong> ${escapeHtml(notes)}`, 'warn') : ''}
    ${para("You're welcome to apply again after updating your profile and documents. Questions? Just reply to this email.")}
    ${btn(`${APP_URL}/?tab=settings`, 'Apply again')}
  `);
}

// ─── Send helper ──────────────────────────────────────────────────────────────
async function send(to, subject, html) {
  await deliver(to, subject, html);
}

// ─── Public API ───────────────────────────────────────────────────────────────
async function sendWelcomeEmail(to, displayName) {
  await send(to, 'Welcome to Pulsefy 🎉', welcomeHtml(displayName));
}

async function sendVerifApprovedEmail(to, displayName) {
  await send(to, "You're Verified on Pulsefy ✓", verifApprovedHtml(displayName));
}

async function sendVerifRejectedEmail(to, displayName, notes) {
  await send(to, 'Your Pulsefy Verification Update', verifRejectedHtml(displayName, notes));
}

function paymentConfirmHtml(displayName, amountCents, type) {
  const name = firstName(displayName);
  const labels = {
    ticket:                   'Ticket Purchase',
    subscription_organizer:   'Organizer Premium Plan',
    subscription_business:    'Business Premium Plan',
    promotion:                'Event Promotion',
  };
  const label = labels[type] || 'Payment';
  const amt   = `R${(amountCents / 100).toFixed(2)}`;
  return layout(`
    ${h1('Payment confirmed')}
    ${para(`Hi ${name}, we received your payment. Here's your summary:`)}
    ${rows([[label, amt]])}
    ${btn(APP_URL, 'Open Pulsefy')}
  `);
}

async function sendPaymentConfirmEmail(to, displayName, amountCents, type) {
  await send(to, `Payment Confirmed — R${(amountCents / 100).toFixed(2)}`, paymentConfirmHtml(displayName, amountCents, type));
}

// ─── Ticket email ─────────────────────────────────────────────────────────────
function ticketHtml(buyerName, eventName, eventDate, venueName, venueCity, bookingRef, tierName, quantity, totalPaid, isFree, qrData) {
  const qty        = Number(quantity) || 1;
  const priceLabel = isFree ? 'Free' : `R${Number(totalPaid).toFixed(2)}`;
  const dateLabel  = eventDate ? new Date(eventDate).toLocaleDateString('en-ZA', { weekday:'long', year:'numeric', month:'long', day:'numeric', timeZone:'Africa/Johannesburg' }) : '';
  // Black on white: every door scanner reads it, also with the phone brightness down.
  const qrUrl      = `https://api.qrserver.com/v1/create-qr-code/?size=440x440&data=${encodeURIComponent(qrData)}&bgcolor=ffffff&color=000000&margin=1`;
  const venue      = [venueName, venueCity].filter(Boolean).join(', ');
  const ticketUrl  = `${PUBLIC_URL}/?tab=tickets&ref=${encodeURIComponent(bookingRef || '')}`;
  return layout(`
    <p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${C.accent}">You're going</p>
    ${h1(escapeHtml(eventName) || 'Your event')}
    ${para(`Hi ${escapeHtml(buyerName) || 'there'}, your spot is confirmed. Show the QR code below at the door.`)}

    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 16px">
      <tr><td align="center" style="background:${C.soft};border:1px solid ${C.line};border-radius:14px;padding:20px 12px">
        <img src="${qrUrl}" width="220" height="220" alt="Ticket QR code" style="display:block;width:220px;height:220px;border:8px solid #FFFFFF;border-radius:8px;background:#FFFFFF"/>
        <div style="padding-top:10px;font-size:13px;color:${C.mu}">Ref ${refHtml(bookingRef)}</div>
      </td></tr>
    </table>

    ${rows([
      dateLabel && ['Date', escapeHtml(dateLabel)],
      venue && ['Venue', escapeHtml(venue)],
      ['Tickets', tierName ? `${escapeHtml(tierName)} × ${qty}` : `${qty} ticket${qty > 1 ? 's' : ''}`],
      ['Price', priceLabel],
    ])}

    ${btn(ticketUrl, 'Open my ticket in Pulsefy')}
    ${hr()}
    ${small('Tip: take a screenshot of the QR code in case you have no signal at the venue.')}
  `, { note: "You're getting this because you RSVP'd on Pulsefy." });
}

async function sendTicketEmail(to, buyerName, eventName, eventDate, venueName, venueCity, bookingRef, tierName, quantity, totalPaid, isFree, qrData) {
  await send(to, `🎟 Your ticket for ${eventName}`, ticketHtml(buyerName, eventName, eventDate, venueName, venueCity, bookingRef, tierName, quantity, totalPaid, isFree, qrData));
}

// ─── Lead outreach email (CRM bulk send) ──────────────────────────────────────
function escapeHtml(s) {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
function leadHtml(bodyText) {
  const safe = escapeHtml(bodyText).replace(/\n/g, '<br/>');
  const tile = (ico, t) => `<td width="33%" style="padding:14px 8px;background:${C.soft};border:1px solid ${C.line};border-radius:10px;text-align:center">
      <div style="font-size:20px;line-height:1;margin-bottom:6px">${ico}</div>
      <div style="font-size:12px;font-weight:700;color:${C.h}">${t}</div>
    </td>`;
  return shell(`
    <p style="margin:0 0 24px;font-size:15px;color:${C.body};line-height:1.75">${safe}</p>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
      <tr>${tile('🆓', 'List for free')}<td width="6"></td>${tile('📍', 'Reach KZN')}<td width="6"></td>${tile('🎟️', 'Free RSVPs')}</tr>
    </table>
    ${btn(`${APP_URL}/?utm_source=crm&utm_medium=email&ref=signup`, 'Create your free account')}
    ${hr()}
    ${small(`Need help getting set up? ${WA}`)}
  `, { tagline: "South Africa&#39;s event &amp; entertainment platform", note: '' });
}

// Returns true only if the provider accepted the message, false otherwise.
async function sendLeadEmail(to, subject, bodyText) {
  // Lead/CRM outreach is marketing — include one-click unsubscribe.
  return deliver(to, subject, leadHtml(bodyText), { headers: marketingHeaders(to) });
}

// ─── Email thread message (/leads Inbox: one person, a conversation) ─────────
// Plain text in the Pulsefy frame (no sign-up tiles: it can be an answer). Our own Message-ID so
// their reply can be filed into the thread; In-Reply-To / References when answering. Same
// one-click unsubscribe headers as sendLeadEmail. → { ok, message_id }.
function threadHtml(bodyText) {
  const safe = escapeHtml(bodyText).replace(/\n/g, '<br/>');
  // Every thread email carries a visible opt-out (POPIA/ECTA), whatever the template says
  return shell(`<p style="margin:0;font-size:15px;color:${C.body};line-height:1.75">${safe}</p>`, { note: "Don't want emails from Pulsefy? Reply STOP and we won't email you again." });
}
async function sendThreadEmail(to, subject, bodyText, { inReplyTo, references } = {}) {
  const message_id = `<${crypto.randomUUID()}@pulsefy.co.za>`;
  const ok = await deliver(to, subject, threadHtml(bodyText), {
    headers: marketingHeaders(to), messageId: message_id,
    inReplyTo: /^<[^<>\s]+>$/.test(inReplyTo || '') ? inReplyTo : undefined,
    references: (Array.isArray(references) ? references : []).filter(r => /^<[^<>\s]+>$/.test(r)).slice(-20),
  });
  return { ok, message_id };
}

// ─── Food / pickup order confirmation ─────────────────────────────────────────
function orderHtml(customerName, businessName, orderRef, items, total, pickupTime) {
  const lines = (Array.isArray(items) ? items : []).map(it => {
    const name = escapeHtml(it.name || it.title || 'Item');
    const qty  = it.qty || it.quantity || 1;
    const price = it.price != null ? `R${Number(it.price).toFixed(2)}` : '';
    return [`${name} × ${qty}`, price];
  });
  return layout(`
    ${h1('Order confirmed')}
    ${para(`Hi ${escapeHtml(customerName) || 'there'}, your order at <strong style="color:${C.h}">${escapeHtml(businessName) || 'the venue'}</strong> is in.`)}
    ${rows([
      ...lines,
      ['Total', `R${Number(total || 0).toFixed(2)}`],
      pickupTime && ['Pickup', escapeHtml(pickupTime)],
      ['Ref', refHtml(orderRef)],
    ])}
    ${para('Show this reference when you collect your order.')}
    ${btn(APP_URL + '/?tab=tickets', 'View my orders')}
  `);
}

async function sendOrderEmail(to, customerName, businessName, orderRef, items, total, pickupTime) {
  return deliver(to, `🍔 Order confirmed — ${businessName || 'Pulsefy'} (${orderRef})`,
    orderHtml(customerName, businessName, orderRef, items, total, pickupTime));
}

// ─── Marketing blast (promotions / trending events) ───────────────────────────
function marketingBodyHtml(headline, bodyText, ctaLabel, ctaUrl, unsub) {
  const safe = escapeHtml(bodyText).replace(/\n/g, '<br/>');
  return layout(`
    ${headline ? h1(escapeHtml(headline)) : ''}
    <p style="margin:0;font-size:15px;color:${C.body};line-height:1.7">${safe}</p>
    ${ctaUrl ? btn(ctaUrl, ctaLabel || 'Open Pulsefy') : btn(APP_URL, 'Open Pulsefy')}
    ${hr()}
    ${small(`<a href="${unsub}" style="color:${C.mu};text-decoration:underline">Unsubscribe from Pulsefy promotional emails</a>`)}
  `);
}

// Marketing email — always carries one-click unsubscribe headers + an in-body
// unsubscribe link (POPIA). Returns true only if the provider accepted it.
async function sendMarketingEmail(to, subject, headline, bodyText, ctaLabel, ctaUrl) {
  const html = marketingBodyHtml(headline, bodyText, ctaLabel, ctaUrl, unsubUrl(to));
  return deliver(to, subject, html, { headers: marketingHeaders(to) });
}

function eventApprovedHtml(displayName, eventName) {
  const name = firstName(displayName);
  return bannerLayout(`
    ${h1(`Your event is live, ${name}`)}
    ${para(`<strong style="color:${C.h}">${escapeHtml(eventName)}</strong> has been approved by the Pulsefy team. It now shows on the map and in the feed.`)}
    ${note('Share the event link with your audience so more people find it.', 'ok')}
    ${btn(`${APP_URL}/organizer`, 'Open your dashboard')}
  `);
}

function eventRejectedHtml(displayName, eventName) {
  const name = firstName(displayName);
  return layout(`
    ${h1(`Event not approved, ${name}`)}
    ${para(`We couldn't approve <strong style="color:${C.h}">${escapeHtml(eventName)}</strong>. This is usually because of missing details or content that doesn't meet our guidelines.`)}
    ${note('Please post it again with the full venue, the right date and a clear description. Reply to this email if you need help.', 'warn')}
    ${btn(`${APP_URL}/organizer`, 'Post it again')}
  `);
}

async function sendEventApprovedEmail(to, displayName, eventName) {
  return deliver(to, `✅ Your event is live on Pulsefy: ${eventName}`, eventApprovedHtml(displayName, eventName));
}

async function sendEventRejectedEmail(to, displayName, eventName) {
  return deliver(to, `Your event submission: ${eventName}`, eventRejectedHtml(displayName, eventName));
}

// To everyone holding a free ticket when an event is cancelled
async function sendEventCancelledEmail(to, displayName, eventName, day) {
  return deliver(to, `Cancelled: ${eventName}`, layout(`
    ${h1('This event is cancelled')}
    ${para(`Hi ${firstName(displayName)},`)}
    ${para(`<strong style="color:${C.h}">${escapeHtml(eventName)}</strong>${day ? ' on ' + escapeHtml(day) : ''} won't go ahead, so your free ticket is no longer valid.`)}
    ${btn(PUBLIC_URL, 'See what else is on')}
  `));
}

// ─── Drops (creator / business / organiser updates) ───────────────────────────
// Service email about a Drop the person is part of. Never names or contacts the other side.
function dropHtml(displayName, title, body, url, cta) {
  return bannerLayout(`
    ${h1(escapeHtml(title))}
    ${para(`Hi ${firstName(displayName)},`)}
    ${para(escapeHtml(body))}
    ${btn(PUBLIC_URL + url, cta)}
    ${hr()}
    ${small('All Drops are managed through Pulsefy. Please do not contact each other directly — Pulsefy will coordinate everything.<br/>Questions? Reply to this email.')}
  `);
}
async function sendDropEmail(to, displayName, title, body, url, cta) {
  if (!/^\/[A-Za-z0-9/_#?=&.-]*$/.test(url || '')) url = '/';
  return deliver(to, `${title} · Pulsefy Drops`, dropHtml(displayName, title, body, url, cta || 'Open Pulsefy'));
}

// ─── Claim-link email (lead outreach → signup) ────────────────────────────────
function claimLinkHtml(businessName, claimUrl) {
  const biz = escapeHtml(businessName || 'your business');
  return bannerLayout(`
    ${h1('Your listing on Pulsefy is ready to claim')}
    ${para(`Hi there! We've kept a spot for <strong style="color:${C.h}">${biz}</strong> on Pulsefy, South Africa's event &amp; entertainment platform. Create a free account to take over your page, add your events and get discovered.`)}
    ${note('✅ Free to join &nbsp;·&nbsp; 📍 On our live map &nbsp;·&nbsp; 🎟 Post your events')}
    ${btn(claimUrl, 'Claim your free listing')}
    ${hr()}
    ${small(`Or copy this link: <a href="${claimUrl}" style="color:${C.h};word-break:break-all">${claimUrl}</a><br/>Need help? ${WA}`)}
  `, 'South Africa&#39;s event &amp; entertainment platform');
}

async function sendClaimLinkEmail(to, businessName, claimUrl) {
  return deliver(to, `${businessName || 'Your listing'} on Pulsefy — claim your free page`, claimLinkHtml(businessName, claimUrl), { headers: marketingHeaders(to) });
}

// ─── Onboarding nudge emails (day-2 and day-7) ───────────────────────────────
function nudgeDay2Html(displayName, role) {
  const name = firstName(displayName);
  const isOrg = role === 'organizer';
  const steps = isOrg
    ? [['🎨', 'Complete your profile', 'Add your photo and bio so fans can find you', '/?tab=settings'],
       ['🎟', 'Create your first event', 'It takes under 3 minutes', '/organizer'],
       ['📢', 'Share your event link', 'Post it to your socials and watch the RSVPs come in', '/organizer']]
    : [['🎨', 'Complete your profile', 'Add your logo, hours and description', '/?tab=settings'],
       ['📍', 'Go live on the map', 'Get found by locals looking for spots like yours', '/business'],
       ['🍽', 'Add your menu', 'Let customers see your menu in the app', '/business']];
  const list = steps.map(([icon, title, desc], i) =>
    `<tr><td style="padding:12px 0;${i ? `border-top:1px solid ${C.line};` : ''}">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
        <td width="32" style="font-size:20px;vertical-align:top">${icon}</td>
        <td style="vertical-align:top;padding-left:10px">
          <div style="font-size:14px;font-weight:700;color:${C.h}">${title}</div>
          <div style="font-size:13px;color:${C.mu};margin-top:2px">${desc}</div>
        </td>
      </tr></table>
    </td></tr>`
  ).join('');
  return bannerLayout(`
    ${h1(`Hey ${name}, ready to go live?`)}
    ${para('You joined Pulsefy 2 days ago. Here are 3 steps to get set up and start getting discovered:')}
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${list}</table>
    ${btn(`${PUBLIC_URL}${isOrg ? '/organizer' : '/business'}`, isOrg ? 'Open organiser dashboard' : 'Open business dashboard')}
    ${hr()}
    ${small(`Need a hand? Reply to this email or ${WA}. We're here to help.`)}
  `);
}

function nudgeDay7Html(displayName, role) {
  const name = firstName(displayName);
  const isOrg = role === 'organizer';
  return bannerLayout(`
    ${h1(`It's been a week, ${name}. Let's make it count`)}
    ${para(isOrg
      ? 'You signed up on Pulsefy a week ago. Organisers who list their first event early get seen by more people in their first month.'
      : 'You signed up on Pulsefy a week ago. Businesses with a complete listing get far more taps on the map than empty ones.')}
    ${note(isOrg
      ? '🎟 Your first event is free to list and takes about 3 minutes.'
      : '📍 Your business listing is free, takes about 5 minutes and puts you on our live map.')}
    ${btn(`${PUBLIC_URL}${isOrg ? '/organizer' : '/business'}`, isOrg ? 'List your first event' : 'Complete your listing')}
    ${hr()}
    ${small(`Questions? ${WA} and Thabiso will get back to you personally.`)}
  `);
}

async function sendNudgeDay2Email(to, displayName, role) {
  const label = role === 'organizer' ? 'organiser' : 'business';
  return deliver(to, `Hey ${(displayName||'').split(' ')[0] || 'there'} — 3 steps to go live on Pulsefy`, nudgeDay2Html(displayName, role));
}

async function sendNudgeDay7Email(to, displayName, role) {
  return deliver(to, `One week on Pulsefy — let's get you live`, nudgeDay7Html(displayName, role));
}

module.exports = {
  sendWelcomeEmail, sendVerifApprovedEmail, sendVerifRejectedEmail,
  sendPaymentConfirmEmail, sendTicketEmail, sendLeadEmail, sendThreadEmail,
  sendOrderEmail, sendMarketingEmail, sendEventApprovedEmail, sendEventRejectedEmail,
  sendClaimLinkEmail, sendNudgeDay2Email, sendNudgeDay7Email, sendDropEmail, sendEventCancelledEmail,
  unsubToken, EMAIL_CONFIGURED,
};
