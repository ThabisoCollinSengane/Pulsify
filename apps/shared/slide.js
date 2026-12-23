// Page slides, like a phone app: a page comes in from the right and leaves to the right (home page, /feeds, profiles).
// Loaded in <head> without defer: "pagereveal" fires before deferred scripts run.
// 1) Going from one page to another (the pages' own @view-transition rule turns it on).
// 2) Full-screen overlays with class "slide-pg" (Friends, Squads, follower lists): shown with display:flex, closed with pgClose(id).
(function () {
  var st = document.createElement('style');
  st.textContent =
    '@keyframes pgIn{from{transform:translateX(100%)}}@keyframes pgOut{to{transform:translateX(100%)}}' +
    '@keyframes pgUnder{to{transform:translateX(-24%);filter:brightness(.6)}}@keyframes pgBack{from{transform:translateX(-24%);filter:brightness(.6)}}' +
    '::view-transition-group(root){animation-duration:.3s}' +
    '::view-transition-old(root),::view-transition-new(root){animation-duration:.3s;animation-timing-function:cubic-bezier(.2,.8,.2,1);animation-fill-mode:both;mix-blend-mode:normal}' +
    'html:active-view-transition-type(fwd)::view-transition-old(root){animation-name:pgUnder}' +
    'html:active-view-transition-type(fwd)::view-transition-new(root){animation-name:pgIn;z-index:1}' +
    'html:active-view-transition-type(back)::view-transition-old(root){animation-name:pgOut;z-index:1}' +
    'html:active-view-transition-type(back)::view-transition-new(root){animation-name:pgBack}' +
    '.slide-pg>div{animation:pgIn .3s cubic-bezier(.2,.8,.2,1)!important}.slide-pg.out{pointer-events:none}.slide-pg.out>div{animation:pgOut .2s ease-in both!important}' +
    '@media (max-width:600px){.slide-pg{background:none!important;backdrop-filter:none!important;align-items:stretch!important}' +
    '.slide-pg>div{max-width:none!important;max-height:none!important;height:100%;border:none!important;border-radius:0!important;padding-top:env(safe-area-inset-top);box-sizing:border-box}.slide-pg .pg-grip{display:none}}' +
    '.pg-x{flex-shrink:0;width:44px;height:44px;margin-left:-10px;border:none;background:none;color:var(--tx);font-size:1.4rem;line-height:1;cursor:pointer}' +
    '@media (prefers-reduced-motion:reduce){.slide-pg>div,.slide-pg.out>div{animation:none!important}}';
  document.head.appendChild(st);

  addEventListener('pagereveal', function (e) {
    var a = window.navigation && navigation.activation;
    if (!e.viewTransition || !e.viewTransition.types || !a || !a.from) return;
    if (a.navigationType === 'reload') return;   // plain fade
    var back = a.navigationType === 'traverse' ? a.entry.index < a.from.index : location.pathname === '/';   // the home page is always "under" the others
    e.viewTransition.types.add(back ? 'back' : 'fwd');
  });

  window.pgClose = function (id) {
    var el = document.getElementById(id);
    if (!el || el.style.display === 'none' || el.classList.contains('out')) return;
    el.classList.add('out');
    setTimeout(function () { el.style.display = 'none'; el.classList.remove('out'); }, 200);
  };
})();
