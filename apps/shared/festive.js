// Festive touch for the public pages: a string of lights under the top bar and a greeting on Home.
// Works out the South African date itself, shows nothing before 24 Dec 2026 or after 5 Jan 2027, then this file and its script tags can go.
(function () {
  var d = new Date(Date.now() + 7200000).toISOString().slice(0, 10);
  if (d < '2026-12-24' || d > '2027-01-05') return;
  var xmas = d <= '2026-12-26';
  var text = xmas ? '🎄 Merry Christmas, Mzansi' : d < '2026-12-31' ? '✨ Happy holidays, Mzansi' : d === '2026-12-31' ? '🎆 Last night of 2026. See you out there!' : '🎉 Happy New Year, Mzansi';
  // Two sets of bulbs that glow in turn, along one wire that repeats every 96px
  var c = xmas ? ['#FF3B4E', '#2BD97C', '#FFC53D', '#FF3B4E'] : ['#FFD36B', '#FFFFFF', '#FFB02E', '#E9D8FF'];
  var svg = function (body) { return 'url("data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="96" height="16">' + body + '</svg>') + '")'; };
  var bulb = function (x, y, col) { return '<circle cx="' + x + '" cy="' + y + '" r="6" fill="' + col + '" opacity=".28"/><rect x="' + (x - 1.5) + '" y="' + (y - 5) + '" width="3" height="3" fill="#5b4a8a"/><ellipse cx="' + x + '" cy="' + y + '" rx="2.6" ry="3.4" fill="' + col + '"/>'; };
  var st = document.createElement('style');
  st.textContent = '.fx-l,.fx-l::before,.fx-l::after{position:absolute;left:0;right:0;height:16px;pointer-events:none}' +
    '.fx-l{top:calc(100% - 12px);background:' + svg('<path d="M0 2Q24 8 48 2Q72 8 96 2" fill="none" stroke="#5b4a8a"/>') + '}' +
    '.fx-l::before,.fx-l::after{content:"";top:0;animation:fxT 2.4s ease-in-out infinite alternate}' +
    '.fx-l::before{background:' + svg(bulb(12, 8, c[0]) + bulb(60, 8, c[2])) + '}' +
    '.fx-l::after{background:' + svg(bulb(36, 8, c[1]) + bulb(84, 8, c[3])) + ';animation-delay:-2.4s}' +
    '@keyframes fxT{from{opacity:.35}to{opacity:1}}' +
    'html[data-tab="map"] .fx-l{display:none}' +
    '.fx-g{text-align:center;padding:10px 14px;font:700 .84rem "Syne",sans-serif;color:#FFD98A}' +
    '@media (prefers-reduced-motion:reduce){.fx-l::before,.fx-l::after{animation:none}}';
  document.head.appendChild(st);
  addEventListener('DOMContentLoaded', function () {
    var bar = document.querySelector('.tb'), home = document.querySelector('#tab-home .hi'), l = document.createElement('div');
    l.className = 'fx-l'; l.setAttribute('aria-hidden', 'true');
    if (bar) bar.appendChild(l);
    if (home) { var g = document.createElement('div'); g.className = 'fx-g'; g.textContent = text; home.prepend(g); }
  });
})();
