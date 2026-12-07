// Browser test of temple coordinators, against the local mock Supabase.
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
  const { data, error } = await sb.rpc('import_people', { p_temple: null, p_new_temple: { name: 'Browser Coordinator Temple' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Coord President', mobile: '9361000001', role: 'president', pin: '482913' }),
    row(3, { name: 'Seva Helper', mobile: '9361000002', role: 'leader', pin: '730184' }),
    row(4, { name: 'Helper Line Devotee', mobile: '9361000003', role: 'devotee', reportsTo: '9361000002', pin: '615284' }),
    row(5, { name: 'Far Away Devotee', mobile: '9361000004', role: 'devotee', pin: '615284' }),
  ] });
  if (error || !data.ok) throw new Error('Could not set up the test temple: ' + (error?.message || JSON.stringify(data.errors)));
  await db.query(`update login_pins set must_change = false where user_id in (select id from users where mobile like '936100000%')`);
}

(async () => {
  await seedTemple();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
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
  const navHas = async (label) => (await p.locator('.side .nav-i', { hasText: label }).count()) > 0;

  // Before: the helper is an ordinary leader.
  await pinSignIn('9361000002', '730184');
  check('before: an ordinary leader has no temple dashboard', !(await navHas('Temple dashboard')));
  await signOut();

  // The president appoints the helper.
  await pinSignIn('9361000001', '482913');
  await p.click('.side .nav-i:has-text("Temple coordinators")');
  await p.waitForSelector('h1:has-text("Temple coordinators")');
  check('the page starts empty', await p.isVisible('text=No coordinators yet'));
  await p.click('button:has-text("Appoint coordinator")');
  const label = await p.$$eval('#coord-user option', os => os.map(o => o.textContent).find(t => t.startsWith('Seva Helper')));
  await p.selectOption('#coord-user', { label });
  await p.click('form button[type=submit]:has-text("Appoint coordinator")');
  await p.waitForSelector('#coord-list .coord-row:has-text("Seva Helper")', { timeout: 10000 });
  check('the president appoints a coordinator', true);
  await p.click('.side .nav-i:has-text("Devotee management")');
  await p.waitForSelector('#people-q');
  check('devotee management marks the coordinator', await p.isVisible('tr:has-text("Seva Helper") .coord-tag'));
  await signOut();

  // The coordinator now has the president's admin pages, but not the president-only ones.
  await pinSignIn('9361000002', '730184');
  check('coordinator sees the temple pages', await navHas('Temple dashboard') && await navHas('Devotee management') && await navHas('Chanting report') && await navHas('Import past Sadhana') && await navHas('Bulk onboarding') && await navHas('Groups'));
  check('president-only pages stay hidden', !(await navHas('Temple settings')) && !(await navHas('Scoring rules')) && !(await navHas('Temple coordinators')) && !(await navHas('Audit log')));
  await p.evaluate(() => { location.hash = 'temple'; });
  await p.waitForTimeout(300);
  check('temple settings cannot be opened by address', !(await p.isVisible('h1:has-text("Temple settings")')));
  await p.click('.side .nav-i:has-text("Devotee management")');
  await p.waitForSelector('#people-q');
  check('coordinator sees devotees outside their own line', await p.isVisible('tr:has-text("Far Away Devotee")'));
  check('no actions on the temple president', (await p.locator('tr', { has: p.locator('td:first-child', { hasText: 'Coord President' }) }).locator('button:has-text("Deactivate"), button:has-text("Set PIN"), button:has-text("Change leader")').count()) === 0);
  await p.click('tr:has-text("Far Away Devotee") button:has-text("Deactivate")');
  await p.waitForSelector('tr:has-text("Far Away Devotee") .pill:has-text("Inactive")', { timeout: 10000 });
  check('coordinator deactivates a devotee', true);
  await p.screenshot({ path: path.join(SHOTS, 'coordinator-people.png') });
  await p.click('.side .nav-i:has-text("Announcements")');
  await p.fill('#ann-new-title', 'Seva sign-up open');
  await p.fill('#ann-new-text', 'Please sign up for Sunday feast seva.');
  await p.click('button:has-text("Post to everyone")');
  await p.waitForSelector('.ann:has-text("Seva sign-up open")', { timeout: 10000 });
  check('coordinator posts an announcement', true);
  await signOut();

  // The president sees what the coordinator did, then removes the role.
  await pinSignIn('9361000001', '482913');
  await p.click('.side .nav-i:has-text("Temple coordinators")');
  await p.waitForSelector('#coord-activity');
  const act = await p.textContent('#coord-activity');
  check('activity shows the deactivation, with who did it', act.includes('Deactivated') && act.includes('Seva Helper') && act.includes('Far Away Devotee'));
  check('activity shows the announcement', act.includes('Posted an announcement'));
  await p.screenshot({ path: path.join(SHOTS, 'coordinators-page.png'), fullPage: true });
  await p.click('.side .nav-i:has-text("Audit log")');
  await p.click('.seg button:has-text("Coordinators")');
  check('audit log filters coordinator actions', (await p.locator('.tbl tbody tr').count()) >= 2 && await p.isVisible('.tbl .coord-tag'));
  await p.click('.side .nav-i:has-text("Temple coordinators")');
  await p.click('.coord-row:has-text("Seva Helper") button:has-text("Remove")');
  await p.click('.modal button:has-text("Remove coordinator")');
  await p.waitForSelector('text=No coordinators yet', { timeout: 10000 });
  check('the president removes the coordinator', true);
  await signOut();

  await pinSignIn('9361000002', '730184');
  check('after removal the temple pages are gone', !(await navHas('Temple dashboard')) && !(await navHas('Devotee management')));
  check('no browser errors', errors.length === 0, errors.join(' | '));

  await browser.close();
  await db.end();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
