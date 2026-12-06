// Browser test of the mahamantra guide, "Rounds chanted to date" and the president's chanting
// report, against the local mock Supabase.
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
const ago = (n) => iso(new Date(Date.now() - n * 86400e3));

// name, mobile, initiated guru (or null), rounds a day (null: only an old record)
const PEOPLE = [
  ['Chant President', '9395000001', 'Demo Guru Maharaj A', 16],
  ['Chant Leader', '9395000002', 'Demo Guru Maharaj A', 16],
  ['Chant Initiated B', '9395000003', 'Demo Guru Maharaj B', 20],
  ['Chant Sixteen', '9395000004', null, 16],
  ['Chant Twelve', '9395000005', null, 13],
  ['Chant Eight', '9395000006', null, 8],
  ['Chant Four', '9395000007', null, 4],
  ['Chant Two', '9395000008', null, 2],
  ['Chant One', '9395000009', null, 1],
  ['Chant Zero', '9395000010', null, 0],
  ['Chant Away', '9395000011', null, null],
];

async function seedTemple() {
  const { createClient } = await import('@supabase/supabase-js');
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`).catch(() => undefined);
  const sb = createClient(MOCK, 'mock', { auth: { persistSession: false, autoRefreshToken: false } });
  await sb.auth.verifyOtp({ email: 'admin@test.org', token: '123456', type: 'email' });
  await sb.rpc('claim_invite');
  const rows = PEOPLE.map(([name, mobile, guru], i) => ({ row: i + 2, name, mobile, pin: '482913', role: i === 0 ? 'president' : i === 1 ? 'leader' : 'devotee',
    reportsTo: i > 1 ? '9395000002' : undefined, isInitiated: !!guru, initiatedName: guru ? name.replace('Chant', 'Japa') + ' Das' : undefined, deekshaGuru: guru || undefined }));
  const { data, error } = await sb.rpc('import_people', { p_temple: null, p_new_temple: { name: 'Browser Japa Temple' }, p_dry_run: false, p_rows: rows });
  if (error || !data.ok) throw new Error('Could not set up the test temple: ' + (error?.message || JSON.stringify(data.errors)));
  await db.query(`update login_pins set must_change = false where user_id in (select id from users where mobile like '93950000%')`);
  const pres = createClient(MOCK, 'mock', { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: pl } = await pres.rpc('pin_login', { p_mobile: '9395000001', p_pin: '482913' });
  await pres.auth.signInWithPassword({ email: pl.email, password: pl.password });
  await pres.rpc('finish_pin_login');
  const { data: snap } = await pres.rpc('app_snapshot');
  for (const [name, , , rounds] of PEOPLE) {
    const u = snap.users.find(x => x.name === name);
    const days = rounds == null ? [{ date: ago(45), r: [16, 0, 0, 0] }]
      : Array.from({ length: 10 }, (_, k) => ({ date: ago(k + 1), r: [rounds, 0, 0, 0] }));
    // Chant Sixteen also has a day from long ago, beyond what the app loads.
    if (name === 'Chant Sixteen') days.push({ date: ago(450), r: [16, 0, 0, 0] });
    const { error: e2 } = await pres.rpc('import_sadhana', { p_target: u.id, p_entries: days.map(d => ({ wake: '04:30', mangala: true, sb: true, acts: [], ...d })) });
    if (e2) throw new Error(e2.message);
  }
}

async function signIn(p, mobile) {
  await p.goto(APP);
  await p.waitForSelector('.login-card');
  await p.click('.login-card .seg button:has-text("Mobile + PIN")');
  await p.fill('#lv-mobile', mobile);
  await p.fill('#lv-pin', '482913');
  await p.check('#lv-consent');
  await p.click('form button[type=submit]:has-text("Sign in")');
  await p.waitForSelector('.shell', { timeout: 15000 });
}

(async () => {
  await seedTemple();
  const browser = await chromium.launch();
  const errors = [];
  const page = async () => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2, acceptDownloads: true });
    const p = await ctx.newPage();
    await p.addLocatorHandler(p.locator('#profile-skip'), () => p.click('#profile-skip'));
    p.on('pageerror', e => errors.push(e.message));
    return p;
  };

  // A devotee: the mahamantra guide and their lifetime total.
  const d = await page();
  await signIn(d, '9395000004');
  await d.click('.side .nav-i:has-text("The mahamantra")');
  await d.waitForSelector('h1:has-text("The Hare Krishna mahamantra")');
  const mantra = await d.textContent('.mm-mantra');
  check('the guide shows the mahamantra', /Hare Krishna Hare Krishna\s*Krishna Krishna Hare Hare\s*Hare Rama Hare Rama\s*Rama Rama Hare Hare/.test(mantra.replace(/\s+/g, ' ')));
  const facts = await d.textContent('.mm-facts');
  check('it explains 108 beads, one round and 16 rounds', /108/.test(facts) && /1,728/.test(facts) && /16/.test(facts), facts.replace(/\s+/g, ' '));
  await d.fill('#mm-rounds', '4');
  check('the calculator turns rounds into mahamantras', /432\s*mahamantras/.test(await d.textContent('.mm-calc-out')));
  await d.screenshot({ path: path.join(SHOTS, 'mahamantra-page.png'), fullPage: true });

  await d.click('.side .nav-i:has-text("My progress")');
  await d.waitForSelector('#lifetime-mantras', { timeout: 10000 });
  const k = await d.$eval('.kpi:has(#lifetime-mantras)', el => el.textContent);
  // 10 recent days and one from 450 days ago, 16 rounds each: 176 rounds, 19,008 mahamantras
  check('"Rounds chanted to date" counts every day, even beyond 400 days', /176/.test(k) && /19,008 mahamantras/.test(k), k);
  await d.screenshot({ path: path.join(SHOTS, 'lifetime-rounds.png'), clip: { x: 0, y: 0, width: 1280, height: 520 } });

  // The president's chanting report.
  const p = await page();
  await signIn(p, '9395000001');
  await p.click('.side .nav-i:has-text("Chanting report")');
  await p.waitForSelector('h1:has-text("Chanting report")');
  const kpis = await p.$$eval('.kpis .kpi', ks => ks.map(k => k.textContent));
  check('totals: 11 active, 3 initiated, 8 not initiated', /Active devotees11/.test(kpis[0]) && /Initiated3/.test(kpis[1]) && /Not initiated8/.test(kpis[2]), JSON.stringify(kpis));
  check('chanting 16 or more counts both lists', /16 rounds or more4/.test(kpis[3]), kpis[3]);
  const heads = await p.$$eval('.ch-h', hs => hs.map(h => h.textContent.replace(/[▸▾]/g, '').trim()));
  check('initiated devotees are listed by Guru Maharaj', heads.includes('Demo Guru Maharaj A2') && heads.includes('Demo Guru Maharaj B1'), JSON.stringify(heads));
  const bands = ['16 rounds or more1', '12 to 15 rounds1', '8 to 11 rounds1', '4 to 7 rounds1', '2 or 3 rounds1', '1 round1', 'Not chanting yet (0 rounds)1', 'No Sadhana submitted in the last 30 days1'];
  check('everyone else is bucketed by rounds a day', bands.every(b => heads.includes(b)), JSON.stringify(heads));
  check('the page states how rounds a day is worked out', /average number of rounds on the days a devotee submitted Sadhana in the last 30 days/.test(await p.textContent('#ch-rule')));
  await p.click('.ch-h:has-text("12 to 15 rounds")');
  const row = await p.textContent('.ch-sec:has(.ch-h:has-text("12 to 15 rounds")) tbody');
  check('opening a band lists its devotees', /Chant Twelve/.test(row) && /13/.test(row), row);
  await p.click('.ch-h:has-text("Demo Guru Maharaj A")');
  const g = await p.textContent('.ch-sec:has(.ch-h:has-text("Demo Guru Maharaj A")) tbody');
  check('opening a Guru Maharaj lists initiated and legal names', /Japa President Das/.test(g) && /Chant Leader/.test(g), g);
  await p.screenshot({ path: path.join(SHOTS, 'chanting-report.png'), fullPage: true });
  const [dl] = await Promise.all([p.waitForEvent('download'), p.click('button:has-text("Export Excel")')]);
  check('the report exports to Excel', /chanting-report-.*\.xlsx$/.test(dl.suggestedFilename()), dl.suggestedFilename());

  // A devotee does not get the report.
  check('devotees do not see the report in the menu', !(await d.isVisible('.side .nav-i:has-text("Chanting report")')));

  check('no script errors', errors.length === 0, errors.join(' | '));
  await browser.close(); await db.end();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
