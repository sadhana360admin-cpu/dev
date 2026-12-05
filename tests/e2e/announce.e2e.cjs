// Browser test of temple announcements, against the local mock Supabase.
// Run after tests/backend/reset-db.sh, with the mock and the dev server running (see tests/README.md).
// Screenshots go to $SHOTS (default: tests/e2e/shots). All people here are fictional.
const { chromium } = require('playwright');
const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');

const APP = process.env.APP_URL || 'http://localhost:5173/';
const MOCK = process.env.MOCK_SUPABASE_URL || 'http://localhost:54321';
const SHOTS = process.env.SHOTS || path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const db = new Pool({ database: process.env.PGDATABASE_TEST || 'sadhanasetu_test' });
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' · ' + extra : ''}`); };

async function seedTemple() {
  const { createClient } = await import('@supabase/supabase-js');
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`).catch(() => undefined);
  const sb = createClient(MOCK, 'mock', { auth: { persistSession: false, autoRefreshToken: false } });
  await sb.auth.verifyOtp({ email: 'admin@test.org', token: '123456', type: 'email' });
  await sb.rpc('claim_invite');
  const row = (n, o) => ({ row: n, isInitiated: false, ...o });
  const { data, error } = await sb.rpc('import_people', { p_temple: null, p_new_temple: { name: 'Browser Announce Temple' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Browser President', mobile: '9200000001', role: 'president', pin: '482913' }),
    row(3, { name: 'Browser Leader', mobile: '9200000002', role: 'leader', pin: '730184' }),
    row(4, { name: 'Browser Devotee', mobile: '9200000003', role: 'devotee', reportsTo: '9200000002', pin: '615284' }),
  ] });
  if (error || !data.ok) throw new Error('Could not set up the test temple: ' + (error?.message || JSON.stringify(data.errors)));
  // Skip the "choose your own PIN" step, which tests/e2e/onboard.e2e.cjs covers.
  await db.query(`update login_pins set must_change = false where user_id in (select id from users where mobile like '920000000%')`);
}

(async () => {
  await seedTemple();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  // The profile-completion reminder (tested in signup.e2e.cjs) is skipped whenever it appears.
  await p.addLocatorHandler(p.locator('#profile-skip'), () => p.click('#profile-skip'));
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  async function pinSignIn(mobile, pin) {
    await p.goto(APP);
    await p.waitForSelector('.login-card');
    await p.click('.login-card .seg button:has-text("Mobile + PIN")');
    await p.fill('#lv-mobile', mobile);
    await p.fill('#lv-pin', pin);
    await p.check('#lv-consent');
    await p.click('form button[type=submit]:has-text("Sign in")');
    await p.waitForSelector('.shell', { timeout: 15000 });
  }
  async function signOut() {
    await p.evaluate(() => { location.hash = 'profile'; });
    await p.click('button:has-text("Sign out")');
    await p.waitForSelector('.login-card');
  }

  // A leader posts an important announcement.
  await pinSignIn('9200000002', '730184');
  await p.click('.side .nav-i:has-text("Announcements")');
  check('leader sees the composer', await p.isVisible('#ann-new-title'));
  await p.fill('#ann-new-title', 'Ekadashi fasting this Friday');
  await p.fill('#ann-new-text', 'Please chant a few extra rounds.\nKirtan starts at 6:30 PM.');
  await p.check('.ann-form input[type=checkbox]');
  await p.click('button:has-text("Post to everyone")');
  await p.waitForSelector('.ann.important h3:has-text("Ekadashi fasting this Friday")', { timeout: 10000 });
  check('the announcement appears after posting', true);
  await p.screenshot({ path: path.join(SHOTS, 'announce-leader.png') });
  await signOut();

  // A devotee reads it, on Home and on the Announcements page, and cannot post.
  await pinSignIn('9200000003', '615284');
  check('devotee sees it on the home page', await p.isVisible('.home-ann h3:has-text("Ekadashi fasting this Friday")'));
  await p.screenshot({ path: path.join(SHOTS, 'announce-home.png') });
  const bell = await p.textContent('.topbar .bell');
  check('devotee got a notification', /1/.test(bell || ''), bell);
  await p.click('.side .nav-i:has-text("Announcements")');
  await p.waitForSelector('.ann h3:has-text("Ekadashi fasting this Friday")');
  check('devotee has no composer', !(await p.isVisible('#ann-new-title')));
  check('devotee has no edit or remove buttons', !(await p.isVisible('.ann-actions')));
  await p.screenshot({ path: path.join(SHOTS, 'announce-devotee.png') });
  await signOut();

  // The president can edit and remove it.
  await pinSignIn('9200000001', '482913');
  await p.click('.side .nav-i:has-text("Announcements")');
  await p.click('.ann button:has-text("Edit")');
  await p.fill('#ann-edit-title', 'Ekadashi fasting on Friday');
  await p.click('button:has-text("Save changes")');
  await p.waitForSelector('.ann h3:has-text("Ekadashi fasting on Friday")', { timeout: 10000 });
  check('president edits it', true);
  await p.click('.ann button:has-text("Remove")');
  await p.click('.ann button:has-text("Tap again to remove")');
  await p.waitForSelector('text=No announcements yet', { timeout: 10000 });
  check('president removes it', true);

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  await db.end();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
