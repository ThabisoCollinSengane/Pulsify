/* Poster maker (admin 🎨 Posters tab). Loaded by apps/admin/index.html; switchTab calls loadPosterEvents().
   Events come from the public GET /api/events (approved, upcoming DB events) + GET /api/events/:id (tiers).
   Everything is drawn on one <canvas>; event text only ever goes through canvas or textContent.
   Copy rules: prices are information only ("FREE ENTRY" / "Tickets from R…" + who sells them). Never
   buy/book/checkout wording, never contacts. The event photo is the organiser's: off unless it's the admin's own event. */
(function () {
  'use strict';

  const C = { bg: '#160C32', surf: '#241652', or: '#FF6B00', pk: '#FF2D88', pu: '#CC44FF', cy: '#00EEFF', tx: '#F4EDFF', lp: '#B026FF', lo: '#FF5C00' };
  const SIZES = {
    sq: { w: 1080, h: 1080, label: 'Square', sub: '1080×1080' },
    pt: { w: 1080, h: 1350, label: 'Portrait', sub: '1080×1350' },
    st: { w: 1080, h: 1920, label: 'Story', sub: '1080×1920' },
  };
  const LAYOUTS = { type: 'Text', photo: 'Photo', list: 'Tonight list' };
  const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
  const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
  const F_NAME = px => `400 ${px}px "Bebas Neue", Impact, sans-serif`;
  const F_SYNE = (px, wt) => `${wt || 800} ${px}px Syne, "DM Sans", sans-serif`;
  const F_DM = px => `500 ${px}px "DM Sans", sans-serif`;
  const CONSENT_HINT = "Photo and name are the organiser's. Only post with their OK (🤝 Organisers tab).";

  const S = {
    ready: false, mode: 'event', layout: 'type', size: 'pt',
    events: [], page: 1, hasNext: false, search: '', todayOnly: false, todayAuto: false, loading: false, loadErr: false,
    ev: null, tiers: [], picks: [], usePhoto: false, when: 'Tonight', city: 'Durban', cityTouched: false,
    adminId: null, blocked: new Set(), note: '',
  };
  const imgCache = new Map();
  let $ = {}, gen = 0, listReq = 0, pickReq = 0, redrawT = null, searchT = null, lastPhotoFail = false;

  /* ── small helpers ── */
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  // No emoji in the artwork (they render differently per device); squeeze spaces.
  const clean = s => String(s == null ? '' : s).replace(/[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu, '').replace(/\s+/g, ' ').trim();
  const sastDate = () => new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10);
  const rand = n => 'R' + String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  function dateParts(iso) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    if (!m) return null;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return { day: DAYS[d.getUTCDay()], txt: `${DAYS[d.getUTCDay()]} ${+m[3]} ${MONTHS[+m[2] - 1]}` };
  }
  const hhmm = t => { const m = /^(\d{1,2}):(\d{2})/.exec(t || ''); return m ? m[1].padStart(2, '0') + ':' + m[2] : ''; };
  function hostOf(u) {
    const s = String(u || '').trim();
    if (!s) return '';
    try {
      const url = new URL(/^https?:\/\//i.test(s) ? s : 'https://' + s);
      if (!/^https?:$/.test(url.protocol)) return '';
      const h = url.hostname.replace(/^www\./i, '').toLowerCase();
      return /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) ? h : '';
    } catch { return ''; }
  }
  function genreTag(g) {
    return clean(g).split(/[,/|]/).map(x => x.trim()).filter(Boolean).slice(0, 2).join(' / ').toUpperCase();
  }
  // Only known ticket sellers get "Tickets at {host}"; any other link (Instagram, a website) → "sold by the organiser".
  const TICKET_SITES = /(^|\.)(quicket\.co\.za|ticketmaster\.co\.za|ticketmaster\.com|eventbrite\.com|eventbrite\.co\.za|computicket\.com|howler\.co\.za|webtickets\.co\.za|ticketpro\.co\.za|plankton\.mobi|tixsa\.co\.za)$/;
  const sellerHost = u => { const h = hostOf(u); return TICKET_SITES.test(h) ? h : ''; };
  // Price wording: information only. Free → FREE ENTRY; paid → from/range + who sells; unknown → nothing.
  function priceInfo({ free, prices, host }) {
    if (free) return { main: 'FREE ENTRY', sub: '', free: true };
    const p = (prices || []).map(Number).filter(n => n > 0);
    if (!p.length) return null;
    const lo = Math.min(...p), hi = Math.max(...p);
    return { main: hi > lo ? `Tickets ${rand(lo)}–${rand(hi)}` : `Tickets from ${rand(lo)}`, sub: host ? `Tickets at ${host}` : 'Tickets sold by the organiser', free: false };
  }
  function lineupText(arr) {
    const names = (arr || []).map(clean).filter(Boolean);
    if (!names.length) return '';
    return names.slice(0, 6).join('  •  ') + (names.length > 6 ? `  +${names.length - 6} more` : '');
  }
  const slug = s => clean(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'poster';

  /* ── text fitting: wrap, shrink, then ellipsis ── */
  function wrap(ctx, text, maxW) {
    const words = text.split(' ').filter(Boolean), lines = [];
    let cur = '';
    for (const w of words) {
      const t = cur ? cur + ' ' + w : w;
      if (!cur || ctx.measureText(t).width <= maxW) cur = t;
      else { lines.push(cur); cur = w; }
    }
    if (cur) lines.push(cur);
    return lines;
  }
  function ellipsize(ctx, s, maxW) {
    if (ctx.measureText(s).width <= maxW) return s;
    while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1).trimEnd();
    return s.replace(/[\s•·,|/–-]+$/, '') + '…';
  }
  function fitText(ctx, text, o) {
    text = clean(text);
    const step = o.step || 4;
    if (!text) return { px: o.maxPx, lines: [] };
    for (let px = o.maxPx; ; px = Math.max(o.minPx, px - step)) {
      ctx.font = o.font(px);
      const lines = wrap(ctx, text, o.maxW);
      if (lines.length <= o.maxLines && lines.every(l => ctx.measureText(l).width <= o.maxW)) return { px, lines };
      if (px <= o.minPx) {
        const out = lines.slice(0, o.maxLines).map(l => ellipsize(ctx, l, o.maxW));
        if (lines.length > o.maxLines && !out[out.length - 1].endsWith('…')) {
          let l = out[out.length - 1];
          while (l.length > 1 && ctx.measureText(l + '…').width > o.maxW) l = l.slice(0, -1).trimEnd();
          out[out.length - 1] = l.replace(/[\s•·,|/–-]+$/, '') + '…';
        }
        return { px, lines: out };
      }
    }
  }

  /* ── images ── */
  function loadImg(src, cors) {
    return new Promise((res, rej) => {
      const i = new Image();
      if (cors) i.crossOrigin = 'anonymous';
      i.decoding = 'async';
      i.onload = () => res(i);
      i.onerror = () => rej(new Error('img'));
      i.src = src;
    });
  }
  function getImg(url, isBrand) {
    if (!imgCache.has(url)) imgCache.set(url, (async () => {
      if (isBrand) { try { return await loadImg(url, false); } catch { return null; } }   // same-origin, never taints
      if (!/^https:\/\//i.test(url)) return null;
      try { return await loadImg(url, true); } catch {}
      // CSP connect-src only allows *.supabase.co, so the fetch → blob fallback is only for Supabase storage.
      try {
        if (new URL(url).hostname.endsWith('.supabase.co')) {
          const r = await fetch(url, { mode: 'cors' });
          if (r.ok) { const b = await r.blob(); if (/^image\//.test(b.type)) return await loadImg(URL.createObjectURL(b), false); }
        }
      } catch {}
      return null;
    })());
    return imgCache.get(url);
  }

  async function fontsReady(sample) {
    const s = (sample || '').slice(0, 400) || 'PULSEFY';
    try {
      await Promise.all([
        document.fonts.load(F_NAME(100), s), document.fonts.load(F_SYNE(48), s),
        document.fonts.load(F_SYNE(48, 700), s), document.fonts.load(F_DM(36), s),
      ]);
      await document.fonts.ready;
    } catch {}
  }

  /* ── drawing primitives ── */
  function glow(ctx, x, y, r, col) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, col); g.addColorStop(1, 'rgba(22,12,50,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  }
  function drawBg(ctx, w, h) {
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, w, h);
    glow(ctx, w * 0.92, h * 0.06, w * 0.95, 'rgba(176,38,255,.50)');
    glow(ctx, -w * 0.15, h * 0.62, w * 0.85, 'rgba(255,45,136,.24)');
    glow(ctx, w * 1.05, h * 1.0, w * 0.8, 'rgba(255,92,0,.34)');
  }
  function rings(ctx, cx, cy, h) {
    ctx.save();
    const n = h > 1500 ? 9 : 7;
    for (let i = 0; i < n; i++) {
      ctx.beginPath(); ctx.arc(cx, cy, 70 + i * 104, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(244,237,255,${(0.10 - i * 0.01).toFixed(3)})`; ctx.lineWidth = 2; ctx.stroke();
    }
    ctx.restore();
  }
  function rrect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  // The orb image is 300×360 with the ball at about (42,118) 216×216.
  function orb(ctx, img, cx, cy, d) {
    if (!img) return;
    ctx.save(); ctx.shadowColor = 'rgba(255,92,0,.55)'; ctx.shadowBlur = d * 0.6;
    ctx.drawImage(img, 42, 118, 216, 216, cx - d / 2, cy - d / 2, d, d);
    ctx.restore();
  }
  function setSpacing(ctx, v) { if ('letterSpacing' in ctx) ctx.letterSpacing = v; }
  function frame(w, h) {
    const story = h >= 1900;
    return { w, h, M: 80, top: story ? 170 : 64, bot: story ? 170 : 60 };
  }
  function header(ctx, L, A) {
    if (A.wm) ctx.drawImage(A.wm, L.M - 36, L.top - 14, 300, 101);
    else { ctx.font = F_SYNE(48); ctx.fillStyle = C.tx; ctx.textBaseline = 'alphabetic'; ctx.fillText('Pulsefy', L.M, L.top + 56); }
    return L.top + 87;
  }
  // Footer: orb + pulsefy.co.za on the left, "Organised by …" on the right. Returns its top y.
  function footer(ctx, L, A, credit) {
    const y = L.h - L.bot;
    ctx.save();
    ctx.fillStyle = 'rgba(244,237,255,.14)'; ctx.fillRect(L.M, y - 64, L.w - 2 * L.M, 2);
    orb(ctx, A.orb, L.M + 17, y - 11, 34);
    ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
    ctx.font = F_SYNE(30, 700); ctx.fillStyle = C.tx; ctx.fillText('pulsefy.co.za', L.M + 48, y);
    if (credit) {
      ctx.font = F_DM(25); ctx.fillStyle = 'rgba(244,237,255,.62)'; ctx.textAlign = 'right';
      ctx.fillText(ellipsize(ctx, credit, L.w - 2 * L.M - 330), L.w - L.M, y - 1);
    }
    ctx.restore();
    return y - 64;
  }
  function drawLines(ctx, lines, x, y, lh, font, fill, align) {
    ctx.font = font; ctx.fillStyle = fill; ctx.textAlign = align || 'left'; ctx.textBaseline = 'alphabetic';
    lines.forEach((l, i) => ctx.fillText(l, x, y + i * lh));
  }

  /* Event block, measured then drawn: [kicker] [pill?] name, bar, lineup, venue/city, price.
     k scales everything so the block can shrink to fit. Returns { h, draw(y) }. */
  function eventBlock(ctx, L, d, k, o) {
    const maxW = L.w - 2 * L.M, parts = [];
    const add = (h, draw, gapAfter) => parts.push({ h, draw, gap: gapAfter || 0 });
    const pill = () => {
      const txt = [d.dateTxt, d.timeTxt].filter(Boolean).join('   ·   ');
      if (!txt) return;
      const px = Math.round(40 * k), ph = Math.round(78 * k);
      ctx.font = F_SYNE(px); setSpacing(ctx, '2px');
      const pw = Math.min(maxW, ctx.measureText(txt).width + 64 * k);
      setSpacing(ctx, '0px');
      add(ph, y => {
        const g = ctx.createLinearGradient(L.M, 0, L.M + pw, 0); g.addColorStop(0, C.or); g.addColorStop(1, C.pk);
        ctx.save(); ctx.shadowColor = 'rgba(255,45,136,.45)'; ctx.shadowBlur = 30; ctx.fillStyle = g; rrect(ctx, L.M, y, pw, ph, ph / 2); ctx.fill(); ctx.restore();
        ctx.font = F_SYNE(px); setSpacing(ctx, '2px'); ctx.fillStyle = '#fff'; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
        ctx.fillText(ellipsize(ctx, txt, pw - 64 * k), L.M + 32 * k, y + ph / 2 + 2); setSpacing(ctx, '0px');
      }, Math.round(40 * k));
    };
    if (o.pillFirst) pill();
    if (d.kicker && o.kicker) {
      const px = Math.round(32 * k);
      add(Math.round(px * 0.75), y => {
        ctx.font = F_SYNE(px); setSpacing(ctx, '6px'); ctx.fillStyle = C.or; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
        ctx.fillText(ellipsize(ctx, d.kicker, maxW), L.M, y + px * 0.75); setSpacing(ctx, '0px');
      }, Math.round(30 * k));
    }
    const nm = fitText(ctx, (d.name || 'Your event').toUpperCase(), { font: F_NAME, maxW, maxLines: o.nameLines, maxPx: Math.round(o.nameMax * k), minPx: Math.round(64 * Math.max(k, 0.8)) });
    const lh = Math.round(nm.px * 0.94), capH = Math.round(nm.px * 0.72);
    add(capH + (nm.lines.length - 1) * lh, y => {
      ctx.save(); ctx.shadowColor = 'rgba(204,68,255,.45)'; ctx.shadowBlur = 40;
      drawLines(ctx, nm.lines, L.M - 4, y + capH, lh, F_NAME(nm.px), C.tx); ctx.restore();
    }, Math.round(30 * k));
    add(Math.round(9 * k), y => {
      const g = ctx.createLinearGradient(L.M, 0, L.M + 150, 0); g.addColorStop(0, C.lp); g.addColorStop(1, C.lo);
      ctx.fillStyle = g; rrect(ctx, L.M, y, 150 * k, 9 * k, 4.5 * k); ctx.fill();
    }, Math.round(30 * k));
    if (d.lineup) {
      const lu = fitText(ctx, d.lineup.toUpperCase(), { font: px => F_SYNE(px, 700), maxW, maxLines: o.lineupLines, maxPx: Math.round(34 * k), minPx: Math.round(26 * k), step: 2 });
      const llh = Math.round(lu.px * 1.3);
      add(Math.round(lu.px * 0.75) + (lu.lines.length - 1) * llh, y => drawLines(ctx, lu.lines, L.M, y + lu.px * 0.75, llh, F_SYNE(lu.px, 700), 'rgba(244,237,255,.86)'), Math.round(o.pillFirst ? 34 * k : 54 * k));
    } else if (!o.pillFirst) parts[parts.length - 1].gap = Math.round(46 * k);
    if (!o.pillFirst) pill();
    if (d.venue) {
      const vn = fitText(ctx, d.venue, { font: px => F_SYNE(px), maxW, maxLines: 2, maxPx: Math.round(46 * k), minPx: Math.round(34 * k), step: 2 });
      const vlh = Math.round(vn.px * 1.18);
      add(Math.round(vn.px * 0.76) + (vn.lines.length - 1) * vlh, y => drawLines(ctx, vn.lines, L.M, y + vn.px * 0.76, vlh, F_SYNE(vn.px), C.tx), Math.round(d.city ? 16 * k : 30 * k));
    }
    if (d.city) {
      const px = Math.round(32 * k);
      add(Math.round(px * 0.74), y => { ctx.font = F_DM(px); ctx.fillStyle = 'rgba(244,237,255,.7)'; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillText(ellipsize(ctx, clean(d.city), maxW), L.M, y + px * 0.74); }, Math.round(34 * k));
    }
    if (d.price) {
      const p = d.price;
      if (p.free) {
        const px = Math.round(32 * k), ph = Math.round(62 * k);
        ctx.font = F_SYNE(px); setSpacing(ctx, '4px'); const pw = ctx.measureText(p.main).width + 52 * k; setSpacing(ctx, '0px');
        add(ph, y => {
          ctx.save(); ctx.strokeStyle = C.cy; ctx.lineWidth = 3; ctx.shadowColor = 'rgba(0,238,255,.5)'; ctx.shadowBlur = 18; rrect(ctx, L.M + 1.5, y + 1.5, pw, ph - 3, (ph - 3) / 2); ctx.stroke(); ctx.restore();
          ctx.font = F_SYNE(px); setSpacing(ctx, '4px'); ctx.fillStyle = C.cy; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillText(p.main, L.M + 27 * k, y + ph / 2 + 2); setSpacing(ctx, '0px');
        });
      } else {
        const px = Math.round(38 * k), sx = Math.round(26 * k);
        add(Math.round(px * 0.76 + 14 * k + sx * 0.76), y => {
          ctx.font = F_SYNE(px); ctx.fillStyle = C.or; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.fillText(ellipsize(ctx, p.main, maxW), L.M, y + px * 0.76);
          ctx.font = F_DM(sx); ctx.fillStyle = 'rgba(244,237,255,.66)'; ctx.fillText(ellipsize(ctx, p.sub, maxW), L.M, y + px * 0.76 + 14 * k + sx * 0.76);
        });
      }
    }
    if (parts.length) parts[parts.length - 1].gap = 0;
    const h = parts.reduce((s, p) => s + p.h + p.gap, 0);
    return { h, draw(y) { for (const p of parts) { p.draw(y); y += p.h + p.gap; } } };
  }
  function fitBlock(ctx, L, d, avail, o) {
    let b;
    for (let k = 1; k >= 0.62; k -= 0.04) { b = eventBlock(ctx, L, d, k, o); if (b.h <= avail) return b; }
    return b;
  }

  /* Layout 2 (default): typographic, no photo. */
  function drawType(ctx, L, d, A) {
    drawBg(ctx, L.w, L.h);
    const ox = L.w - L.M - 34, oy = L.top + 30;
    rings(ctx, ox, oy, L.h);
    orb(ctx, A.orb, ox, oy, 64);
    const top = header(ctx, L, A) + (L.h > 1500 ? 90 : 50);
    const foot = footer(ctx, L, A, d.credit) - (L.h > 1500 ? 70 : 44);
    const tall = L.h > 1200;
    const b = fitBlock(ctx, L, d, foot - top, { kicker: true, nameLines: 3, nameMax: L.h > 1500 ? 210 : tall ? 190 : 160, lineupLines: L.h > 1500 ? 3 : 2 });
    // Sit the block low (bottom-weighted) like a gig poster; tall canvases centre it a little.
    const spare = Math.max(0, foot - top - b.h);
    b.draw(top + spare * (L.h > 1500 ? 0.55 : 0.7));
  }

  /* Layout 1: photo on top, cover-cropped, fading into the purple panel. */
  function drawPhoto(ctx, L, d, A) {
    const img = d.photo;
    const foot = L.h - L.bot - 64 - 36;
    const o = { kicker: false, pillFirst: true, nameLines: 3, nameMax: L.h > 1500 ? 170 : 150, lineupLines: L.h > 1200 ? 2 : 1 };
    let ph = Math.round(L.h * (L.h > 1500 ? 0.56 : L.h > 1200 ? 0.55 : 0.5)), b;
    for (; ; ph -= 30) {
      b = fitBlock(ctx, L, d, foot - (ph - 39), o);
      if (b.h <= foot - (ph - 39) || ph <= L.h * 0.36) break;
    }
    // Room left over: give it to the photo so the text sits just above the footer.
    const spare = foot - (ph - 39) - b.h;
    if (spare > 0) ph = Math.min(Math.round(L.h * 0.66), ph + spare - 10);
    ctx.fillStyle = C.bg; ctx.fillRect(0, 0, L.w, L.h);
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, L.w, ph); ctx.clip();
    const s = Math.max(L.w / img.naturalWidth, ph / img.naturalHeight);
    const dw = img.naturalWidth * s, dh = img.naturalHeight * s;
    ctx.drawImage(img, (L.w - dw) / 2, (ph - dh) * 0.35, dw, dh);
    ctx.restore();
    let g = ctx.createLinearGradient(0, 0, 0, L.top + 260);
    g.addColorStop(0, 'rgba(10,5,28,.72)'); g.addColorStop(1, 'rgba(10,5,28,0)');
    ctx.fillStyle = g; ctx.fillRect(0, 0, L.w, L.top + 260);
    g = ctx.createLinearGradient(0, ph * 0.5, 0, ph + 2);
    g.addColorStop(0, 'rgba(22,12,50,0)'); g.addColorStop(0.75, 'rgba(22,12,50,.85)'); g.addColorStop(1, C.bg);
    ctx.fillStyle = g; ctx.fillRect(0, ph * 0.5, L.w, ph * 0.5 + 2);
    glow(ctx, -L.w * 0.15, L.h * 0.8, L.w * 0.85, 'rgba(255,45,136,.20)');
    glow(ctx, L.w * 1.05, L.h * 1.0, L.w * 0.8, 'rgba(255,92,0,.32)');
    footer(ctx, L, A, d.credit);
    header(ctx, L, A);
    b.draw(ph - 39);
  }

  /* Layout 3: "Tonight in {City}" list, up to 5 rows. */
  function drawList(ctx, L, d, A) {
    drawBg(ctx, L.w, L.h);
    const ox = L.w - L.M - 34, oy = L.top + 30;
    rings(ctx, ox, oy, L.h);
    orb(ctx, A.orb, ox, oy, 64);
    let y = header(ctx, L, A) + 64;
    const maxW = L.w - 2 * L.M;
    ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.font = F_SYNE(36); setSpacing(ctx, '8px'); ctx.fillStyle = C.or;
    ctx.fillText((d.when + ' in').toUpperCase(), L.M, y + 27); setSpacing(ctx, '0px');
    y += 27 + 20;
    const ct = fitText(ctx, (d.city || 'Durban').toUpperCase(), { font: F_NAME, maxW, maxLines: 1, maxPx: L.h > 1200 ? 210 : 176, minPx: 90 });
    ctx.font = F_NAME(ct.px);
    const cw = ctx.measureText(ct.lines[0] || '').width;
    const g = ctx.createLinearGradient(L.M, 0, L.M + Math.max(cw, 200), 0); g.addColorStop(0, '#E08BFF'); g.addColorStop(0.5, C.pk); g.addColorStop(1, C.lo);
    ctx.save(); ctx.shadowColor = 'rgba(204,68,255,.4)'; ctx.shadowBlur = 40; ctx.fillStyle = g; ctx.fillText(ct.lines[0] || '', L.M - 4, y + ct.px * 0.72); ctx.restore();
    y += Math.round(ct.px * 0.72) + 26;
    if (d.dateTxt) { ctx.font = F_DM(30); ctx.fillStyle = 'rgba(244,237,255,.72)'; ctx.fillText(d.dateTxt, L.M, y + 22); y += 22; }
    y += L.h > 1200 ? 52 : 36;
    const foot = footer(ctx, L, A, '') - 36;
    const rows = d.rows.slice(0, 5);
    if (!rows.length) {
      ctx.font = F_DM(32); ctx.fillStyle = 'rgba(244,237,255,.6)'; ctx.fillText('Pick up to 5 events', L.M, y + 40);
      return;
    }
    const gap = 16, rh = Math.min(L.h > 1200 ? 168 : 150, Math.floor((foot - y - gap * (rows.length - 1)) / rows.length));
    const k = Math.max(0.62, Math.min(1, rh / 150));
    const leftW = Math.round(190 * Math.min(1, k + 0.1));
    rows.forEach((r, i) => {
      const ry = y + i * (rh + gap);
      ctx.save(); ctx.fillStyle = 'rgba(36,22,82,.72)'; rrect(ctx, L.M, ry, maxW, rh, 24); ctx.fill();
      ctx.strokeStyle = 'rgba(204,68,255,.22)'; ctx.lineWidth = 2; ctx.stroke(); ctx.restore();
      const g2 = ctx.createLinearGradient(0, ry, 0, ry + rh); g2.addColorStop(0, C.or); g2.addColorStop(1, C.pk);
      ctx.fillStyle = g2; rrect(ctx, L.M, ry + rh * 0.2, 6, rh * 0.6, 3); ctx.fill();
      // left column: time (or day + time)
      const lx = L.M + 34;
      if (r.left) {
        const lf = fitText(ctx, r.left.toUpperCase(), { font: F_NAME, maxW: leftW - 30, maxLines: 2, maxPx: Math.round(66 * k), minPx: Math.round(34 * k), step: 2 });
        const llh = Math.round(lf.px * 0.92), lcap = Math.round(lf.px * 0.72);
        const blockH = lcap + (lf.lines.length - 1) * llh;
        drawLines(ctx, lf.lines, lx, ry + (rh - blockH) / 2 + lcap, llh, F_NAME(lf.px), C.or);
      } else {
        ctx.fillStyle = C.or; ctx.beginPath(); ctx.arc(lx + 14, ry + rh / 2, 9, 0, Math.PI * 2); ctx.fill();
      }
      // right side: FREE tag
      let rightW = 0;
      if (r.free) {
        ctx.font = F_SYNE(Math.round(24 * k)); setSpacing(ctx, '3px');
        const tw = ctx.measureText('FREE').width + 34 * k, th = Math.round(46 * k);
        rightW = tw + 24;
        const tx = L.M + maxW - 28 - tw, ty = ry + (rh - th) / 2;
        ctx.save(); ctx.strokeStyle = C.cy; ctx.lineWidth = 2.5; rrect(ctx, tx, ty, tw, th, th / 2); ctx.stroke(); ctx.restore();
        ctx.fillStyle = C.cy; ctx.textBaseline = 'middle'; ctx.textAlign = 'left'; ctx.fillText('FREE', tx + 17 * k, ty + th / 2 + 1); setSpacing(ctx, '0px');
        ctx.textBaseline = 'alphabetic';
      }
      const nx = L.M + 34 + leftW, nw = L.M + maxW - 28 - rightW - nx;
      const nm = fitText(ctx, r.name, { font: px => F_SYNE(px), maxW: nw, maxLines: rh >= 120 ? 2 : 1, maxPx: Math.round(36 * k), minPx: Math.round(28 * k), step: 2 });
      const vpx = Math.round(27 * k), gapNV = Math.round(14 * k), nlh = Math.round(nm.px * 1.15);
      const hasV = !!clean(r.venue);
      const nh = Math.round(nm.px * 0.76) + (nm.lines.length - 1) * nlh;
      const bh = nh + (hasV ? gapNV + Math.round(vpx * 0.76) : 0);
      const by = ry + (rh - bh) / 2;
      drawLines(ctx, nm.lines, nx, by + nm.px * 0.76, nlh, F_SYNE(nm.px), C.tx);
      if (hasV) { ctx.font = F_DM(vpx); ctx.fillStyle = 'rgba(244,237,255,.66)'; ctx.textAlign = 'left'; ctx.fillText(ellipsize(ctx, clean(r.venue), nw), nx, by + nh + gapNV + vpx * 0.76); }
    });
  }

  /* ── data → what to draw ── */
  function singleData() {
    if (S.mode === 'custom') {
      const v = id => ($[id] ? $[id].value : '');
      const dp = dateParts(v('c-date'));
      const pk = v('c-price');
      const prices = [Number(v('c-min')), Number(v('c-max'))];
      return {
        name: clean(v('c-name')), kicker: genreTag(v('c-genre')), dateTxt: dp ? dp.txt : '', timeTxt: hhmm(v('c-time')),
        venue: clean(v('c-venue')), city: clean(v('c-city')),
        lineup: lineupText(v('c-lineup').split('\n').slice(0, 5)),
        price: pk === 'free' ? priceInfo({ free: true }) : pk === 'paid' ? priceInfo({ prices, host: hostOf(v('c-site')) }) : null,
        credit: clean(v('c-org')) ? 'Organised by ' + clean(v('c-org')) : '', photoUrl: '',
      };
    }
    const e = S.ev;
    if (!e) return null;
    const dp = dateParts(e.date_local);
    let lineup = e.lineup;
    if (typeof lineup === 'string') { try { lineup = JSON.parse(lineup); } catch { lineup = lineup.split(','); } }
    const tierPrices = (S.tiers || []).map(t => Number(t.price)).filter(n => !isNaN(n));
    const free = e.is_free === true || (tierPrices.length > 0 && tierPrices.every(n => n === 0));
    const prices = tierPrices.some(n => n > 0) ? tierPrices : [Number(e.price_min)];
    const own = S.adminId && e.organiser_id && e.organiser_id === S.adminId;
    return {
      name: clean(e.name), kicker: genreTag(e.genre), dateTxt: dp ? dp.txt : '', timeTxt: hhmm(e.time_local),
      venue: clean(e.venue_name), city: clean(e.venue_city), lineup: lineupText(Array.isArray(lineup) ? lineup : []),
      price: priceInfo({ free, prices, host: sellerHost(e.external_url) }),
      credit: !own && clean(e.organiser_name) ? 'Organised by ' + clean(e.organiser_name) : '',
      photoUrl: S.usePhoto && e.image_url && !S.blocked.has(e.image_url) ? e.image_url : '',
    };
  }
  function listData() {
    const weekend = S.when !== 'Tonight';
    let rows, dropped = 0;
    if (S.mode === 'custom') {
      rows = ($['c-rows'] ? $['c-rows'].value : '').split('\n').map(l => l.split('|').map(clean)).filter(p => p.some(Boolean))
        .slice(0, 5).map(p => p.length === 1 ? { left: '', name: p[0], venue: '' } : { left: p[0], name: p[1] || '', venue: p[2] || '' });
    } else {
      const key = e => (e.date_local || '') + ' ' + (hhmm(e.time_local) || '99:99');
      let picks = S.picks.slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
      // A "Tonight" poster shows one night: keep the earliest picked date only.
      if (!weekend && picks.length) { const d0 = picks[0].date_local; dropped = picks.filter(e => e.date_local !== d0).length; picks = picks.filter(e => e.date_local === d0); }
      rows = picks.map(e => {
        const dp = dateParts(e.date_local), t = hhmm(e.time_local);
        return { left: weekend ? [dp && dp.day, t].filter(Boolean).join(' ') : t, name: e.name, venue: [e.venue_name, e.venue_city].map(clean).filter(Boolean).join(', '), free: e.is_free === true };
      });
    }
    let dateTxt = '';
    if (!weekend) { const first = S.mode === 'event' && S.picks.slice().sort((a, b) => String(a.date_local).localeCompare(String(b.date_local)))[0]; const dp = dateParts(first ? first.date_local : sastDate()); dateTxt = dp ? dp.txt : ''; }
    return { when: S.when, city: clean(S.city) || 'Durban', dateTxt, rows, dropped };
  }

  /* ── render (debounced) ── */
  function schedule() { clearTimeout(redrawT); redrawT = setTimeout(render, 150); }
  async function render() {
    const g = ++gen;
    const cv = $.canvas; if (!cv) return;
    const size = SIZES[S.layout === 'list' && S.size === 'st' ? 'pt' : S.size];
    let note = '';
    const brand = Promise.all([getImg('/pulsefy-wordmark.webp', true), getImg('/mascot/dot-orb.webp', true)]);
    let draw, d;
    if (S.layout === 'list') {
      d = listData(); draw = drawList;
      if (d.dropped) note = d.dropped + (d.dropped === 1 ? ' picked event is' : ' picked events are') + " on another day, so it's left off this Tonight poster. Use 'This weekend in …' for several days.";
    }
    else {
      d = singleData();
      if (!d) { showEmptyPreview(); return; }
      draw = drawType;
      if (S.layout === 'photo') {
        if (S.mode === 'custom') note = 'The photo layout needs an event photo. Showing the text layout.';
        else if (!S.ev.image_url) note = "This event has no photo. Showing the text layout.";
        else if (!S.usePhoto) note = "Tick 'Use the event photo' for the photo layout.";
        else if (d.photoUrl) {
          d.photo = await getImg(d.photoUrl);
          if (d.photo) draw = drawPhoto;
          else { S.blocked.add(d.photoUrl); note = "This event's photo can't be used (its website blocks it), so the poster was made without it."; }
        } else note = "This event's photo can't be used, so the poster was made without it.";
      }
    }
    const sample = JSON.stringify(d).replace(/[{}"\[\]:,]/g, ' ') + ' pulsefy.co.za Organised by FREE ENTRY Tickets from R0123456789 TONIGHT IN';
    const [[wm, orbImg]] = await Promise.all([brand, fontsReady(sample)]);
    if (g !== gen) return;
    cv.width = size.w; cv.height = size.h;
    const ctx = cv.getContext('2d');
    const L = frame(size.w, size.h), A = { wm, orb: orbImg };
    draw(ctx, L, d, A);
    // A photo that slipped through tainted: redo without it before anyone tries to export.
    if (draw === drawPhoto) {
      try { ctx.getImageData(0, 0, 1, 1); }
      catch { S.blocked.add(d.photoUrl); setNote("This event's photo can't be used, so the poster was made without it."); return render(); }
    }
    cv.setAttribute('aria-label', 'Poster preview: ' + (S.layout === 'list' ? d.when + ' in ' + d.city : d.name || 'event'));
    $.prevEmpty.hidden = true; cv.hidden = false;
    setNote(note);
    syncActions(true);
  }
  function showEmptyPreview() { $.canvas.hidden = true; $.prevEmpty.hidden = false; setNote(''); syncActions(false); }
  function setNote(t) { S.note = t; $.note.textContent = t; $.note.className = 'msg pz-note' + (t ? ' show msg-err' : ''); }
  function syncActions(on) { $.dl.disabled = !on; $.share.disabled = !on; }

  /* ── export ── */
  function canvasBlob() {
    return new Promise((res, rej) => {
      try { $.canvas.toBlob(b => (b ? res(b) : rej(new Error('empty'))), 'image/png'); } catch (e) { rej(e); }
    });
  }
  function fileName() {
    const n = S.layout === 'list' ? (S.when + '-in-' + (S.city || 'durban')) : (singleData() || {}).name;
    return `pulsefy-${slug(n)}-${$.canvas.width}x${$.canvas.height}.png`;
  }
  async function exportBlob() {
    clearTimeout(redrawT);
    try { return await canvasBlob(); }
    catch (e) {
      if (e && e.name === 'SecurityError') {
        if (S.ev && S.ev.image_url) S.blocked.add(S.ev.image_url);
        await render();
        setNote("This event's photo can't be used, so the poster was made without it. Tap again to save.");
      } else setNote("Couldn't make the image. Try again.");
      return null;
    }
  }
  async function doDownload() {
    const b = await exportBlob(); if (!b) return;
    const url = URL.createObjectURL(b);
    const a = el('a'); a.href = url; a.download = fileName(); a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 1000);
  }
  async function doShare() {
    const b = await exportBlob(); if (!b) return;
    const file = new File([b], fileName(), { type: 'image/png' });
    if (!(navigator.canShare && navigator.canShare({ files: [file] }))) return doDownload();
    try { await navigator.share({ files: [file], title: S.layout === 'list' ? 'Pulsefy' : (singleData() || {}).name || 'Pulsefy' }); }
    catch (e) { if (e && e.name !== 'AbortError') setNote("Couldn't open sharing here. Use Download PNG instead."); }
  }
  function shareSupported() {
    try { return !!(navigator.share && navigator.canShare && navigator.canShare({ files: [new File([new Uint8Array(1)], 'x.png', { type: 'image/png' })] })); }
    catch { return false; }
  }

  /* ── events list ── */
  async function fetchEvents(reset) {
    const my = ++listReq;
    if (reset) { S.page = 1; S.events = []; }
    S.loading = true; S.loadErr = false; renderList();
    const qs = new URLSearchParams({ limit: '50', page: String(S.page) });
    if (S.search) qs.set('search', S.search);
    if (S.todayOnly) { const t = sastDate(); qs.set('from_date', t); qs.set('to_date', t); }
    try {
      const r = await fetch('/api/events?' + qs.toString());
      const j = await r.json();
      if (my !== listReq) return;
      if (!r.ok) throw new Error(j.error || 'load');
      S.events = S.events.concat(j.events || []);
      S.hasNext = !!j.has_next;
    } catch {
      if (my !== listReq) return;
      S.loadErr = true;
    }
    S.loading = false; renderList();
  }
  function evMeta(e) {
    const dp = dateParts(e.date_local);
    return [dp && dp.txt, hhmm(e.time_local), [e.venue_name, e.venue_city].map(clean).filter(Boolean).join(', ')].filter(Boolean).join(' · ');
  }
  function renderList() {
    const box = $.list; if (!box) return;
    box.textContent = '';
    const multi = S.layout === 'list';
    box.classList.toggle('pz-multi', multi);
    S.events.forEach(e => {
      const on = multi ? S.picks.some(p => p.id === e.id) : (S.ev && S.ev.id === e.id);
      const b = el('button', 'pz-ev' + (on ? ' on' : ''));
      b.type = 'button';
      b.setAttribute(multi ? 'aria-pressed' : 'aria-current', on ? 'true' : 'false');
      if (multi) b.appendChild(el('span', 'pz-tick'));
      const t = el('span', 'pz-ev-t');
      t.appendChild(el('span', 'pz-ev-n', clean(e.name) || 'Untitled'));
      t.appendChild(el('span', 'pz-ev-m', evMeta(e)));
      b.appendChild(t);
      b.onclick = () => (multi ? togglePick(e) : pickEvent(e));
      box.appendChild(b);
    });
    if (S.loading) box.appendChild(el('div', 'pz-empty', 'Loading events…'));
    else if (S.loadErr) {
      const b = el('button', 'btn btn-surf pz-more', "Couldn't load events. Tap to retry");
      b.type = 'button'; b.onclick = () => fetchEvents(!S.events.length); box.appendChild(b);
    } else if (!S.events.length) {
      const d = el('div', 'pz-empty', S.todayOnly ? 'No approved events today. ' : 'No upcoming approved events found. ');
      const b = el('button', 'pz-link', 'Use Custom text instead');
      b.type = 'button'; b.onclick = () => setMode('custom'); d.appendChild(b); box.appendChild(d);
    } else if (S.hasNext) {
      const b = el('button', 'btn btn-surf pz-more', 'Load more');
      b.type = 'button'; b.onclick = () => { S.page++; fetchEvents(false); }; box.appendChild(b);
    }
  }
  async function pickEvent(e) {
    const my = ++pickReq;
    S.ev = Object.assign({}, e); S.tiers = []; S.usePhoto = false;
    renderList(); syncPhoto(); schedule();
    try {
      const r = await fetch('/api/events/' + encodeURIComponent(e.id));
      const j = await r.json();
      if (my !== pickReq) return;
      if (r.ok && j.event) { S.ev = Object.assign({}, e, j.event); S.tiers = Array.isArray(j.tiers) ? j.tiers : []; }
    } catch {}
    if (my !== pickReq) return;
    // Photo defaults on only for the admin's own event; otherwise it's the organiser's and needs their OK.
    const own = !!(S.adminId && S.ev.organiser_id && S.ev.organiser_id === S.adminId);
    S.usePhoto = own && !!S.ev.image_url;
    if (S.usePhoto && S.layout === 'type') setLayout('photo', true);
    syncPhoto(); schedule();
  }
  function togglePick(e) {
    const i = S.picks.findIndex(p => p.id === e.id);
    if (i >= 0) S.picks.splice(i, 1);
    else if (S.picks.length >= 5) { setNote('Up to 5 events on a list poster.'); return; }
    else S.picks.push(e);
    if (!S.cityTouched && S.picks[0] && clean(S.picks[0].venue_city)) { S.city = clean(S.picks[0].venue_city); $.city.value = S.city; }
    renderList(); schedule();
  }

  /* ── controls ── */
  function chipRow(items, cur, onPick, label) {
    const row = el('div', 'pz-chips'); row.setAttribute('role', 'group'); row.setAttribute('aria-label', label);
    Object.keys(items).forEach(k => {
      const it = items[k];
      const b = el('button', 'fchip pz-chip' + (k === cur ? ' on' : ''));
      b.type = 'button'; b.dataset.k = k; b.setAttribute('aria-pressed', k === cur ? 'true' : 'false');
      b.appendChild(el('span', '', typeof it === 'string' ? it : it.label));
      if (typeof it === 'object' && it.sub) b.appendChild(el('small', '', it.sub));
      b.onclick = () => onPick(k);
      row.appendChild(b);
    });
    return row;
  }
  function markChips(row, cur) {
    row.querySelectorAll('.pz-chip').forEach(b => { const on = b.dataset.k === cur; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false'); });
  }
  function setMode(m) {
    S.mode = m; markChips($.modeRow, m);
    $.evBox.hidden = m !== 'event'; $.cuBox.hidden = m !== 'custom';
    syncTodayAuto(); syncLayoutUi(); syncPhoto(); schedule();
  }
  function setLayout(l, silent) {
    S.layout = l; markChips($.layRow, l);
    syncTodayAuto();
    syncLayoutUi(); syncPhoto(); renderList();
    if (!silent) schedule();
  }
  // A Tonight list ticks "Today only" by itself; leaving it (other layout, This weekend, Custom) unticks it again.
  // A tick the admin made by hand stays.
  function syncTodayAuto() {
    const want = S.layout === 'list' && S.mode === 'event' && S.when === 'Tonight';
    if (want && !S.todayOnly) { S.todayOnly = true; S.todayAuto = true; $.today.checked = true; fetchEvents(true); }
    else if (!want && S.todayAuto) { S.todayAuto = false; S.todayOnly = false; $.today.checked = false; fetchEvents(true); }
  }
  function setSize(s) { if (S.layout === 'list' && s === 'st') return; S.size = s; markChips($.sizeRow, s); schedule(); }
  function syncLayoutUi() {
    const list = S.layout === 'list';
    $.listOpts.hidden = !list;
    $.cuSingle.hidden = list; $.cuList.hidden = !list;
    const st = $.sizeRow.querySelector('[data-k="st"]');
    st.disabled = list; st.title = list ? 'The list poster comes in Square or Portrait' : '';
    if (list && S.size === 'st') { S.size = 'pt'; }
    markChips($.sizeRow, S.size);
    $.pickHint.textContent = list ? 'Tick up to 5 events.' : 'Tap an event.';
  }
  function syncPhoto() {
    const show = S.mode === 'event' && S.layout !== 'list' && !!S.ev;
    $.photoRow.hidden = !show;
    if (!show) return;
    const has = !!S.ev.image_url;
    const own = !!(S.adminId && S.ev.organiser_id && S.ev.organiser_id === S.adminId);
    $.photoCb.disabled = !has; $.photoCb.checked = has && S.usePhoto;
    $.photoLbl.textContent = has ? 'Use the event photo' : 'This event has no photo';
    $.consent.hidden = own || !has;
  }

  const CSS = `
#tab-posters [hidden]{display:none!important}
#tab-posters .pz-wrap{display:grid;gap:16px;min-width:0}
#tab-posters .pz-sec{background:var(--bg2);border:1px solid var(--border);border-radius:16px;padding:14px;min-width:0}
#tab-posters .pz-h{font-family:'Syne',sans-serif;font-size:.64rem;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:var(--mu2);margin:0 0 10px}
#tab-posters .pz-h ~ .pz-h{margin-top:16px}
#tab-posters .pz-chips{display:flex;gap:8px;flex-wrap:wrap}
#tab-posters .pz-chip{min-height:44px;padding:0 16px;font-size:.74rem;display:inline-flex;flex-direction:column;align-items:center;justify-content:center;line-height:1.15;color:var(--mu2)}
#tab-posters .pz-chip small{font-family:'DM Sans',sans-serif;font-weight:500;font-size:.62rem;opacity:.8}
#tab-posters .pz-chip:disabled{opacity:.35;cursor:not-allowed}
#tab-posters .pz-seg{display:grid;grid-template-columns:1fr 1fr}
#tab-posters .pz-seg .pz-chip{border-radius:12px}
#tab-posters .pz-sizes{display:grid;grid-template-columns:repeat(3,1fr)}
#tab-posters .pz-sizes .pz-chip,#tab-posters .pz-lays .pz-chip{border-radius:12px;padding:0 8px}
#tab-posters .pz-lays{display:grid;grid-template-columns:repeat(3,1fr)}
#tab-posters .inp{width:100%;min-height:44px;font-size:16px}
#tab-posters textarea.inp{min-height:96px;resize:vertical;line-height:1.4}
#tab-posters .pz-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
#tab-posters .pz-full{grid-column:1/-1}
#tab-posters .pz-grid label{display:flex;flex-direction:column;gap:5px;min-width:0;font-family:'Syne',sans-serif;font-size:.62rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mu2)}
#tab-posters .pz-check{display:flex;align-items:center;gap:10px;min-height:44px;font-size:.86rem;color:var(--tx);cursor:pointer}
#tab-posters .pz-check input{width:22px;height:22px;accent-color:var(--or);flex-shrink:0}
#tab-posters .pz-list{display:flex;flex-direction:column;gap:6px;max-height:340px;overflow-y:auto;overscroll-behavior:contain;margin-top:10px;padding:2px}
#tab-posters .pz-ev{display:flex;align-items:center;gap:12px;width:100%;min-height:56px;padding:8px 12px;text-align:left;background:rgba(255,255,255,.03);border:1px solid var(--border);border-radius:12px;color:var(--tx);cursor:pointer;font:inherit}
#tab-posters .pz-ev.on{border-color:var(--or);background:rgba(255,92,0,.09)}
#tab-posters .pz-ev-t{display:flex;flex-direction:column;min-width:0;gap:2px}
#tab-posters .pz-ev-n{font-family:'Syne',sans-serif;font-weight:700;font-size:.84rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tab-posters .pz-ev-m{font-size:.74rem;color:var(--mu2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
#tab-posters .pz-tick{width:22px;height:22px;border-radius:6px;border:2px solid var(--border2);flex-shrink:0;position:relative}
#tab-posters .pz-ev.on .pz-tick{background:var(--or);border-color:var(--or)}
#tab-posters .pz-ev.on .pz-tick::after{content:'';position:absolute;left:6px;top:2px;width:5px;height:10px;border:solid #fff;border-width:0 2px 2px 0;transform:rotate(45deg)}
#tab-posters .pz-empty{padding:18px 6px;font-size:.82rem;color:var(--mu2);line-height:1.5}
#tab-posters .pz-link{background:none;border:none;color:var(--or);font:inherit;font-weight:700;cursor:pointer;min-height:44px;padding:0 4px;text-decoration:underline}
#tab-posters .pz-more{width:100%;min-height:44px}
#tab-posters .pz-hint{font-size:.76rem;color:var(--mu2);line-height:1.5}
#tab-posters .pz-consent{margin-top:4px;padding:10px 12px;border-radius:10px;background:rgba(255,184,0,.08);border:1px solid rgba(255,184,0,.25);color:#FFB800;font-size:.78rem;line-height:1.5}
#tab-posters .pz-prev{display:flex;flex-direction:column;gap:12px;align-items:center}
#tab-posters canvas{display:block;width:100%;max-width:360px;height:auto;border-radius:12px;box-shadow:0 18px 40px rgba(0,0,0,.5),0 0 0 1px rgba(255,255,255,.08);background:#160C32}
#tab-posters .pz-prev-empty{width:100%;max-width:360px;aspect-ratio:4/5;border:1px dashed var(--border2);border-radius:12px;display:flex;align-items:center;justify-content:center;text-align:center;padding:24px;color:var(--mu2);font-size:.84rem;line-height:1.5}
#tab-posters .pz-acts{display:flex;gap:10px;width:100%;max-width:360px}
#tab-posters .pz-acts .btn{flex:1;min-height:48px}
#tab-posters .pz-acts .btn:disabled{opacity:.45;cursor:default}
#tab-posters .pz-note{width:100%;max-width:360px;margin:0}
body.as-on #tab-posters{padding-bottom:88px}
#tab-posters button:focus-visible,#tab-posters input:focus-visible,#tab-posters select:focus-visible,#tab-posters textarea:focus-visible{outline:2px solid var(--li);outline-offset:2px}
@media(min-width:900px){
  #tab-posters .pz-wrap{grid-template-columns:minmax(0,1fr) 380px;align-items:start}
  #tab-posters .pz-prev{position:sticky;top:80px;background:var(--bg2);border:1px solid var(--border);border-radius:16px;padding:14px}
  /* keep the whole preview + buttons on screen (and clear of the ✨ button) for tall Story posters */
  #tab-posters canvas{width:auto;max-height:calc(100vh - 360px)}
  body.as-on #tab-posters .pz-wrap{padding-right:72px}
}`;

  function field(lbl, id, attrs, full) {
    const l = el('label', full ? 'pz-full' : ''); l.appendChild(document.createTextNode(lbl));
    const tag = attrs.tag || 'input';
    const i = el(tag, 'inp'); i.id = 'pz-' + id;
    Object.keys(attrs).forEach(k => { if (k !== 'tag' && k !== 'opts') i.setAttribute(k, attrs[k]); });
    if (attrs.opts) attrs.opts.forEach(([v, t]) => { const o = el('option', '', t); o.value = v; i.appendChild(o); });
    i.addEventListener('input', schedule); i.addEventListener('change', schedule);
    $[id] = i; l.appendChild(i); return l;
  }

  function build() {
    const root = document.getElementById('tab-posters');
    if (!root) return false;
    const st = el('style'); st.textContent = CSS; document.head.appendChild(st);
    root.textContent = '';
    const hd = el('div'); hd.style.marginBottom = '18px';
    const t = el('div', '', 'Posters'); t.style.cssText = "font-family:'Bebas Neue',sans-serif;font-size:2rem;letter-spacing:.03em;margin-bottom:4px";
    const sub = el('div', '', 'Pick an event or type one in. Get a branded poster to share or save as a PNG.'); sub.style.cssText = 'font-size:.82rem;color:var(--mu2)';
    hd.append(t, sub); root.appendChild(hd);

    const wrap = el('div', 'pz-wrap'); root.appendChild(wrap);
    const ctl = el('div'); ctl.style.cssText = 'display:flex;flex-direction:column;gap:14px;min-width:0';
    wrap.appendChild(ctl);

    // 1. Source
    const s1 = el('div', 'pz-sec');
    s1.appendChild(el('div', 'pz-h', 'Event'));
    $.modeRow = chipRow({ event: 'Pick an event', custom: 'Custom text' }, S.mode, setMode, 'Event source');
    $.modeRow.classList.add('pz-seg'); s1.appendChild($.modeRow);

    $.evBox = el('div'); $.evBox.style.marginTop = '12px';
    const srch = el('input', 'inp'); srch.type = 'search'; srch.placeholder = 'Search name, venue or city'; srch.setAttribute('aria-label', 'Search events');
    srch.addEventListener('input', () => { clearTimeout(searchT); searchT = setTimeout(() => { S.search = srch.value.trim(); fetchEvents(true); }, 300); });
    $.evBox.appendChild(srch);
    const tl = el('label', 'pz-check'); $.today = el('input'); $.today.type = 'checkbox';
    $.today.onchange = () => { S.todayOnly = $.today.checked; S.todayAuto = false; fetchEvents(true); };
    tl.append($.today, document.createTextNode('Today only'));
    $.evBox.appendChild(tl);
    $.pickHint = el('div', 'pz-hint', 'Tap an event.'); $.evBox.appendChild($.pickHint);
    $.list = el('div', 'pz-list'); $.evBox.appendChild($.list);
    $.photoRow = el('div'); $.photoRow.style.marginTop = '10px'; $.photoRow.hidden = true;
    const pl = el('label', 'pz-check'); $.photoCb = el('input'); $.photoCb.type = 'checkbox';
    $.photoLbl = el('span', '', 'Use the event photo');
    $.photoCb.onchange = () => { S.usePhoto = $.photoCb.checked; if (S.usePhoto && S.layout === 'type') setLayout('photo', true); schedule(); };
    pl.append($.photoCb, $.photoLbl);
    $.consent = el('div', 'pz-consent', CONSENT_HINT);
    $.photoRow.append(pl, $.consent);
    $.evBox.appendChild($.photoRow);
    s1.appendChild($.evBox);

    $.cuBox = el('div'); $.cuBox.hidden = true; $.cuBox.style.marginTop = '12px';
    $.cuSingle = el('div', 'pz-grid');
    $.cuSingle.append(
      field('Event name', 'c-name', { maxlength: '90', placeholder: 'e.g. Sunset Sessions' }, true),
      field('Date', 'c-date', { type: 'date' }), field('Time', 'c-time', { type: 'time' }),
      field('Venue', 'c-venue', { maxlength: '80' }), field('City', 'c-city', { maxlength: '40', value: 'Durban' }),
      field('Genre', 'c-genre', { maxlength: '30', placeholder: 'Optional' }),
      field('Organiser', 'c-org', { maxlength: '60', placeholder: 'Optional' }),
      field('Price', 'c-price', { tag: 'select', opts: [['none', 'No price line'], ['free', 'Free entry'], ['paid', 'Paid']] }, true),
      field('From (R)', 'c-min', { type: 'number', min: '0', inputmode: 'numeric' }), field('To (R, optional)', 'c-max', { type: 'number', min: '0', inputmode: 'numeric' }),
      field('Ticket seller website (optional)', 'c-site', { maxlength: '80', placeholder: 'e.g. quicket.co.za' }, true),
      field('Line-up (one per line, up to 5)', 'c-lineup', { tag: 'textarea', rows: '4', maxlength: '320' }, true),
    );
    $.cuList = el('div', 'pz-grid'); $.cuList.hidden = true;
    $.cuList.append(field('Events (one per line: time | name | venue)', 'c-rows', { tag: 'textarea', rows: '5', maxlength: '600', placeholder: '20:00 | Sunset Sessions | Max\'s Lifestyle, Umlazi' }, true));
    $.cuBox.append($.cuSingle, $.cuList);
    s1.appendChild($.cuBox);
    ctl.appendChild(s1);

    // 2. Look
    const s2 = el('div', 'pz-sec');
    s2.appendChild(el('div', 'pz-h', 'Layout'));
    $.layRow = chipRow(LAYOUTS, S.layout, l => setLayout(l), 'Layout'); $.layRow.classList.add('pz-lays'); s2.appendChild($.layRow);
    $.listOpts = el('div', 'pz-grid'); $.listOpts.hidden = true; $.listOpts.style.marginTop = '12px';
    const wl = el('label'); wl.appendChild(document.createTextNode('Heading'));
    $.when = el('select', 'inp'); $.when.id = 'pz-when'; [['Tonight', 'Tonight in …'], ['This weekend', 'This weekend in …']].forEach(([v, x]) => { const o = el('option', '', x); o.value = v; $.when.appendChild(o); });
    $.when.onchange = () => { S.when = $.when.value; syncTodayAuto(); renderList(); schedule(); };
    wl.appendChild($.when);
    const cl = el('label'); cl.appendChild(document.createTextNode('City'));
    $.city = el('input', 'inp'); $.city.value = S.city; $.city.maxLength = 30;
    $.city.oninput = () => { S.city = $.city.value; S.cityTouched = true; schedule(); };
    cl.appendChild($.city);
    $.listOpts.append(wl, cl);
    s2.appendChild($.listOpts);
    s2.appendChild(el('div', 'pz-h', 'Size'));
    $.sizeRow = chipRow(SIZES, S.size, setSize, 'Size'); $.sizeRow.classList.add('pz-sizes'); s2.appendChild($.sizeRow);
    ctl.appendChild(s2);

    // 3. Preview + export
    const pv = el('div', 'pz-prev');
    $.canvas = el('canvas'); $.canvas.width = 1080; $.canvas.height = 1350; $.canvas.setAttribute('role', 'img'); $.canvas.hidden = true;
    $.prevEmpty = el('div', 'pz-prev-empty', 'Pick an event or switch to Custom text to see your poster here.');
    $.note = el('div', 'msg pz-note'); $.note.setAttribute('role', 'status');
    const acts = el('div', 'pz-acts');
    $.share = el('button', 'btn btn-surf', 'Share'); $.share.type = 'button'; $.share.onclick = doShare;
    $.dl = el('button', 'btn btn-or', 'Download PNG'); $.dl.type = 'button'; $.dl.onclick = doDownload;
    $.share.hidden = !shareSupported();
    acts.append($.share, $.dl);
    pv.append($.canvas, $.prevEmpty, $.note, acts);
    wrap.appendChild(pv);
    syncActions(false);
    return true;
  }

  async function adminUserId() {
    try { if (typeof sb !== 'undefined') { const { data } = await sb.auth.getSession(); return (data && data.session && data.session.user && data.session.user.id) || null; } } catch {}
    return null;
  }

  window.loadPosterEvents = async function () {
    if (!S.ready) {
      if (!build()) return;
      S.ready = true;
      S.adminId = await adminUserId();
      fetchEvents(true);
      return;
    }
    if (!S.events.length && !S.loading) fetchEvents(true);
  };
})();
