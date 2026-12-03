/* Dot, the Pulsefy mascot: the orange orb from the logo in shades, with its flames and the purple
   Pulsefy ring. Inline SVG + CSS + three small images in /mascot/. No deps, ASCII-only source.
   PulseMascot.mount(el, {size, mood, message, side}) -> {el, btn, mood, setMood, say, react}
   PulseMascot.scan(root)      mounts [data-pulse-mascot="<mood>"] (+ data-size, data-msg)
   PulseMascot.celebrate(msg)  non-blocking cheer pop-up, gone after ~2.5s
   PulseMascot.buddy(slot, o)  the header Dot: rests in `slot` next to the wordmark and stays there.
                               Reacts in place to app moments, hops out for big ones, can be grabbed
                               and thrown, always flies back. -> {say, setMood, react}
   PulseMascot.notify(kind)    app moment: like | save | follow | going | ticket. Header Dot if there is
                               one, else a celebrate() pop-up (likes/saves/follows max once a minute)
   Moods: idle | party | sleepy | cheer. Reactions: power | party | cheer | spin | burst.
   side: top | left | bottom (speech bubble). */
(function () {
  'use strict';
  if (window.PulseMascot) return;
  var mq = function (q) { return window.matchMedia ? matchMedia(q) : {}; };
  var RM = mq('(prefers-reduced-motion: reduce)'), FINE = mq('(hover:hover) and (pointer:fine)');
  var IMG = { pink: '/mascot/dot-pink.webp', gold: '/mascot/dot-gold.webp', orb: '/mascot/dot-orb.webp' };
  var uid = 0, live = [], cssDone = 0, ptrOn = 0;
  var COLS = ['#FF6B00', '#FF2D88', '#00EEFF', '#6EFF47', '#CC44FF', '#FFD84D'];
  var LINES = {
    power: ['Power up! \u26A1', 'Full charge \u26A1', "Let's goooo \u26A1"],
    party: ['Party mode \uD83D\uDE0E', "Who's going out? \uD83E\uDEA9", 'Turn it up \uD83D\uDD0A'],
    cheer: ['Yebo! \uD83C\uDF89', 'Weekend loading \uD83C\uDF89', 'Sharp sharp \uD83D\uDE4C'],
    spin: ['Wheee! \uD83C\uDF00'],
    like: ['Love that \u2764\uFE0F', 'Good taste \uD83D\uDE0E', 'Adding that to the vibe \u2764\uFE0F'],
    save: ['Saved for later \uD83D\uDD16', 'On the list \uD83D\uDD16'],
    follow: ['Squad growing \uD83D\uDD25', 'New connection \uD83D\uDD25'],
    going: ["You're going! \uD83C\uDF89", 'See you there \uD83C\uDF89'],
    ticket: ['Ticket secured! \uD83C\uDF9F\uFE0F', "You're in! \uD83C\uDF89"]
  };
  var CYCLE = ['power', 'party', 'cheer', 'spin'];
  var DUR = { power: 1500, party: 2600, cheer: 2000, spin: 900, burst: 1800 };
  function line(k) { var a = LINES[k]; if (!a) return ''; a.i = ((a.i || 0) + 1) % a.length; return a[a.i]; }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  var CSS =
'.pm-w{position:relative;display:inline-flex;flex-direction:column;align-items:center;gap:8px;vertical-align:middle}.pm-left{flex-direction:row}.pm-bottom{flex-direction:column-reverse}' +
'.pm{position:relative;display:block;flex-shrink:0;width:var(--s);height:calc(var(--s)*1.2);min-width:44px;min-height:44px;padding:0;margin:0;border:0;background:none;cursor:pointer;touch-action:manipulation;-webkit-tap-highlight-color:transparent;border-radius:40%}' +
'.pm:focus-visible,.pm-hit:focus-visible{outline:2px solid #00EEFF;outline-offset:3px}' +
'.pm>.pdw{position:absolute;left:50%;top:50%;transform:translate(-50%,-50%)}' +
'.pdw{position:relative;display:block;width:calc(600px*var(--k));height:calc(720px*var(--k))}' +
'.pdot{position:absolute;left:0;top:0;width:600px;height:720px;transform:scale(var(--k));transform-origin:0 0;pointer-events:none}' +
'.pdot>*,.pd-sp>*,.pd-bob>*,.pd-fx>*{position:absolute;left:0;top:0;width:600px;height:720px}' +
'.pdot img{-webkit-user-drag:none;user-select:none}' +
'.pd-sp{transform-origin:300px 450px}.pdot.spin .pd-sp{animation:pdSp .85s cubic-bezier(.5,0,.3,1)}.pdot.wig .pd-sp{animation:pdWig .7s ease-in-out}' +
/* soft flame tips: the flames fade out towards their ends */
'.pd-fx{transform-origin:300px 450px;-webkit-mask-image:radial-gradient(circle 460px at 300px 450px,#000 52%,rgba(0,0,0,.25) 90%,transparent 100%);mask-image:radial-gradient(circle 460px at 300px 450px,#000 52%,rgba(0,0,0,.25) 90%,transparent 100%)}' +
'.pd-fx>img{transform-origin:300px 450px;animation:pdFl 1.25s ease-in-out infinite alternate}' +
'.pdot.party .pd-fx>img{animation-duration:.32s}' +
'.pdot svg{overflow:visible}' +
'.pdot svg g,.pdot svg path,.pdot svg image{transform-box:view-box}' +
'.pd-halo{background:radial-gradient(circle at 50% 60%,rgba(255,107,0,.5),rgba(204,68,255,.22) 42%,transparent 64%);animation:pdHalo 2.2s ease-in-out infinite alternate}' +
'.pd-floor{background:radial-gradient(ellipse 34% 4% at 50% 95%,rgba(204,68,255,.75),rgba(204,68,255,0))}' +
'.pd-bob{animation:pdBob 3s ease-in-out infinite alternate}' +
'.pd-fg{opacity:0;transition:opacity .35s}.pd-fl{transition:opacity .35s}' +
'.pd-rim{background:radial-gradient(circle at 300px 450px,transparent 194px,rgba(255,214,140,.9) 207px,rgba(255,120,60,.45) 224px,transparent 252px);opacity:.75;transition:opacity .3s}' +
'.pd-tilt{transform-origin:300px 450px;transform:rotate(-8deg);transition:transform .45s cubic-bezier(.3,1.3,.5,1)}' +
'.pd-shd{transform-origin:300px 390px;transition:transform .45s cubic-bezier(.3,1.35,.5,1)}' +
'.pd-bl{transform-origin:200px 262px}.pd-br{transform-origin:400px 262px}' +
'.pd-bl,.pd-br{transition:transform .35s cubic-bezier(.3,1.4,.5,1),opacity .2s}' +
'.pd-br{transform:translateY(-8px) rotate(-7deg)}' +
'.pd-m,.pd-e{opacity:0;transition:opacity .15s}' +
'.pd-m-smirk{opacity:1}' +
'.pd-flash{opacity:0}' +
'.pd-glint{animation:pdGlint 5s ease-in-out infinite}' +
'.pd-z{opacity:0;font:800 64px Syne,sans-serif;fill:#C9B6FF}' +
'.pd-k{position:absolute;width:14px!important;height:14px!important;border-radius:50%;background:#FFD27A;box-shadow:0 0 18px 4px #FF6B00;opacity:0;animation:dK 1.9s ease-out infinite}' +
'.pdot.party .pd-bob{animation:pdDance .5s ease-in-out infinite alternate}' +
'.pdot.party .pd-k{animation-duration:.9s}' +
'.pdot.party .pd-ringc{stroke:#FF8FE0}' +
'.pdot.party .pd-m-smirk{opacity:0}.pdot.party .pd-m-tongue{opacity:1}' +
'.pdot.party .pd-flash{animation:pdFlash .5s steps(1) infinite}' +
'.pdot.party .pd-bl,.pdot.party .pd-br{animation:pdBrow .25s ease-in-out infinite alternate}' +
'.pdot.party .pd-shd{animation:pdBeat .25s ease-in-out infinite alternate}' +
'.pdot.cheer .pd-shd{transform:translateY(-122px) rotate(-6deg) scale(.94)}' +
'.pdot.cheer .pd-bl,.pdot.cheer .pd-br{opacity:0}' +
'.pdot.cheer .pd-e-happy{opacity:1}' +
'.pdot.cheer .pd-m-smirk{opacity:0}.pdot.cheer .pd-m-grin{opacity:1}' +
'.pdot.cheer .pd-tilt{transform:rotate(0deg)}' +
'.pdot.cheer .pd-bob{animation:pdHop .55s cubic-bezier(.3,.7,.4,1) infinite alternate}' +
'.pdot.cheer .pd-fg{opacity:1}.pdot.cheer .pd-fl{opacity:0}' +
'.pdot.cheer .pd-rim{opacity:1}' +
'.pdot.sleepy .pd-shd{transform:translateY(64px) rotate(5deg)}' +
'.pdot.sleepy .pd-e-sleep{opacity:1}' +
'.pdot.sleepy .pd-bl{transform:translateY(44px) rotate(-12deg)}.pdot.sleepy .pd-br{transform:translateY(44px) rotate(12deg)}' +
'.pdot.sleepy .pd-m-smirk{opacity:0}.pdot.sleepy .pd-m-o{opacity:1;animation:pdSnore 2.6s ease-in-out infinite}' +
'.pdot.sleepy .pd-tilt{transform:rotate(9deg)}' +
'.pdot.sleepy .pd-fx{opacity:.3}.pdot.sleepy .pd-halo{opacity:.3;animation:none}.pdot.sleepy .pd-k{display:none}.pdot.sleepy .pd-rim{opacity:.15}' +
'.pdot.sleepy .pd-z{animation:dZ 2.6s ease-out infinite}' +
'.pdot.sleepy .pd-bob{animation-duration:4.5s}' +
'.pdot.sleepy .pd-glint{animation:none}' +
'.pdot.hot .pd-bl{transform:translateY(4px) rotate(18deg)!important;opacity:1!important}' +
'.pdot.hot .pd-br{transform:translateY(4px) rotate(-18deg)!important;opacity:1!important}' +
'.pdot.hot .pd-m{opacity:0!important}.pdot.hot .pd-m-yell{opacity:1!important}' +
'.pdot.hot .pd-e{opacity:0!important}' +
'.pdot.hot .pd-shd{transform:translateY(-4px) scale(1.05)!important}' +
'.pdot.hot .pd-tilt{transform:rotate(-3deg)!important}' +
'.pdot.hot .pd-fg{opacity:1}.pdot.hot .pd-fl{opacity:0}' +
'.pdot.hot .pd-rim,.pdot.power .pd-rim,.pdot.cheer .pd-rim{opacity:1;background:radial-gradient(circle at 300px 450px,transparent 194px,rgba(255,250,215,1) 208px,rgba(255,190,40,.7) 230px,transparent 262px)}' +
'.pdot.hot .pd-fx{animation:pdPw .9s ease-out;opacity:1}' +
'.pdot.power .pd-fx{animation:pdPw 1.5s ease-out}' +
'.pdot.power .pd-bob{animation:pdShake .1s linear 8}' +
'.pdot.hot .pd-k,.pdot.cheer .pd-k{animation-duration:.8s}' +
'.pdot.hot .pd-flash{opacity:.55}' +
'@keyframes pdHalo{from{opacity:.65;transform:scale(.94)}to{opacity:1;transform:scale(1.04)}}' +
'@keyframes pdBob{from{transform:translateY(6px)}to{transform:translateY(-10px)}}' +
'@keyframes pdDance{from{transform:translateY(4px) rotate(-6deg)}to{transform:translateY(-16px) rotate(6deg)}}' +
'@keyframes pdHop{from{transform:translateY(8px) scale(1.03,.97)}to{transform:translateY(-34px) scale(.98,1.02)}}' +
'@keyframes pdShake{25%{transform:translateX(-10px)}75%{transform:translateX(10px)}}' +
'@keyframes pdFl{from{transform:scale(1,.96) skewX(-1deg)}to{transform:scale(1.02,1.04) skewX(1deg)}}' +
'@keyframes pdPw{30%{transform:scale(1.16)}to{transform:none}}' +
'@keyframes pdGlint{0%,60%{transform:translateX(-440px)}85%,to{transform:translateX(440px)}}' +
'@keyframes pdFlash{0%{opacity:.75;filter:hue-rotate(0deg)}50%{opacity:.75;filter:hue-rotate(150deg)}}' +
'@keyframes pdBrow{from{transform:translateY(-4px)}to{transform:translateY(-20px)}}' +
'@keyframes pdBeat{from{transform:translateY(0)}to{transform:translateY(-8px)}}' +
'@keyframes pdSnore{0%,100%{transform:scale(.8)}50%{transform:scale(1.25)}}' +
'@keyframes dK{0%{opacity:0;transform:translateY(0) scale(.6)}20%{opacity:1}to{opacity:0;transform:translateY(-260px) scale(1)}}' +
'@keyframes dZ{0%{opacity:0;transform:translate(0,0)}30%{opacity:1}to{opacity:0;transform:translate(40px,-90px)}}' +
'.pm-p{position:absolute;left:50%;top:44%;pointer-events:none;font:800 15px/1 Syne,sans-serif;animation:pmP .95s cubic-bezier(.15,.7,.35,1) forwards}.pm-p.c{width:6px;height:10px;border-radius:2px}' +
'.pm-say{position:relative;z-index:2;max-width:190px;padding:7px 12px;border-radius:14px;background:#F4EDFF;color:#1A0933;font:700 .72rem/1.3 Syne,sans-serif;text-align:center;box-shadow:0 6px 18px rgba(10,0,30,.45);animation:pmSay .3s cubic-bezier(.3,1.5,.5,1)}' +
'.pm-say::after{content:"";position:absolute;left:50%;bottom:-5px;width:10px;height:10px;margin-left:-5px;background:inherit;transform:rotate(45deg);border-radius:2px}' +
'.pm-left .pm-say::after{left:auto;right:-5px;bottom:50%;margin:0 0 -5px}.pm-bottom .pm-say::after{bottom:auto;top:-5px}' +
'.pm-pop{position:absolute;left:50%;bottom:calc(100% + 8px);width:240px;margin-left:-120px;display:flex;justify-content:center;pointer-events:none;z-index:3}' +
'.pm-pop .pm-say{max-width:240px}.pm-left .pm-pop{left:auto;right:calc(100% + 8px);bottom:auto;top:50%;margin:0;transform:translateY(-50%);justify-content:flex-end}.pm-bottom .pm-pop{bottom:auto;top:calc(100% + 8px)}' +
'.pm-cel{position:fixed;left:50%;top:calc(env(safe-area-inset-top,0px) + 110px);z-index:4500;opacity:0;transform:translate(-50%,-14px) scale(.6);transition:transform .4s cubic-bezier(.3,1.5,.5,1),opacity .25s}' +
'.pm-cel,.pm-cel *{pointer-events:none!important}.pm-cel.in{opacity:1;transform:translate(-50%,0)}.pm-cel.out{opacity:0;transform:translate(-50%,-10px) scale(.92)}' +
'.pm-cel::before{content:"";position:absolute;left:50%;top:0;width:200px;height:200px;margin-left:-100px;background:radial-gradient(closest-side,rgba(255,107,0,.35),transparent)}' +
/* header buddy: a fixed layer above the top bar and bottom nav (800), below every sheet (900+) */
'.pm-slot{display:inline-block;flex-shrink:0;position:relative;width:34px;height:40px}' +
'.pm-slot.away::before{content:"";position:absolute;left:50%;top:50%;width:20px;height:20px;margin:-10px 0 0 -10px;border-radius:50%;border:2px dashed rgba(255,107,0,.4)}' +
'.pm-snap{text-shadow:0 0 14px rgba(255,107,0,.9)}' +
'.pm-bud{position:fixed;left:0;top:0;width:600px;height:720px;z-index:801;pointer-events:none;transform-origin:0 0;will-change:transform}' +
'.pm-bud>.pdw{width:600px;height:720px}' +
'.pm-hit{position:fixed;left:0;top:0;z-index:802;padding:0;margin:0;border:0;border-radius:50%;background:none;cursor:grab;touch-action:none;-webkit-tap-highlight-color:transparent}' +
'.pm-hit:active{cursor:grabbing}' +
'.pm-cap{position:fixed;left:0;top:0;z-index:802;max-width:230px;padding:7px 12px;border-radius:14px;background:#F4EDFF;color:#1A0933;font:700 .72rem/1.3 Syne,sans-serif;box-shadow:0 6px 18px rgba(10,0,30,.45);pointer-events:none;white-space:nowrap}' +
'.pm-cap.pop{animation:pmSay .3s cubic-bezier(.3,1.5,.5,1)}' +
'.pm-cap::after{content:"";position:absolute;width:10px;height:10px;background:inherit;border-radius:2px;transform:rotate(45deg)}' +
'.pm-cap.b::after{top:-4px;left:14px}.pm-cap.l::after{right:-4px;top:50%;margin-top:-5px}.pm-cap.r::after{left:-4px;top:50%;margin-top:-5px}' +
'@keyframes pdWig{20%{transform:rotate(-13deg)}40%{transform:rotate(11deg)}60%{transform:rotate(-7deg)}80%{transform:rotate(4deg)}}' +
'@keyframes pdSp{from{transform:perspective(1600px) rotateY(0)}to{transform:perspective(1600px) rotateY(360deg)}}' +
'@keyframes pmP{0%{opacity:1;transform:translate(-50%,-50%) scale(.3)}65%{opacity:1;transform:translate(calc(var(--x) - 50%),calc(var(--y) - 50%)) rotate(var(--r))}to{opacity:0;transform:translate(calc(var(--x)*1.15 - 50%),calc(var(--y) - 50% + 26px)) rotate(var(--r)) scale(.9)}}' +
'@keyframes pmSay{from{opacity:0;transform:scale(.7)}}' +
'@media (prefers-reduced-motion:reduce){.pdot *,.pm-say,.pm-cap,.pm-cel{animation:none!important;transition:none!important}.pd-k{display:none}}';

  function css() {
    if (cssDone) return;
    cssDone = 1;
    var s = document.createElement('style');
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  function ring(P, half) {
    var d = half === 'back' ? 'M20 560A280 62 0 0 1 580 560' : 'M580 560A280 62 0 0 1 20 560';
    var show = half === 'back' ? '1;0' : '0;1';
    return '<svg viewBox="0 0 600 720" aria-hidden="true"><g transform="rotate(-9 300 560)">' +
      '<path d="' + d + '" fill="none" stroke="#CC44FF" stroke-width="22" stroke-opacity=".28" filter="url(#' + P + 'bl)"/>' +
      '<path class="pd-ringc" d="' + d + '" fill="none" stroke="#DD77FF" stroke-width="7"/>' +
      '<path d="' + d + '" fill="none" stroke="#fff" stroke-opacity=".85" stroke-width="2.2"/>' +
      '<g><circle r="20" fill="#FF8FE0" opacity=".35"/><circle r="9" fill="#fff"/>' +
      '<animateMotion dur="3.6s" repeatCount="indefinite" path="M20 560A280 62 0 0 1 580 560A280 62 0 0 1 20 560"/>' +
      '<animate attributeName="opacity" values="' + show + '" keyTimes="0;.5" calcMode="discrete" dur="3.6s" repeatCount="indefinite"/></g>' +
      '</g><defs><filter id="' + P + 'bl" x="-20%" y="-50%" width="140%" height="200%"><feGaussianBlur stdDeviation="7"/></filter></defs></svg>';
  }

  // Wayfarer shades, like the ChatGPT version: chunky frame with raised outer corners.
  var LL = 'M102 332Q100 318 114 318L286 326Q300 327 298 342L290 404Q282 452 236 454H166Q124 452 114 410Z';
  var LR = 'M498 332Q500 318 486 318L314 326Q300 327 302 342L310 404Q318 452 364 454H434Q476 452 486 410Z';
  function face(P) {
    var D = '#22080A';
    return '<svg class="pd-face" viewBox="0 0 600 720" aria-hidden="true"><defs>' +
      '<linearGradient id="' + P + 'ln" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#A236FF"/><stop offset=".36" stop-color="#4A1AA6"/><stop offset=".66" stop-color="#10205E"/><stop offset="1" stop-color="#2BC8FF"/></linearGradient>' +
      '<linearGradient id="' + P + 'fl" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#FF2D88"/><stop offset=".5" stop-color="#CC44FF"/><stop offset="1" stop-color="#00EEFF"/></linearGradient>' +
      '<linearGradient id="' + P + 'gl" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>' +
      '<clipPath id="' + P + 'lc"><path d="' + LL + LR + '"/></clipPath></defs>' +
      '<g class="pd-tilt">' +
        // eyes (only seen when the shades move)
        '<g class="pd-e pd-e-happy" fill="none" stroke="' + D + '" stroke-width="13" stroke-linecap="round"><path d="M166 418Q202 380 238 418"/><path d="M362 418Q398 380 434 418"/></g>' +
        '<g class="pd-e pd-e-sleep" fill="none" stroke="' + D + '" stroke-width="11" stroke-linecap="round"><path d="M168 352Q203 372 238 352"/><path d="M362 352Q397 372 432 352"/></g>' +
        // mouths: smirk (chill), tongue (party), grin (cheer), o (sleepy), yell (power)
        '<path class="pd-m pd-m-smirk" d="M318 532Q354 552 390 514" fill="none" stroke="' + D + '" stroke-width="12" stroke-linecap="round"/>' +
        '<g class="pd-m pd-m-tongue"><path d="M292 510Q346 572 404 504Q350 532 292 510Z" fill="' + D + '" stroke="' + D + '" stroke-width="8" stroke-linejoin="round"/><path d="M344 532q22 2 30 0q4 26-14 34q-20 4-20-22z" fill="#FF4F8B"/><path d="M359 536v18" stroke="#C2185B" stroke-width="3" stroke-linecap="round"/></g>' +
        '<g class="pd-m pd-m-grin"><path d="M276 500Q342 600 414 494Q346 528 276 500Z" fill="' + D + '" stroke="' + D + '" stroke-width="8" stroke-linejoin="round"/><path d="M292 508Q346 528 398 504L392 520Q346 540 298 524Z" fill="#fff"/><path d="M318 562q28 12 52-2q-8-18-26-18t-26 20z" fill="#FF4F8B"/></g>' +
        '<ellipse class="pd-m pd-m-o" cx="340" cy="548" rx="14" ry="11" fill="' + D + '" style="transform-origin:340px 548px"/>' +
        '<g class="pd-m pd-m-yell"><path d="M282 504Q344 488 408 502Q404 590 346 592Q288 588 282 504Z" fill="' + D + '"/><path d="M292 508Q344 496 398 506L396 522Q344 512 294 524Z" fill="#fff"/><path d="M314 568q30-16 64 0q-6 18-32 18t-32-18z" fill="#FF4F8B"/></g>' +
        // the shades
        '<g class="pd-shd">' +
          '<path d="M106 326L72 344M494 326L528 344" stroke="#0D0614" stroke-width="15" stroke-linecap="round"/>' +
          '<path d="' + LL + LR + '" fill="url(#' + P + 'ln)"/>' +
          '<g clip-path="url(#' + P + 'lc)">' +
            '<rect class="pd-flash" x="90" y="300" width="420" height="170" fill="url(#' + P + 'fl)"/>' +
            '<path d="M152 318L196 318L140 460L106 460ZM212 318L232 318L176 460L156 460ZM352 318L396 318L340 460L306 460ZM412 318L432 318L376 460L356 460Z" fill="#fff" opacity=".22"/>' +
            '<ellipse cx="170" cy="350" rx="60" ry="22" fill="#fff" opacity=".12"/><ellipse cx="370" cy="350" rx="60" ry="22" fill="#fff" opacity=".12"/>' +
            '<rect class="pd-glint" x="270" y="300" width="64" height="180" transform="skewX(-24)" fill="url(#' + P + 'gl)"/>' +
          '</g>' +
          '<path d="' + LL + LR + '" fill="none" stroke="#0D0614" stroke-width="15" stroke-linejoin="round"/>' +
          '<path d="M98 336Q94 310 118 310L286 318Q300 320 314 318L482 310Q506 310 502 336" fill="none" stroke="#0D0614" stroke-width="24" stroke-linecap="round" stroke-linejoin="round"/>' +
          '<path d="M124 314L284 322M316 322L476 314" stroke="#6E4E9C" stroke-opacity=".6" stroke-width="3.5" stroke-linecap="round"/>' +
          '<path d="M286 340Q300 330 314 340" fill="none" stroke="#0D0614" stroke-width="14"/>' +
          '<circle cx="112" cy="326" r="4.5" fill="#C9B6E8"/><circle cx="488" cy="326" r="4.5" fill="#C9B6E8"/>' +
        '</g>' +
        // brows (above the frame, so they show attitude)
        '<path class="pd-bl" d="M146 268Q196 244 248 262" fill="none" stroke="' + D + '" stroke-width="15" stroke-linecap="round"/>' +
        '<path class="pd-br" d="M352 262Q404 244 454 268" fill="none" stroke="' + D + '" stroke-width="15" stroke-linecap="round"/>' +
        '<text class="pd-z" x="440" y="300">z</text>' +
      '</g></svg>';
  }

  // One Dot drawing in `host`, scaled by k (600x720 canvas). Returns its controls.
  function makeDot(host, k, mood) {
    var P = 'pd' + (++uid), base = '', tmp = '', tT;
    var spark = function (x, y, d, pink) {
      return '<span class="pd-k" style="left:' + x + 'px;top:' + y + 'px;animation-delay:' + d + 's' + (pink ? ';background:#FF8FC4;box-shadow:0 0 18px 4px #FF2D88' : '') + '"></span>';
    };
    host.innerHTML = '<span class="pdw" style="--k:' + k + '"><span class="pdot">' +
      '<span class="pd-halo"></span><span class="pd-floor"></span><span class="pd-sp"><span class="pd-bob">' +
      ring(P + 'b', 'back') +
      '<span class="pd-fx"><img class="pd-fl" src="' + IMG.pink + '" alt="" draggable="false"><img class="pd-fg" src="' + IMG.gold + '" alt="" draggable="false"></span>' +
      '<span class="pd-rim"></span><img src="' + IMG.orb + '" alt="" draggable="false">' + face(P) + ring(P + 'f', 'front') +
      spark(200, 200, 0) + spark(390, 190, 0.6) + spark(300, 140, 1.1, 1) +
      '</span></span></span></span>';
    var root = host.querySelector('.pdot');
    // A dropped download left Dot as a pale outline (no flames, no orb): retry each image a few times
    host.querySelectorAll('img').forEach(function (im) {
      var n = 0, retry = function () { if (n++ < 3) setTimeout(function () { im.src = im.src.split('?')[0] + '?r=' + n; }, 1500 * n); };
      im.addEventListener('error', retry);
      if (im.complete && !im.naturalWidth && im.getAttribute('src')) retry();
    });
    if (RM.matches) host.querySelectorAll('svg').forEach(function (s) { if (s.pauseAnimations) s.pauseAnimations(); });
    function paint() {
      var keep = ['hot', 'power', 'spin', 'wig'].filter(function (c) { return root.classList.contains(c); });
      root.className = 'pdot ' + (tmp || base) + ' ' + keep.join(' ');
    }
    var c = {
      root: root,
      face: root.querySelector('.pd-face'),
      setMood: function (m) { base = /^(party|sleepy|cheer)$/.test(m) ? m : ''; paint(); },
      flash: function (cls, ms) {
        root.classList.remove(cls); void root.offsetWidth; root.classList.add(cls);
        clearTimeout(root['_' + cls]);
        root['_' + cls] = setTimeout(function () { root.classList.remove(cls); }, ms);
      },
      // Plays a reaction and returns its caption ('' for none).
      react: function (kind) {
        kind = { dance: 'party', wave: 'cheer' }[kind] || kind;
        if (kind === 'power') { c.flash('hot', DUR.power); c.flash('power', DUR.power); }
        else if (kind === 'spin') c.flash('spin', DUR.spin);
        else {
          tmp = kind === 'burst' ? 'cheer' : (/^(party|cheer)$/.test(kind) ? kind : '');
          paint(); clearTimeout(tT);
          tT = setTimeout(function () { tmp = ''; paint(); }, DUR[kind] || 1800);
        }
        return kind === 'burst' ? '' : line(kind);
      }
    };
    c.setMood(mood);
    return c;
  }

  function burst(el, count) {
    if (RM.matches) return;
    for (var i = 0; i < count; i++) {
      var p = document.createElement('span'), a = i / count * 6.283 + Math.random() * .5, d = 46 + Math.random() * 34;
      p.className = 'pm-p' + (i % 3 ? ' c' : '');
      if (i % 3) p.style.background = COLS[i % 6];
      else { p.textContent = i % 2 ? '\u266B' : '\u266A'; p.style.color = COLS[i % 6]; }
      p.style.setProperty('--x', (Math.cos(a) * d).toFixed(1) + 'px');
      p.style.setProperty('--y', (Math.sin(a) * d * .85 - 18).toFixed(1) + 'px');
      p.style.setProperty('--r', (Math.random() * 360 - 180).toFixed(0) + 'deg');
      el.appendChild(p);
      setTimeout(p.remove.bind(p), 1000);
    }
  }

  function mount(el, o) {
    if (!el) return null;
    if (el._pm) return el._pm;
    live = live.filter(function (i) { return i.el.isConnected; });
    css();
    o = o || {};
    var ds = el.dataset || {}, n = 0, tSay, pop;
    var size = +o.size || +ds.size || 96;
    var msg = o.message != null ? o.message : (ds.msg || '');
    el.textContent = '';
    var w = document.createElement('span');
    w.className = 'pm-w pm-' + (o.side || ds.side || 'top');
    w.innerHTML = '<span class="pm-say" hidden></span><button type="button" class="pm" aria-label="Dot, the Pulsefy mascot \u2014 tap me"></button>';
    el.appendChild(w);
    var btn = w.lastChild, say = w.firstChild;
    btn.style.setProperty('--s', size + 'px');
    var dot = makeDot(btn, size / 600, '');
    var inst = {
      el: w, btn: btn, face: dot.face,
      setMood: function (m) {
        inst.mood = /^(party|sleepy|cheer)$/.test(m) ? m : 'idle';
        dot.setMood(inst.mood);
        return inst;
      },
      // say(text) sets the resting line (in the layout). say(text, ms) shows a short-lived line in a
      // floating bubble over the resting one, so tapping never pushes the page around.
      say: function (text, ms) {
        clearTimeout(tSay);
        if (pop) { pop.remove(); pop = null; say.style.visibility = ''; }
        if (ms && text) {
          pop = document.createElement('span');
          pop.className = 'pm-pop';
          pop.innerHTML = '<span class="pm-say"></span>';
          pop.firstChild.textContent = text;
          btn.appendChild(pop);
          if (!say.hidden) say.style.visibility = 'hidden';
          tSay = setTimeout(function () { inst.say(say.hidden ? '' : say.textContent); }, ms);
          return inst;
        }
        say.hidden = !text;
        if (!text) return inst;
        say.textContent = text;
        say.style.animation = 'none'; void say.offsetWidth; say.style.animation = '';
        return inst;
      },
      react: function (kind) {
        var k = kind || CYCLE[n++ % CYCLE.length], t = dot.react(k);
        if (t) inst.say(t, 1700);
        burst(btn, k === 'burst' ? 16 : 10);
        return inst;
      }
    };
    btn.addEventListener('click', function () { inst.react(); });
    inst.setMood(o.mood || ds.pulseMascot);
    inst.say(msg);
    el._pm = inst;
    live.push(inst);
    ptr();
    return inst;
  }

  // Desktop only: the shades and face lean towards the pointer.
  var raf = 0, px = 0, py = 0;
  function ptr() {
    if (!FINE.matches || RM.matches || ptrOn) return;
    ptrOn = 1;
    addEventListener('pointermove', function (e) { px = e.clientX; py = e.clientY; if (!raf) raf = requestAnimationFrame(look); }, { passive: true });
  }
  function look() {
    raf = 0;
    live.forEach(function (inst) {
      var r = inst.btn.getBoundingClientRect();
      if (!r.width || !inst.face) return;
      var dx = clamp((px - r.left - r.width / 2) / 400, -1, 1), dy = clamp((py - r.top - r.height / 2) / 400, -1, 1);
      inst.face.style.transform = 'translate(' + (dx * 14).toFixed(1) + 'px,' + (dy * 10).toFixed(1) + 'px)';
    });
  }

  function scan(root) {
    var els = (root || document).querySelectorAll('[data-pulse-mascot]');
    for (var i = 0; i < els.length; i++) mount(els[i]);
  }

  function celebrate(message) {
    css();
    var host = document.createElement('div');
    host.className = 'pm-cel';
    host.setAttribute('role', 'status');
    document.body.appendChild(host);
    var inst = mount(host, { size: 92, mood: 'cheer', message: message || 'Yebo! \uD83C\uDF89', side: 'bottom' });
    inst.btn.tabIndex = -1;
    inst.btn.setAttribute('aria-hidden', 'true');
    requestAnimationFrame(function () { requestAnimationFrame(function () { host.classList.add('in'); }); });
    setTimeout(function () { inst.react('burst'); }, 180);
    setTimeout(function () { host.classList.remove('in'); host.classList.add('out'); }, 2500);
    setTimeout(function () { host.remove(); }, 2900);
    return inst;
  }

  // Orb sizes (as a scale of the 600x720 canvas, orb = 422 wide): resting in the top bar, popping in
  // place for a reaction, hopping out for a big moment, held or thrown.
  var KH = 26 / 422, KP = 40 / 422, KS = 62 / 422, KD = 56 / 422;
  // App moments the header Dot reacts to. Small ones play in place next to the wordmark; `out` ones
  // hop out below the top bar, celebrate, and fly back.
  var MOMENTS = {
    like: { face: 'cheer' }, save: { face: 'party' }, follow: { face: 'cheer' },
    going: { face: 'power', out: 1 }, ticket: { face: 'power', out: 1 }
  };
  var bud = null;

  function buddy(slot, o) {
    if (!slot) return null;
    if (slot._pmb) return slot._pmb;
    css();
    o = o || {};
    var bar = slot.parentNode, next = bar.nextElementSibling, oldCls = slot.className;
    slot.className = 'pm-slot';
    var lay = document.createElement('div'), hit = document.createElement('button'), cap = document.createElement('div');
    lay.className = 'pm-bud'; lay.setAttribute('aria-hidden', 'true');
    hit.type = 'button'; hit.className = 'pm-hit'; hit.setAttribute('aria-label', 'Dot, the Pulsefy mascot \u2014 tap for a power-up');
    cap.className = 'pm-cap'; cap.setAttribute('role', 'status'); cap.hidden = true;
    document.body.appendChild(lay); document.body.appendChild(hit); document.body.appendChild(cap);
    var dot = makeDot(lay, 1, o.mood || '');

    var st = 'home', P = homeP(), V = { x: 0, y: 0 }, k = KH, kT = KH, tilt = 0, frameId = 0, last = 0, away = false, on = true;
    var freeT = 0, popT = 0, popDur = 0, down = null, capSide = '', tCap, n = 0, noClick = false, pending = null, tWait = 0, lastAct = 0;

    function homeP() { var r = slot.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
    function shown(el) { return !!(el && el.getClientRects().length); }
    // Can people see Dot's spot right now? (A sheet or popup covering the top bar hides it.)
    function visible() {
      if (!on) return false;
      var h = homeP(), el = document.elementFromPoint(h.x, h.y);
      return !!el && (el === hit || bar.contains(el));
    }

    // Only rest in the top bar when it has room for Dot; otherwise keep the plain orange dot.
    function fit() {
      var room = next ? next.getBoundingClientRect().left - bar.getBoundingClientRect().right : 99;
      var ok = shown(bar) && (on ? room >= 8 : room >= 36);
      if (ok === on) return;
      on = ok;
      slot.className = on ? 'pm-slot' + (away ? ' away' : '') : oldCls;
      lay.hidden = hit.hidden = !on;
      if (!on) { cap.hidden = true; st = 'home'; }
    }

    function place() {
      lay.style.transform = 'translate(' + P.x.toFixed(1) + 'px,' + P.y.toFixed(1) + 'px) rotate(' + tilt.toFixed(2) + 'deg) scale(' + k.toFixed(4) + ') translate(-300px,-450px)';
      var hs = Math.max(44, 422 * k * 1.15);
      hit.style.width = hit.style.height = hs + 'px';
      hit.style.transform = 'translate(' + (P.x - hs / 2).toFixed(1) + 'px,' + (P.y - hs / 2).toFixed(1) + 'px)';
      placeCap();
    }
    function placeCap() {
      if (cap.hidden) return;
      var r = 211 * k, w = cap.offsetWidth, h = cap.offsetHeight, x, y, side;
      if ((st === 'home' || st === 'pop') && !away) { side = 'b'; x = P.x - 20; y = P.y + r + 14; }
      else if (P.x > innerWidth * 0.55) { side = 'l'; x = P.x - r - 14 - w; y = P.y - h / 2; }
      else { side = 'r'; x = P.x + r + 14; y = P.y - h / 2; }
      x = clamp(x, 8, innerWidth - w - 8); y = clamp(y, 8, innerHeight - h - 8);
      if (side !== capSide) { if (capSide) cap.classList.remove(capSide); capSide = side; cap.classList.add(side); }
      cap.style.left = x.toFixed(1) + 'px'; cap.style.top = y.toFixed(1) + 'px';
    }
    function say(text, ms) {
      if (!on || !text) return api;
      cap.textContent = text; cap.hidden = false;
      cap.classList.remove('pop'); void cap.offsetWidth; cap.classList.add('pop');
      clearTimeout(tCap); tCap = setTimeout(function () { cap.hidden = true; }, ms || 1800);
      placeCap();
      return api;
    }

    function leave() { if (!away) { away = true; slot.classList.add('away'); } }
    function arrive() {
      away = false; slot.classList.remove('away');
      bar.classList.add('pm-snap'); setTimeout(function () { bar.classList.remove('pm-snap'); }, 450);
    }
    function goHome() { st = 'home'; wake(); }
    function wake() { if (!frameId && on) { last = performance.now(); frameId = requestAnimationFrame(frame); } }

    function frame(now) {
      frameId = 0;
      var dt = Math.min(0.05, (now - last) / 1000); last = now;
      var T = null;
      if (st === 'home') { T = homeP(); kT = KH; }
      else if (st === 'pop') {
        var h0 = homeP(); T = { x: h0.x, y: h0.y + 4 }; kT = KP;
        popT += dt; if (popT > popDur) goHome();
      } else if (st === 'stage') {
        var h = homeP(); T = { x: h.x + 30, y: h.y + 78 }; kT = KS;
        popT += dt; if (popT > popDur) goHome();
      } else if (st === 'drag') { kT = KD; }
      else if (st === 'free') {
        freeT += dt; kT = KD;
        var fr = Math.pow(0.18, dt), r = 211 * k, bump = false;
        V.x *= fr; V.y *= fr; P.x += V.x * dt; P.y += V.y * dt;
        if (P.x < r) { P.x = r; V.x = Math.abs(V.x) * 0.7; bump = true; }
        if (P.x > innerWidth - r) { P.x = innerWidth - r; V.x = -Math.abs(V.x) * 0.7; bump = true; }
        if (P.y < r) { P.y = r; V.y = Math.abs(V.y) * 0.7; bump = true; }
        if (P.y > innerHeight - r) { P.y = innerHeight - r; V.y = -Math.abs(V.y) * 0.7; bump = true; }
        if (bump && Math.hypot(V.x, V.y) > 250) dot.flash('hot', 700);
        if ((freeT > 1 && Math.hypot(V.x, V.y) < 70) || freeT > 3.2) goHome();
      }
      if (T) {
        V.x += ((T.x - P.x) * 170 - V.x * 19) * dt; V.y += ((T.y - P.y) * 170 - V.y * 19) * dt;
        P.x += V.x * dt; P.y += V.y * dt;
      }
      k += (kT - k) * (1 - Math.exp(-dt * 9));
      tilt += ((st === 'free' ? clamp(V.x * 0.012, -22, 22) : 0) - tilt) * (1 - Math.exp(-dt * 10));
      if (st === 'home' && T && Math.hypot(T.x - P.x, T.y - P.y) < 0.6 && Math.hypot(V.x, V.y) < 10 && Math.abs(k - KH) < 0.0004 && Math.abs(tilt) < 0.2) {
        P = T; V = { x: 0, y: 0 }; k = KH; tilt = 0; place();
        if (away) arrive();
        return;
      }
      place();
      frameId = requestAnimationFrame(frame);
    }

    // Play a reaction: an app moment (like, save, follow, going, ticket) or a tap power-up.
    function play(kind) {
      var m = MOMENTS[kind], face = m ? m.face : kind, ms = DUR[face] || 1800;
      var t = m ? line(kind) : dot.react(kind);
      if (m) dot.react(face);
      if (face !== 'power' && face !== 'spin') dot.flash('wig', 750);
      if (!RM.matches && st !== 'drag' && st !== 'free') {
        if (m && m.out) { st = 'stage'; leave(); burst(hit, 14); }
        else if (st !== 'stage') st = 'pop';
        popT = 0; popDur = ms / 1000 + (m && m.out ? 0.6 : 0.2);
        wake();
      }
      say(t, ms + 400);
    }
    // App moments: shown at once when Dot is on screen, otherwise kept (bigger moments win) and played
    // as soon as the sheet covering the top bar closes. Small ones are rate-limited.
    function react(kind) {
      if (!on || !MOMENTS[kind]) return api;
      var big = !!MOMENTS[kind].out;
      if (!visible()) {
        if (!pending || big) pending = kind;
        if (!tWait) {
          var tries = 0;
          tWait = setInterval(function () {
            if (!visible() && ++tries < 240) return;
            clearInterval(tWait); tWait = 0;
            var p = pending; pending = null;
            if (p && tries < 240) { lastAct = Date.now(); play(p); }
          }, 500);
        }
        return api;
      }
      if (!big && Date.now() - lastAct < 1200) return api;
      lastAct = Date.now();
      play(kind);
      return api;
    }

    // Grab and throw. A tap (no drag) plays the next power-up in place.
    hit.addEventListener('pointerdown', function (e) {
      if (e.button) return;
      try { hit.setPointerCapture(e.pointerId); } catch (_) {}
      down = { sx: e.clientX, sy: e.clientY, ox: P.x - e.clientX, oy: P.y - e.clientY, moved: false, hist: [{ t: e.timeStamp, x: e.clientX, y: e.clientY }] };
    });
    hit.addEventListener('pointermove', function (e) {
      if (!down) return;
      if (!down.moved && Math.hypot(e.clientX - down.sx, e.clientY - down.sy) > 8 && !RM.matches) {
        down.moved = true; st = 'drag'; V = { x: 0, y: 0 }; leave(); cap.hidden = true; wake();
      }
      if (!down.moved) return;
      P.x = e.clientX + down.ox; P.y = e.clientY + down.oy;
      down.hist.push({ t: e.timeStamp, x: e.clientX, y: e.clientY });
      while (down.hist.length > 2 && e.timeStamp - down.hist[0].t > 90) down.hist.shift();
    });
    function release() {
      if (!down) return;
      var d = down; down = null;
      if (!d.moved) return;
      noClick = true; setTimeout(function () { noClick = false; }, 400);
      var a = d.hist[0], b = d.hist[d.hist.length - 1], dt = Math.max(16, b.t - a.t) / 1000;
      V = { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt };
      var sp = Math.hypot(V.x, V.y);
      if (sp > 2600) { V.x *= 2600 / sp; V.y *= 2600 / sp; }
      st = 'free'; freeT = 0;
      if (sp > 500) { say('Wheee! \uD83C\uDF00', 900); dot.flash('hot', 900); }
      wake();
    }
    hit.addEventListener('pointerup', release);
    hit.addEventListener('pointercancel', release);
    hit.addEventListener('click', function () {
      if (noClick) { noClick = false; return; }
      lastAct = Date.now(); play(CYCLE[n++ % CYCLE.length]); burst(hit, 10);
    });

    function settle() { fit(); if (st === 'home' && !frameId) { P = homeP(); place(); } }
    addEventListener('resize', settle);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(settle);
    var api = { say: say, setMood: dot.setMood, react: react };
    slot._pmb = bud = api;
    live.push({ el: lay, btn: hit, face: dot.face });
    ptr();
    fit(); place();
    return api;
  }

  // Tell Dot about an app moment: like | save | follow | going | ticket. With a header Dot (buddy) it
  // reacts there; otherwise Dot pops in with celebrate() — RSVPs every time, likes/saves/follows at
  // most once a minute, so it shows up at moments and not all the time.
  var lastPop = 0;
  function notify(kind) {
    if (bud) { bud.react(kind); return; }
    if (!MOMENTS[kind] || kind === 'ticket') return;   // the ticket confirmation already shows Dot
    if (!MOMENTS[kind].out && Date.now() - lastPop < 60000) return;
    lastPop = Date.now();
    celebrate(line(kind));
  }

  window.PulseMascot = { mount: mount, scan: scan, celebrate: celebrate, buddy: buddy, notify: notify };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { scan(); });
  else scan();
})();
