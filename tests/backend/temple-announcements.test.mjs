// Temple announcements: only the president, senior leaders and leaders may post; every member
// of the same temple reads them; other temples never see them. Checked through the app's
// functions and by writing to the table directly (row-level security).
//
//   tests/backend/reset-db.sh && node tests/backend/mock-supabase.mjs &
//   node --test tests/backend/temple-announcements.test.mjs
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
const row = (n, o) => ({ row: n, isInitiated: false, ...o });
const post = (who, title, important = false, id = null) => who.call('save_announcement', { p_id: id, p_title: title, p_body: `${title}: details`, p_important: important });

let pres, senior, leader, devotee, outsider, first;
before(async () => {
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`).catch(() => undefined);
  const admin = await emailSignIn('admin@test.org');
  await admin.claim();
  const a = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Announce Temple' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Ann President', mobile: '9100000001', role: 'president', pin: '482913' }),
    row(3, { name: 'Ann Senior', mobile: '9100000002', role: 'senior', pin: '551207' }),
    row(4, { name: 'Ann Leader', mobile: '9100000003', role: 'leader', reportsTo: '9100000002', pin: '730184' }),
    row(5, { name: 'Ann Devotee', mobile: '9100000004', role: 'devotee', reportsTo: '9100000003', pin: '615284' }),
  ] });
  assert.equal(a.ok, true, JSON.stringify(a.errors));
  const b = await admin.call('import_people', { p_temple: null, p_new_temple: { name: 'Other Temple' }, p_dry_run: false, p_rows: [
    row(2, { name: 'Other President', mobile: '9100000011', role: 'president', pin: '482913' }),
    row(3, { name: 'Other Devotee', mobile: '9100000012', role: 'devotee', pin: '615284' }),
  ] });
  assert.equal(b.ok, true, JSON.stringify(b.errors));
  [pres, senior, leader, devotee, outsider] = await Promise.all([
    pinSignIn('9100000001', '482913'), pinSignIn('9100000002', '551207'), pinSignIn('9100000003', '730184'),
    pinSignIn('9100000004', '615284'), pinSignIn('9100000012', '615284'),
  ]);
});
after(async () => { await db.end(); });

test('a leader posts and every member of the temple sees it and is notified', async () => {
  assert.equal(await post(leader, 'Kirtan on Sunday', true), null);
  for (const who of [pres, senior, leader, devotee]) {
    const s = await who.snap();
    assert.equal(s.announcements.length, 1);
    assert.equal(s.announcements[0].title, 'Kirtan on Sunday');
    assert.equal(s.announcements[0].important, true);
  }
  first = (await devotee.snap()).announcements[0];
  const n = (await devotee.snap()).notifs.find(x => x.kind === 'announcement');
  assert.match(n.text, /Important announcement from Ann Leader: Kirtan on Sunday/);
  assert.ok(!(await leader.snap()).notifs.some(x => x.kind === 'announcement'), 'the author is not notified');
});

test('senior leaders and the president can post too', async () => {
  assert.equal(await post(senior, 'Book distribution'), null);
  assert.equal(await post(pres, 'Temple timings'), null);
  assert.equal((await devotee.snap()).announcements.length, 3);
});

test('a devotee cannot post, through the app or the table', async () => {
  assert.match(await post(devotee, 'Not allowed'), /Only the temple president, coordinators, senior leaders and leaders/);
  const s = await devotee.snap();
  await assert.rejects(asUser(s.me, c => c.query(`insert into announcements(temple_id, author_id, title, body) values ($1, $2, 'Sneaky', 'x')`, [s.temples[0].id, s.me])),
    /row-level security/, 'row-level security blocks a direct insert');
  assert.equal((await pres.snap()).announcements.length, 3);
});

test('another temple sees none of them', async () => {
  const s = await outsider.snap();
  assert.equal(s.announcements.length, 0);
  const n = await asUser(s.me, c => c.query('select count(*)::int n from announcements'));
  assert.equal(n.rows[0].n, 0);
});

test('only the author or the president can edit or remove an announcement', async () => {
  assert.match(await post(senior, 'Changed by senior', false, first.id), /only edit your own/);
  assert.match(await devotee.call('delete_announcement', { p_id: first.id }), /only remove your own/);
  const me = (await devotee.snap()).me, sen = (await senior.snap()).me;
  assert.equal((await asUser(me, c => c.query('delete from announcements where id = $1', [first.id]))).rowCount, 0, 'direct delete removes nothing');
  assert.equal((await asUser(sen, c => c.query(`update announcements set title = 'x' where id = $1`, [first.id]))).rowCount, 0, 'direct edit by a non-author changes nothing');
  assert.equal(await post(leader, 'Kirtan moved to Saturday', true, first.id), null);
  assert.equal((await devotee.snap()).announcements.find(a => a.id === first.id).title, 'Kirtan moved to Saturday');
  assert.equal(await pres.call('delete_announcement', { p_id: first.id }), null);
  assert.equal((await devotee.snap()).announcements.length, 2);
});
