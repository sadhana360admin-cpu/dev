// Browser test of congregation groups, against the local mock Supabase.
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
const iso = (d) => new Date(d.getTime() + 5.5 * 3600e3).toISOString().slice(0, 10);

async function seedTemple() {
  const { createClient } = await import('@supabase/supabase-js');
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`).catch(() => undefined);
  const sb = createClient(MOCK, 'mock', { auth: { persistSession: false, autoRefreshToken: false } });
  await sb.auth.verifyOtp({ email: 'admin@test.org', token: '123456', type: 'email' });
  await sb.rpc('claim_invite');
  const row = (n, o) => ({ row: n, isInitiated: false, ...o });
  const { data, error } = await sb.rpc('import_people', { p_temple: null, p_new_temple: { name: 'Browser Group Temple' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Group President', mobile: '9380000001', role: 'president', pin: '482913' }),
    row(3, { name: 'Madhava Leader', mobile: '9380000002', role: 'leader', pin: '730184' }),
    row(4, { name: 'Madhava Devotee A', mobile: '9380000003', role: 'devotee', reportsTo: '9380000002', pin: '615284' }),
    row(5, { name: 'Madhava Devotee B', mobile: '9380000004', role: 'devotee', reportsTo: '9380000002', pin: '615284' }),
    row(6, { name: 'Keshava Leader', mobile: '9380000005', role: 'leader', pin: '730184' }),
    row(7, { name: 'Keshava Devotee', mobile: '9380000006', role: 'devotee', reportsTo: '9380000005', pin: '615284' }),
    row(8, { name: 'Lone Devotee', mobile: '9380000007', role: 'devotee', pin: '615284' }),
  ] });
  if (error || !data.ok) throw new Error('Could not set up the test temple: ' + (error?.message || JSON.stringify(data.errors)));
  await db.query(`update login_pins set must_change = false where user_id in (select id from users where mobile like '938000000%')`);
  // Some past Sadhana so the statistics have figures.
  const pres = createClient(MOCK, 'mock', { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: pl } = await pres.rpc('pin_login', { p_mobile: '9380000001', p_pin: '482913' });
  await pres.auth.signInWithPassword({ email: pl.email, password: pl.password });
  await pres.rpc('finish_pin_login');
  const { data: snap } = await pres.rpc('app_snapshot');
  const now = new Date();
  for (const [i, u] of snap.users.filter(x => x.templeId === data.templeId).entries()) {
    const days = Array.from({ length: 12 }, (_, k) => iso(new Date(now.getTime() - (k + 1) * 86400e3)))
      .filter((_, k) => (k + i) % 4 !== 0)
      .map((date, k) => ({ date, wake: '04:30', mangala: (k + i) % 3 !== 0, sb: i % 2 === 0, r: [8 + (i % 3) * 4, 4, 0, 0], acts: [] }));
    const { error: e2 } = await pres.rpc('import_sadhana', { p_target: u.id, p_entries: days });
    if (e2) throw new Error(e2.message);
  }
}

(async () => {
  await seedTemple();
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });
  const p = await ctx.newPage();
  await p.addLocatorHandler(p.locator('#profile-skip'), () => p.click('#profile-skip'));
  p.on('dialog', d => d.accept());
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(APP);
  await p.waitForSelector('.login-card');
  await p.click('.login-card .seg button:has-text("Mobile + PIN")');
  await p.fill('#lv-mobile', '9380000001');
  await p.fill('#lv-pin', '482913');
  await p.check('#lv-consent');
  await p.click('form button[type=submit]:has-text("Sign in")');
  await p.waitForSelector('.shell', { timeout: 15000 });

  await p.click('.side .nav-i:has-text("Groups")');
  await p.waitForSelector('h1:has-text("Congregation groups")');
  check('no groups yet: the page says how to start', await p.isVisible('text=No groups yet'));

  // Create two groups.
  for (const [name, leader] of [['Madhava Sanga', 'Madhava Leader'], ['Keshava Sanga', 'Keshava Leader']]) {
    await p.click('#grp-new');
    await p.fill('#grp-name', name);
    const label = await p.$$eval('#grp-leader option', (os, l) => os.map(o => o.textContent).find(t => t.startsWith(l)), leader);
    await p.selectOption('#grp-leader', { label });
    const preview = await p.textContent('#grp-preview');
    check(`the form previews who joins ${name}`, /\b[23] people will be in this group/.test(preview), preview.trim().slice(0, 60));
    await p.click('button[type=submit]:has-text("Create group")');
    await p.waitForSelector(`#group-detail:has-text("${name}")`, { timeout: 10000 });
  }
  const statRows = await p.$$eval('#group-stats tbody tr', rs => rs.map(r => [...r.querySelectorAll('td')].map(td => td.textContent.trim())));
  const mad = statRows.find(r => r[0].startsWith('Madhava Sanga')), kes = statRows.find(r => r[0].startsWith('Keshava Sanga')), none = statRows.find(r => r[0].startsWith('Not in a group'));
  check('Madhava Sanga has its leader and both devotees', mad?.[1] === '3', JSON.stringify(mad));
  check('Keshava Sanga has 2 members', kes?.[1] === '2', JSON.stringify(kes));
  check('the president and the lone devotee are not in a group', none?.[1] === '2', JSON.stringify(none));
  check('group statistics have figures', !!mad && mad[5] !== '—' && /%/.test(mad[4]), JSON.stringify(mad));
  await p.click('#group-stats tbody tr:has-text("Madhava Sanga")');
  await p.waitForSelector('#group-detail #group-members');
  check('opening a group lists its members', (await p.$$('#group-members tbody tr')).length === 3);
  await p.screenshot({ path: path.join(SHOTS, 'groups-page.png'), fullPage: true });

  // Place the lone devotee in Keshava Sanga by hand.
  await p.click('#group-stats tbody tr:has-text("Not in a group")');
  await p.click('#group-members tr:has-text("Lone Devotee") button:has-text("Change group")');
  await p.selectOption('#mg-to', { label: 'Keshava Sanga' });
  await p.click('.modal button:has-text("Save")');
  await p.waitForFunction(() => [...document.querySelectorAll('#group-stats tbody tr')].some(r => r.textContent.startsWith('Keshava Sanga') && r.querySelectorAll('td')[1].textContent.trim() === '3'), null, { timeout: 10000 });
  check('a devotee can be placed in a group by hand', true);

  // Rename a group.
  await p.click('#group-stats tbody tr:has-text("Keshava Sanga")');
  await p.click('#group-detail button:has-text("Rename or change leader")');
  await p.fill('#grp-name', 'Keshava Youth');
  await p.click('button[type=submit]:has-text("Save group")');
  await p.waitForSelector('#group-stats tbody tr:has-text("Keshava Youth")', { timeout: 10000 });
  check('a group can be renamed', true);
  // Duplicate names are refused with a clear message.
  await p.click('#grp-new');
  await p.fill('#grp-name', 'madhava sanga');
  await p.selectOption('#grp-leader', { index: 1 });
  await p.click('button[type=submit]:has-text("Create group")');
  await p.waitForSelector('.modal .err');
  check('a duplicate name is refused', /already a group called/.test(await p.textContent('.modal .err')));
  await p.click('.modal button:has-text("Cancel")');

  // Hierarchy shows the group tag and has a Group button.
  await p.click('.side .nav-i:has-text("Hierarchy")');
  await p.waitForSelector('.tree');
  check('hierarchy shows group tags', (await p.$$('.tree .tag-g')).length >= 6);
  await p.screenshot({ path: path.join(SHOTS, 'groups-hierarchy.png') });

  // The temple dashboard's group list leads to the group's statistics.
  await p.click('.side .nav-i:has-text("Temple dashboard")');
  await p.click('.grp-row:has-text("Madhava Sanga")');
  await p.waitForSelector('#group-detail #group-members');
  check('dashboard group opens its statistics', (await p.textContent('#group-detail')).includes('Madhava Sanga'));

  // Remove a group: its members go back to no group.
  await p.click('#group-detail button:has-text("Remove group")');
  await p.waitForFunction(() => ![...document.querySelectorAll('#group-stats tbody tr')].some(r => r.textContent.startsWith('Madhava Sanga')), null, { timeout: 10000 });
  check('a group can be removed', true);
  check('no browser errors', errors.length === 0, errors.join(' | '));

  await browser.close();
  await db.end();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
