// Devotee self sign-up with approval by the temple president, through the real Supabase client
// against the local mock (tests/backend/mock-supabase.mjs).
//
//   tests/backend/reset-db.sh && node tests/backend/mock-supabase.mjs &
//   node --test tests/backend/signup.test.mjs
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
const anon = wrap(client());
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
  if (!data.ok) return { refused: data.message };
  const { error: e2 } = await sb.auth.signInWithPassword({ email: data.email, password: data.password });
  assert.ifError(e2);
  const w = wrap(sb);
  await w.call('finish_pin_login');
  return { ...w, data };
}
/** Run SQL straight against the tables as a signed-in person (no app functions), as the API would. */
async function asUser(uid, fn) {
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid })]);
    await c.query('set local role authenticated');
    return await fn(c);
  } finally { await c.query('rollback').catch(() => {}); c.release(); }
}
const signup = (name, mobile, pin, temple) => anon.call('self_signup', { p_name: name, p_mobile: mobile, p_pin: pin, p_temple: temple });

const row = (n, o) => ({ row: n, isInitiated: false, ...o });
let admin, ids = {};
before(async () => {
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`).catch(() => undefined);
  admin = await emailSignIn('admin@test.org');
  assert.equal(await admin.claim(), 'ok');
  const r = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Signup Temple', city: 'Guntur' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Signup President', mobile: '9200000001', role: 'president', pin: '482913' }),
    row(3, { name: 'Signup Leader', mobile: '9200000002', role: 'leader', pin: '551207' }),
  ] });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  ids.temple = r.templeId;
  const s = await admin.snap();
  ids.pres = s.users.find(u => u.mobile === '9200000001').id;
  ids.leader = s.users.find(u => u.mobile === '9200000002').id;
  // Imported people choose their own PIN at first sign-in; do that here.
  for (const [m, p] of [['9200000001', '482913'], ['9200000002', '551207']]) { const x = await pinSignIn(m, p); await x.call('set_my_pin', { p_pin: p }); }
});
after(async () => { await db.end(); });

test('anyone can list temples to join, with names only', async () => {
  const list = await anon.call('signup_temples');
  const t = list.find(x => x.id === ids.temple);
  assert.deepEqual(Object.keys(t).sort(), ['city', 'id', 'name']);
  assert.equal(t.name, 'Signup Temple');
});

test('the sign-up form is checked', async () => {
  assert.match((await signup('A', '9200000010', '482913', ids.temple)).message, /full name/);
  assert.match((await signup('New Devotee', '12345', '482913', ids.temple)).message, /10-digit/);
  assert.match((await signup('New Devotee', '9200000010', '111111', ids.temple)).message, /too easy/);
  assert.match((await signup('New Devotee', '9200000010', '48291', ids.temple)).message, /6 digits/);
  assert.match((await signup('New Devotee', '9200000010', '482913', '00000000-0000-0000-0000-000000000000')).message, /choose your temple/);
  assert.match((await signup('Someone', '9200000002', '482913', ids.temple)).message, /already registered/, 'a member\'s mobile cannot sign up again');
});

test('a new devotee signs up and, while waiting, sees only their own profile', async () => {
  assert.deepEqual(await signup('  New   Devotee ', '+91 92000 00010', '735102', ids.temple), { ok: true });
  assert.match((await signup('New Devotee', '9200000010', '735102', ids.temple)).message, /already asked to join/);
  const d = await pinSignIn('9200000010', '735102');
  assert.equal(d.data.mustChange, false, 'they chose the PIN themselves');
  assert.equal(await d.claim(), 'ok');
  const s = await d.snap();
  ids.newbie = s.me;
  const me = s.users.find(u => u.id === s.me);
  assert.equal(s.users.length, 1, 'no one else is visible');
  assert.equal(me.name, 'New Devotee');
  assert.equal(me.approval, 'pending');
  assert.equal(me.templeId, null);
  assert.equal(me.requestedTempleId, ids.temple);
  assert.equal(me.initiationAnswered, false);
  assert.deepEqual(s.temples.map(t => t.id), [ids.temple], 'only the temple they asked to join, to show its name');
  assert.deepEqual(s.rules, []);
  assert.deepEqual(s.announcements, []);
  assert.deepEqual(s.signups, []);
  // Nothing else works until approval.
  await assert.rejects(d.call('save_draft', { p_entry: { uid: s.me, date: s.seededOn, r: [16, 0, 0, 0] } }));
  await assert.rejects(d.call('create_invite', { p_invite: { leaderId: s.me, name: 'Friend', mobile: '9200000099' } }));
  assert.match(await d.call('send_feedback', { p_to: ids.pres, p_text: 'hello', p_kind: 'question' }), /reporting line/);
  assert.match(await d.call('review_signup', { p_user: s.me, p_approve: true, p_leader: ids.leader }), /Only the temple president/);
  // Reading or writing the tables directly gives nothing beyond their own rows.
  await asUser(s.me, async (c) => {
    assert.deepEqual((await c.query('select id from users')).rows.map(r => r.id), [s.me]);
    assert.equal((await c.query('select count(*)::int n from devotee_profiles')).rows[0].n, 1);
    assert.equal((await c.query('select count(*)::int n from scoring_rule_versions')).rows[0].n, 0);
    await assert.rejects(c.query(`insert into daily_sadhana(devotee_id, temple_id, sadhana_date) values ($1, $2, current_date)`, [s.me, ids.temple]));
  });
  await assert.rejects(asUser(s.me, (c) => c.query(`update devotee_profiles set temple_id = $1 where user_id = $2`, [ids.temple, s.me])), /row-level security|Temple membership/,
    'cannot move themselves into the temple');
  await assert.rejects(asUser(s.me, (c) => c.query(`update users set approval = 'approved' where id = $1`, [s.me])), /Account status/, 'cannot approve themselves');
  // They can fill in their profile.
  assert.match(await d.call('update_my_profile', { p: { name: 'New Devotee', isInitiated: true, initiatedName: 'Nava Dasa' } }), /Guru Maharaj/);
  assert.match(await d.call('update_my_profile', { p: { name: 'New Devotee', gender: 'other' } }), /Male or Female/);
  assert.equal(await d.call('update_my_profile', { p: { name: 'New Devotee', isInitiated: true, initiatedName: 'Nava Dasa', deekshaGuru: 'Guru C', gender: 'male', birthDate: '1990-04-12', locality: 'Brodipet', occupation: 'Teacher' } }), null);
  const me2 = (await d.snap()).users[0];
  assert.equal(me2.initiatedName, 'Nava Dasa');
  assert.equal(me2.initiationAnswered, true);
  assert.equal(me2.birthDate, '1990-04-12');
  assert.equal(me2.locality, 'Brodipet');
});

test('only the temple president sees and reviews the request', async () => {
  const p = await pinSignIn('9200000001', '482913');
  const notes = (await p.snap()).notifs.map(n => n.text).join(' | ');
  assert.match(notes, /New Devotee asked to join Signup Temple/);
  const reqs = (await p.snap()).signups;
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].id, ids.newbie);
  assert.equal(reqs[0].mobile, '9200000010');
  assert.ok(!(await p.snap()).users.some(u => u.id === ids.newbie), 'not a member yet');
  const l = await pinSignIn('9200000002', '551207');
  assert.deepEqual((await l.snap()).signups, [], 'leaders do not see requests');
  assert.match(await l.call('review_signup', { p_user: ids.newbie, p_approve: true, p_leader: ids.leader }), /Only the temple president/);
  assert.match(await p.call('review_signup', { p_user: ids.newbie, p_approve: true }), /choose who/);
  assert.match(await p.call('review_signup', { p_user: ids.newbie, p_approve: true, p_leader: ids.newbie }), /active member of this temple/);
});

test('approving with a leader makes them a member who reports to that leader', async () => {
  const p = await pinSignIn('9200000001', '482913');
  assert.equal(await p.call('review_signup', { p_user: ids.newbie, p_approve: true, p_leader: ids.leader }), null);
  await assert.rejects(p.call('review_signup', { p_user: ids.newbie, p_approve: false }), /already reviewed/);
  const ps = await p.snap();
  assert.deepEqual(ps.signups, []);
  const u = ps.users.find(x => x.id === ids.newbie);
  assert.equal(u.templeId, ids.temple);
  assert.equal(u.leaderId, ids.leader);
  assert.equal(u.approval, 'approved');
  const d = await pinSignIn('9200000010', '735102');
  const s = await d.snap();
  assert.ok(s.users.length > 1, 'they now see their reporting line');
  assert.ok(s.rules.length > 0);
  assert.match(s.notifs.map(n => n.text).join(' | '), /approved. Your congregation leader is Signup Leader/);
  assert.equal(await d.call('save_draft', { p_entry: { uid: s.me, date: s.seededOn, r: [16, 0, 0, 0], acts: [], refl: {} } }), null, 'they can enter Sadhana now');
  const l = await pinSignIn('9200000002', '551207');
  assert.match((await l.snap()).notifs.map(n => n.text).join(' | '), /New Devotee joined and reports to you/);
});

test('a request that is turned down cannot sign in, but may ask again', async () => {
  assert.equal((await signup('Second Person', '9200000011', '640219', ids.temple)).ok, true);
  const p = await pinSignIn('9200000001', '482913');
  const id = (await p.snap()).signups.find(r => r.mobile === '9200000011').id;
  assert.equal(await p.call('review_signup', { p_user: id, p_approve: false, p_note: 'Not known to us' }), null);
  assert.deepEqual((await p.snap()).signups, []);
  assert.match((await pinSignIn('9200000011', '640219')).refused, /not approved/);
  assert.equal((await signup('Second Person', '9200000011', '913570', ids.temple)).ok, true);
  const again = await pinSignIn('9200000011', '913570');
  assert.equal((await again.snap()).users[0].approval, 'pending');
  assert.equal((await p.snap()).signups.length, 1);
});
