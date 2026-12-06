// Browser test of live mode against the local mock Supabase (tests/backend/mock-supabase.mjs).
// See tests/README.md for how to run it. Screenshots go to $SHOTS (default: tests/e2e/shots).
const { chromium } = require('playwright');
const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');

const APP = process.env.APP_URL || 'http://localhost:5173/';
const SHOTS = process.env.SHOTS || path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const db = new Pool({ database: process.env.PGDATABASE_TEST || 'sadhanasetu_test' });
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' · ' + extra : ''}`); };

(async () => {
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 } });
  const p = await ctx.newPage();
  // The profile-completion reminder (tested in signup.e2e.cjs) is skipped whenever it appears.
  await p.addLocatorHandler(p.locator('#profile-skip'), () => p.click('#profile-skip'));
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));

  // The sign-in screen opens on "Mobile + PIN"; these tests use the email tab.
  async function emailTab() {
    await p.waitForSelector('.login-card');
    if (!(await p.isVisible('#lv-email'))) await p.click('.login-card .seg button:has-text("Email")');
    await p.waitForSelector('#lv-email');
  }
  async function signIn(email) {
    await p.goto(APP);
    await emailTab();
    await p.fill('#lv-email', email);
    await p.check('#lv-consent');
    await p.click('button:has-text("Email me a sign-in link")');
    await p.waitForSelector('#lv-code');
    await p.fill('#lv-code', '123456');
    await p.click('button:has-text("Sign in with this code")');
    await p.waitForSelector('.shell, .login-card h2:has-text("No account"), .login-card h2:has-text("approval")', { timeout: 15000 });
  }
  async function signOut() {
    await p.evaluate(() => { location.hash = 'profile'; });
    await p.click('button:has-text("Sign out")');
    await p.waitForSelector('#lv-email');
  }

  // 1. Sign-in screen
  await p.goto(APP);
  await emailTab();
  await p.screenshot({ path: path.join(SHOTS, 'live-1-signin.png') });
  check('live sign-in screen shows', true);

  // 2. Uninvited person
  await signIn('stranger@test.org');
  check('uninvited email is told to ask for an invitation', await p.isVisible('text=No account found'));
  await p.screenshot({ path: path.join(SHOTS, 'live-2-no-invite.png') });
  await p.click('button:has-text("Sign out")');
  await p.waitForSelector('#lv-email');

  // 3. Admin creates a temple
  await signIn('admin@test.org');
  check('admin lands in the app', await p.isVisible('.shell'));
  await p.evaluate(() => { location.hash = 'admin'; });
  await p.fill('#nt-name', 'Test Temple');
  await p.fill('#nt-pres', 'Temple President');
  await p.fill('#nt-email', 'pres@test.org');
  await p.click('button:has-text("Create temple")');
  await p.waitForTimeout(1500);
  const t = await db.query('select count(*)::int n from temples');
  check('temple saved in the database', t.rows[0].n === 1);
  await signOut();

  // 4. President invites an initiated devotee
  await signIn('pres@test.org');
  check('president lands in the app', await p.isVisible('.shell'));
  await p.evaluate(() => { location.hash = 'people'; });
  await p.click('button:has-text("Invite devotee")');
  await p.fill('#inv-name', 'Ananya Reddy');
  await p.fill('#inv-email', 'dev@test.org');
  await p.click('[role=radio] >> text=/^Initiated$/');
  await p.fill('#inv-iname', 'Anandini Devi Dasi');
  await p.fill('#inv-guru', 'Guru A');
  await p.click('button:has-text("Send invitation")');
  await p.waitForSelector('text=Invited, not signed in yet', { timeout: 10000 });
  await p.screenshot({ path: path.join(SHOTS, 'live-3-invited.png') });
  check('president sees the invitation waiting for first sign-in', true);
  await signOut();

  // 5. Devotee signs in and submits today's Sadhana
  await signIn('dev@test.org');
  check('devotee lands in the app', await p.isVisible('.shell'));
  await p.evaluate(() => { location.hash = 'entry'; });
  await p.waitForSelector('#f-wake');
  await p.fill('#f-wake', '04:30');
  await p.click('[role=radiogroup][aria-label="Mangala Arati"] >> text=/^Yes$/');
  await p.click('[role=radiogroup][aria-label="Srimad Bhagavatam class"] >> text=/^Yes$/');
  await p.fill('#f-r1', '16');
  await p.click('.chip.add >> nth=0');
  await p.waitForTimeout(1200); // autosave
  const draft = await db.query(`select status from daily_sadhana`);
  check('draft autosaved to the database', draft.rows[0]?.status === 'draft');
  await p.click('button:has-text("Review")');
  await p.check('#confirm-final');
  await p.click('button:has-text("Submit")');
  await p.waitForTimeout(2000);
  const sub = await db.query(`select d.status, s.standard_total::float total from daily_sadhana d join daily_sadhana_scores s on s.sadhana_id = d.id`);
  check('submission stored with a server-side score', sub.rows[0]?.status === 'submitted', `score ${sub.rows[0]?.total}`);
  await p.screenshot({ path: path.join(SHOTS, 'live-4-submitted.png'), fullPage: true });
  await p.reload();
  await p.waitForSelector('.shell');
  check('still signed in after reload', true);
  await p.evaluate(() => { location.hash = 'profile'; });
  await p.waitForSelector('text=Guru Maharaj (Deeksha Guru)');
  check('profile shows initiation details', await p.isVisible('text=Guru A'));
  await p.fill('#pw-new', 'hare-krishna-108');
  await p.fill('#pw-new2', 'hare-krishna-108');
  await p.click('button:has-text("Save password")');
  await p.waitForSelector('text=Password saved');
  await signOut();

  // 6. Password sign-in works
  await p.click('button:has-text("Sign in with a password instead")');
  await p.fill('#lv-email', 'dev@test.org');
  await p.fill('#lv-pw', 'hare-krishna-108');
  await p.check('#lv-consent');
  await p.click('button[type=submit]:has-text("Sign in")');
  await p.waitForSelector('.shell', { timeout: 10000 });
  check('password sign-in works', true);
  await signOut();

  // 7. President sees the devotee and the submission
  await signIn('pres@test.org');
  await p.evaluate(() => { location.hash = 'people'; });
  await p.waitForTimeout(500);
  check('president sees the new devotee', await p.isVisible('text=Ananya Reddy'));
  await p.evaluate(() => { location.hash = 'president'; });
  await p.waitForTimeout(800);
  await p.screenshot({ path: path.join(SHOTS, 'live-5-president.png'), fullPage: true });
  await signOut();

  // 8. The emailed sign-in link works (Supabase's default email has a link, not a code)
  {
    const mock = process.env.MOCK_SUPABASE_URL || 'http://localhost:54321';
    const r = await fetch(mock + '/auth/v1/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'dev@test.org', token: '123456', type: 'email' }) });
    const s = await r.json();
    const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const q = await ctx2.newPage();
    // The profile-completion reminder (tested in signup.e2e.cjs) is skipped whenever it appears.
    await q.addLocatorHandler(q.locator('#profile-skip'), () => q.click('#profile-skip'));
    q.on('pageerror', e => errors.push(e.message));
    await q.goto(`${APP}#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&expires_at=${s.expires_at}&token_type=bearer&type=magiclink`);
    await q.waitForSelector('.shell', { timeout: 15000 });
    check('opening the emailed link signs the person in', true);
    check('the link is removed from the address bar', !(await q.evaluate(() => location.hash)).includes('access_token'));
    await q.screenshot({ path: path.join(SHOTS, 'live-6-link-signin-mobile.png') });
    await ctx2.close();
  }

  // 9. Demo mode is still available
  await p.click('button:has-text("Explore the demo")');
  await p.waitForSelector('.demo-acc');
  check('demo mode opens', true);
  await p.click('.db-btn:has-text("Exit demo")');
  await p.waitForSelector('#lv-email');
  check('exit demo returns to sign-in', true);

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  await db.end();
  const failed = results.filter(r => !r.ok).length;
  console.log(`${results.length - failed} of ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(async e => { console.error('ERROR', e.message); process.exit(1); });
