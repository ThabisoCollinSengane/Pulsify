/* The Pulsefy orb: the plain glossy orange dot from the logo. No face, shades, flames or ring.
   It replaced Dot, the playful mascot, on 4 Dec 2026 (owner: more professional, less distracting).
   Dot is in git history (this file before that date) if it is ever wanted back.
   The orb rests round and, now and then, turns gooey and re-forms (owner, 4 Dec 2026), by mood:
     idle   a gentle wobble every 10-16 s           sleepy a slow melt and drip every 9-13 s
     party  a bouncy squash every 6-9 s              cheer  splits into droplets that merge back, then wobbles
   Same API as Dot, so pages keep their calls:
   PulseMascot.mount(el, {size, mood, message, side}) -> {el, btn, say, setMood, react}
     size = the width Dot used (the orb is 70% of it). react() plays the re-form.
     The orb is decorative; with data-interactive on el (the Pulse menu FAB) it is a menu button.
   PulseMascot.scan(root)      mounts [data-pulse-mascot="<mood>"] (+ data-size, data-msg, data-side)
   PulseMascot.celebrate(msg)  a short status pill with the orb, for the person's own actions
                               (posted, mission complete). No pop-ups for likes, saves, follows or RSVPs.
   Reduced motion: the orb stays still. ASCII-only source. */
