// Temple coordinators: the temple president picks members of the temple to share the admin work
// (sign-ups, people, groups, announcements, reports, past Sadhana). Only the president appoints or
// removes them; temple settings and scoring rules stay president-only; coordinators cannot act on
// the president; every coordinator action is marked in the president's audit log.
//
//   tests/backend/reset-db.sh && node tests/backend/mock-supabase.mjs &
//   node --test tests/backend/temple-coordinators.test.mjs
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
const istToday = () => new Date(Date.now() + 5.5 * 3600e3).toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

let pres, coord, plain, otherPres, temple, otherTemple, ids = {};
before(async () => {
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`).catch(() => undefined);
  const admin = await emailSignIn('admin@test.org');
  await admin.claim();
  const a = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Coordinator Temple' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Crd President', mobile: '9360000001', role: 'president', pin: '482913' }),
    row(3, { name: 'Crd Helper', mobile: '9360000002', role: 'leader', pin: '551207' }),
    row(4, { name: 'Crd Line Devotee', mobile: '9360000003', role: 'devotee', reportsTo: '9360000002', pin: '615284' }),
    row(5, { name: 'Crd Far Devotee', mobile: '9360000004', role: 'devotee', pin: '615284' }),
    row(6, { name: 'Crd Second Leader', mobile: '9360000005', role: 'leader', pin: '730184' }),
  ] });
  assert.equal(a.ok, true, JSON.stringify(a.errors));
  temple = a.templeId;
  const b = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Coordinator Elsewhere' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Crd Elsewhere President', mobile: '9360000011', role: 'president', pin: '482913' }),
    row(3, { name: 'Crd Elsewhere Devotee', mobile: '9360000012', role: 'devotee', pin: '615284' }),
  ] });
  assert.equal(b.ok, true, JSON.stringify(b.errors));
  otherTemple = b.templeId;
  [pres, coord, plain, otherPres] = await Promise.all([
    pinSignIn('9360000001', '482913'), pinSignIn('9360000002', '551207'), pinSignIn('9360000005', '730184'), pinSignIn('9360000011', '482913')]);
  const s = await pres.snap();
  const by = (name) => s.users.find(u => u.name === name).id;
  ids = { pres: by('Crd President'), coord: by('Crd Helper'), line: by('Crd Line Devotee'), far: by('Crd Far Devotee'), second: by('Crd Second Leader') };
  ids.elsewhere = (await otherPres.snap()).users.find(u => u.name === 'Crd Elsewhere Devotee').id;
});
after(async () => { await db.end(); });

test('only the temple president can appoint a coordinator', async () => {
  assert.match(await coord.call('set_coordinator', { p_user: ids.coord, p_on: true }), /Only the temple president/, 'a leader cannot make themselves one');
  assert.match(await otherPres.call('set_coordinator', { p_user: ids.coord, p_on: true }), /Only the temple president/, 'another temple\'s president cannot');
  assert.match(await pres.call('set_coordinator', { p_user: ids.pres, p_on: true }), /already has every coordinator power/);
  assert.equal(await pres.call('set_coordinator', { p_user: ids.coord, p_on: true }), null);
  assert.equal(await pres.call('set_coordinator', { p_user: ids.coord, p_on: true }), null, 'appointing twice is harmless');
  const s = await coord.snap();
  assert.deepEqual(s.coordinators.map(c => [c.templeId, c.uid, c.by]), [[temple, ids.coord, ids.pres]]);
  assert.ok(s.notifs.some(n => /temple coordinator/.test(n.text)), 'the coordinator is told');
  assert.equal((await otherPres.snap()).coordinators.length, 0, 'other temples do not see them');
  assert.equal(await asUser(ids.coord, c => c.query(`insert into temple_coordinators(temple_id, user_id) values ($1, $2)`, [temple, ids.second]).then(r => r.rowCount, e => e.message))
    .then(x => typeof x === 'string' ? 'blocked' : x), 'blocked', 'nobody can add a coordinator straight into the table');
});

test('a coordinator sees the whole temple and can do the president\'s admin work', async () => {
  const s = await coord.snap();
  assert.ok(s.users.some(u => u.id === ids.far), 'sees devotees outside their own reporting line');
  assert.ok(await coord.call('lifetime_chanting', { p_user: ids.far }), 'can read their chanting for reports');
  const plainSnap = await plain.snap();
  assert.ok(!plainSnap.users.some(u => u.id === ids.far), 'an ordinary leader still cannot');

  // Sign-up approval
  const r = await anon.call('self_signup', { p_name: 'Crd Newcomer', p_mobile: '9360000021', p_pin: '615284', p_temple: temple });
  assert.equal(r.ok, true, JSON.stringify(r));
  const req = (await coord.snap()).signups.find(x => x.name === 'Crd Newcomer');
  assert.ok(req, 'the coordinator sees sign-up requests');
  assert.equal(await coord.call('review_signup', { p_user: req.id, p_approve: true, p_leader: ids.second }), null);

  // People and hierarchy
  assert.equal(await coord.call('reassign_leader', { p_devotee: ids.far, p_leader: ids.second }), null);
  assert.equal(await coord.call('set_user_active', { p_user: ids.line, p_active: false }), null);
  assert.equal(await coord.call('set_user_active', { p_user: ids.line, p_active: true }), null);
  assert.equal(await coord.call('set_member_pin', { p_user: ids.far, p_pin: '274915' }), null);
  const dry = await coord.call('import_people', { p_temple: temple, p_new_temple: null, p_dry_run: false, p_rows: [
    row(2, { name: 'Crd Bulk Devotee', mobile: '9360000031', role: 'devotee', reportsTo: '9360000005', pin: '615284' })] });
  assert.equal(dry.ok, true, JSON.stringify(dry));
  const pr = await coord.call('import_people', { p_temple: temple, p_new_temple: null, p_dry_run: true, p_rows: [
    row(2, { name: 'Crd Second President', mobile: '9360000032', role: 'president', pin: '615284' })] });
  assert.equal(pr.ok, false, 'a coordinator cannot add another president');

  // Groups, announcements, invitations, past Sadhana
  assert.equal(await coord.call('save_group', { p_id: null, p_temple: temple, p_name: 'Crd Youth', p_leader: ids.second }), null);
  assert.equal(await coord.call('save_announcement', { p_id: null, p_title: 'Ekadasi', p_body: 'Fast tomorrow', p_important: false }), null);
  const presPost = await pres.call('save_announcement', { p_id: null, p_title: 'From the president', p_body: 'Hare Krishna', p_important: false });
  assert.equal(presPost, null);
  const ann = (await coord.snap()).announcements.find(a => a.title === 'From the president');
  assert.equal(await coord.call('save_announcement', { p_id: ann.id, p_title: 'From the president (edited)', p_body: 'Hare Krishna', p_important: true }), null, 'can edit anyone\'s announcement, like the president');
  assert.equal(await coord.call('create_invite', { p_invite: { name: 'Crd Invitee', email: 'crd-invitee@test.org', isInitiated: false, leaderId: ids.second } }), null);
  assert.equal((await coord.snap()).invites.find(i => i.email === 'crd-invitee@test.org').status, 'approved', 'invitations are approved straight away');
  const day = addDays(istToday(), -30);
  const imp = await coord.call('import_sadhana', { p_target: ids.far, p_entries: [{ date: day, wake: '04:00', mangala: true, sb: true, r: [16, 0, 0, 0], acts: [] }] });
  assert.deepEqual(imp, { imported: 1, skipped: [], waiting: 0 });
});

test('president-only work and the president stay out of a coordinator\'s reach', async () => {
  assert.match(await coord.call('update_temple', { p_id: temple, p_patch: { name: 'Renamed' } }), /Only the temple president/);
  assert.match(await coord.call('add_rule_version', { p_rule: { templeId: temple, effectiveFrom: istToday() } }), /Only the temple president/);
  assert.match(await coord.call('set_coordinator', { p_user: ids.second, p_on: true }), /Only the temple president/);
  assert.match(await coord.call('set_user_active', { p_user: ids.pres, p_active: false }), /cannot deactivate the temple president/);
  assert.match(await coord.call('set_member_pin', { p_user: ids.pres, p_pin: '274915' }), /cannot set the PIN of the temple president/);
  assert.match(await coord.call('reassign_leader', { p_devotee: ids.pres, p_leader: ids.second }), /cannot move the temple president/);
  assert.match(await coord.call('set_user_active', { p_user: ids.elsewhere, p_active: false }), /Only the temple president/, 'no reach into another temple');
  assert.equal((await coord.snap()).audit.length, 0, 'the audit log stays with the president');
  const n = await asUser(ids.coord, c => c.query(`update devotee_hierarchy set leader_id = $1 where devotee_id = $2 and valid_to is null`, [ids.coord, ids.far]));
  assert.equal(n.rowCount, 0, 'direct table edits are still blocked: coordinators work through the app\'s logged functions');
});

test('the president sees every coordinator action, with who did it', async () => {
  const s = await pres.snap();
  const mine = s.audit.filter(a => a.coord);
  assert.ok(mine.length >= 10, `coordinator actions are marked (${mine.length})`);
  assert.ok(mine.every(a => a.actor === ids.coord));
  for (const action of ['signup.approve', 'hierarchy.reassign', 'user.deactivate', 'pin.reset', 'people.import', 'group.create', 'announcement.post', 'announcement.edit', 'invite.create', 'sadhana.import']) {
    assert.ok(mine.some(a => a.action === action && a.outcome === 'ok'), `${action} is logged`);
  }
  assert.ok(mine.some(a => a.action === 'temple.update' && a.outcome === 'denied'), 'refused attempts are logged too');
  assert.ok(s.audit.some(a => a.action === 'coordinator.appoint' && !a.coord && a.actor === ids.pres), 'the president\'s own actions are not marked');
});

test('once removed, a coordinator loses the powers at once', async () => {
  assert.match(await coord.call('set_coordinator', { p_user: ids.coord, p_on: false }), /Only the temple president/);
  assert.equal(await pres.call('set_coordinator', { p_user: ids.coord, p_on: false }), null);
  const s = await coord.snap();
  assert.equal(s.coordinators.length, 0);
  assert.ok(!s.users.some(u => u.id === ids.far), 'no longer sees the whole temple');
  assert.match(await coord.call('set_user_active', { p_user: ids.far, p_active: false }), /Only the temple president/);
  assert.ok((await pres.snap()).audit.some(a => a.action === 'coordinator.remove'));
});

test('a deactivated coordinator has no powers', async () => {
  assert.equal(await pres.call('set_coordinator', { p_user: ids.second, p_on: true }), null);
  const second = plain;
  assert.equal(await second.call('set_user_active', { p_user: ids.far, p_active: true }), null);
  assert.equal(await pres.call('set_user_active', { p_user: ids.second, p_active: false }), null);
  assert.equal((await asUser(ids.second, c => c.query('select is_coordinator($1) as c', [temple]))).rows[0].c, false);
  assert.equal(await pres.call('set_user_active', { p_user: ids.second, p_active: true }), null);
});
