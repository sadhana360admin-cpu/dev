// Bulk onboarding from Excel rows and sign-in with mobile number + PIN, through the real
// Supabase client against the local mock (tests/backend/mock-supabase.mjs).
//
//   tests/backend/reset-db.sh && node tests/backend/mock-supabase.mjs &
//   node --test tests/backend/onboarding.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

const URL_ = process.env.MOCK_SUPABASE_URL || 'http://localhost:54321';
const db = new pg.Pool({ database: process.env.PGDATABASE_TEST || 'sadhanasetu_test' });
const client = () => createClient(URL_, 'mock-publishable-key', { auth: { persistSession: false, autoRefreshToken: false } });
const wrap = (sb) => {
  const call = async (fn, args = {}) => {
    const { data, error } = await sb.rpc(fn, args);
    if (error) throw new Error(error.message);
    return data;
  };
  return { sb, call, claim: () => call('claim_invite'), snap: () => call('app_snapshot') };
};
async function emailSignIn(email) {
  const sb = client();
  const { error } = await sb.auth.verifyOtp({ email, token: '123456', type: 'email' });
  assert.ifError(error);
  return wrap(sb);
}
/** The app's PIN sign-in: check the PIN, sign in with the one-time password, then finish. */
async function pinSignIn(mobile, pin) {
  const sb = client();
  const { data, error } = await sb.rpc('pin_login', { p_mobile: mobile, p_pin: pin });
  assert.ifError(error);
  if (!data.ok) return { refused: data.message };
  const { error: e2 } = await sb.auth.signInWithPassword({ email: data.email, password: data.password });
  assert.ifError(e2);
  const w = wrap(sb);
  await w.call('finish_pin_login');
  return { ...w, data };
}

const row = (n, o) => ({ row: n, isInitiated: false, ...o });
const SHEET = [
  row(2, { name: 'Excel President', mobile: '+91 90000 00001', role: 'president', pin: '482913' }),
  row(3, { name: 'Senior One', mobile: '09000000002', role: 'senior', email: 'senior@test.org', pin: '551207' }),
  row(4, { name: 'Leader One', mobile: '9000000003', role: 'leader', reportsTo: '9000000002', isInitiated: true, initiatedName: 'Leader Dasa', deekshaGuru: 'Guru B', pin: '730184' }),
  row(5, { name: 'Devotee A', mobile: '9000000004', role: 'devotee', reportsTo: '9000000003', pin: '615284' }),
  row(6, { name: 'Devotee B', mobile: '919000000005', role: 'devotee' }),
];

