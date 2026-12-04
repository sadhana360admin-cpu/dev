// End-to-end check of the database API and its security rules, through the real Supabase
// client against the local mock (tests/backend/mock-supabase.mjs) and a fresh local database.
//
//   tests/backend/reset-db.sh && node tests/backend/mock-supabase.mjs &
//   node --test tests/backend/flow.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';
import pg from 'pg';

const URL_ = process.env.MOCK_SUPABASE_URL || 'http://localhost:54321';
const db = new pg.Pool({ database: process.env.PGDATABASE_TEST || 'sadhanasetu_test' });
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

async function signIn(email) {
  const sb = createClient(URL_, 'mock-publishable-key', { auth: { persistSession: false, autoRefreshToken: false } });
  const { error } = await sb.auth.verifyOtp({ email, token: '123456', type: 'email' });
  assert.ifError(error);
  const call = async (fn, args = {}) => {
    const { data, error: e } = await sb.rpc(fn, args);
    if (e) throw new Error(e.message);
    return data;
  };
  return { sb, call, claim: () => call('claim_invite'), snap: () => call('app_snapshot') };
}
const entry = (uid, date, extra = {}) => ({
  uid, date, wake: '04:30', mangala: true, sb: true, bed: '21:30', r: [16, 0, 0, 0], lastRound: '08:00',
  acts: [{ type: 'Reading', name: 'Bhagavad Gita', min: 60, notes: '' }, { type: 'Hearing', name: 'Lecture', min: 30, notes: '' }],
  refl: { exp: 'Peaceful japa', chal: '', refl: '', guide: 'How to focus?', plan: '' }, ...extra,
});

let admin, pres, lead, d1, d2, ids = {};
before(async () => {
  await db.query(`select bootstrap_admin('Platform Admin', 'admin@test.org')`);
});
after(async () => { await db.end(); });

test('first administrator signs in and creates a temple', async () => {
  admin = await signIn('admin@test.org');
  assert.equal(await admin.claim(), 'ok');
  const s = await admin.snap();
  ids.admin = s.me;
  assert.equal(s.users.find(u => u.id === s.me).role, 'admin');
  assert.equal(await admin.call('create_temple', { p_name: 'Test Temple', p_city: 'Hyderabad', p_president_name: 'Temple President', p_email: 'pres@test.org' }), null);
  const s2 = await admin.snap();
  assert.equal(s2.temples.length, 1);
  assert.equal(s2.rules.length, 1, 'default scoring rule created');
  ids.temple = s2.temples[0].id;
});

test('an uninvited person gets no account', async () => {
  const x = await signIn('stranger@test.org');
  assert.equal(await x.claim(), 'none');
  const s = await x.snap();
  assert.equal(s.users.length, 0);
  assert.equal(s.temples.length, 0);
});

test('president claims the invitation and invites a leader', async () => {
  pres = await signIn('pres@test.org');
  assert.equal(await pres.claim(), 'ok');
  let s = await pres.snap();
  ids.pres = s.me;
  assert.equal(s.users.find(u => u.id === s.me).role, 'president');
  assert.equal(s.temples[0].presidentId, s.me);
  assert.equal(await pres.call('create_invite', { p_invite: { name: 'Group Leader', email: 'lead@test.org', mobile: '', isInitiated: true, initiatedName: 'Madhava Dasa', deekshaGuru: 'Guru A', leaderId: ids.pres } }), null);
  lead = await signIn('lead@test.org');
  assert.equal(await lead.claim(), 'ok');
  s = await lead.snap();
  ids.lead = s.me;
  const me = s.users.find(u => u.id === s.me);
  assert.equal(me.leaderId, ids.pres);
  assert.equal(me.isInitiated, true);
  assert.equal(me.deekshaGuru, 'Guru A');
  assert.match(me.devoteeId, /^SS-\d+$/);
});

test('an initiated devotee must have both initiated name and Guru Maharaj', async () => {
  await assert.rejects(pres.call('create_invite', { p_invite: { name: 'No Guru', email: 'ng@test.org', isInitiated: true, initiatedName: 'X Dasa', leaderId: ids.pres } }), /initiated/i);
});

