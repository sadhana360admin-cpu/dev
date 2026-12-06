// Browser test of bulk onboarding and mobile + PIN sign-in, against the local mock Supabase.
// Run after tests/backend/reset-db.sh, with the mock and the dev server running (see tests/README.md).
// Screenshots go to $SHOTS (default: tests/e2e/shots). All people here are fictional.
const { chromium } = require('playwright');
const { Pool } = require('pg');
const ExcelJS = require('exceljs');
const path = require('path');
const fs = require('fs');
const os = require('os');

const APP = process.env.APP_URL || 'http://localhost:5173/';
const SHOTS = process.env.SHOTS || path.join(__dirname, 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'onboard-e2e-'));
const db = new Pool({ database: process.env.PGDATABASE_TEST || 'sadhanasetu_test' });
const results = [];
const check = (name, ok, extra = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ' · ' + extra : ''}`); };

(async () => {
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`).catch(() => undefined);
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const p = await ctx.newPage();
  // The profile-completion reminder (tested in signup.e2e.cjs) is skipped whenever it appears.
  await p.addLocatorHandler(p.locator('#profile-skip'), () => p.click('#profile-skip'));
  const errors = [];
  p.on('pageerror', e => errors.push(e.message));

  async function emailSignIn(email) {
    await p.goto(APP);
    await p.waitForSelector('.login-card');
    await p.click('.login-card .seg button:has-text("Email")');
    await p.fill('#lv-email', email);
    await p.check('#lv-consent');
    await p.click('button:has-text("Email me a sign-in link")');
    await p.fill('#lv-code', '123456');
    await p.click('button:has-text("Sign in with this code")');
    await p.waitForSelector('.shell', { timeout: 15000 });
  }
  async function pinSignIn(mobile, pin) {
    await p.goto(APP);
    await p.waitForSelector('.login-card');
    await p.click('.login-card .seg button:has-text("Mobile + PIN")');
    await p.fill('#lv-mobile', mobile);
    await p.fill('#lv-pin', pin);
    await p.check('#lv-consent');
    await p.click('form button[type=submit]:has-text("Sign in")');
  }
  async function signOut() {
    await p.evaluate(() => { location.hash = 'profile'; });
    await p.click('button:has-text("Sign out")');
    await p.waitForSelector('.login-card');
  }
  async function download(click) {
    const [d] = await Promise.all([p.waitForEvent('download'), click()]);
    const file = path.join(TMP, d.suggestedFilename());
    await d.saveAs(file);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.readFile(file);
    return { file, wb };
  }

  // 1. The sign-in screen opens on mobile + PIN.
  await p.goto(APP);
  await p.waitForSelector('#lv-mobile');
  await p.screenshot({ path: path.join(SHOTS, 'onboard-1-pin-signin.png') });
  check('sign-in opens on mobile + PIN', await p.isVisible('#lv-pin'));

  // 2. Admin downloads the template.
  await emailSignIn('admin@test.org');
  await p.click('nav >> text=Bulk onboarding');
  await p.waitForSelector('#ob-target');
  const tpl = await download(() => p.click('button:has-text("Download the Excel template")'));
  const names = tpl.wb.worksheets.map(w => w.name);
  check('template has Instructions, Temple and Devotees sheets', names.join(',') === 'Instructions,Temple,Devotees', names.join(','));

  // 3. Fill it in (with two mistakes) and upload.
  const t = tpl.wb.getWorksheet('Temple');
  t.getRow(2).values = ['Sample Temple', 'Guntur', 2, '20:00'];
  const ws = tpl.wb.getWorksheet('Devotees');
  const people = [
    ['Sample President', '+91 97000 00001', 'President', '', 'sp@test.org', 'No', '', '', ''],
    ['Sample Leader', '097000 00002', 'Leader', '', '', 'Yes', 'Sample Dasa', 'Sample Guru Maharaj', '284716'],
    ['Sample Devotee', '9700000003', 'Devotee', '97000 00002', '', '', '', '', ''],
    ['Broken Row', '12345', 'Captain', '', '', '', '', '', ''],
  ];
  people.forEach((r, i) => { ws.getRow(i + 2).values = r; });
  const bad = path.join(TMP, 'filled-bad.xlsx');
  await tpl.wb.xlsx.writeFile(bad);
  await p.setInputFiles('#ob-file', bad);
  await p.waitForSelector('text=3. Check and import');
  await p.waitForSelector('tr.row-bad');
  await p.screenshot({ path: path.join(SHOTS, 'onboard-2-preview-errors.png'), fullPage: true });
  const badText = await p.textContent('tr.row-bad');
  check('a bad row is flagged with reasons', /10-digit/.test(badText) && /Role must be/.test(badText), badText.slice(0, 120));
  check('import is blocked while a row is wrong', await p.isDisabled('button:has-text("Import")'));

  // 4. Fix it and import.
  ws.getRow(5).values = ['Fixed Devotee', '97000 00004', 'Devotee', '9700000002', '', '', '', '', ''];
  const good = path.join(TMP, 'filled-good.xlsx');
  await tpl.wb.xlsx.writeFile(good);
  await p.setInputFiles('#ob-file', good);
  await p.waitForSelector('text=3. Check and import');
  await p.waitForFunction(() => !document.querySelector('tr.row-bad') && [...document.querySelectorAll('button')].some(b => /^Import 4 people$/.test(b.textContent) && !b.disabled));
  await p.screenshot({ path: path.join(SHOTS, 'onboard-3-preview-ok.png'), fullPage: true });
  check('all four rows are ready', true);
  await p.click('button:has-text("Import 4 people")');
  await p.click('.modal button:has-text("Import")');
  await p.waitForSelector('text=Download the sign-in PINs now');
  await p.screenshot({ path: path.join(SHOTS, 'onboard-4-done.png'), fullPage: true });
  const pins = await download(() => p.click('button:has-text("Download sign-in PINs")'));
  const pinRows = [];
  pins.wb.getWorksheet('Sign-in PINs').eachRow((r, n) => { if (n > 5) pinRows.push(r.values.slice(1).map(String)); });
  check('PIN sheet lists all four people', pinRows.length === 4, JSON.stringify(pinRows));
  const leaderPin = pinRows.find(r => r[0] === 'Sample Leader')?.[3];
  const devPin = pinRows.find(r => r[0] === 'Sample Devotee')?.[3];
  check('PIN from the sheet is kept', leaderPin === '284716');
  check('missing PINs are created', /^\d{6}$/.test(devPin || ''));
  const s = await db.query(`select p.full_name, l.full_name as leader from devotee_profiles p join devotee_hierarchy h on h.devotee_id = p.user_id and h.valid_to is null
                             left join devotee_profiles l on l.user_id = h.leader_id join temples t on t.id = p.temple_id where t.name = 'Sample Temple' order by 1`);
  check('hierarchy is saved', JSON.stringify(s.rows) === JSON.stringify([
    { full_name: 'Fixed Devotee', leader: 'Sample Leader' }, { full_name: 'Sample Devotee', leader: 'Sample Leader' },
    { full_name: 'Sample Leader', leader: 'Sample President' }, { full_name: 'Sample President', leader: null }]), JSON.stringify(s.rows));
  await signOut();

  // 5. A devotee signs in with mobile + PIN and chooses their own PIN.
  await pinSignIn('9700000003', '000000');
  await p.waitForSelector('.login-card .err');
  check('wrong PIN is refused', /don.t match|6 digits/.test(await p.textContent('.login-card .err')));
  await pinSignIn('97000 00003', devPin);
  await p.waitForSelector('text=Choose your PIN');
  await p.screenshot({ path: path.join(SHOTS, 'onboard-5-choose-pin.png') });
  check('first sign-in asks for their own PIN', true);
  await p.fill('#pin-new', '123456');
  await p.fill('#pin-new2', '123456');
  await p.click('button:has-text("Save and continue")');
  check('an easy PIN is refused', /too easy/.test(await p.textContent('.login-card .err')));
  await p.fill('#pin-new', '590371');
  await p.fill('#pin-new2', '590371');
  await p.click('button:has-text("Save and continue")');
  await p.waitForSelector('.shell', { timeout: 15000 });
  check('devotee is in the app', await p.isVisible('.side-user:has-text("Sample Devotee")'));
  await p.evaluate(() => { location.hash = 'profile'; });
  await p.waitForSelector('text=Mobile sign-in PIN');
  check('profile has the PIN card', true);
  await signOut();
  await pinSignIn('9700000003', '590371');
  await p.waitForSelector('.shell', { timeout: 15000 });
  check('their own PIN works next time, with no prompt', true);
  await signOut();

  // 6. The president resets the leader's PIN from Devotee management.
  await pinSignIn('9700000001', pinRows.find(r => r[0] === 'Sample President')[3]);
  await p.waitForSelector('text=Choose your PIN');
  await p.fill('#pin-new', '613059'); await p.fill('#pin-new2', '613059');
  await p.click('button:has-text("Save and continue")');
  await p.waitForSelector('.shell', { timeout: 15000 });
  await p.click('nav >> text=Devotee management');
  await p.click('tr:has-text("Sample Leader") button:has-text("Set PIN")');
  await p.fill('#sp-pin', '718293');
  await p.click('.modal button:has-text("Set PIN")');
  await p.waitForSelector('.modal >> text=718293');
  await p.screenshot({ path: path.join(SHOTS, 'onboard-6-set-pin.png') });
  check('president can set a PIN', true);
  await p.click('.modal button:has-text("Done")');
  await signOut();
  await pinSignIn('9700000002', '284716');
  await p.waitForSelector('.login-card .err');
  check('the old PIN stops working', true);
  await pinSignIn('9700000002', '718293');
  await p.waitForSelector('text=Choose your PIN');
  check('the new PIN works and asks for their own', true);

  // 7. Phone-sized screen.
  await p.setViewportSize({ width: 390, height: 844 });
  await p.goto(APP);
  await p.screenshot({ path: path.join(SHOTS, 'onboard-7-phone.png') });

  check('no page errors', errors.length === 0, errors.join(' | '));
  await browser.close();
  await db.end();
  const failed = results.filter(r => !r.ok).length;
  console.log(`\n${results.length - failed} of ${results.length} checks passed`);
  process.exit(failed ? 1 : 0);
})().catch(async e => { console.error(e); process.exit(1); });
