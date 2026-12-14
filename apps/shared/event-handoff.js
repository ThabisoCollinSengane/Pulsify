/* Post an event as Pulsefy, from the admin assistants (/admin, /leads).
 *
 *   EventHandoff.card({ organiser }) -> a DOM element (the assistants' .as-tpl card)
 *
 * The admin picks a poster and/or types details (a Quicket event link is split out into url) and an organiser
 * name. "Open in the organiser dashboard" stores it in Cache Storage 'pf-handoff' ('/__handoff/meta' JSON
 * { at, name, text, url, organiser } + '/__handoff/poster' blob) and opens /organizer?handoff=1, where
 * pickUpHandoff() (admins only) hands it to the Lumi chat (LumiPartner.post). Only our own page JS writes
 * 'pf-handoff' (sw.js only writes 'pf-share'), so /organizer starts Lumi at once. Nothing is published here.
 * Built with createElement/textContent only. Source stays ASCII. */
(function () {
  'use strict';
  if (window.EventHandoff) return;

  const QK_LINK = /https?:\/\/(?:www\.)?quicket\.co\.za\/events\/\d+[^\s]*/i;
  const MAX_BYTES = 15 * 1024 * 1024;
  const GO_LABEL = 'Open in the organiser dashboard';
  const NO_CACHE = "Couldn't hand this over on this browser. Open /organizer and use \u2728 Post with Lumi.";

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function btn(cls, text) { const b = el('button', cls, text); b.type = 'button'; return b; }

  async function stash(meta, file) {
    await caches.delete('pf-handoff');
    const c = await caches.open('pf-handoff');
    if (file) await c.put('/__handoff/poster', new Response(file, { headers: { 'Content-Type': file.type } }));
    await c.put('/__handoff/meta', new Response(JSON.stringify(meta), { headers: { 'Content-Type': 'application/json' } }));
  }

  function card(opts) {
    let poster = null;
    const box = el('div', 'as-tpl');
    box.appendChild(el('div', 'as-tpl-name', 'Post an event as Pulsefy'));
    box.appendChild(el('div', 'as-tpl-note', 'Opens the organiser dashboard. Lumi reads the poster and fills the event form; you check it, then preview and publish.'));

    const file = el('input');
    file.type = 'file';
    file.accept = 'image/jpeg,image/png,image/webp';
    file.hidden = true;
    const pick = btn('as-act-btn', '\uD83D\uDCCE Choose poster');
    const fname = el('div', 'as-tpl-note', 'No poster chosen');

    const txtLbl = el('label', 'as-lbl', 'Details or a Quicket link (optional)');
    const txt = el('textarea', 'inp');
    txt.maxLength = 2000;
    txt.rows = 3;
    txtLbl.appendChild(txt);

    const orgLbl = el('label', 'as-lbl', 'Organiser name (shown on the event)');
    const org = el('input', 'inp');
    org.type = 'text';
    org.maxLength = 80;
    org.autocomplete = 'off';
    org.value = String((opts && opts.organiser) || '').trim().slice(0, 80);
    orgLbl.appendChild(org);
    const orgNote = el('div', 'as-tpl-note', "Only post under an organiser's name if they've said yes.");

    const err = el('div', 'as-err');
    const row = el('div', 'as-confirm-row');
    const go = btn('as-act-btn as-go', GO_LABEL);
    const no = btn('as-cancel', 'Cancel');
    row.append(go, no);
    box.append(file, pick, fname, txtLbl, orgLbl, orgNote, err, row);

    pick.addEventListener('click', () => file.click());
    file.addEventListener('change', () => {
      const f = file.files && file.files[0];
      file.value = '';
      if (!f) return;
      err.textContent = '';
      if (!/^image\/(jpeg|png|webp)$/.test(f.type)) { err.textContent = 'Use a JPG, PNG or WebP poster.'; return; }
      if (f.size > MAX_BYTES) { err.textContent = 'That poster is too big (over 15 MB). Use a smaller copy.'; return; }
      poster = f;
      fname.textContent = f.name;
    });
    no.addEventListener('click', () => box.remove());
    go.addEventListener('click', async () => {
      if (go.disabled) return;
      err.textContent = '';
      const raw = txt.value.trim();
      if (!poster && !raw) { err.textContent = 'Add a poster or a few details.'; return; }
      const link = (raw.match(QK_LINK) || [])[0] || '';
      const meta = {
        at: Date.now(),
        name: poster ? String(poster.name || 'poster').slice(0, 100) : '',
        text: (link ? raw.replace(link, '') : raw).trim(),
        url: link.slice(0, 300),
        organiser: org.value.trim().slice(0, 80),
      };
      go.disabled = no.disabled = pick.disabled = true;
      go.textContent = 'Opening\u2026';
      try {
        if (!('caches' in window)) throw new Error('no Cache Storage');
        await stash(meta, poster);
      } catch (e) {
        err.textContent = NO_CACHE;
        go.disabled = no.disabled = pick.disabled = false;
        go.textContent = GO_LABEL;
        return;
      }
      // Back from /organizer (page restored from the back/forward cache): the buttons work again.
      addEventListener('pageshow', () => { go.disabled = no.disabled = pick.disabled = false; go.textContent = GO_LABEL; }, { once: true });
      location.href = '/organizer?handoff=1';
    });
    return box;
  }

  window.EventHandoff = { card };
})();