test("a leader's invitation waits for the president's approval", async () => {
  assert.equal(await lead.call('create_invite', { p_invite: { name: 'Devotee One', email: 'd1@test.org', isInitiated: false, leaderId: ids.lead } }), null);
  d1 = await signIn('d1@test.org');
  assert.equal(await d1.claim(), 'pending');
  const inv = (await pres.snap()).invites.find(i => i.email === 'd1@test.org');
  assert.equal(inv.status, 'pending');
  assert.match(await lead.call('review_invite', { p_id: inv.id, p_approve: true }), /Only the temple president/);
  assert.equal(await pres.call('review_invite', { p_id: inv.id, p_approve: true }), null);
  assert.equal(await d1.claim(), 'ok');
  ids.d1 = (await d1.snap()).me;
  assert.equal(await pres.call('create_invite', { p_invite: { name: 'Devotee Two', email: 'd2@test.org', isInitiated: false, leaderId: ids.pres } }), null);
  d2 = await signIn('d2@test.org');
  assert.equal(await d2.claim(), 'ok');
  ids.d2 = (await d2.snap()).me;
});

test('a devotee saves a draft and submits; the server computes the score', async () => {
  assert.equal(await d1.call('save_draft', { p_entry: entry(ids.d1, today) }), null);
  assert.equal(await d1.call('save_draft', { p_entry: entry(ids.d1, today, { r: [12, 4, 0, 0] }) }), null, 'drafts can be updated');
  assert.equal(await d1.call('submit_sadhana', { p_date: today }), null);
  const e = (await d1.snap()).entries[`${ids.d1}|${today}`];
  assert.equal(e.status, 'submitted');
  assert.deepEqual(e.r, [12, 4, 0, 0]);
  // 24 mangala + 8 SB + (12*3 + 4*2 = 44) chanting + 90/120*20 = 15 reading
  assert.equal(e.score.total, 91);
  assert.equal(e.acts.length, 2);
  assert.equal(e.refl.guide, 'How to focus?');
  const n = (await lead.snap()).notifs.find(x => x.kind === 'guidance-request');
  assert.ok(n, 'leader is told about the guidance request');
});

test('submitted records are locked, and refused attempts are audited', async () => {
  assert.match(await d1.call('save_draft', { p_entry: entry(ids.d1, today, { r: [20, 0, 0, 0] }) }), /locked/);
  assert.match(await d1.call('submit_sadhana', { p_date: today }), /already exists/);
  await assert.rejects(d1.call('save_draft', { p_entry: entry(ids.d1, addDays(today, 1)) }), /Future dates/);
  await assert.rejects(d1.call('save_draft', { p_entry: entry(ids.d1, addDays(today, -10)) }), /previous/);
  assert.match(await lead.call('save_draft', { p_entry: entry(ids.d1, today) }), /Only the devotee/);
  const audit = (await pres.snap()).audit;
  assert.ok(audit.some(a => a.outcome === 'denied' && a.action === 'sadhana.write'), 'denied write is in the audit log');
});

test('visibility follows the reporting line', async () => {
  const k = `${ids.d1}|${today}`;
  const L = await lead.snap();
  assert.ok(L.entries[k], 'direct leader sees the record');
  assert.equal(L.entries[k].refl.exp, 'Peaceful japa', 'direct leader sees reflections');
  const P = await pres.snap();
  assert.ok(P.entries[k], 'temple president sees the record');
  assert.equal(P.entries[k].refl.exp, '', 'president does not see private reflections');
  const D2 = await d2.snap();
  assert.equal(D2.entries[k], undefined, 'another devotee does not see it');
  assert.ok(!D2.users.some(u => u.id === ids.d1), 'another devotee does not see the person');
  assert.ok(D2.users.some(u => u.id === ids.pres), 'a devotee sees their own leader');
  const A = await admin.snap();
  assert.equal(Object.keys(A.entries).length, 0, 'administrators see no Sadhana data');
  assert.ok(A.users.length >= 5, 'administrators see the directory');
});

test('row-level security also protects the tables directly', async () => {
  const c = await db.connect();
  try {
    await c.query('begin');
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: ids.d2 })]);
    await c.query('set local role authenticated');
    assert.equal((await c.query('select count(*)::int n from daily_sadhana')).rows[0].n, 0);
    assert.equal((await c.query('select count(*)::int n from sadhana_reflections')).rows[0].n, 0);
    const upd = await c.query(`update daily_sadhana set wake_time = '03:00' where devotee_id = $1`, [ids.d1]);
    assert.equal(upd.rowCount, 0);
    await assert.rejects(c.query(`select app_snapshot()`).then(() => c.query(`select compute_score(gen_random_uuid(), gen_random_uuid())`)), /permission denied/);
    await c.query('rollback');
    await c.query('begin');
    await c.query('set local role anon');
    await assert.rejects(c.query('select count(*) from users'), /permission denied/);
    await c.query('rollback');
  } finally { c.release(); }
});