let admin, ids = {};
before(async () => {
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`).catch(() => undefined);
  admin = await emailSignIn('admin@test.org');
  assert.equal(await admin.claim(), 'ok');
});
after(async () => { await db.end(); });

test('a dry run reports problems row by row and saves nothing', async () => {
  const bad = [
    row(2, { name: '', mobile: '12345', role: 'boss' }),
    row(3, { name: 'Dup', mobile: '9000000011', role: 'devotee', reportsTo: '9999999999' }),
    row(4, { name: 'Dup 2', mobile: '9000000011', role: 'devotee', isInitiated: true, initiatedName: 'X' }),
    row(5, { name: 'Weak', mobile: '9000000012', role: 'devotee', pin: '111111' }),
  ];
  const r = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Bad Temple' }, p_rows: bad, p_dry_run: true });
  assert.equal(r.ok, false);
  const msgs = (n) => r.errors.filter(e => e.row === n).map(e => e.message).join(' | ');
  assert.match(msgs(2), /Name is required/);
  assert.match(msgs(2), /mobile/);
  assert.match(msgs(2), /Role must be/);
  assert.match(msgs(3), /more than once/);
  assert.match(msgs(3), /not in this sheet/);
  assert.match(msgs(4), /initiated name and the Guru/);
  assert.match(msgs(5), /too easy/);
  assert.match(msgs(0), /President/);
  const r2 = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Bad Temple' }, p_rows: bad, p_dry_run: false });
  assert.equal(r2.ok, false, 'a real run with errors also saves nothing');
  assert.equal((await db.query(`select count(*)::int n from temples where name = 'Bad Temple'`)).rows[0].n, 0);
});

test('an administrator onboards a new temple with its hierarchy in one go', async () => {
  const dry = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Excel Temple', city: 'Vijayawada' }, p_rows: SHEET, p_dry_run: true });
  assert.deepEqual(dry.errors, []);
  assert.equal(dry.created, 5);
  const r = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Excel Temple', city: 'Vijayawada' }, p_rows: SHEET, p_dry_run: false });
  assert.equal(r.ok, true);
  assert.equal(r.created, 5);
  ids.temple = r.templeId;
  const s = await admin.snap();
  const t = s.temples.find(x => x.id === r.templeId);
  assert.equal(t.city, 'Vijayawada');
  assert.ok(s.rules.some(x => x.templeId === r.templeId), 'default scoring rules created');
  const by = (m) => s.users.find(u => u.mobile === m);
  ids.pres = by('9000000001').id; ids.senior = by('9000000002').id; ids.leader = by('9000000003').id; ids.a = by('9000000004').id; ids.b = by('9000000005').id;
  assert.equal(t.presidentId, ids.pres);
  assert.equal(by('9000000001').role, 'president');
  assert.equal(by('9000000002').role, 'senior');
  assert.equal(by('9000000002').leaderId, ids.pres, 'blank "Reports to" means the president');
  assert.equal(by('9000000003').leaderId, ids.senior);
  assert.equal(by('9000000003').deekshaGuru, 'Guru B');
  assert.equal(by('9000000004').leaderId, ids.leader);
  assert.equal(by('9000000005').leaderId, ids.pres);
  assert.equal(by('9000000002').email, 'senior@test.org');
  assert.equal(by('9000000005').email, '', 'no made-up email is shown for people without one');
  assert.equal(Object.keys(s.entries).length, 0, 'administrators still see no Sadhana data');
});

test('uploading the same sheet again skips people already registered', async () => {
  const r = await admin.call('import_people', { p_temple: ids.temple, p_new_temple: null, p_rows: [...SHEET, row(7, { name: 'Devotee C', mobile: '9000000006', role: 'devotee', reportsTo: '9000000003' })], p_dry_run: false });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  assert.equal(r.created, 1);
  assert.equal(r.skipped.length, 5);
  const s = await admin.snap();
  assert.equal(s.users.find(u => u.mobile === '9000000006').leaderId, ids.leader, 'can report to someone already in the temple');
});

test('sign in with mobile number and PIN', async () => {
  assert.match((await pinSignIn('9000000004', '000001')).refused, /don't match/);
  assert.match((await pinSignIn('9123456789', '615284')).refused, /don't match/, 'unknown numbers get the same answer');
  assert.match((await pinSignIn('9000000005', '615284')).refused, /No PIN has been set/);
  assert.match((await pinSignIn('12', '615284')).refused, /valid 10-digit/);
  const a = await pinSignIn('+91 90000 00004', '615284');
  assert.equal(await a.claim(), 'ok');
  assert.equal(a.data.mustChange, true, 'a PIN set by someone else must be changed');
  const s = await a.snap();
  assert.equal(s.me, ids.a);
  assert.deepEqual(await a.call('my_pin_status'), { mobile: '9000000004', hasPin: true, mustChange: true });
  // The one-time password stops working once sign-in is finished.
  const again = await client().auth.signInWithPassword({ email: a.data.email, password: a.data.password });
  assert.ok(again.error, 'one-time password no longer works');
  assert.match(await a.call('set_my_pin', { p_pin: '123456' }), /too easy/);
  assert.equal(await a.call('set_my_pin', { p_pin: '864209' }), null);
  assert.equal((await a.call('my_pin_status')).mustChange, false);
  assert.match((await pinSignIn('9000000004', '615284')).refused, /don't match/, 'the old PIN no longer works');
  assert.equal(await (await pinSignIn('9000000004', '864209')).claim(), 'ok');
});

test('the president sees their temple; leaders see their own people', async () => {
  const p = await pinSignIn('9000000001', '482913');
  const s = await p.snap();
  assert.equal(s.users.filter(u => u.templeId === ids.temple).length, 6);
  const l = await pinSignIn('9000000003', '730184');
  const ls = await l.snap();
  assert.deepEqual(ls.users.filter(u => u.leaderId === ids.leader).map(u => u.mobile).sort(), ['9000000004', '9000000006']);
  assert.ok(!ls.users.some(u => u.id === ids.b), 'a leader does not see devotees outside their line');
});

test('five wrong PINs lock the number for 15 minutes', async () => {
  for (let i = 0; i < 5; i++) assert.match((await pinSignIn('9000000002', '999990')).refused, /don't match/);
  assert.match((await pinSignIn('9000000002', '551207')).refused, /Too many wrong PINs/, 'even the right PIN waits');
  await db.query(`update login_pins set locked_until = now() - interval '1 second' where user_id = $1`, [ids.senior]);
  assert.equal(await (await pinSignIn('9000000002', '551207')).claim(), 'ok');
});

test('email sign-in still works for people imported with an email', async () => {
  const s = await emailSignIn('senior@test.org');
  assert.equal(await s.claim(), 'ok');
  assert.equal((await s.snap()).me, ids.senior);
});

test('PIN sign-in keeps an existing email password', async () => {
  const s = await emailSignIn('senior@test.org');
  const { error } = await s.sb.auth.updateUser({ password: 'my-own-password' });
  assert.ifError(error);
  await pinSignIn('9000000002', '551207');
  const pw = await client().auth.signInWithPassword({ email: 'senior@test.org', password: 'my-own-password' });
  assert.ifError(pw.error);
});

test('only the president or an administrator can import or reset PINs', async () => {
  const l = await pinSignIn('9000000003', '730184');
  const r = await l.call('import_people', { p_temple: ids.temple, p_new_temple: null, p_rows: [row(2, { name: 'X', mobile: '9000000099', role: 'devotee' })], p_dry_run: false });
  assert.match(r.refused, /Only the temple president/);
  assert.match(await l.call('set_member_pin', { p_user: ids.a, p_pin: '402817' }), /Only the temple president/);
  const p = await pinSignIn('9000000001', '482913');
  const r2 = await p.call('import_people', { p_temple: null, p_new_temple: { name: 'Other' }, p_rows: [], p_dry_run: true });
  assert.match(r2.refused, /Only platform administrators/);
  assert.equal(await p.call('set_member_pin', { p_user: ids.b, p_pin: '402817' }), null);
  const b = await pinSignIn('9000000005', '402817');
  assert.equal(await b.claim(), 'ok');
  assert.equal(b.data.mustChange, true);
  // Nobody can read the PIN table through the API.
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: ids.pres })]);
    await c.query('set local role authenticated');
    await assert.rejects(c.query('select * from login_pins'), /permission denied/);
    await c.query('rollback');
  } finally { c.release(); }
});

test('a member can add a mobile number and PIN to an email account', async () => {
  const s = await emailSignIn('admin@test.org');
  assert.equal((await s.call('my_pin_status')).hasPin, false);
  assert.match(await s.call('set_my_pin', { p_pin: '305918', p_mobile: '9000000004' }), /already belongs/);
  assert.equal(await s.call('set_my_pin', { p_pin: '305918', p_mobile: '98480 77777' }), null);
  assert.equal(await (await pinSignIn('9848077777', '305918')).claim(), 'ok');
});

test('a circle in "Reports to" is refused and nothing is saved', async () => {
  const rows = [row(2, { name: 'Circle A', mobile: '9000000021', role: 'leader', reportsTo: '9000000022' }), row(3, { name: 'Circle B', mobile: '9000000022', role: 'leader', reportsTo: '9000000021' })];
  await assert.rejects(admin.call('import_people', { p_temple: ids.temple, p_new_temple: null, p_rows: rows, p_dry_run: false }), /circle/);
  assert.equal((await db.query(`select count(*)::int n from users where mobile in ('9000000021', '9000000022')`)).rows[0].n, 0);
});
