// Every email sent to us (lead replies and anyone else), read from the hello@pulsefy.co.za mailbox (cPanel IMAP).
// Read-only: INBOX is opened with EXAMINE (readOnly), nothing is flagged, moved or deleted.
const { ImapFlow } = require('imapflow');
const { simpleParser } = require('mailparser');

const HOST = process.env.IMAP_HOST || process.env.SMTP_HOST;
const PORT = parseInt(process.env.IMAP_PORT || '993');
const USER = process.env.IMAP_USER || process.env.SMTP_USER || 'hello@pulsefy.co.za';
const PASS = process.env.IMAP_PASS || process.env.SMTP_PASS;
const INBOX_CONFIGURED = !!(HOST && PASS);

const MAX_MESSAGES = 50;        // replies parsed per run
const MAX_SCAN     = 500;       // newest envelopes looked at per run
const MAX_SOURCE   = 300000;    // bytes of each message read (text parts come before big attachments)
// Same address shape the Inbox can store (api/admin threadAddr); bounce senders are skipped.
const ADDR_OK = a => a.length <= 120 && /^[^\s@,;<>"']+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(a) && !/^(mailer-daemon|postmaster)@/.test(a);
// The stored Message-ID, or a stable stand-in built from the envelope only (so `known` can match it next time).
const msgId = (env, from, uid) => env.messageId || `${from}|${env.date ? new Date(env.date).toISOString() : uid}`;

// The reply only: everything before the quoted message ("On … wrote:", "> …", "-----Original Message-----").
function replyOnly(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i].trim();
    if (l.startsWith('>')) break;
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(l)) break;
    if (/^On\b.*\bwrote:$/i.test(l)) break;
    // Gmail wraps a long "On …, Pulsefy <hello@…> wrote:" over two lines.
    if (/^On\b/i.test(l) && /\bwrote:$/i.test((lines[i + 1] || '').trim()) && (l + ' ' + lines[i + 1]).length < 250) break;
    out.push(lines[i]);
  }
  const reply = out.join('\n').trim();
  return (reply || String(text || '').trim()).slice(0, 3000);
}

// A short reason that never contains credentials or server replies.
function safeReason(e) {
  if (!e) return 'unknown error';
  if (e.timedOut) return 'it took too long';
  if (e.authenticationFailed) return 'sign-in failed (check IMAP_USER / IMAP_PASS)';
  const c = String(e.code || '');
  if (c === 'ENOTFOUND' || c === 'EAI_AGAIN') return 'mail server not found (check IMAP_HOST)';
  if (c === 'ECONNREFUSED') return 'the mail server refused the connection (check IMAP_HOST / IMAP_PORT)';
  if (/TIMEOUT|ETIMEDOUT/i.test(c)) return 'the mail server took too long to answer';
  if (/CERT|ALTNAME|SELF_SIGNED/i.test(c)) return "the mail server's certificate doesn't match IMAP_HOST";
  return 'connection failed';
}

// addresses: Set of lower-case sender addresses to keep, or null for every sender except ourselves.
// known: Set of Message-IDs already saved (skipped, so older mail is reached on the next check).
// since: Date (default 30 days ago).
// → [{ message_id, from, name, subject, date, text, in_reply_to, references }], newest first, max 50.
async function fetchLeadReplies({ addresses, known, since, timeoutMs = 20000 } = {}) {
  if (!INBOX_CONFIGURED) throw new Error('Inbox not configured');
  if (addresses && !addresses.size) return [];
  const self = String(USER).toLowerCase();
  const sinceDate = since || new Date(Date.now() - 30 * 86400000);
  const client = new ImapFlow({
    host: HOST, port: PORT, secure: true,
    auth: { user: USER, pass: PASS },
    logger: false,
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 10000,
  });
  client.on('error', () => {});   // socket errors also reject the pending call; don't crash the function
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; client.close(); }, timeoutMs);
  const raw = [];
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
      const uids = (await client.search({ since: sinceDate }, { uid: true })) || [];
      if (uids.length) {
        const envs = await client.fetchAll(uids.slice(-MAX_SCAN), { uid: true, envelope: true }, { uid: true });
        const keep = envs
          .filter(m => {
            const raw = m.envelope && m.envelope.from && m.envelope.from[0] && m.envelope.from[0].address;
            const a = raw ? String(raw).toLowerCase() : '';
            if (!a || (known && known.has(msgId(m.envelope, a, m.uid)))) return false;
            return addresses ? addresses.has(a) : a !== self && ADDR_OK(a);
          })
          .sort((a, b) => b.uid - a.uid)
          .slice(0, MAX_MESSAGES);
        if (keep.length) {
          const msgs = await client.fetchAll(keep.map(m => m.uid), { uid: true, envelope: true, source: { maxLength: MAX_SOURCE } }, { uid: true });
          raw.push(...msgs.sort((a, b) => b.uid - a.uid));
        }
      }
    } finally {
      lock.release();
    }
    await client.logout();
  } catch (e) {
    if (timedOut) { const t = new Error('timed out'); t.timedOut = true; throw t; }
    throw e;
  } finally {
    clearTimeout(timer);
    client.close();
  }

  const out = [];
  for (const m of raw) {
    const env = m.envelope || {};
    const from = String(env.from[0].address).toLowerCase();
    let parsed = {};
    try { parsed = m.source ? await simpleParser(m.source, { skipImageLinks: true }) : {}; } catch { parsed = {}; }
    const date = parsed.date || env.date;
    // Threading headers ("<id@host>"), so a reply can be filed into the email thread it answers.
    const refs = Array.isArray(parsed.references) ? parsed.references : parsed.references ? [parsed.references] : [];
    out.push({
      message_id: msgId(env, from, m.uid),
      from,
      name: String(env.from[0].name || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 120) || null,
      subject: String(parsed.subject || env.subject || '(no subject)').slice(0, 300),
      date: date ? new Date(date).toISOString() : null,
      text: replyOnly(parsed.text || ''),
      in_reply_to: String(parsed.inReplyTo || env.inReplyTo || '').slice(0, 300) || null,
      references: refs.map(r => String(r).slice(0, 300)).filter(Boolean).slice(-20),
    });
  }
  return out;
}

module.exports = { fetchLeadReplies, replyOnly, safeReason, INBOX_CONFIGURED };