test('corrections keep the original version', async () => {
  assert.equal(await d1.call('request_correction', { p_date: today, p_reason: 'Wrong slot', p_proposed: { r: [16, 0, 0, 0] } }), null);
  await assert.rejects(d1.call('request_correction', { p_date: today, p_reason: 'Again', p_proposed: {} }), /already pending/);
  const c = (await lead.snap()).corrections[0];
  assert.match(await d2.call('review_correction', { p_request: c.id, p_approve: true, p_note: '' }) ?? '', /Only the reporting leader/);
  assert.equal(await lead.call('review_correction', { p_request: c.id, p_approve: true, p_note: 'OK' }), null);
  const e = (await d1.snap()).entries[`${ids.d1}|${today}`];
  assert.equal(e.version, 2);
  assert.deepEqual(e.r, [16, 0, 0, 0]);
  assert.equal(e.score.total, 95);
  assert.equal(e.history.length, 1);
  assert.deepEqual(e.history[0].entry.r, [12, 4, 0, 0]);
});

test('guidance stays inside the reporting line', async () => {
  assert.equal(await lead.call('send_feedback', { p_to: ids.d1, p_text: 'Well done', p_kind: 'encouragement' }), null);
  assert.equal(await d1.call('send_feedback', { p_to: ids.lead, p_text: 'Thank you', p_kind: 'question' }), null);
  assert.match(await d2.call('send_feedback', { p_to: ids.d1, p_text: 'Hi', p_kind: 'encouragement' }), /reporting line/);
  const f = (await d1.snap()).feedback;
  assert.equal(f.length, 2);
  assert.equal((await d2.snap()).feedback.length, 0);
});

test('hierarchy changes are checked for cycles and permissions', async () => {
  await assert.rejects(pres.call('reassign_leader', { p_devotee: ids.lead, p_leader: ids.d1 }), /Circular/);
  assert.match(await lead.call('reassign_leader', { p_devotee: ids.d1, p_leader: ids.lead }), /Only the temple president/);
  assert.equal(await pres.call('reassign_leader', { p_devotee: ids.d2, p_leader: ids.lead }), null);
  const s = await lead.snap();
  assert.ok(s.users.some(u => u.id === ids.d2), 'new leader now sees the devotee');
  assert.equal(s.hier.length, 1);
});

test('profile, notifications and scoring rules', async () => {
  assert.equal(await d1.call('update_targets', { p_rounds: 20, p_read_minutes: 90 }), null);
  await d1.call('update_prefs', { p_prefs: { lang: 'te', weekly: false } });
  await d1.call('mark_notifications_read', {});
  const s = await d1.snap();
  const me = s.users.find(u => u.id === ids.d1);
  assert.deepEqual(me.targets, { rounds: 20, readMin: 90 });
  assert.equal(me.prefs.lang, 'te');
  assert.ok(s.notifs.every(n => n.read));
  const rule = { templeId: ids.temple, effectiveFrom: addDays(today, 1), mangala: 24, sb: 8, w1: 3, w2: 2, w3: 1, w4: 0, scoreAfter9: false, chantMax: 48, readMax: 20, chantTarget: 16, readTarget: 120, bonusPerRound: 1, bonusMax: 16 };
  assert.match(await lead.call('add_rule_version', { p_rule: rule }), /Only the temple president/);
  await assert.rejects(pres.call('add_rule_version', { p_rule: { ...rule, mangala: 30 } }), /100/);
  await assert.rejects(pres.call('add_rule_version', { p_rule: { ...rule, effectiveFrom: addDays(today, -1) } }), /past/);
  assert.equal(await pres.call('add_rule_version', { p_rule: rule }), null);
  assert.equal(await pres.call('update_temple', { p_id: ids.temple, p_patch: { backfillDays: 3 } }), null);
  assert.equal((await pres.snap()).temples[0].backfillDays, 3);
  assert.match(await pres.call('set_user_active', { p_user: ids.pres, p_active: false }), /Only/);
  assert.equal(await pres.call('set_user_active', { p_user: ids.d2, p_active: false }), null);
});

