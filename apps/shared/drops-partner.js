/* Creator Drops panel for the business and organiser dashboards (db/drops.sql, GET /api/drops/partner).
   DropsPartner.mount(el, { getToken, open })
     el        container to fill
     getToken  async () => access token
     open()    shows the tab the panel is on (used when the page opens with #drops, e.g. from a notification)
   The creator is "Creator #NNN"; their handle and video only once the video is posted. Results are counted
   on Pulsefy (visits and taps through the Drop, the place's saves/likes before vs after), never who. */
(function () {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STEP = {
    PITCHED: ['Finding a creator', '#B026FF'], ACCEPTED: ['Creator picked', '#B026FF'], BRIEFED: ['Creator briefed', '#B026FF'],
    SCHEDULED: ['Booked', '#00C2FF'], IN_PROGRESS: ['Creator is there now', '#00C2FF'], CONTENT_SUBMITTED: ['Video in review', '#FF9F1A'],
    IN_REVIEW: ['Video in review', '#FF9F1A'], APPROVED: ['Video approved', '#2ECC71'], POSTED: ['Live', '#2ECC71'],
    COMPLETED: ['Done', '#9A8BC4'], REJECTED: ['Cancelled', '#9A8BC4'], SKIP_ATTEMPT: ["Didn't happen", '#9A8BC4'], NO_SHOW: ["Didn't happen", '#9A8BC4'],
  };
  const NOTE = 'All Drops are managed through Pulsefy. Please do not contact each other directly — Pulsefy will coordinate everything.';
  const when = iso => iso ? new Date(iso).toLocaleString('en-ZA', { timeZone: 'Africa/Johannesburg', weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  const safeLink = u => /^https:\/\/([a-z0-9-]+\.)*(tiktok|instagram)\.com\//i.test(u || '') ? u : null;

  function results(r, kind, id) {
    if (!r) return '';
    const tile = (n, label, tid) => `<div${tid ? ` id="${tid}"` : ''} style="flex:1 1 30%;min-width:88px;background:rgba(255,255,255,.04);border:1px solid rgba(168,108,255,.16);border-radius:12px;padding:8px 10px">
      <div style="font-family:'Syne',sans-serif;font-size:1.1rem;font-weight:800;font-variant-numeric:tabular-nums">${esc(n)}</div><div style="font-size:.66rem;color:var(--mu2,#B09CC8)">${label}</div></div>`;
    const ba = (a, b) => `${Number(a) || 0} → ${Number(b) || 0}`;
    return `<div style="margin-top:10px">
      <div style="font-size:.62rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mu,#9A8BC4);margin-bottom:6px">Results on Pulsefy</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px">
        ${tile(r.visits || 0, 'said the visit code at your place', 'dvr-' + esc(id))}
        ${tile(r.view || 0, 'opened from the video link')}${tile(r.pin || 0, 'tapped the Drop box on the map')}
        ${tile(r.directions || 0, 'tapped Directions')}${kind === 'event' ? tile(r.tickets || 0, 'tapped Get tickets') : ''}
        ${tile(ba(r.saves_before, r.saves_after), 'saves, 14 days before → after')}${kind === 'event' ? tile(ba(r.likes_before, r.likes_after), 'likes, 14 days before → after') : ''}
      </div>
      <div style="font-size:.62rem;color:var(--mu,#9A8BC4);margin-top:6px;line-height:1.45">Visit code: the visits you counted. The rest: people, not taps; each phone counts once. Views and likes on TikTok or Instagram aren't included.</div>
    </div>`;
  }

  function card(d) {
    const st = STEP[d.status] || [d.status, '#9A8BC4'];
    const vid = safeLink(d.content_url);
    const handles = [d.handle_instagram && `<a href="https://www.instagram.com/${encodeURIComponent(d.handle_instagram)}/" target="_blank" rel="noopener" style="color:var(--cy,#00EEFF)">@${esc(d.handle_instagram)}</a>`,
      d.handle_tiktok && `<a href="https://www.tiktok.com/@${encodeURIComponent(d.handle_tiktok)}" target="_blank" rel="noopener" style="color:var(--cy,#00EEFF)">TikTok @${esc(d.handle_tiktok)}</a>`].filter(Boolean).join(' · ');
    return `<div style="background:var(--surf,#241652);border:1px solid var(--border,rgba(168,108,255,.16));border-radius:16px;padding:13px 14px;margin-bottom:10px">
      <div style="display:flex;align-items:flex-start;gap:8px">
        <div style="flex:1;min-width:0">
          <div style="font-family:'Syne',sans-serif;font-size:.86rem;font-weight:800">${esc(d.title)}</div>
          <div style="font-size:.68rem;color:var(--mu2,#B09CC8);margin-top:2px">${esc([d.place, when(d.scheduled_for), d.night ? '🌙 Night' : ''].filter(Boolean).join(' · '))}</div>
        </div>
        <span style="flex-shrink:0;padding:4px 10px;border-radius:50px;font-size:.62rem;font-weight:700;color:#fff;background:${st[1]}">${esc(st[0])}</span>
      </div>
      ${d.offer_text ? `<div style="font-size:.74rem;margin-top:8px">🎁 ${esc(d.offer_text)}</div>` : ''}
      ${d.creator ? `<div style="font-size:.72rem;margin-top:6px;color:var(--mu2,#B09CC8)">🎬 ${esc(d.creator)}${handles ? ' · ' + handles : ''}</div>` : ''}
      ${vid ? `<a href="${esc(vid)}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;min-height:40px;margin-top:8px;padding:0 14px;border-radius:50px;background:linear-gradient(135deg,#B026FF,#FF2D88);color:#fff;font-size:.74rem;font-weight:700;text-decoration:none">▶ Watch the video</a>` : ''}
      ${code(d)}
      ${results(d.results, d.kind, d.id)}
    </div>`;
  }

  // Visit code: the creator puts it in the caption; the staff tap +1 when a customer says it.
  function code(d) {
    if (!/^[A-Z2-9]{5}$/.test(d.visit_code || '')) return '';
    const c = 'PULSE-' + d.visit_code, id = esc(d.id);
    const btn = (delta, label, aria) => `<button type="button" data-visit="${delta}" data-id="${id}" aria-label="${aria}" style="min-width:48px;min-height:44px;padding:0 14px;border-radius:50px;border:1px solid rgba(168,108,255,.3);background:${delta > 0 ? 'linear-gradient(135deg,#FF2D9A,#FF7A2F)' : 'transparent'};color:#fff;font-family:'Syne',sans-serif;font-size:.8rem;font-weight:800;cursor:pointer">${label}</button>`;
    return `<div style="margin-top:10px;padding:10px 12px;border-radius:12px;background:rgba(255,122,47,.08);border:1px dashed rgba(255,122,47,.45)">
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <div style="flex:1;min-width:150px">
          <div style="font-size:.6rem;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:var(--mu,#9A8BC4)">Visit code</div>
          <div style="font-family:'Syne',sans-serif;font-size:1.05rem;font-weight:800;letter-spacing:.06em">${esc(c)}</div>
        </div>
        ${d.can_count_visits ? `<div style="display:flex;align-items:center;gap:6px">${btn(-1, '−1', 'Take back one visit')}
          <span id="dv-${id}" style="min-width:34px;text-align:center;font-family:'Syne',sans-serif;font-weight:800;font-variant-numeric:tabular-nums">${esc(d.visits || 0)}</span>${btn(1, '+1 visit', 'Count one visit')}</div>` : ''}
      </div>
      <div style="font-size:.66rem;color:var(--mu2,#B09CC8);margin-top:6px;line-height:1.45">${d.can_count_visits
        ? 'When a customer says this code at the till or door, tap +1 visit. Tell your staff.'
        : 'The creator puts this code in the video. Once the video is approved you can count customers who say it here.'}</div>
    </div>`;
  }

  async function load(el, opts) {
    try {
      const token = await opts.getToken();
      if (!token) return;
      const r = await fetch('/api/drops/partner', { headers: { Authorization: 'Bearer ' + token } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || 'Could not load your Drops');
      const drops = Array.isArray(j.drops) ? j.drops : [];
      el.innerHTML = `<div style="margin-bottom:16px">
        <div style="font-family:'Syne',sans-serif;font-size:.92rem;font-weight:800;margin-bottom:4px">🎬 Creator Drops</div>
        ${drops.length ? drops.map(card).join('') + `<div style="font-size:.66rem;color:var(--mu,#9A8BC4);line-height:1.5">${esc(NOTE)}</div>`
          : '<div style="font-size:.74rem;color:var(--mu2,#B09CC8);line-height:1.55">A Pulsefy creator visits, films and posts about your place, and a smoking Drop box 📦 shows it on the map. When Pulsefy sets up a Drop with you, its progress and results show here.</div>'}
      </div>`;
      if (!el._pfVisit) {
        el._pfVisit = true;
        el.addEventListener('click', async ev => {
          const b = ev.target.closest('button[data-visit]');
          if (!b || b.disabled) return;
          b.disabled = true;
          try {
            const t = await opts.getToken();
            const r = await fetch('/api/drops/' + encodeURIComponent(b.dataset.id) + '/visit', { method: 'POST',
              headers: { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }, body: JSON.stringify({ delta: Number(b.dataset.visit) }) });
            const j = await r.json().catch(() => ({}));
            if (!r.ok) throw new Error(j.error || 'Could not save the visit');
            const n = el.querySelector('#dv-' + CSS.escape(b.dataset.id)); if (n) n.textContent = String(j.visits);
            const t2 = el.querySelector('#dvr-' + CSS.escape(b.dataset.id) + ' div'); if (t2) t2.textContent = String(j.visits);
          } catch (e) { alert(e.message || 'Could not save the visit'); }
          finally { b.disabled = false; }
        });
      }
      if (location.hash === '#drops' && opts.open) { opts.open(); setTimeout(() => el.scrollIntoView({ behavior: 'smooth', block: 'start' }), 300); }
    } catch (e) {
      el.innerHTML = `<div style="font-size:.72rem;color:var(--mu,#9A8BC4);margin-bottom:12px">🎬 ${esc(e.message || 'Could not load your Drops')}</div>`;
    }
  }

  window.DropsPartner = { mount(el, opts) {
    if (!el || !opts || typeof opts.getToken !== 'function') return;
    load(el, opts);
    // A Drop notification tapped on this page only changes the hash: reload the panel and jump to it.
    window.addEventListener('hashchange', () => { if (location.hash === '#drops') { if (typeof closeSNPanel === 'function') closeSNPanel(); load(el, opts); } });
  } };
})();
