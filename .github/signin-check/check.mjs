// Live sign-in check: runs after every production deploy (and daily). A phone-sized and a desktop
// Chrome open each sign-in page on pulsefy.co.za and check that:
//  - "Continue with Google" reaches Google's sign-in page, and the main button sends no `prompt` /
//    `access_type` (that broke Google login on Android phones, 27 Nov - 3 Dec 2026);
//  - email + password sign-in answers (a wrong password shows an error, not nothing).
// It never signs in for real, never sends a magic link and never creates accounts.
import { chromium, devices } from 'playwright';
import fs from 'fs';

const BASE = process.env.BASE_URL || 'https://pulsefy.co.za';
const OUT = '.github/signin-check/out';
fs.mkdirSync(OUT, { recursive: true });

const GOOGLE_PAGES = [
  { name: 'Sign in', path: '/signin', button: '#google-btn' },
  { name: 'Create account', path: '/create-account', button: '#gbtn' },
  { name: 'Business login', path: '/business/login', button: 'button[onclick="signInWithGoogle()"]' },
  { name: 'Admin', path: '/admin', button: 'button.google-btn' },
  { name: 'Leads', path: '/leads', button: 'button.google-btn' },
];
const results = [];
const pass = (device, check, detail = '') => results.push({ ok: true, device, check, detail });
const fail = (device, check, detail = '') => results.push({ ok: false, device, check, detail });

async function googleCheck(ctx, device, pg) {
  const p = await ctx.newPage();
  const check = `${pg.name}: Continue with Google opens Google`;
  try {
    let authorize = '';
    p.on('request', r => { if (/\/auth\/v1\/authorize/.test(r.url()) && !authorize) authorize = r.url(); });
    await p.goto(BASE + pg.path, { waitUntil: 'domcontentloaded', timeout: 30000 });
    const btn = p.locator(pg.button).first();
    await btn.waitFor({ state: 'visible', timeout: 15000 });
    await btn.click();
    await p.waitForURL(/accounts\.google\.com/, { timeout: 20000 });
    await p.waitForLoadState('domcontentloaded');
    const text = await p.locator('body').innerText({ timeout: 10000 });
    const params = new URL(authorize || 'https://x/').searchParams;
    const bad = ['prompt', 'access_type'].filter(k => params.has(k));
    if (!authorize) fail(device, check, 'no request to Supabase /authorize');
    else if (bad.length) fail(device, check, `main button sends ${bad.join(', ')} (breaks Google login on some Android phones)`);
    else if (!/sign in/i.test(text)) fail(device, check, 'reached Google but no sign-in page: ' + text.slice(0, 160).replace(/\s+/g, ' '));
    else pass(device, check);
  } catch (e) {
    fail(device, check, e.message.split('\n')[0] + ' (at ' + p.url() + ')');
  }
  await p.screenshot({ path: `${OUT}/${device}-${pg.path.replace(/\W+/g, '_')}.png` }).catch(() => {});
  await p.close();
}

async function passwordCheck(ctx, device) {
  const p = await ctx.newPage();
  const check = 'Sign in: wrong email/password shows an error';
  try {
    await p.goto(BASE + '/signin', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await p.fill('#em', 'signin-check@example.com');
    await p.fill('#pw', 'not-the-password-123');
    await p.click('#btn');
    await p.locator('#err.show').waitFor({ state: 'visible', timeout: 15000 });
    pass(device, check, (await p.locator('#err').innerText()).slice(0, 80));
  } catch (e) {
    fail(device, check, e.message.split('\n')[0]);
  }
  await p.screenshot({ path: `${OUT}/${device}-password.png` }).catch(() => {});
  await p.close();
}

for (const [device, opts] of [['phone', devices['Pixel 7']], ['desktop', { viewport: { width: 1280, height: 800 } }]]) {
  const b = await chromium.launch();
  const ctx = await b.newContext(opts);
  for (const pg of GOOGLE_PAGES) await googleCheck(ctx, device, pg);
  await passwordCheck(ctx, device);
  await b.close();
}

const failed = results.filter(r => !r.ok);
const md = ['## Live sign-in check — ' + (failed.length ? `❌ ${failed.length} failed` : '✅ all passed'), '',
  '| | Device | Check | Detail |', '|---|---|---|---|',
  ...results.map(r => `| ${r.ok ? '✅' : '❌'} | ${r.device} | ${r.check} | ${String(r.detail).replace(/\|/g, '/')} |`)].join('\n');
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
process.exit(failed.length ? 1 : 0);
