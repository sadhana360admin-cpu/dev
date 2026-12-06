// Lifetime chanting: "Rounds chanted to date" counts every submitted day, including imported days
// older than the 400 days the app loads, and only for people the caller may already see.
//
//   tests/backend/reset-db.sh && node tests/backend/mock-supabase.mjs &
//   node --test tests/backend/lifetime-chanting.test.mjs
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
async function pinSignIn(mobile, pin) {
  const sb = client();
  const { data, error } = await sb.rpc('pin_login', { p_mobile: mobile, p_pin: pin });
  assert.ifError(error);
  assert.ok(data.ok, data.message);
  const { error: e2 } = await sb.auth.signInWithPassword({ email: data.email, password: data.password });
  assert.ifError(e2);
  const w = wrap(sb);
  await w.call('finish_pin_login');
  return w;
}
const row = (n, o) => ({ row: n, isInitiated: false, ...o });
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const day = (date, r) => ({ date, wake: '04:00', mangala: true, sb: true, bed: '22:00', lastRound: '07:00', r, acts: [] });

let pres, lead, d1, d2, other, ids = {};
before(async () => {
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`).catch(() => undefined);
  const admin = await emailSignIn('admin@test.org');
  await admin.claim();
  const a = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Japa Temple' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Japa President', mobile: '9390000001', role: 'president', pin: '482913' }),
    row(3, { name: 'Japa Leader', mobile: '9390000002', role: 'leader', pin: '551207' }),
    row(4, { name: 'Japa Devotee One', mobile: '9390000003', role: 'devotee', reportsTo: '9390000002', pin: '615284' }),
    row(5, { name: 'Japa Devotee Two', mobile: '9390000004', role: 'devotee', pin: '615284', isInitiated: true, initiatedName: 'Japa Das', deekshaGuru: 'Demo Guru Maharaj A' }),
  ] });
  assert.equal(a.ok, true, JSON.stringify(a.errors));
  const b = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Other Japa Temple' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Other Japa President', mobile: '9390000011', role: 'president', pin: '482913' }),
  ] });
  assert.equal(b.ok, true, JSON.stringify(b.errors));
  [pres, lead, d1, d2, other] = await Promise.all([pinSignIn('9390000001', '482913'), pinSignIn('9390000002', '551207'), pinSignIn('9390000003', '615284'), pinSignIn('9390000004', '615284'), pinSignIn('9390000011', '482913')]);
  const s = await pres.snap();
  const by = (n) => s.users.find(u => u.name === n).id;
  ids = { pres: by('Japa President'), lead: by('Japa Leader'), d1: by('Japa Devotee One'), d2: by('Japa Devotee Two') };
});
after(async () => { await db.end(); });

test('a devotee with no Sadhana yet has chanted 0 rounds', async () => {
  assert.deepEqual(await d1.call('lifetime_chanting', { p_user: ids.d1 }), { rounds: 0, days: 0, first: null });
  assert.deepEqual(await d1.call('lifetime_chanting'), { rounds: 0, days: 0, first: null }, 'defaults to the signed-in person');
});

test('every submitted day counts, including imported days older than the app loads', async () => {
  const veryOld = addDays(today, -500), old = addDays(today, -60);
  const res = await pres.call('import_sadhana', { p_target: ids.d1, p_entries: [day(veryOld, [10, 2, 0, 0]), day(old, [16, 0, 0, 0])] });
  assert.equal(res.imported, 2);
  // today: a draft does not count until it is submitted
  const entry = { uid: ids.d1, date: today, wake: '04:30', mangala: true, sb: false, bed: '21:30', r: [4, 0, 0, 1], lastRound: '21:10', acts: [], refl: { exp: '', chal: '', refl: '', guide: '', plan: '' } };
  assert.equal(await d1.call('save_draft', { p_entry: entry }), null);
  assert.deepEqual(await d1.call('lifetime_chanting', { p_user: ids.d1 }), { rounds: 28, days: 2, first: veryOld });
  assert.equal(await d1.call('submit_sadhana', { p_date: today }), null);
  assert.deepEqual(await d1.call('lifetime_chanting', { p_user: ids.d1 }), { rounds: 33, days: 3, first: veryOld });
  // the app's snapshot stops at 400 days, which is why the total comes from the database
  assert.equal(Object.keys((await d1.snap()).entries).filter(k => k.startsWith(ids.d1)).length, 2);
});

test('the leader and the temple president see it; others get nothing', async () => {
  const want = { rounds: 33, days: 3, first: addDays(today, -500) };
  assert.deepEqual(await lead.call('lifetime_chanting', { p_user: ids.d1 }), want, 'reporting leader');
  assert.deepEqual(await pres.call('lifetime_chanting', { p_user: ids.d1 }), want, 'temple president');
  assert.equal(await d2.call('lifetime_chanting', { p_user: ids.d1 }), null, 'another devotee');
  assert.equal(await lead.call('lifetime_chanting', { p_user: ids.d2 }), null, 'a leader outside the line');
  assert.equal(await other.call('lifetime_chanting', { p_user: ids.d1 }), null, 'another temple');
});

test('the president snapshot carries what the chanting report needs', async () => {
  const s = await pres.snap();
  const u = s.users.find(x => x.id === ids.d2);
  assert.equal(u.isInitiated, true);
  assert.equal(u.deekshaGuru, 'Demo Guru Maharaj A');
  assert.ok(s.entries[`${ids.d1}|${today}`].score.rounds === 5);
});
