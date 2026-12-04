/* The Pulsefy orb: the plain glossy orange dot from the logo. No face, shades, flames or ring.
   It replaced Dot, the playful mascot, on 4 Dec 2026 (owner: more professional, less distracting).
   Dot is in git history (this file before that date) if it is ever wanted back.
   Same API as Dot, so pages keep their calls:
   PulseMascot.mount(el, {size, message, side}) -> {el, btn, say, setMood, react}
     size = the width Dot used (the orb is 70% of it); moods and reactions are accepted and ignored.
     The orb is decorative; with data-interactive on el (the Pulse menu FAB) it is a menu button.
   PulseMascot.scan(root)      mounts [data-pulse-mascot] (+ data-size, data-msg, data-side)
   PulseMascot.celebrate(msg)  a short status pill with the orb, for the person's own actions
                               (posted, mission complete). No pop-ups for likes, saves, follows or RSVPs.
   ASCII-only source. */
(function () {
  'use strict';
  if (window.PulseMascot) return;
  var ORB = '/mascot/dot-orb.webp';
  // The orb image is 300x360 with the ball centred at (150,225), 211 px across: these put the
  // ball exactly inside a square box.
  var IMG = 'position:absolute;width:142.2%;height:auto;left:-21.1%;top:-56.6%;pointer-events:none;-webkit-user-drag:none;user-select:none';
  var CSS =
'.pm-w{position:relative;display:inline-flex;flex-direction:column;align-items:center;gap:8px;vertical-align:middle}.pm-left{flex-direction:row}.pm-bottom{flex-direction:column-reverse}' +
'.pm{position:relative;display:block;flex-shrink:0;width:var(--s);height:var(--s);padding:0;margin:0;border:0;border-radius:50%;background:none;cursor:default;-webkit-tap-highlight-color:transparent}' +
'.pm:focus-visible{outline:2px solid #00EEFF;outline-offset:3px}' +
'.pm img,.pm-ti img{' + IMG + '}' +
'.pm-glow{position:absolute;left:-25%;top:-25%;width:150%;height:150%;border-radius:50%;background:radial-gradient(closest-side,rgba(255,107,0,.4),rgba(255,107,0,0));animation:pmGlow 4s ease-in-out infinite alternate;pointer-events:none}' +
'@keyframes pmGlow{from{opacity:.55}to{opacity:1}}' +
'.pm-say{position:relative;z-index:2;max-width:190px;padding:7px 12px;border-radius:14px;background:#F4EDFF;color:#1A0933;font:700 .72rem/1.3 Syne,sans-serif;text-align:center;box-shadow:0 6px 18px rgba(10,0,30,.45)}' +
'.pm-say::after{content:"";position:absolute;left:50%;bottom:-5px;width:10px;height:10px;margin-left:-5px;background:inherit;transform:rotate(45deg);border-radius:2px}' +
'.pm-left .pm-say::after{left:auto;right:-5px;bottom:50%;margin:0 0 -5px}.pm-bottom .pm-say::after{bottom:auto;top:-5px}' +
'.pm-cel{position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 110px);z-index:4500;display:flex;align-items:center;gap:10px;max-width:calc(100vw - 32px);padding:8px 16px 8px 8px;border-radius:999px;background:#241652;border:1px solid rgba(168,108,255,.32);color:#F4EDFF;font:600 .84rem/1.3 "DM Sans",sans-serif;box-shadow:0 10px 30px rgba(10,0,30,.5);pointer-events:none;opacity:0;transform:translate(-50%,-8px);transition:transform .3s ease,opacity .25s}' +
'.pm-cel.in{opacity:1;transform:translate(-50%,0)}' +
'.pm-ti{position:relative;flex-shrink:0;width:28px;height:28px}' +
'@media (prefers-reduced-motion:reduce){.pm-glow{animation:none}.pm-cel{transition:none}}';

  var cssDone = 0;
  function css() {
    if (cssDone) return;
    cssDone = 1;
    var s = document.createElement('style');
    s.textContent = CSS;
    document.head.appendChild(s);
  }
  function orbImg() {
    var im = document.createElement('img'), n = 0;
    im.alt = ''; im.draggable = false; im.src = ORB;
    // A dropped download would leave an empty glow: retry a few times
    im.addEventListener('error', function () { if (n++ < 3) setTimeout(function () { im.src = ORB + '?r=' + n; }, 1500 * n); });
    return im;
  }

  function mount(el, o) {
    if (!el) return null;
    if (el._pm) return el._pm;
    css();
    o = o || {};
    var ds = el.dataset || {};
    var size = +o.size || +ds.size || 96;
    var msg = o.message != null ? o.message : (ds.msg || '');
    el.textContent = '';
    var w = document.createElement('span');
    w.className = 'pm-w pm-' + (o.side || ds.side || 'top');
    w.innerHTML = '<span class="pm-say" hidden></span>' + ('interactive' in ds
      ? '<button type="button" class="pm" aria-label="Pulse menu" aria-haspopup="true" aria-expanded="false" style="cursor:pointer">'
      : '<span class="pm" aria-hidden="true">') + '<span class="pm-glow"></span></' + ('interactive' in ds ? 'button' : 'span') + '>';
    el.appendChild(w);
    var say = w.firstChild, btn = w.lastChild;
    btn.style.setProperty('--s', Math.round(size * 0.7) + 'px');
    btn.appendChild(orbImg());
    var inst = {
      el: w, btn: btn, mood: 'idle',
      setMood: function () { return inst; },
      react: function () { return inst; },
      say: function (text) {
        say.hidden = !text;
        if (text) say.textContent = text;
        return inst;
      }
    };
    inst.say(msg);
    el._pm = inst;
    return inst;
  }

  function scan(root) {
    var els = (root || document).querySelectorAll('[data-pulse-mascot]');
    for (var i = 0; i < els.length; i++) mount(els[i]);
  }

  function celebrate(message) {
    if (!message) return null;
    css();
    var host = document.createElement('div'), ic = document.createElement('span'), tx = document.createElement('span');
    host.className = 'pm-cel';
    host.setAttribute('role', 'status');
    ic.className = 'pm-ti';
    ic.appendChild(orbImg());
    tx.textContent = message;
    host.appendChild(ic); host.appendChild(tx);
    document.body.appendChild(host);
    requestAnimationFrame(function () { requestAnimationFrame(function () { host.classList.add('in'); }); });
    setTimeout(function () { host.classList.remove('in'); }, 2500);
    setTimeout(function () { host.remove(); }, 2900);
    return host;
  }

  window.PulseMascot = { mount: mount, scan: scan, celebrate: celebrate };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { scan(); });
  else scan();
})();