test('choosing anyone as reporting leader makes them a leader, and leaders can invite', async () => {
  assert.equal(await pres.call('create_invite', { p_invite: { name: 'New Leader', email: 'nl@test.org', isInitiated: false, leaderId: ids.pres } }), null);
  const nl = await signIn('nl@test.org');
  assert.equal(await nl.claim(), 'ok');
  ids.nl = (await nl.snap()).me;
  assert.equal((await pres.snap()).users.find(u => u.id === ids.nl).role, 'devotee');
  assert.equal(await pres.call('create_invite', { p_invite: { name: 'Newcomer', email: 'nc@test.org', isInitiated: false, leaderId: ids.nl } }), null);
  const nc = await signIn('nc@test.org');
  assert.equal(await nc.claim(), 'ok');
  assert.equal((await pres.snap()).users.find(u => u.id === ids.nl).role, 'leader', 'the new reporting leader is now a leader');
  assert.ok((await nl.snap()).users.some(u => u.name === 'Newcomer'), 'the new leader sees their devotee');
  assert.equal(await nl.call('create_invite', { p_invite: { name: 'Third', email: 'n3@test.org', isInitiated: false, leaderId: ids.nl } }), null);
  assert.equal((await nl.snap()).invites.find(i => i.email === 'n3@test.org').status, 'pending');
  assert.ok((await pres.snap()).notifs.some(n => /New Leader invited Third/.test(n.body || n.text || '')), 'the president is asked to review it');
});

test('the president imports past days for a devotee; existing days are kept', async () => {
  const old = addDays(today, -40), old2 = addDays(today, -39);
  const day = (date, extra = {}) => ({ date, wake: '04:00', mangala: true, sb: true, bed: '22:00', lastRound: '07:00', r: [16, 0, 3, 0],
    acts: [{ type: 'Reading', name: 'SB, SP Lilamrita', min: 120 }], ...extra });
  const before = (await d1.snap()).users.find(u => u.id === ids.d1).startDate;
  assert.match(JSON.stringify(await lead.call('import_sadhana', { p_target: ids.d1, p_entries: [day(old)] })), /Only the temple president/);
  await assert.rejects(pres.call('import_sadhana', { p_target: ids.d1, p_entries: [day(addDays(today, 1))] }), /Future dates/);
  await assert.rejects(pres.call('import_sadhana', { p_target: ids.d1, p_entries: [day(old), day(old)] }), /twice/);
  const res = await pres.call('import_sadhana', { p_target: ids.d1, p_entries: [day(old), day(old2, { mangala: false, r: [8, 4, 4, 0] }), day(today)] });
  assert.deepEqual(res, { imported: 2, skipped: [today], waiting: 0 });
  const s = await d1.snap();
  const e = s.entries[`${ids.d1}|${old}`];
  assert.equal(e.status, 'submitted');
  assert.equal(e.score.total, 100);
  assert.equal(e.score.bonus, 3, 'extra rounds count as additional score');
  assert.equal(s.entries[`${ids.d1}|${old2}`].score.total, 8 + (8 * 3 + 4 * 2 + 4) + 20, 'no Mangala Arati: SB 8 + chanting 36 + reading 20');
  assert.equal(s.entries[`${ids.d1}|${today}`].version, 2, 'the day already recorded is untouched');
  assert.ok(s.users.find(u => u.id === ids.d1).startDate <= old && before > old, 'tracking now starts at the first imported day');
  assert.ok(s.notifs.some(n => n.kind === 'imported'), 'the devotee is told');
  assert.deepEqual(await pres.call('import_sadhana', { p_target: ids.d1, p_entries: [day(old)] }), { imported: 0, skipped: [old], waiting: 0 }, 'importing again changes nothing');
});

test('days imported for an invitation arrive when the person first signs in', async () => {
  assert.equal(await pres.call('create_invite', { p_invite: { name: 'Sheet Devotee', email: 'sheet@test.org', isInitiated: false, leaderId: ids.pres } }), null);
  const inv = (await pres.snap()).invites.find(i => i.email === 'sheet@test.org');
  const date = addDays(today, -60);
  const res = await pres.call('import_sadhana', { p_target: inv.id, p_entries: [{ date, wake: '03:30', mangala: true, sb: true, r: [16, 0, 0, 0], acts: [] }] });
  assert.deepEqual(res, { imported: 0, skipped: [], waiting: 1 });
  const x = await signIn('sheet@test.org');
  assert.equal(await x.claim(), 'ok');
  const s = await x.snap();
  const e = s.entries[`${s.me}|${date}`];
  assert.equal(e.status, 'submitted');
  assert.equal(e.score.total, 80);
  assert.equal(s.users.find(u => u.id === s.me).startDate, date);
  assert.equal((await db.query('select count(*)::int n from pending_imports')).rows[0].n, 0, 'nothing left waiting');
});
