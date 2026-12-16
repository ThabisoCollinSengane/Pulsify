/* Pulsefy pin picker — a small map with a draggable pin so organisers and
   businesses confirm the exact spot of a venue instead of typing numbers.
   Served at /apps/shared/pin-picker.js. Used by /organizer (create + edit event), /business (business location) and /admin (Events → 📍 Location, loaded on demand).

   PinPicker.mount(boxEl, {
     lat, lon,                 // starting point (optional)
     query: () => 'venue, city',  // used by "Find venue" and when there is no start point
     onChange(lat, lon, source)   // source: 'pin' | 'gps' | 'lookup' | 'search' | 'coords'
   })  -> { resize() }

   Search box: /api/geocode?search= on Enter or the Search button only (Nominatim
   forbids search-as-you-type) → up to 5 places to tap. Coordinates box: "-29.85, 31.02"
   (comma, space or semicolon; what Google Maps copies) → Go.

   The map is only created when mount() is called, so opening a dashboard
   does not cost a Mapbox map load. Coordinates outside South Africa
   (lat -35..-22, lon 16..33) are refused. */
(function () {
  const TOKEN = 'pk.eyJ1IjoidGhhY29sbGluMiIsImEiOiJjbXU1dm1ucnIwNHFqMnhzYmlhM2hhdWF5In0.fkNIi485olS5p3JF-2fDRw';
  const GL = 'https://api.mapbox.com/mapbox-gl-js/v3.8.0/mapbox-gl';
  const DURBAN = [31.0218, -29.8587];
  const inSA = (la, lo) => isFinite(la) && isFinite(lo) && la >= -35 && la <= -22 && lo >= 16 && lo <= 33;

  let glReady = null;
  function loadGL() {
    if (window.mapboxgl) return Promise.resolve();
    if (glReady) return glReady;
    glReady = new Promise((res, rej) => {
      const css = document.createElement('link'); css.rel = 'stylesheet'; css.href = GL + '.css'; document.head.appendChild(css);
      const js = document.createElement('script'); js.src = GL + '.js'; js.onload = res; js.onerror = () => { glReady = null; rej(new Error('Map failed to load')); };
      document.head.appendChild(js);
    });
    return glReady;
  }

  const INP = 'flex:1;min-width:0;min-height:44px;box-sizing:border-box;border-radius:10px;border:1px solid rgba(168,108,255,.32);background:#1C1140;color:#F4EDFF;padding:0 12px;font:16px DM Sans,sans-serif';
  const BTN = 'min-height:44px;border-radius:10px;border:1px solid rgba(168,108,255,.32);background:transparent;color:#F4EDFF;font:700 .76rem Syne,sans-serif;cursor:pointer';
  // "-29.85, 31.02" / "-29.85 31.02" / "-29.85;31.02" → [lat, lon] or null
  function parseLatLon(t) {
    const m = String(t || '').trim().match(/^(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/);
    return m ? [parseFloat(m[1]), parseFloat(m[2])] : null;
  }

  function mount(box, opts) {
    opts = opts || {};
    box.innerHTML =
      '<div class="pp-map" style="height:230px;border-radius:12px;overflow:hidden;background:#1C1140;border:1px solid rgba(168,108,255,.32)"></div>' +
      '<div class="pp-msg" role="status" style="font-size:.74rem;line-height:1.45;color:#B09CC8;margin:8px 2px 8px;min-height:18px">Loading map…</div>' +
      '<div style="display:flex;gap:8px;margin-bottom:8px">' +
        '<input type="text" class="pp-q" maxlength="120" enterkeyhint="search" placeholder="Search a place, street or venue" aria-label="Search a place" style="' + INP + '">' +
        '<button type="button" class="pp-search" style="' + BTN + ';flex:0 0 auto;padding:0 14px">Search</button>' +
      '</div>' +
      '<div class="pp-results" style="display:none;flex-direction:column;gap:6px;margin-bottom:8px"></div>' +
      '<div style="display:flex;gap:8px;margin-bottom:8px">' +
        '<input type="text" class="pp-ll" maxlength="60" enterkeyhint="go" placeholder="Coordinates, e.g. -29.85, 31.02" aria-label="Coordinates (latitude, longitude)" style="' + INP + '">' +
        '<button type="button" class="pp-go" style="' + BTN + ';flex:0 0 auto;padding:0 18px">Go</button>' +
      '</div>' +
      '<div style="display:flex;gap:8px">' +
        '<button type="button" class="pp-find" style="flex:1;min-height:44px;border-radius:10px;border:1px solid rgba(168,108,255,.32);background:transparent;color:#F4EDFF;font:700 .76rem Syne,sans-serif;cursor:pointer">🔎 Find venue</button>' +
        '<button type="button" class="pp-gps" style="flex:1;min-height:44px;border-radius:10px;border:1px solid rgba(168,108,255,.32);background:transparent;color:#F4EDFF;font:700 .76rem Syne,sans-serif;cursor:pointer">📍 I\'m there now</button>' +
      '</div>';
    const mapEl = box.querySelector('.pp-map'), msgEl = box.querySelector('.pp-msg');
    const say = (t, bad) => { msgEl.textContent = t; msgEl.style.color = bad ? '#FF2D88' : '#B09CC8'; };
    let map = null, marker = null;

    function place(la, lo, source, zoom) {
      if (!inSA(la, lo)) { say('That spot is outside South Africa — drag the pin onto the venue.', true); return false; }
      marker.setLngLat([lo, la]);
      map.easeTo({ center: [lo, la], zoom: zoom || Math.max(map.getZoom(), 16) });
      if (opts.onChange) opts.onChange(+la.toFixed(6), +lo.toFixed(6), source);
      return true;
    }

    async function find(initial) {
      const q = (opts.query && opts.query()) || '';
      if (!q.replace(/[,\s]/g, '')) {
        say(initial ? 'Drag the pin (or tap the map) onto the exact venue.' : 'Type the venue name and city first, then tap Find venue.', !initial);
        return;
      }
      say('Looking up "' + q + '"…');
      try {
        const parts = q.split(',');
        const r = await fetch('/api/geocode?venue=' + encodeURIComponent(parts[0].trim()) + '&city=' + encodeURIComponent(parts.slice(1).join(',').trim()));
        const d = r.ok ? await r.json() : {};
        if (d.lat && d.lon && place(d.lat, d.lon, 'lookup', 16)) {
          say('Found it. Check the pin is on the right building — drag it if not.');
          return;
        }
      } catch (_) { /* fall through */ }
      say(initial ? 'Drag the pin (or tap the map) onto the exact venue.' : 'Couldn\'t find that venue — drag the pin (or tap the map) onto it.', !initial);
    }

    function gps() {
      if (!navigator.geolocation) { say('Location isn\'t available on this device.', true); return; }
      say('Getting your location…');
      navigator.geolocation.getCurrentPosition(
        p => { if (place(p.coords.latitude, p.coords.longitude, 'gps', 17)) say('Pin set to where you are. Drag it if the entrance is elsewhere.'); },
        () => say('Couldn\'t get your location — drag the pin instead.', true),
        { enableHighAccuracy: true, timeout: 12000 });
    }

    const qEl = box.querySelector('.pp-q'), resEl = box.querySelector('.pp-results'), searchBtn = box.querySelector('.pp-search');
    const llEl = box.querySelector('.pp-ll');
    async function search() {
      const t = qEl.value.replace(/\s+/g, ' ').trim();
      resEl.style.display = 'none'; resEl.textContent = '';
      if (t.length < 2) { say('Type a place, street or venue name, then tap Search.', true); return; }
      searchBtn.disabled = true;
      say('Searching for "' + t + '"…');
      let list = null;
      try {
        const r = await fetch('/api/geocode?search=' + encodeURIComponent(t));
        const d = await r.json().catch(() => ({}));
        if (r.ok) list = d.results || [];
        else say(r.status === 429 ? 'Too many searches. Wait a minute and try again.' : (d.error || 'Search failed. Try again.'), true);
      } catch (_) { say('Search failed. Check your connection and try again.', true); }
      searchBtn.disabled = false;
      if (!list) return;
      if (!list.length) { say('Nothing found for "' + t + '". Try another spelling or a nearby street, or drag the pin.', true); return; }
      list.forEach(c => {
        const b = document.createElement('button');
        b.type = 'button';
        b.style.cssText = BTN + ';text-align:left;padding:8px 12px;font-weight:400;display:block;width:100%';
        const n = document.createElement('div'); n.style.cssText = 'font:700 .8rem Syne,sans-serif'; n.textContent = c.label || 'Unnamed place';
        const a = document.createElement('div'); a.style.cssText = 'font:.72rem DM Sans,sans-serif;color:#B09CC8;margin-top:2px'; a.textContent = c.area || '';
        b.append(n, a);
        b.onclick = () => {
          if (!map || !place(+c.lat, +c.lon, 'search', 17)) return;
          resEl.style.display = 'none'; resEl.textContent = '';
          say('Pin moved to ' + (c.label || 'that place') + '. Drag it onto the exact entrance if needed.');
        };
        resEl.appendChild(b);
      });
      resEl.style.display = 'flex';
      say('Tap the right place below.');
    }
    function goCoords() {
      const ll = parseLatLon(llEl.value);
      if (!ll) { say('Type the coordinates as latitude, longitude, e.g. -29.85, 31.02', true); return; }
      if (!inSA(ll[0], ll[1])) { say('Those coordinates are outside South Africa. Latitude must be -35 to -22 and longitude 16 to 33, e.g. -29.85, 31.02', true); return; }
      if (place(ll[0], ll[1], 'coords', 17)) say('Pin set to ' + ll[0] + ', ' + ll[1] + '. Drag it if it isn\'t on the venue.');
    }
    const onEnter = fn => e => { if (e.key === 'Enter') { e.preventDefault(); if (map) fn(); } };
    qEl.addEventListener('keydown', onEnter(search));
    llEl.addEventListener('keydown', onEnter(goCoords));
    searchBtn.onclick = () => map && search();
    box.querySelector('.pp-go').onclick = () => map && goCoords();
    box.querySelector('.pp-find').onclick = () => map && find(false);
    box.querySelector('.pp-gps').onclick = () => map && gps();

    loadGL().then(() => {
      window.mapboxgl.accessToken = TOKEN;
      const has = inSA(+opts.lat, +opts.lon);
      const start = has ? [+opts.lon, +opts.lat] : DURBAN;
      map = new window.mapboxgl.Map({ container: mapEl, style: 'mapbox://styles/mapbox/streets-v12', center: start, zoom: has ? 16 : 11, attributionControl: true, dragRotate: false, pitchWithRotate: false });
      map.touchZoomRotate.disableRotation();
      marker = new window.mapboxgl.Marker({ color: '#FF6B00', draggable: true }).setLngLat(start).addTo(map);
      marker.on('dragend', () => { const p = marker.getLngLat(); if (place(p.lat, p.lng, 'pin')) say('Pin placed ✓ — this exact spot shows on the Pulsefy map.'); });
      map.on('click', e => { if (place(e.lngLat.lat, e.lngLat.lng, 'pin')) say('Pin placed ✓ — this exact spot shows on the Pulsefy map.'); });
      if (has) say('Drag the pin (or tap the map) if it isn\'t on the exact venue.');
      else find(true);
    }).catch(e => say(e.message + ' — check your connection and try again.', true));

    return { resize: () => map && map.resize() };
  }

  window.PinPicker = { mount };
})();