(function () {
  'use strict';
  if (window.PulseMascot) return;
  var ORB = '/mascot/dot-orb.webp';
  var RM = window.matchMedia ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };
  // The orb image is 300x360 with the ball centred at (150,225), 211 px across. The ball is drawn
  // 1.2x the box so it still fills the box while the box squishes into blob shapes.
  var IMG = 'position:absolute;width:170.6%;height:auto;left:-35.3%;top:-78%;max-width:none;pointer-events:none;-webkit-user-drag:none;user-select:none';
  var BR = 'border-radius:';
  var CSS =
'.pm-w{position:relative;display:inline-flex;flex-direction:column;align-items:center;gap:8px;vertical-align:middle}.pm-left{flex-direction:row}.pm-bottom{flex-direction:column-reverse}' +
'.pm{position:relative;display:block;flex-shrink:0;width:var(--s);height:var(--s);padding:0;margin:0;border:0;border-radius:50%;background:none;cursor:default;-webkit-tap-highlight-color:transparent}' +
'.pm:focus-visible{outline:2px solid #00EEFF;outline-offset:3px}' +
'.pm-glow{position:absolute;left:-25%;top:-25%;width:150%;height:150%;border-radius:50%;background:radial-gradient(closest-side,rgba(255,107,0,.4),rgba(255,107,0,0));animation:pmGlow 4s ease-in-out infinite alternate;pointer-events:none}' +
'@keyframes pmGlow{from{opacity:.55}to{opacity:1}}' +
'.pm-goo{position:absolute;left:0;top:0;width:100%;height:100%;pointer-events:none}' +
'.pm-body{position:absolute;left:0;top:0;width:100%;height:100%;overflow:hidden;border-radius:50%;transform-origin:50% 58%;font-size:var(--s,28px)}' +
'.pm-body img{' + IMG + '}' +
/* the ball's rim: pink on the right like the logo orb, warm light on the left */
'.pm-body::after{content:"";position:absolute;left:0;top:0;width:100%;height:100%;border-radius:inherit;box-shadow:inset -.07em -.03em .08em rgba(255,45,136,.7),inset .03em .04em .07em rgba(255,214,140,.35)}' +
'.pm-d{position:absolute;left:35%;top:35%;width:30%;height:30%;border-radius:50%;background:radial-gradient(circle at 35% 30%,#FFB347,#FF6A00 55%,#E8331E);opacity:0}' +
'.pm-m-wobble .pm-body{animation:pmWobble 1.6s ease-in-out}' +
'.pm-m-party .pm-body{animation:pmParty 1.3s ease-in-out}' +
'.pm-m-melt .pm-body{animation:pmMelt 2.6s ease-in-out}.pm-m-melt .pm-d1{animation:pmDrip 2.6s ease-in-out}' +
'.pm-m-reform .pm-body{animation:pmReform 1.9s cubic-bezier(.4,0,.3,1)}.pm-m-reform .pm-d{animation:pmDrop 1.9s cubic-bezier(.4,0,.3,1)}' +
'@keyframes pmWobble{0%{' + BR + '50%;transform:none}20%{' + BR + '58% 42% 55% 45%/45% 55% 45% 55%;transform:scale(1.07,.93)}' +
  '40%{' + BR + '42% 58% 46% 54%/56% 44% 56% 44%;transform:scale(.94,1.06)}60%{' + BR + '55% 45% 40% 60%/50% 60% 40% 50%;transform:scale(1.03,.97)}' +
  '80%{' + BR + '48% 52% 52% 48%/52% 48% 52% 48%;transform:scale(.99,1.01)}100%{' + BR + '50%;transform:none}}' +
'@keyframes pmParty{0%,100%{' + BR + '50%;transform:none}18%{' + BR + '50% 50% 46% 46%/58% 58% 42% 42%;transform:scale(1.14,.86)}' +
  '36%{' + BR + '46% 54% 50% 50%/48% 48% 52% 52%;transform:translateY(-10%) scale(.9,1.1) rotate(-6deg)}54%{' + BR + '50% 50% 46% 46%/58% 58% 42% 42%;transform:scale(1.1,.9)}' +
  '72%{' + BR + '54% 46% 50% 50%/48% 52% 48% 52%;transform:translateY(-6%) scale(.95,1.05) rotate(5deg)}88%{transform:scale(1.03,.97)}}' +
'@keyframes pmMelt{0%,100%{' + BR + '50%;transform:none}30%{' + BR + '50% 50% 44% 44%/62% 62% 38% 38%;transform:translateY(7%) scale(1.16,.84)}' +
  '60%{' + BR + '48% 52% 42% 46%/64% 60% 40% 36%;transform:translateY(8%) scale(1.2,.8)}82%{' + BR + '50%;transform:translateY(-3%) scale(.94,1.07)}}' +
'@keyframes pmDrip{0%,25%{opacity:0;transform:rotate(90deg) translateX(60%) scale(.3)}45%{opacity:1;transform:rotate(90deg) translateX(200%) scale(.75)}' +
  '62%{opacity:1;transform:rotate(90deg) translateX(225%) scale(.65)}85%{opacity:1;transform:rotate(90deg) translateX(50%) scale(.5)}92%,100%{opacity:0;transform:rotate(90deg) translateX(0) scale(.3)}}' +
'@keyframes pmReform{0%{' + BR + '50%;transform:none}12%{' + BR + '55% 45% 50% 50%/45% 55% 45% 55%;transform:scale(1.1,.9)}' +
  '24%{' + BR + '42% 58% 60% 40%/55% 40% 60% 45%;transform:scale(.62)}50%{' + BR + '60% 40% 45% 55%/40% 60% 40% 60%;transform:scale(.5) rotate(20deg)}' +
  '74%{' + BR + '45% 55% 52% 48%/52% 48% 55% 45%;transform:scale(.85,.8)}84%{' + BR + '50%;transform:scale(1.12,.9)}92%{transform:scale(.96,1.05)}100%{' + BR + '50%;transform:none}}' +
'@keyframes pmDrop{0%,10%{opacity:0;transform:rotate(var(--a)) translateX(0) scale(.3)}22%{opacity:1;transform:rotate(var(--a)) translateX(140%) scale(1)}' +
  '48%{opacity:1;transform:rotate(var(--a)) translateX(175%) scale(.85)}74%{opacity:1;transform:rotate(var(--a)) translateX(40%) scale(.7)}84%,100%{opacity:0;transform:rotate(var(--a)) translateX(0) scale(.4)}}' +
'.pm-say{position:relative;z-index:2;max-width:190px;padding:7px 12px;border-radius:14px;background:#F4EDFF;color:#1A0933;font:700 .72rem/1.3 Syne,sans-serif;text-align:center;box-shadow:0 6px 18px rgba(10,0,30,.45)}' +
'.pm-say::after{content:"";position:absolute;left:50%;bottom:-5px;width:10px;height:10px;margin-left:-5px;background:inherit;transform:rotate(45deg);border-radius:2px}' +
'.pm-left .pm-say::after{left:auto;right:-5px;bottom:50%;margin:0 0 -5px}.pm-bottom .pm-say::after{bottom:auto;top:-5px}' +
'.pm-cel{position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 110px);z-index:4500;display:flex;align-items:center;gap:10px;max-width:calc(100vw - 32px);padding:8px 16px 8px 8px;border-radius:999px;background:#241652;border:1px solid rgba(168,108,255,.32);color:#F4EDFF;font:600 .84rem/1.3 "DM Sans",sans-serif;box-shadow:0 10px 30px rgba(10,0,30,.5);pointer-events:none;opacity:0;transform:translate(-50%,-8px);transition:transform .3s ease,opacity .25s}' +
'.pm-cel.in{opacity:1;transform:translate(-50%,0)}' +
'.pm-ti{position:relative;flex-shrink:0;width:28px;height:28px;--s:28px}' +
'@media (prefers-reduced-motion:reduce){.pm-glow,.pm-goo *{animation:none!important}.pm-cel{transition:none}}';

  var cssDone = 0, gooSvg = null, goos = {};
  function css() {
    if (cssDone) return;
    cssDone = 1;
    var s = document.createElement('style');
    s.textContent = CSS;
    document.head.appendChild(s);
  }
  // The "goo" filter blurs the ball and its droplets together and sharpens the edge again, so the
  // droplets stretch out of the ball and merge back like liquid. One filter per blur size.
  function goo(px) {
    var sd = Math.max(1.5, Math.round(px * 0.07 * 2) / 2), id = 'pm-goo-' + String(sd).replace('.', '-');
    if (goos[id]) return id;
    if (!gooSvg) {
      gooSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      gooSvg.setAttribute('aria-hidden', 'true');
      gooSvg.setAttribute('style', 'position:absolute;width:0;height:0;overflow:hidden');
      (document.body || document.documentElement).appendChild(gooSvg);
    }
    gooSvg.insertAdjacentHTML('beforeend', '<filter id="' + id + '" x="-75%" y="-75%" width="250%" height="250%" color-interpolation-filters="sRGB">' +
      '<feGaussianBlur in="SourceGraphic" stdDeviation="' + sd + '" result="b"/>' +
      '<feColorMatrix in="b" values="1 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 18 -7" result="g"/>' +
      '<feComposite in="SourceGraphic" in2="g" operator="atop"/></filter>');
    goos[id] = 1;
    return id;
  }
  function orbImg() {
    var im = document.createElement('img'), n = 0;
    im.alt = ''; im.draggable = false; im.src = ORB;
    // A dropped download would leave an empty glow: retry a few times
    im.addEventListener('error', function () { if (n++ < 3) setTimeout(function () { im.src = ORB + '?r=' + n; }, 1500 * n); });
    return im;
  }
  // Five droplets (the first points down: it is the melt's drip) behind the ball, inside `box`.
  function orb(box, px) {
    var g = document.createElement('span');
    g.className = 'pm-goo';
    g.style.filter = 'url(#' + goo(px) + ')';
    g.innerHTML = [90, 18, 162, 234, 306].map(function (a, i) {
      return '<i class="pm-d pm-d' + (i + 1) + '" style="--a:' + a + 'deg"></i>';
    }).join('') + '<span class="pm-body"></span>';
    g.lastChild.appendChild(orbImg());
    box.appendChild(g);
    return g;
  }

  // Moves: [class, ms]. Moods: the move they repeat, and how long the orb rests round in between.
  var MOVE = { wobble: 1600, party: 1300, melt: 2600, reform: 1900 };
  var MOOD = { idle: ['wobble', 10000, 6000], sleepy: ['melt', 9000, 4000], party: ['party', 6000, 3000], cheer: ['wobble', 12000, 6000] };
  var live = [], ticker = 0;
  function play(o, move) {
    if (RM.matches || !o.g.isConnected) return;
    if (!o.g.getClientRects().length) return;   // hidden right now: skip this turn
    o.g.className = 'pm-goo';
    void o.g.offsetWidth;
    o.g.className = 'pm-goo pm-m-' + move;
    clearTimeout(o.t);
    o.t = setTimeout(function () { o.g.className = 'pm-goo'; }, MOVE[move] + 50);
  }
  function rest(o, ms) {
    var m = MOOD[o.mood] || MOOD.idle;
    o.next = Date.now() + (ms != null ? ms : m[1] + Math.random() * m[2]);
  }
  function tick() {
    if (document.hidden) return;
    var now = Date.now();
    live = live.filter(function (o) { return o.g.isConnected; });
    if (!live.length) { clearInterval(ticker); ticker = 0; return; }
    live.forEach(function (o) {
      if (now < o.next) return;
      play(o, (MOOD[o.mood] || MOOD.idle)[0]);
      rest(o);
    });
  }
  function track(o) {
    live.push(o);
    if (!ticker && !RM.matches) ticker = setInterval(tick, 400);
  }

  function mount(el, o) {
    if (!el) return null;
    if (el._pm) return el._pm;
    css();
    o = o || {};
    var ds = el.dataset || {};
    var size = +o.size || +ds.size || 96, px = Math.round(size * 0.7);
    var msg = o.message != null ? o.message : (ds.msg || '');
    el.textContent = '';
    var w = document.createElement('span');
    w.className = 'pm-w pm-' + (o.side || ds.side || 'top');
    w.innerHTML = '<span class="pm-say" hidden></span>' + ('interactive' in ds
      ? '<button type="button" class="pm" aria-label="Pulse menu" aria-haspopup="true" aria-expanded="false" style="cursor:pointer">'
      : '<span class="pm" aria-hidden="true">') + '<span class="pm-glow"></span></' + ('interactive' in ds ? 'button' : 'span') + '>';
    el.appendChild(w);
    var say = w.firstChild, btn = w.lastChild;
    btn.style.setProperty('--s', px + 'px');
    var a = { g: orb(btn, px), mood: 'idle', next: 0, t: 0 };
    var inst = {
      el: w, btn: btn, mood: 'idle',
      setMood: function (m) {
        inst.mood = a.mood = MOOD[m] ? m : 'idle';
        if (a.mood === 'cheer') { rest(a); setTimeout(function () { if (!a.t) play(a, 'reform'); }, 300); }
        else rest(a, { sleepy: 1500, party: 900 }[a.mood] || 2000 + Math.random() * 1500);
        return inst;
      },
      react: function () { play(a, 'reform'); rest(a); return inst; },
      say: function (text) {
        say.hidden = !text;
        if (text) say.textContent = text;
        return inst;
      }
    };
    inst.setMood(o.mood || ds.pulseMascot);
    inst.say(msg);
    track(a);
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
    var a = { g: orb(ic, 28) };
    tx.textContent = message;
    host.appendChild(ic); host.appendChild(tx);
    document.body.appendChild(host);
    requestAnimationFrame(function () { requestAnimationFrame(function () { host.classList.add('in'); }); });
    setTimeout(function () { play(a, 'reform'); }, 350);
    setTimeout(function () { host.classList.remove('in'); }, 2500);
    setTimeout(function () { host.remove(); }, 2900);
    return host;
  }

  window.PulseMascot = { mount: mount, scan: scan, celebrate: celebrate };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { scan(); });
  else scan();
})();
