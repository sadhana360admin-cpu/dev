// Browser test of devotee self sign-up, the president's approval and the profile reminder,
// against the local mock Supabase.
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
  const { data, error } = await sb.rpc('import_people', { p_temple: null, p_new_temple: { name: 'Browser Signup Temple', city: 'Hyderabad' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Signup Browser President', mobile: '9300000001', role: 'president', pin: '482913' }),
    row(3, { name: 'Signup Browser Leader', mobile: '9300000002', role: 'leader', pin: '730184' }),
  ] });
  if (error || !data.ok) throw new Error('Could not set up the test temple: ' + (error?.message || JSON.stringify(data.errors)));
  await db.query(`update login_pins set must_change = false where user_id in (select id from users where mobile like '930000000%')`);
}

(async () => {
  await seedTemple();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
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

  // 1. A new devotee signs up from the sign-in page.
  await p.goto(APP);
  await p.waitForSelector('.login-card');
  await p.click('#go-signup');
  await p.waitForSelector('#su-name');
  await p.waitForSelector('#su-temple option:has-text("Browser Signup Temple")', { state: 'attached', timeout: 10000 });
  check('the temple list loads before signing in', true);
  await p.fill('#su-name', 'Radha Krishna Murthy');
  await p.fill('#su-mobile', '93000 00010');
  await p.fill('#su-pin', '735102');
  await p.fill('#su-pin2', '735109');
  await p.selectOption('#su-temple', { label: 'Browser Signup Temple · Hyderabad' });
  await p.check('#su-consent');
  await p.click('button:has-text("Send my request")');
  check('mismatched PINs are caught', (await p.textContent('.err')).includes('don’t match'));
  await p.fill('#su-pin2', '735102');
  await p.screenshot({ path: path.join(SHOTS, 'signup-form.png') });
  await p.click('button:has-text("Send my request")');
  await p.waitForSelector('.shell', { timeout: 15000 });
  check('after signing up they are signed in straight away', true);

  // 2. While pending: the profile reminder, only My profile works, everything else is disabled.
  await p.waitForSelector('#profile-pct', { timeout: 5000 });
  const pct = await p.textContent('#profile-pct');
  check('the profile reminder shows the percentage complete', /\d+% complete/.test(pct), pct);
  await p.screenshot({ path: path.join(SHOTS, 'signup-reminder.png') });
  await p.click('#profile-skip');
  check('the reminder can be skipped', !(await p.isVisible('#profile-pct')));
  check('a waiting-for-approval banner is shown', (await p.textContent('.pending-banner')).includes('Browser Signup Temple'));
  check('My profile is open', await p.isVisible('h1:has-text("Radha Krishna Murthy")'));
  const locked = await p.$$eval('.side .nav-i', els => els.map(e => ({ t: e.textContent, d: e.disabled })));
  check('every other menu item is disabled (the mahamantra guide stays open)', locked.length > 5 && locked.every(i => i.t.includes('My profile') || i.t.includes('The mahamantra') ? !i.d : i.d), JSON.stringify(locked.filter(i => !i.d).map(i => i.t)));
  await p.evaluate(() => { location.hash = 'entry'; });
  await p.waitForTimeout(300);
  check('typing another page address does not open it', await p.isVisible('.denied') || await p.isVisible('h1:has-text("Radha Krishna Murthy")'));
  await p.evaluate(() => { location.hash = 'profile'; });
  await p.screenshot({ path: path.join(SHOTS, 'signup-pending.png') });

  // 3. They fill in their profile.
  await p.click('#profile-edit');
  await p.click('.seg button:has-text("Yes, initiated")');
  await p.fill('#pe-iname', 'Radhika Dasi');
  await p.click('#profile-save');
  check('initiated devotees must name their Guru Maharaj', (await p.textContent('.err')).includes('Guru Maharaj'));
  await p.fill('#pe-guru', 'Demo Guru Maharaj A');
  await p.selectOption('#pe-gender', 'female');
  await p.fill('#pe-dob', '1992-03-15');
  await p.fill('#pe-area', 'Miyapur');
  await p.fill('#pe-occ', 'Teacher');
  await p.click('#profile-save');
  await p.waitForSelector('#profile-edit', { timeout: 10000 });
  check('the profile is 100% complete after saving', (await p.textContent('#profile-done')).trim() === '100%');
  check('the saved details show', await p.isVisible('dd:has-text("Radhika Dasi")') && await p.isVisible('dd:has-text("Miyapur")'));
  await signOut();

  // 4. The president approves and chooses the leader.
  await pinSignIn('9300000001', '482913');
  const reminder = await p.waitForSelector('#profile-skip', { timeout: 3000 }).catch(() => null);
  check('the president is reminded about their own incomplete profile', !!reminder);
  if (reminder) await p.click('#profile-skip');
  check('Devotee management shows a count of waiting requests', (await p.textContent('.side .nav-i:has-text("Devotee management") .badge')).trim() === '1');
  await p.click('.side .nav-i:has-text("Devotee management")');
  await p.waitForSelector('#signup-requests');
  check('the request is listed', (await p.textContent('#signup-requests')).includes('Radhika Dasi') || (await p.textContent('#signup-requests')).includes('Radha Krishna Murthy'));
  await p.click('#signup-requests button:has-text("Approve")');
  await p.selectOption('#su-leader', { label: 'Signup Browser Leader · Congregation leader' }).catch(async () => {
    const opts = await p.$$eval('#su-leader option', os => os.map(o => o.textContent));
    throw new Error('Leader options: ' + opts.join(' | '));
  });
  await p.screenshot({ path: path.join(SHOTS, 'signup-approve.png') });
  await p.click('#su-confirm');
  await p.waitForSelector('#signup-requests', { state: 'detached', timeout: 10000 });
  check('after approval the request disappears', true);
  check('the new devotee is now in the people list', await p.isVisible('.tbl td:has-text("Radhika Dasi")'));
  await signOut();

  // 5. The devotee now has the full app.
  await pinSignIn('9300000010', '735102');
  check('no reminder once the profile is complete', !(await p.waitForSelector('#profile-skip', { timeout: 1500 }).catch(() => null)));
  check('the waiting banner is gone', !(await p.isVisible('.pending-banner')));
  const enabled = await p.$$eval('.side .nav-i', els => els.filter(e => !e.disabled).length);
  check('menu items are enabled', enabled > 5);
  await p.click('.side .nav-i:has-text("Notifications")');
  check('they are told who their leader is', await p.isVisible('text=Your congregation leader is Signup Browser Leader'));
  await p.screenshot({ path: path.join(SHOTS, 'signup-approved.png') });

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  await db.end();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
