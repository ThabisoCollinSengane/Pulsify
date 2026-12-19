// Finds a public contact email on a business's or creator's own web page (home page, then its contact
// page): mailto links first, then addresses written in the page. Used by the lead scans (GitHub Actions).
'use strict';

const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// Not a contact address: placeholders, site builders, tracking, image names like logo@2x.png.
const JUNK = /\.(png|jpe?g|gif|webp|svg|css|js)$|example\.|domain\.com|yourdomain|email\.com$|sentry|wixpress|wix\.com|squarespace|godaddy|cloudflare|\.wpengine|@[\d.]+$|^u00|noreply|no-reply|donotreply/i;
const MAX_BYTES = 400000;
// Link-in-bio services: their pages are read, but their own addresses (support@…) are never the person's.
const LINK_HOSTS = /(^|\.)(linktr\.ee|linktree\.com|beacons\.ai|bio\.link|stan\.store|carrd\.co|linkin\.bio|later\.com|hoo\.be|taplink\.cc|komi\.io|snipfeed\.co|msha\.ke|lnk\.bio|solo\.to|campsite\.bio|direct\.me)$/i;
// Only public web hosts: no IP addresses, localhost or internal names (the URLs come from public profiles).
const PUBLIC_HOST = h => /\.[a-z]{2,}$/i.test(h) && !/^\d+(\.\d+){3}$/.test(h) && !h.includes(':') && !/(^|\.)(localhost|local|internal|lan|home)$/i.test(h);

// GET a public page, following up to 3 redirects, each checked.
async function getPage(url, timeoutMs = 8000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    let cur = new URL(url);
    for (let hop = 0; hop < 4; hop++) {
      if (!/^https?:$/.test(cur.protocol) || !PUBLIC_HOST(cur.hostname)) return null;
      const r = await fetch(cur.href, { signal: ctl.signal, redirect: 'manual', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; PulsefyLeadFinder/1.0)', Accept: 'text/html' } });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { cur = new URL(r.headers.get('location'), cur); continue; }
      if (!r.ok || !/html|text/i.test(r.headers.get('content-type') || '')) return null;
      return { html: (await r.text()).slice(0, MAX_BYTES), url: cur.href };
    }
    return null;
  } catch { return null; } finally { clearTimeout(t); }
}

// Best address in the page: one on the site's own domain first, then a mailto, then any.
function pickEmail(html, host) {
  const decoded = html.replace(/&#64;|&#x40;|\[at\]|\(at\)/gi, '@').replace(/%40/g, '@');
  const mailto = [...decoded.matchAll(/mailto:([^"'?<>\s]+)/gi)].map(m => m[1]);
  const all = [...mailto, ...(decoded.match(EMAIL_RE) || [])]
    .map(e => e.trim().replace(/^[.]+|[.]+$/g, '').toLowerCase())
    .filter(e => /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(e) && e.length <= 120 && !JUNK.test(e) && !LINK_HOSTS.test(e.split('@')[1]));
  if (!all.length) return null;
  const base = LINK_HOSTS.test(String(host || '')) ? '' : String(host || '').replace(/^www\./, '');
  return all.find(e => base && e.endsWith('@' + base)) || all[0];
}

// url → email or null. Tries the page, then up to two contact/about links on the same site.
async function emailFromSite(url) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url); } catch { return null; }
  if (/facebook\.com|instagram\.com|tiktok\.com|google\.|wa\.me|whatsapp/i.test(u.hostname)) return null;
  const home = await getPage(u.href);
  if (!home) return null;
  const found = pickEmail(home.html, u.hostname);
  if (found) return found;
  const links = [...home.html.matchAll(/href=["']([^"'#]+)["']/gi)].map(m => m[1])
    .filter(h => /contact|about|book|reserv|enquir|get-in-touch/i.test(h));
  const seen = new Set();
  for (const h of links) {
    let next;
    try { next = new URL(h, home.url); } catch { continue; }
    if (next.hostname.replace(/^www\./, '') !== u.hostname.replace(/^www\./, '') || seen.has(next.pathname)) continue;
    seen.add(next.pathname);
    const p = await getPage(next.href);
    const e = p && pickEmail(p.html, u.hostname);
    if (e) return e;
    if (seen.size >= 2) break;
  }
  return null;
}

module.exports = { emailFromSite, pickEmail };
