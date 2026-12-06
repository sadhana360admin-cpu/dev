// Congregation groups: the temple president creates, renames and removes groups and picks each
// group's leader. Everyone in the leader's reporting line joins automatically; the president can
// also place one person by hand. Nobody else can change groups, through the app or the tables.
//
//   tests/backend/reset-db.sh && node tests/backend/mock-supabase.mjs &
//   node --test tests/backend/groups.test.mjs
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
async function asUser(uid, fn) {
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid })]);
    await c.query('set local role authenticated');
    return await fn(c);
  } finally { await c.query('rollback').catch(() => {}); c.release(); }
}
const row = (n, o) => ({ row: n, isInitiated: false, ...o });

let pres, senior, otherPres, temple, ids = {};
/** Group name of each test person, as the president's snapshot shows it. */
async function groupsOf() {
  const s = await pres.snap();
  const name = (gid) => s.groups.find(g => g.id === gid)?.name ?? null;
  const out = {};
  for (const [k, id] of Object.entries(ids)) { const u = s.users.find(x => x.id === id); out[k] = name(u.groupId); }
  return { out, s };
}
const gid = (s, name) => s.groups.find(g => g.name === name && g.templeId === temple)?.id;

before(async () => {
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`).catch(() => undefined);
  const admin = await emailSignIn('admin@test.org');
  await admin.claim();
  const a = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Group Temple' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Grp President', mobile: '9370000001', role: 'president', pin: '482913' }),
    row(3, { name: 'Grp Senior', mobile: '9370000002', role: 'senior', pin: '551207' }),
    row(4, { name: 'Grp Leader', mobile: '9370000003', role: 'leader', reportsTo: '9370000002', pin: '730184' }),
    row(5, { name: 'Grp Devotee One', mobile: '9370000004', role: 'devotee', reportsTo: '9370000003', pin: '615284' }),
    row(6, { name: 'Grp Devotee Two', mobile: '9370000005', role: 'devotee', reportsTo: '9370000002', pin: '615284' }),
    row(7, { name: 'Grp Devotee Three', mobile: '9370000006', role: 'devotee', pin: '615284' }),
  ] });
  assert.equal(a.ok, true, JSON.stringify(a.errors));
  temple = a.templeId;
  const b = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Elsewhere Temple' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Elsewhere President', mobile: '9370000011', role: 'president', pin: '482913' }),
  ] });
  assert.equal(b.ok, true, JSON.stringify(b.errors));
  [pres, senior, otherPres] = await Promise.all([pinSignIn('9370000001', '482913'), pinSignIn('9370000002', '551207'), pinSignIn('9370000011', '482913')]);
  const s = await pres.snap();
  const by = (n) => s.users.find(u => u.name === n).id;
  ids = { pres: by('Grp President'), senior: by('Grp Senior'), leader: by('Grp Leader'), d1: by('Grp Devotee One'), d2: by('Grp Devotee Two'), d3: by('Grp Devotee Three') };
});
after(async () => { await db.end(); });

test('a new group takes in its leader and everyone in their reporting line', async () => {
  assert.equal(await pres.call('save_group', { p_id: null, p_temple: temple, p_name: '  North Sanga ', p_leader: ids.senior }), null);
  const { out, s } = await groupsOf();
  assert.deepEqual(out, { pres: null, senior: 'North Sanga', leader: 'North Sanga', d1: 'North Sanga', d2: 'North Sanga', d3: null });
  assert.ok(gid(s, 'North Sanga'));
  const n = await db.query(`select body from notifications where user_id = $1 and body like '%leader of the group North Sanga%'`, [ids.senior]);
  assert.equal(n.rowCount, 1);
});

test('a group led further down the line takes that part of the line', async () => {
  assert.equal(await pres.call('save_group', { p_id: null, p_temple: temple, p_name: 'Youth', p_leader: ids.leader }), null);
  const { out } = await groupsOf();
  assert.deepEqual(out, { pres: null, senior: 'North Sanga', leader: 'Youth', d1: 'Youth', d2: 'North Sanga', d3: null });
});

test('names must be unique and a leader leads only one group', async () => {
  assert.match(await pres.call('save_group', { p_id: null, p_temple: temple, p_name: 'youth', p_leader: ids.d3 }), /already a group called/);
  assert.match(await pres.call('save_group', { p_id: null, p_temple: temple, p_name: 'Another', p_leader: ids.leader }), /already leads Youth/);
  assert.match(await pres.call('save_group', { p_id: null, p_temple: temple, p_name: ' ', p_leader: ids.d3 }), /give the group a name/);
  assert.match(await pres.call('save_group', { p_id: null, p_temple: temple, p_name: 'No leader', p_leader: null }), /choose the group's leader/);
});

test('the president renames a group and moves people by hand or back to automatic', async () => {
  let { s } = await groupsOf();
  const north = gid(s, 'North Sanga'), youth = gid(s, 'Youth');
  assert.equal(await pres.call('save_group', { p_id: north, p_temple: null, p_name: 'Kukatpally Sanga', p_leader: ids.senior }), null);
  assert.equal(await pres.call('set_member_group', { p_user: ids.d3, p_group: youth }), null);
  let r = await groupsOf();
  assert.equal(r.out.d3, 'Youth');
  assert.equal(r.s.users.find(u => u.id === ids.d3).groupPinned, true);
  // A reporting change leaves a hand-placed person where they were put...
  assert.equal(await pres.call('reassign_leader', { p_devotee: ids.d3, p_leader: ids.senior }), null);
  assert.equal((await groupsOf()).out.d3, 'Youth');
  // ...until they are set back to automatic, when they follow their leader's group.
  assert.equal(await pres.call('set_member_group', { p_user: ids.d3, p_group: null }), null);
  assert.equal((await groupsOf()).out.d3, 'Kukatpally Sanga');
  // Automatic members follow a reporting change straight away.
  assert.equal(await pres.call('reassign_leader', { p_devotee: ids.d2, p_leader: ids.leader }), null);
  assert.equal((await groupsOf()).out.d2, 'Youth');
});

test('only the temple president can change groups', async () => {
  const { s } = await groupsOf();
  const youth = gid(s, 'Youth');
  assert.match(await senior.call('save_group', { p_id: null, p_temple: temple, p_name: 'Mine', p_leader: ids.senior }), /Only the temple president/);
  assert.match(await senior.call('save_group', { p_id: youth, p_temple: null, p_name: 'Renamed', p_leader: ids.leader }), /Only the temple president/);
  assert.match(await senior.call('set_member_group', { p_user: ids.d1, p_group: null }), /Only the temple president/);
  assert.match(await senior.call('delete_group', { p_id: youth }), /Only the temple president/);
  assert.match(await otherPres.call('save_group', { p_id: youth, p_temple: null, p_name: 'Taken', p_leader: ids.leader }), /Only the temple president/);
  assert.match(await otherPres.call('set_member_group', { p_user: ids.d1, p_group: youth }), /Only the temple president/);
  // Straight to the tables: a devotee can't change their own group, a leader can't add groups.
  await assert.rejects(asUser(ids.d1, c => c.query('update devotee_profiles set group_id = null, group_pinned = true where user_id = $1', [ids.d1])), /only be changed by the temple president/);
  const ins = await asUser(ids.senior, c => c.query(`insert into congregation_groups(temple_id, name, leader_id) values ($1, 'Sneaky', $2)`, [temple, ids.senior]).then(() => 'ok', e => e.message));
  assert.match(ins, /row-level security/);
  // The other temple doesn't see this temple's groups.
  const os = await otherPres.snap();
  assert.equal(os.groups.filter(g => g.templeId === temple).length, 0);
  // Nothing changed.
  assert.equal((await groupsOf()).out.d1, 'Youth');
});

test('removing a group places its members again automatically', async () => {
  const { s } = await groupsOf();
  assert.equal(await pres.call('delete_group', { p_id: gid(s, 'Youth') }), null);
  const r = await groupsOf();
  assert.deepEqual(r.out, { pres: null, senior: 'Kukatpally Sanga', leader: 'Kukatpally Sanga', d1: 'Kukatpally Sanga', d2: 'Kukatpally Sanga', d3: 'Kukatpally Sanga' });
  assert.equal(r.s.groups.filter(g => g.templeId === temple).length, 1);
});
