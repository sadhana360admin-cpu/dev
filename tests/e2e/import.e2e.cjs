// Browser test of "Import past Sadhana" in live mode against the local mock Supabase.
// Run like live.e2e.cjs (see tests/README.md), on a freshly reset database:
//   tests/backend/reset-db.sh && npm run test:e2e:import
// It builds a small chart for a fictional devotee; set IMPORT_FILE to try a real .xlsx instead.
const { chromium } = require('playwright');
const { Pool } = require('pg');
const ExcelJS = require('exceljs');
const path = require('path');
const fs = require('fs');
const os = require('os');

const APP = process.env.APP_URL || 'http://localhost:5173/';
const SHOTS = process.env.SHOTS || path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const db = new Pool({ database: process.env.PGDATABASE_TEST || 'sadhanasetu_test' });
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' · ' + extra : ''}`); };

async function makeChart(file) {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet('October 2026');
  ws.addRow(['TEMPLE | SADHANA TRACKER']);
  ws.addRow(['October 2026  •  Devotee: Demo Devotee DD']);
  ws.addRow([]);
  ws.addRow(['Day', 'Wake-up time', 'Mangala Arati (24 M)', 'SB class (8 M)', 'Before 10 AM (×3 M)', '10 AM–6 PM (×2 M)', '6–9 PM (×1 M)', 'Chanting score (max 48)', 'Last round finished', 'Book reading / hearing name', 'Duration (minutes)', 'Reading / hearing score (max 20)', 'To bed', 'Total score (recorded)']);
  ws.addRow([1, '3:30', 24, 8, 48, null, 3, 51, '6 PM', 'SB, SP Lilamrita', 120, 20, '11:00', 103]);
  ws.addRow([2, '5:00', '–', 8, 24, 8, 4, 36, '7 PM', 'SB', 60, 10, '10:00', 54]);
  ws.addRow([3, '4:00', 24, 8, 48, null, null, 48, '7 AM', 'SB, SP Lecture', 45, 10, '1:00 AM', 90]);
  ws.addRow([4]);
  ws.addRow(['Monthly average (%)']);
  await wb.xlsx.writeFile(file);
}

// Two sheets, one per person, for November: "all sheets at once".
async function makeTwoSheets(file) {
  const wb = new ExcelJS.Workbook();
  for (const [sheet, who, days] of [['Demo', 'Demo Devotee DD', 3], ['President', 'Temple President', 2]]) {
    const ws = wb.addWorksheet(sheet);
    ws.addRow([`November 2026  •  Devotee: ${who}`]);
    ws.addRow(['Day', 'Wake-up time', 'Mangala Arati (24 M)', 'SB class (8 M)', 'Before 10 AM (×3 M)', '10 AM–6 PM (×2 M)', '6–9 PM (×1 M)', 'Book reading / hearing name', 'Duration (minutes)', 'To bed']);
    for (let d = 1; d <= days; d++) ws.addRow([d, '4:00', 24, 8, 48, null, null, 'SB', 120, '10:00']);
  }
  await wb.xlsx.writeFile(file);
}

(async () => {
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`);
  const file = process.env.IMPORT_FILE || path.join(os.tmpdir(), 'sadhanasetu-import-test.xlsx');
  if (!process.env.IMPORT_FILE) await makeChart(file);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const p = await ctx.newPage();
  // The profile-completion reminder (tested in signup.e2e.cjs) is skipped whenever it appears.
  await p.addLocatorHandler(p.locator('#profile-skip'), () => p.click('#profile-skip'));
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));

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
    await p.waitForSelector('.shell', { timeout: 15000 });
  }
  async function signOut() {
    await p.evaluate(() => { location.hash = 'profile'; });
    await p.click('button:has-text("Sign out")');
    await emailTab();
  }

  await signIn('admin@test.org');
  await p.evaluate(() => { location.hash = 'admin'; });
  await p.fill('#nt-name', 'Test Temple');
  await p.fill('#nt-pres', 'Temple President');
  await p.fill('#nt-email', 'pres@test.org');
  await p.click('button:has-text("Create temple")');
  await p.waitForTimeout(1500);
  await signOut();

  await signIn('pres@test.org');
  await p.evaluate(() => { location.hash = 'people'; });
  await p.click('button:has-text("Invite devotee")');
  await p.fill('#inv-name', 'Demo Legal Name');
  await p.fill('#inv-email', 'sheet@test.org');
  await p.click('[role=radio] >> text=/^Initiated$/');
  await p.fill('#inv-iname', 'Demo Devotee Devi Dasi');
  await p.fill('#inv-guru', 'Guru A');
  await p.click('button:has-text("Send invitation")');
  await p.waitForSelector('text=Invited, not signed in yet', { timeout: 10000 });

  await p.click('button:has-text("Import past Sadhana")');
  await p.waitForSelector('h1:has-text("Import past Sadhana")');
  check('president opens Import past Sadhana', true);
  await p.setInputFiles('#imp-file', file);
  await p.waitForSelector('text=3. Check the days', { timeout: 10000 });
  const rows = await p.locator('table.tbl tbody tr').count();
  check('the days of the chart are listed', process.env.IMPORT_FILE ? rows > 0 : rows === 3, `${rows} rows`);
  const who = await p.$eval('#imp-who', s => s.options[s.selectedIndex].text);
  if (!process.env.IMPORT_FILE) check('the devotee is matched by name to the invitation', /Demo Devotee Devi Dasi/.test(who), who);
  else { await p.selectOption('#imp-who', { index: 1 }); }
  check('the month is read from the title', (await p.inputValue('#imp-month')) === '2026-10');
  await p.screenshot({ path: path.join(SHOTS, 'import-1-preview.png'), fullPage: true });
  await p.check('text=I have checked these days');
  await p.click('#imp-go');
  await p.waitForSelector('text=will appear in their record the first time they sign in', { timeout: 10000 });
  await p.screenshot({ path: path.join(SHOTS, 'import-2-done.png') });
  const waiting = (await db.query('select count(*)::int n from pending_imports')).rows[0].n;
  check('days are kept until the devotee signs in', waiting === rows, `${waiting} waiting`);
  await signOut();

  await signIn('sheet@test.org');
  const r = await db.query(`select count(*)::int n, sum(s.standard_total)::float t from daily_sadhana d join daily_sadhana_scores s on s.sadhana_id = d.id join users u on u.id = d.devotee_id where u.email = 'sheet@test.org' and d.status = 'submitted'`);
  check('on first sign-in the days become submitted records', r.rows[0].n === rows, `${r.rows[0].n} records`);
  if (!process.env.IMPORT_FILE) check('scores follow the temple rules', r.rows[0].t === 100 + 54 + 87.5, String(r.rows[0].t));
  await p.evaluate(() => { location.hash = 'calendar'; });
  await p.waitForTimeout(800);
  await p.click('button[aria-label*="Previous"], button:has-text("‹")').catch(() => undefined);
  await p.waitForTimeout(500);
  await p.screenshot({ path: path.join(SHOTS, 'import-3-calendar.png') });
  await signOut();

  if (!process.env.IMPORT_FILE) {
    const two = path.join(os.tmpdir(), 'sadhanasetu-import-two-sheets.xlsx');
    await makeTwoSheets(two);
    await signIn('pres@test.org');
    await p.evaluate(() => { location.hash = 'import'; });
    await p.waitForSelector('h1:has-text("Import past Sadhana")');
    await p.setInputFiles('#imp-file', two);
    await p.waitForSelector('text=2. Check every sheet', { timeout: 10000 });
    check('a file with several sheets opens in "all sheets at once"', await p.isVisible('#imp-all'));
    const picks = await p.$$eval('select[aria-label^="Devotee for"]', ss => ss.map(s => s.options[s.selectedIndex].text));
    check('each sheet is matched to its devotee', /Demo Devotee Devi Dasi/.test(picks[0]) && /Temple President/.test(picks[1]), picks.join(' / '));
    await p.screenshot({ path: path.join(SHOTS, 'import-5-all-sheets.png'), fullPage: true });
    await p.check('text=I have checked these sheets');
    await p.click('#imp-all');
    await p.waitForSelector('text=All done.', { timeout: 15000 });
    await p.screenshot({ path: path.join(SHOTS, 'import-6-all-done.png'), fullPage: true });
    const n = await db.query(`select u.email, count(*)::int n from daily_sadhana d join users u on u.id = d.devotee_id where d.sadhana_date between '2026-11-01' and '2026-11-30' and d.status = 'submitted' group by u.email order by u.email`);
    const by = Object.fromEntries(n.rows.map(r => [r.email, r.n]));
    check('every sheet is imported in one go', by['sheet@test.org'] === 3 && by['pres@test.org'] === 2, JSON.stringify(by));
  }
  check('no page errors', errors.length === 0, errors.join(' | '));

  await browser.close().catch(() => undefined);
  await db.end();
  const failed = results.filter(x => !x.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
