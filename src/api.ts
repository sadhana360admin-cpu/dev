// The data layer. Every read and write in the app goes through these functions.
//
// Demo mode: data is the fictional seed, kept in this browser's local storage.
// Live mode: data is a snapshot of what the signed-in person may see, loaded from Supabase
// (row-level security decides what is included). Writes update the screen straight away and
// are sent to the database in order; after structural changes the snapshot is reloaded.
// The checks below mirror the database's rules so people get instant, clear messages, but the
// database is what actually enforces them.
import {
  DB, Announcement, SignupRequest, User, Entry, DevoteeDetails, Correction, ekey, todayISO, addDays, computeScore, ruleFor, nowStamp, uidGen, RuleVersion, Temple, stampDate, Role,
} from './core';
import { seed } from './seed';
import { getMode } from './backend/config';
import { call, Refused } from './backend/remote';
import { checkRows, normMobile, pinProblem, Existing, NewTemple, OnboardRow, RowIssue } from './onboarding';

export const mode = getMode();
export const isLive = () => mode === 'live';

const KEY = 'sadhanasetu-demo-v1';
let db: DB;
const listeners = new Set<() => void>();
let rev = 0;

function load(): DB {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) { const d = JSON.parse(raw) as DB; if (d && d.version === 4) return { ...emptyDB(), ...d }; }
  } catch { /* storage unavailable: run in memory */ }
  return seed();
}
const emptyDB = (): DB => ({ version: 4, seededOn: todayISO(), temples: [], users: [], groups: [], rules: [], entries: {}, feedback: [], notifs: [], corrections: [], audit: [], hier: [], invites: [], grants: [], announcements: [], signups: [], coordinators: [] });
db = isLive() ? emptyDB() : load();
let saveTimer: number | undefined;
function persist() {
  rev++;
  listeners.forEach(l => l());
  if (isLive()) return; // live data is never stored in the browser
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* ignore */ } }, 300);
}

// ---------- live database ----------
const errorListeners = new Set<(m: string) => void>();
/** Errors from background saves (the screen is reloaded from the database when one happens). */
export function onRemoteError(fn: (m: string) => void) { errorListeners.add(fn); return () => { errorListeners.delete(fn); }; }
let queue: Promise<void> = Promise.resolve();
/** Load everything the signed-in person may see. */
export async function refresh() {
  const snap = await call<DB & { me: string }>('app_snapshot');
  const { me: _me, ...data } = snap;
  db = { ...emptyDB(), ...data, entries: data.entries || {} };
  loadedMe = snap.me;
  persist();
  return snap.me;
}
/** The signed-in person's id once data has loaded (live mode). */
let loadedMe: string | null = null;
export const currentUserHint = () => loadedMe;
export function clearLive() { loadedMe = null; db = emptyDB(); persist(); }
/** Send a write to the database, in order with earlier ones. Resolves once it is saved. */
function remote(fn: string, args: Record<string, unknown>, reload = true): Promise<void> {
  if (!isLive()) return Promise.resolve();
  const run = queue.then(async () => {
    try { await call(fn, args); }
    catch (e) {
      errorListeners.forEach(l => l((e as Error).message));
      await refresh().catch(() => undefined);
      throw e;
    }
    if (reload) await refresh().catch(() => undefined);
  });
  queue = run.catch(() => undefined);
  return run;
}
/** Wait until every pending write has reached the database. */
export const flush = () => queue;
export function subscribe(fn: () => void) { listeners.add(fn); return () => { listeners.delete(fn); }; }
export function revision() { return rev; }
export function resetDemo() { db = seed(); try { localStorage.removeItem(KEY); } catch { /* ignore */ } persist(); }
export function raw(): DB { return db; } // used only by the demo guide to show isolation results

export class AccessDenied extends Refused {}

function audit(actor: string, action: string, target: string, detail: string, outcome: 'ok' | 'denied' = 'ok') {
  const a = userById(actor);
  db.audit.unshift({ id: uidGen('au'), at: nowStamp(), actor, action, target, outcome, detail, coord: isCoordinator(a) && a?.role !== 'president' });
  if (db.audit.length > 400) db.audit.length = 400;
}

// ---------- directory & hierarchy ----------
export const userById = (id: string | null | undefined) => db.users.find(u => u.id === id);
export const templeById = (id: string | null | undefined) => db.temples.find(t => t.id === id);
export const groupById = (id: string | null | undefined) => db.groups.find(g => g.id === id);
export const displayName = (u?: User) => (u ? (u.initiatedName ? `${u.initiatedName}` : u.name) : '—');
export const fullName = (u?: User) => (u ? (u.initiatedName ? `${u.initiatedName} (${u.name})` : u.name) : '—');

export function children(uid: string): User[] { return db.users.filter(u => u.leaderId === uid); }
export function descendants(uid: string): User[] {
  const out: User[] = [];
  const stack = [...children(uid)];
  const seen = new Set<string>();
  while (stack.length) {
    const u = stack.pop()!;
    if (seen.has(u.id)) continue;
    seen.add(u.id); out.push(u);
    stack.push(...children(u.id));
  }
  return out;
}
export function chain(uid: string): User[] {
  const out: User[] = [];
  let u = userById(userById(uid)?.leaderId);
  const seen = new Set<string>();
  while (u && !seen.has(u.id)) { seen.add(u.id); out.push(u); u = userById(u.leaderId); }
  return out;
}
// ---------- temple coordinators ----------
/** Members the temple president chose to share the temple's admin work (the database keeps the real list). */
export const coordinatorsOf = (templeId: string | null | undefined) => (db.coordinators || []).filter(c => c.templeId === templeId);
/** Is `u` an active temple coordinator of their own temple? */
export const isCoordinator = (u?: User) => !!u && u.active && !!u.templeId && u.approval !== 'pending' && coordinatorsOf(u.templeId).some(c => c.uid === u.id);
/** The temple president or a temple coordinator: the people who run their temple's admin work. */
export const managesTemple = (u?: User) => !!u && !!u.templeId && (u.role === 'president' || isCoordinator(u));
/** Appoint (on) or remove a temple coordinator. Only the temple president can do this. */
export function setCoordinator(viewerId: string, uid: string, on: boolean): Promise<void> {
  const v = userById(viewerId), u = userById(uid);
  if (!u) throw new Error('Unknown user');
  if (!(v?.role === 'president' && v.templeId === u.templeId)) {
    audit(viewerId, 'coordinator.set', uid, 'Not the temple president', 'denied'); persist();
    throw new AccessDenied('Only the temple president can appoint or remove temple coordinators.');
  }
  const has = coordinatorsOf(u.templeId).some(c => c.uid === uid);
  if (on) {
    if (u.role === 'president') throw new Error('The temple president already has every coordinator power.');
    if (!u.active || u.approval === 'pending') throw new Error('Only an active, approved member of this temple can be a temple coordinator.');
    if (has) return Promise.resolve();
    db.coordinators = [...(db.coordinators || []), { templeId: u.templeId!, uid, by: viewerId, at: nowStamp() }];
    if (!isLive()) notify(uid, 'assignment', `${displayName(v)} made you a temple coordinator of ${templeById(u.templeId)?.name}. You can now help with approvals, devotee management, groups, announcements and reports.`, 'president');
    audit(viewerId, 'coordinator.appoint', uid, `Made ${u.name} a temple coordinator`);
  } else {
    if (!has) return Promise.resolve();
    db.coordinators = (db.coordinators || []).filter(c => !(c.uid === uid && c.templeId === u.templeId));
    if (!isLive()) notify(uid, 'assignment', `You are no longer a temple coordinator of ${templeById(u.templeId)?.name}.`, 'home');
    audit(viewerId, 'coordinator.remove', uid, `${u.name} is no longer a temple coordinator`);
  }
  persist();
  return remote('set_coordinator', { p_user: uid, p_on: on });
}
/** What the temple's coordinators did, newest first (temple president only). */
export function coordinatorActivity(viewerId: string) {
  const v = userById(viewerId);
  if (v?.role !== 'president') return [];
  const ids = new Set(db.users.filter(u => u.templeId === v.templeId).map(u => u.id));
  return db.audit.filter(a => a.coord && ids.has(a.actor));
}

export const isLeaderish = (u: User) => u.role === 'leader' || u.role === 'senior' || u.role === 'president' || children(u.id).length > 0;

function activeGrant(adminId: string, uid: string) {
  return db.grants.find(g => g.adminId === adminId && g.uid === uid && Date.parse(g.until) > Date.now());
}

/** Core authorization rule: can `viewer` read `target`'s Sadhana data? */
export function canView(viewerId: string, targetId: string): { ok: boolean; why: string } {
  const v = userById(viewerId), t = userById(targetId);
  if (!v || !t) return { ok: false, why: 'Unknown user' };
  if (!v.active) return { ok: false, why: 'Your account is inactive' };
  if (v.id === t.id) return { ok: true, why: 'Own record' };
  if (v.role === 'admin') return activeGrant(v.id, t.id) ? { ok: true, why: 'Authorized support access' } : { ok: false, why: 'Administrators need an approved support-access grant to see individual Sadhana data' };
  if (v.templeId !== t.templeId) return { ok: false, why: 'Different temple: data is isolated per temple' };
  if (v.role === 'president' && db.temples.find(x => x.id === v.templeId)?.presidentId === v.id) return { ok: true, why: 'Temple president' };
  if (isCoordinator(v)) return { ok: true, why: 'Temple coordinator' };
  if (descendants(v.id).some(d => d.id === t.id)) return { ok: true, why: 'In your reporting hierarchy' };
  return { ok: false, why: 'Not in your reporting hierarchy' };
}
/** Reflections and guidance requests: the devotee, and their direct reporting leader only. */
export function canSeeReflection(viewerId: string, targetId: string) {
  if (viewerId === targetId) return true;
  const t = userById(targetId);
  return !!t && t.leaderId === viewerId;
}
function assertView(viewerId: string, targetId: string, what: string) {
  const c = canView(viewerId, targetId);
  if (!c.ok) { audit(viewerId, 'access.read', targetId, `${what}: ${c.why}`, 'denied'); persist(); throw new AccessDenied(c.why); }
}

/** Devotees visible to a viewer (excluding self). */
export function visibleDevotees(viewerId: string): User[] {
  const v = userById(viewerId);
  if (!v) return [];
  if (v.role === 'admin') return [];
  if (managesTemple(v)) return db.users.filter(u => u.templeId === v.templeId && u.id !== v.id && u.role !== 'admin');
  return descendants(v.id);
}

// ---------- entries ----------
function redact(viewerId: string, e: Entry): Entry {
  if (canSeeReflection(viewerId, e.uid)) return e;
  return { ...e, refl: { exp: '', chal: '', refl: '', guide: e.refl.guide ? '(private)' : '', plan: '' } };
}
export function getEntries(viewerId: string, uid: string, from?: string, to?: string): Entry[] {
  assertView(viewerId, uid, 'Read Sadhana records');
  const out: Entry[] = [];
  for (const k in db.entries) {
    const e = db.entries[k];
    if (e.uid !== uid) continue;
    if (from && e.date < from) continue;
    if (to && e.date > to) continue;
    out.push(redact(viewerId, e));
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}
export function getEntry(viewerId: string, uid: string, date: string): Entry | undefined {
  assertView(viewerId, uid, 'Read Sadhana record');
  const e = db.entries[ekey(uid, date)];
  return e ? redact(viewerId, e) : undefined;
}
/** Bulk read for dashboards; silently limited to what the viewer may see. */
export function entriesFor(viewerId: string, uids: string[], from: string, to: string): Map<string, Entry[]> {
  const m = new Map<string, Entry[]>();
  const allowed = uids.filter(u => canView(viewerId, u).ok);
  allowed.forEach(u => m.set(u, []));
  for (const k in db.entries) {
    const e = db.entries[k];
    if (e.date < from || e.date > to) continue;
    const arr = m.get(e.uid);
    if (arr) arr.push(redact(viewerId, e));
  }
  m.forEach(a => a.sort((x, y) => (x.date < y.date ? -1 : 1)));
  return m;
}

export function datePolicy(uid: string, date: string): { ok: boolean; why: string } {
  const u = userById(uid);
  const t = templeById(u?.templeId);
  const today = todayISO(t?.tz);
  if (date > today) return { ok: false, why: 'Future dates cannot be recorded.' };
  const back = t?.backfillDays ?? 1;
  if (date < addDays(today, -back)) return { ok: false, why: `Your temple allows entries for today and the previous ${back} day${back === 1 ? '' : 's'}. For older dates, ask your leader about a correction.` };
  return { ok: true, why: '' };
}

export function saveDraft(viewerId: string, e: Entry): Entry {
  if (viewerId !== e.uid) { audit(viewerId, 'sadhana.write', e.uid, 'Attempted to write another devotee\'s record', 'denied'); persist(); throw new AccessDenied('Only the devotee can enter their own Sadhana.'); }
  const existing = db.entries[ekey(e.uid, e.date)];
  if (existing && existing.status === 'submitted') { audit(viewerId, 'sadhana.write', ekey(e.uid, e.date), 'Write to locked record rejected', 'denied'); persist(); throw new AccessDenied('This record is submitted and locked.'); }
  const p = datePolicy(e.uid, e.date);
  if (!p.ok) throw new AccessDenied(p.why);
  const saved: Entry = { ...e, status: 'draft', savedAt: nowStamp(), score: undefined };
  db.entries[ekey(e.uid, e.date)] = saved;
  persist();
  remote('save_draft', { p_entry: saved }, false).catch(() => undefined);
  return saved;
}

export function previewScore(uid: string, e: Pick<Entry, 'mangala' | 'sb' | 'r' | 'acts' | 'date'>) {
  const u = userById(uid);
  return computeScore(e, ruleFor(db.rules, u?.templeId ?? null, e.date));
}
export function ruleForUser(uid: string, date: string) { return ruleFor(db.rules, userById(uid)?.templeId ?? null, date); }

export function submit(viewerId: string, e: Entry): Entry {
  if (viewerId !== e.uid) throw new AccessDenied('Only the devotee can submit their own Sadhana.');
  const k = ekey(e.uid, e.date);
  if (db.entries[k]?.status === 'submitted') { audit(viewerId, 'sadhana.submit', k, 'Duplicate submission rejected (unique devotee + date)', 'denied'); persist(); throw new AccessDenied('A final submission already exists for this date.'); }
  const p = datePolicy(e.uid, e.date);
  if (!p.ok) throw new AccessDenied(p.why);
  // the score is computed here on the "server", never trusted from the form
  const score = previewScore(e.uid, e);
  const at = nowStamp();
  const final: Entry = { ...e, status: 'submitted', submittedAt: at, submittedBy: viewerId, savedAt: at, score, version: 1 };
  db.entries[k] = final;
  audit(viewerId, 'sadhana.submit', k, `Submitted with standard score ${score.total} (+${score.bonus} additional)`);
  notify(e.uid, 'submitted', `Sadhana for ${e.date} submitted. Score ${score.total}/100.`, 'calendar');
  const u = userById(e.uid);
  if (e.refl.guide && u?.leaderId) notify(u.leaderId, 'guidance-request', `${u.name} asked for guidance (${e.date}).`, 'guidance');
  persist();
  if (isLive()) {
    remote('save_draft', { p_entry: { ...e, status: 'draft' } }, false).catch(() => undefined);
    remote('submit_sadhana', { p_date: e.date }).catch(() => undefined);
  }
  return final;
}

// ---------- corrections ----------
export function requestCorrection(viewerId: string, uid: string, date: string, reason: string, proposed: Correction['proposed']) {
  if (viewerId !== uid) throw new AccessDenied('Only the devotee can request a correction to their record.');
  const e = db.entries[ekey(uid, date)];
  if (!e || e.status !== 'submitted') throw new Error('Only submitted records need a correction request.');
  if (db.corrections.some(c => c.uid === uid && c.date === date && c.status === 'pending')) throw new Error('A correction request for this date is already pending.');
  const c: Correction = { id: uidGen('c'), uid, date, at: nowStamp(), reason, proposed, status: 'pending' };
  db.corrections.unshift(c);
  const u = userById(uid);
  if (u?.leaderId) notify(u.leaderId, 'correction', `${u.name} requested a correction for ${date}.`, 'corrections');
  audit(viewerId, 'correction.request', ekey(uid, date), reason);
  persist();
  remote('request_correction', { p_date: date, p_reason: reason, p_proposed: proposed }).catch(() => undefined);
  return c;
}
export function correctionsFor(viewerId: string): Correction[] {
  return db.corrections.filter(c => c.uid === viewerId || (canView(viewerId, c.uid).ok && (userById(c.uid)?.leaderId === viewerId || managesTemple(userById(viewerId)))));
}
export function reviewCorrection(viewerId: string, id: string, approve: boolean, note: string) {
  const c = db.corrections.find(x => x.id === id);
  if (!c) throw new Error('Not found');
  const reviewer = userById(viewerId);
  const owner = userById(c.uid);
  const allowed = !!reviewer && !!owner && viewerId !== c.uid && canView(viewerId, c.uid).ok && (owner.leaderId === viewerId || managesTemple(reviewer));
  if (!allowed) { audit(viewerId, 'correction.review', id, 'Not authorized to review', 'denied'); persist(); throw new AccessDenied('Only the reporting leader, temple president or a temple coordinator can review this request.'); }
  c.status = approve ? 'approved' : 'rejected'; c.reviewer = viewerId; c.reviewedAt = nowStamp(); c.note = note;
  if (approve) {
    const k = ekey(c.uid, c.date);
    const orig = db.entries[k];
    const { history, ...snap } = orig;
    const next: Entry = { ...orig, ...c.proposed, version: orig.version + 1 } as Entry;
    next.score = computeScore(next, db.rules.find(r => r.id === orig.score?.ruleId) || ruleFor(db.rules, owner!.templeId, c.date));
    next.history = [...(history || []), { version: orig.version, entry: snap, replacedAt: nowStamp(), by: viewerId, reason: c.reason }];
    db.entries[k] = next;
  }
  notify(c.uid, 'correction', `Your correction request for ${c.date} was ${approve ? 'approved' : 'not approved'}.`, 'calendar');
  audit(viewerId, approve ? 'correction.approve' : 'correction.reject', ekey(c.uid, c.date), note || (approve ? 'Approved; original preserved as previous version' : 'Rejected'));
  persist();
  remote('review_correction', { p_request: id, p_approve: approve, p_note: note }).catch(() => undefined);
}

// ---------- guidance & notifications ----------
export function notify(uid: string, kind: string, text: string, link?: string) {
  db.notifs.unshift({ id: uidGen('n'), uid, at: nowStamp(), kind, text, read: false, link });
}
export function notifications(viewerId: string) { return db.notifs.filter(n => n.uid === viewerId).sort((a, b) => (a.at < b.at ? 1 : -1)); }
export function markRead(viewerId: string, id?: string) {
  db.notifs.forEach(n => { if (n.uid === viewerId && (!id || n.id === id)) n.read = true; });
  persist();
  remote('mark_notifications_read', { p_id: id ?? null }, false).catch(() => undefined);
}

export function feedbackThread(viewerId: string, devoteeId: string) {
  if (viewerId !== devoteeId) {
    const d = userById(devoteeId);
    if (!d || !chain(devoteeId).some(l => l.id === viewerId)) { assertView(viewerId, devoteeId, 'Read guidance'); }
  }
  return db.feedback.filter(f => f.to === devoteeId || f.from === devoteeId).sort((a, b) => (a.at < b.at ? -1 : 1));
}
export function sendFeedback(viewerId: string, to: string, text: string, kind: 'encouragement' | 'guidance' | 'question') {
  const v = userById(viewerId), t = userById(to);
  if (!v || !t) throw new Error('Unknown user');
  const isLeaderOf = canView(viewerId, to).ok && viewerId !== to;
  const isOwnLeader = t.id === v.leaderId;
  if (!isLeaderOf && !isOwnLeader) { audit(viewerId, 'guidance.send', to, 'Not in hierarchy', 'denied'); persist(); throw new AccessDenied('You can only message people in your reporting line.'); }
  db.feedback.push({ id: uidGen('f'), from: viewerId, to, at: nowStamp(), text, kind });
  notify(to, kind === 'question' ? 'guidance-request' : 'guidance', kind === 'question' ? `${v.name} sent you a question.` : `New ${kind} from ${displayName(v)}.`, 'guidance');
  audit(viewerId, 'guidance.send', to, kind);
  persist();
  remote('send_feedback', { p_to: to, p_text: text, p_kind: kind }).catch(() => undefined);
}

// ---------- temple announcements ----------
/** Only the temple president, temple coordinators, senior leaders and leaders may post. Everyone else in the temple reads them. */
export const canAnnounce = (u?: User) => !!u && u.active && !!u.templeId && (u.role === 'president' || isCoordinator(u) || u.role === 'senior' || u.role === 'leader');
/** May `u` edit or remove this announcement? Its author, the temple president or a temple coordinator. */
export const canManageAnnouncement = (u: User | undefined, a: Announcement) =>
  !!u && u.templeId === a.templeId && ((a.author === u.id && canAnnounce(u)) || (u.role === 'president' && templeById(u.templeId)?.presidentId === u.id) || isCoordinator(u));
/** The viewer's temple announcements, important ones first, then newest first. */
export function announcements(viewerId: string): Announcement[] {
  const v = userById(viewerId);
  if (!v?.templeId) return [];
  return (db.announcements || []).filter(a => a.templeId === v.templeId)
    .sort((a, b) => (a.important === b.important ? (a.at < b.at ? 1 : -1) : a.important ? -1 : 1));
}
export function saveAnnouncement(viewerId: string, input: { id?: string; title: string; text: string; important: boolean }): Promise<void> {
  const v = userById(viewerId);
  const title = input.title.trim(), text = input.text.trim();
  if (!title) throw new Error('Please give the announcement a title.');
  if (!text) throw new Error('Please write the announcement.');
  if (input.id) {
    const a = db.announcements.find(x => x.id === input.id);
    if (!a || !canManageAnnouncement(v, a)) { audit(viewerId, 'announcement.edit', String(input.id), 'Not the author', 'denied'); persist(); throw new AccessDenied('You can only edit your own announcements.'); }
    Object.assign(a, { title, text, important: input.important, edited: nowStamp() });
    audit(viewerId, 'announcement.edit', a.id, title);
  } else {
    if (!v || !canAnnounce(v)) { audit(viewerId, 'announcement.post', String(v?.templeId), 'Not a leader', 'denied'); persist(); throw new AccessDenied('Only the temple president, coordinators, senior leaders and leaders can post announcements.'); }
    const a: Announcement = { id: uidGen('a'), templeId: v.templeId!, author: v.id, title, text, important: input.important, at: nowStamp() };
    db.announcements.push(a);
    if (!isLive()) db.users.filter(u => u.templeId === v.templeId && u.id !== v.id && u.active)
      .forEach(u => notify(u.id, 'announcement', `${input.important ? 'Important announcement' : 'New announcement'} from ${displayName(v)}: ${title}`, 'announcements'));
    audit(viewerId, 'announcement.post', a.id, title);
  }
  persist();
  return remote('save_announcement', { p_id: input.id ?? null, p_title: title, p_body: text, p_important: input.important });
}
export function deleteAnnouncement(viewerId: string, id: string): Promise<void> {
  const v = userById(viewerId), a = db.announcements.find(x => x.id === id);
  if (!a || !canManageAnnouncement(v, a)) { audit(viewerId, 'announcement.delete', id, 'Not the author', 'denied'); persist(); throw new AccessDenied('You can only remove your own announcements.'); }
  db.announcements = db.announcements.filter(x => x.id !== id);
  audit(viewerId, 'announcement.delete', id, 'Removed');
  persist();
  return remote('delete_announcement', { p_id: id });
}

// ---------- profile & management ----------
export function updateTargets(viewerId: string, rounds: number, readMin: number) {
  const u = userById(viewerId)!; u.targets = { rounds, readMin }; audit(viewerId, 'profile.update', viewerId, `Targets: ${rounds} rounds, ${readMin} min`); persist();
  remote('update_targets', { p_rounds: rounds, p_read_minutes: readMin }, false).catch(() => undefined);
}
export function updatePrefs(viewerId: string, prefs: Partial<User['prefs']>) {
  const u = userById(viewerId)!; u.prefs = { ...u.prefs, ...prefs }; persist();
  remote('update_prefs', { p_prefs: prefs }, false).catch(() => undefined);
}

/** Temple admin work: a platform administrator, the temple president or (unless presidentOnly) a temple coordinator. */
function assertTempleAdmin(viewerId: string, templeId: string | null, presidentOnly = false) {
  const v = userById(viewerId);
  if (v?.role === 'admin') return;
  if (v?.role === 'president' && v.templeId === templeId) return;
  if (!presidentOnly && isCoordinator(v) && v!.templeId === templeId) return;
  audit(viewerId, 'admin.action', String(templeId), 'Not authorized', 'denied'); persist();
  throw new AccessDenied('Only the temple president or a platform administrator can do this.');
}
/** A coordinator cannot deactivate, reset the PIN of, or move the temple president, nor deactivate or reset the PIN of another coordinator. */
function assertNotShielded(viewerId: string, uid: string, what: string, withCoordinators = true) {
  const v = userById(viewerId), u = userById(uid);
  if (!u || v?.role === 'admin' || v?.role === 'president') return;
  const isPres = templeById(u.templeId)?.presidentId === u.id || u.role === 'president';
  if (isPres || (withCoordinators && isCoordinator(u))) {
    audit(viewerId, 'admin.action', uid, 'Coordinator cannot act on the president or another coordinator', 'denied'); persist();
    throw new AccessDenied(`A temple coordinator cannot ${what} ${isPres ? 'the temple president' : 'another coordinator'}.`);
  }
}

export function reassign(viewerId: string, uid: string, newLeader: string) {
  const u = userById(uid), L = userById(newLeader);
  if (!u || !L) throw new Error('Unknown user');
  assertTempleAdmin(viewerId, u.templeId);
  assertNotShielded(viewerId, uid, 'move', false);
  if (L.id === u.id || descendants(u.id).some(d => d.id === L.id)) throw new Error(`Circular reporting: ${L.name} already reports (directly or indirectly) to ${u.name}.`);
  if (L.templeId !== u.templeId) throw new Error('Cross-temple reporting is not allowed without explicit authorization.');
  db.hier.unshift({ uid, from: u.leaderId, to: L.id, at: nowStamp(), by: viewerId });
  u.leaderId = L.id;
  if (L.role === 'devotee') L.role = 'leader';
  regroup(u.templeId);
  notify(L.id, 'assignment', `${u.name} now reports to you.`, 'congregation');
  audit(viewerId, 'hierarchy.reassign', uid, `New leader: ${L.name}`);
  persist();
  remote('reassign_leader', { p_devotee: uid, p_leader: newLeader }).catch(() => undefined);
}
// ---------- congregation groups ----------
// Everyone in a group leader's reporting line belongs to that group, unless a leader further down
// leads a group of their own. The president can also place one person by hand ("pinned").
export const templeGroups = (templeId: string | null | undefined) => db.groups.filter(g => g.templeId === templeId).sort((a, b) => a.name.localeCompare(b.name));
export const groupMembers = (groupId: string) => db.users.filter(u => u.groupId === groupId);
/** The group a person would be in automatically: the nearest group leader at or above them. */
export function autoGroupFor(uid: string): string | null {
  const u = userById(uid);
  const seen = new Set<string>();
  for (let x = u; x && !seen.has(x.id); x = userById(x.leaderId)) {
    seen.add(x.id);
    const g = db.groups.find(gr => gr.leaderId === x!.id && gr.templeId === u!.templeId);
    if (g) return g.id;
  }
  return null;
}
function regroup(templeId: string | null) {
  if (!templeId) return;
  db.users.filter(u => u.templeId === templeId && !u.groupPinned).forEach(u => { u.groupId = autoGroupFor(u.id); });
}
/** Create a group (no id) or rename it / change its leader. */
export function saveGroup(viewerId: string, input: { id?: string; templeId: string; name: string; leaderId: string }): Promise<void> {
  const existing = input.id ? groupById(input.id) : undefined;
  if (input.id && !existing) throw new Error('This group no longer exists.');
  const t = existing?.templeId ?? input.templeId;
  assertTempleAdmin(viewerId, t);
  const name = input.name.trim().replace(/\s+/g, ' ');
  if (!name) throw new Error('Please give the group a name.');
  if (name.length > 60) throw new Error('Please keep the group name to 60 characters or fewer.');
  if (db.groups.some(g => g.templeId === t && g.id !== input.id && g.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a group called "${name}".`);
  const L = userById(input.leaderId);
  if (!L) throw new Error('Please choose the group\'s leader.');
  if (L.templeId !== t || !L.active) throw new Error('The group leader must be an active member of this temple.');
  const other = db.groups.find(g => g.leaderId === L.id && g.id !== input.id);
  if (other) throw new Error(`${displayName(L)} already leads ${other.name}. A leader can lead only one group.`);
  const newLeader = !existing || existing.leaderId !== L.id;
  if (existing) { existing.name = name; existing.leaderId = L.id; audit(viewerId, 'group.update', existing.id, `Group ${name}, led by ${L.name}`); }
  else { const g = { id: uidGen('g'), templeId: t, name, leaderId: L.id }; db.groups.push(g); audit(viewerId, 'group.create', g.id, `Created group ${name}, led by ${L.name}`); }
  regroup(t);
  if (newLeader && L.id !== viewerId && !isLive()) notify(L.id, 'assignment', `You are now the leader of the group ${name}.`, 'congregation');
  persist();
  return remote('save_group', { p_id: input.id ?? null, p_temple: t, p_name: name, p_leader: L.id });
}
/** Remove a group; its members are placed again automatically. */
export function deleteGroup(viewerId: string, id: string): Promise<void> {
  const g = groupById(id);
  if (!g) return Promise.resolve();
  assertTempleAdmin(viewerId, g.templeId);
  db.users.filter(u => u.groupId === id).forEach(u => { u.groupId = null; u.groupPinned = false; });
  db.groups = db.groups.filter(x => x.id !== id);
  regroup(g.templeId);
  audit(viewerId, 'group.delete', id, `Removed group ${g.name}`);
  persist();
  return remote('delete_group', { p_id: id });
}
/** Place one person in a group by hand, or (null) let them follow their leader's group again. */
export function setMemberGroup(viewerId: string, uid: string, groupId: string | null): Promise<void> {
  const u = userById(uid);
  if (!u) throw new Error('Unknown user');
  assertTempleAdmin(viewerId, u.templeId);
  if (groupId === null) { u.groupPinned = false; u.groupId = autoGroupFor(uid); }
  else {
    const g = groupById(groupId);
    if (!g || g.templeId !== u.templeId) throw new Error('Please choose a group from this temple.');
    u.groupPinned = true; u.groupId = g.id;
  }
  audit(viewerId, 'group.member', uid, groupId ? `${u.name} placed in ${groupById(groupId)!.name}` : `${u.name} follows their leader's group`);
  persist();
  return remote('set_member_group', { p_user: uid, p_group: groupId });
}
export function setActive(viewerId: string, uid: string, active: boolean) {
  const u = userById(uid)!; assertTempleAdmin(viewerId, u.templeId); assertNotShielded(viewerId, uid, 'deactivate'); u.active = active;
  audit(viewerId, active ? 'user.activate' : 'user.deactivate', uid, u.name); persist();
  remote('set_user_active', { p_user: uid, p_active: active }).catch(() => undefined);
}
/** Initiated devotees must give both an initiated name and their Guru Maharaj; uninitiated devotees carry neither. */
function cleanDetails<T extends DevoteeDetails>(d: T): T {
  if (!d.name.trim()) throw new Error('Please enter the devotee\'s original (legal) name.');
  if (!d.isInitiated) return { ...d, initiatedName: undefined, deekshaGuru: undefined };
  if (!d.initiatedName?.trim() || !d.deekshaGuru?.trim()) throw new Error('For an initiated devotee, please enter the initiated name and Guru Maharaj (Deeksha Guru).');
  return { ...d, initiatedName: d.initiatedName.trim(), deekshaGuru: d.deekshaGuru.trim() };
}
export function invite(viewerId: string, input: DevoteeDetails & { leaderId: string }) {
  const data = cleanDetails(input);
  const v = userById(viewerId)!; const L = userById(data.leaderId)!;
  const manager = managesTemple(v) && v.templeId === L.templeId;
  if (!(manager || canView(viewerId, L.id).ok || L.id === viewerId)) throw new AccessDenied('You can only invite into your own hierarchy.');
  db.invites.unshift({ id: uidGen('i'), ...data, templeId: L.templeId!, at: nowStamp(), by: viewerId, status: manager ? 'approved' : 'pending' });
  // In live mode the account is created when the invited person first signs in.
  if (manager && !isLive()) createUser(viewerId, data, L);
  audit(viewerId, 'invite.create', data.email, `Invite for ${data.name}`);
  persist();
  return remote('create_invite', { p_invite: data });
}
function createUser(viewerId: string, data: DevoteeDetails & { leaderId: string }, L: User) {
  const today = todayISO();
  const u: User = { id: uidGen('u'), devoteeId: 'SS-' + (2000 + db.users.length), name: data.name, isInitiated: data.isInitiated, initiatedName: data.initiatedName, deekshaGuru: data.deekshaGuru, email: data.email, mobile: data.mobile, templeId: L.templeId, leaderId: L.id, role: 'devotee', groupId: L.groupId, joined: today, startDate: today, targets: { rounds: 16, readMin: 120 }, active: true, archetype: 'new', hue: Math.floor(Math.random() * 360), prefs: { reminder: '20:30', weekly: true, monthly: true, lang: 'en' } };
  db.users.push(u);
  notify(L.id, 'assignment', `${u.name} joined and reports to you.`, 'congregation');
  audit(viewerId, 'user.create', u.id, `Created ${u.name} under ${L.name}`);
}
export function reviewInvite(viewerId: string, id: string, approve: boolean) {
  const inv = db.invites.find(i => i.id === id)!; assertTempleAdmin(viewerId, inv.templeId);
  inv.status = approve ? 'approved' : 'declined';
  if (approve && !isLive()) createUser(viewerId, inv, userById(inv.leaderId)!);
  persist();
  remote('review_invite', { p_id: id, p_approve: approve }).catch(() => undefined);
}
export function invitesFor(viewerId: string) {
  const v = userById(viewerId)!;
  return db.invites.filter(i => (managesTemple(v) && i.templeId === v.templeId) || v.role === 'admin' || i.by === viewerId);
}

// ---------- importing past Sadhana ----------
export interface ImportDayInput { date: string; wake: string; mangala: boolean; sb: boolean; bed: string; lastRound: string; r: [number, number, number, number]; acts: Entry['acts'] }
export interface ImportResult { imported: number; skipped: string[]; waiting: number }
/** Who past days can be imported for: devotees of the president's temple, and (live) people invited who have not signed in yet. */
export function importTargets(viewerId: string) {
  const v = userById(viewerId);
  if (!managesTemple(v) || !v) return { people: [] as User[], invites: [] as typeof db.invites };
  const people = [v, ...visibleDevotees(viewerId)].filter(u => u.templeId === v.templeId);
  const invites = isLive() ? db.invites.filter(i => i.templeId === v.templeId && !i.claimed && i.status !== 'declined' && (i as { role?: string }).role !== 'temple_president') : [];
  return { people, invites };
}
/**
 * Add past days (for example from a paper chart) as submitted records, scored with the temple's rules.
 * Days that already have a record are left as they are. For an invited person who has not signed in
 * yet, the days are kept and added the first time they sign in.
 */
export async function importSadhana(viewerId: string, target: { kind: 'user' | 'invite'; id: string }, days: ImportDayInput[]): Promise<ImportResult> {
  const v = userById(viewerId);
  const templeId = target.kind === 'user' ? userById(target.id)?.templeId : db.invites.find(i => i.id === target.id)?.templeId;
  if (!managesTemple(v) || !templeId || templeId !== v!.templeId) throw new AccessDenied('Only the temple president or a temple coordinator can import past Sadhana for this devotee.');
  if (!days.length) throw new Error('There are no days to import.');
  if (days.some(d => d.date > todayISO())) throw new Error('Future dates cannot be imported.');
  if (isLive()) {
    await flush();
    const res = await call<ImportResult>('import_sadhana', { p_target: target.id, p_entries: days });
    await refresh().catch(() => undefined);
    return res;
  }
  const u = userById(target.id)!;
  const res: ImportResult = { imported: 0, skipped: [], waiting: 0 };
  for (const d of [...days].sort((a, b) => (a.date < b.date ? -1 : 1))) {
    const k = ekey(u.id, d.date);
    if (db.entries[k]) { res.skipped.push(d.date); continue; }
    const e: Entry = { uid: u.id, ...d, status: 'submitted', refl: { exp: '', chal: '', refl: '', guide: '', plan: '' }, savedAt: nowStamp(), submittedAt: d.date + 'T15:30:00.000Z', submittedBy: viewerId, version: 1 };
    e.score = computeScore(e, ruleFor(db.rules, u.templeId, d.date));
    db.entries[k] = e;
    res.imported++;
  }
  if (res.imported) {
    const first = days.reduce((m, d) => (d.date < m ? d.date : m), days[0].date);
    if (first < u.startDate) u.startDate = first;
    notify(u.id, 'imported', `${v!.name} added ${res.imported} day(s) of your past Sadhana.`, 'calendar');
  }
  audit(viewerId, 'sadhana.import', u.id, `Imported ${res.imported} past day(s); ${res.skipped.length} already recorded`);
  persist();
  return res;
}

export function rulesFor(templeId: string): RuleVersion[] { return db.rules.filter(r => r.templeId === templeId).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1)); }
export function addRuleVersion(viewerId: string, r: Omit<RuleVersion, 'id' | 'createdBy' | 'createdAt'>) {
  assertTempleAdmin(viewerId, r.templeId, true);
  if (r.effectiveFrom < todayISO()) throw new Error('New scoring rules can only take effect from today or a future date, so past scores stay as they were.');
  if (r.mangala + r.sb + r.chantMax + r.readMax !== 100) throw new Error(`Activity maximums add up to ${r.mangala + r.sb + r.chantMax + r.readMax}; the standard score must total 100.`);
  db.rules = db.rules.filter(x => !(x.templeId === r.templeId && x.effectiveFrom === r.effectiveFrom));
  const nr: RuleVersion = { ...r, id: uidGen('r'), createdBy: viewerId, createdAt: nowStamp() };
  db.rules.push(nr);
  audit(viewerId, 'scoring_rule.create', nr.id, `Effective ${r.effectiveFrom}`);
  persist();
  remote('add_rule_version', { p_rule: r }).catch(() => undefined);
}
export function updateTemple(viewerId: string, id: string, patch: Partial<Temple>) {
  assertTempleAdmin(viewerId, id, true);
  const t = templeById(id)!; Object.assign(t, patch);
  audit(viewerId, 'temple.update', id, Object.keys(patch).join(', '));
  persist();
  remote('update_temple', { p_id: id, p_patch: patch }).catch(() => undefined);
}
export function createTemple(viewerId: string, name: string, city: string, presidentName: string, email: string) {
  if (userById(viewerId)?.role !== 'admin') throw new AccessDenied('Only platform administrators can create temples.');
  if (isLive()) return remote('create_temple', { p_name: name, p_city: city, p_president_name: presidentName, p_email: email });
  const id = uidGen('t');
  const pid = uidGen('u');
  const today = todayISO();
  db.temples.push({ id, name, city, tz: 'Asia/Kolkata', presidentId: pid, backfillDays: 1, green: 75, amber: 50, reminder: '20:30', active: true, created: today });
  db.users.push({ id: pid, devoteeId: 'SS-' + (2000 + db.users.length), name: presidentName, isInitiated: false, email, mobile: '', templeId: id, leaderId: null, role: 'president', groupId: null, joined: today, startDate: today, targets: { rounds: 16, readMin: 120 }, active: true, archetype: 'new', hue: 30, prefs: { reminder: '20:30', weekly: true, monthly: true, lang: 'en' } });
  const base = db.rules.find(r => r.id === 'r_t2_v1')!;
  db.rules.push({ ...base, id: uidGen('r'), templeId: id, effectiveFrom: today, createdBy: viewerId, createdAt: nowStamp() });
  audit(viewerId, 'temple.create', id, `${name}; president ${presidentName}`);
  persist();
  return Promise.resolve();
}
export function grantSupport(adminId: string, uid: string, reason: string) {
  if (isLive()) throw new Error('Support access requests will arrive in a later update. For now, ask the temple president to look at the record.');
  const u = userById(uid)!;
  const pres = userById(templeById(u.templeId)?.presidentId);
  db.grants.push({ id: uidGen('g'), adminId, uid, reason, at: nowStamp(), until: new Date(Date.now() + 3600000).toISOString(), approvedBy: pres?.id || '' });
  audit(adminId, 'support_access.grant', uid, `${reason} (approved by temple president, expires in 1 hour)`);
  persist();
}
export function auditLog(viewerId: string) {
  const v = userById(viewerId);
  if (v?.role === 'admin') return db.audit;
  if (v?.role === 'president') { const ids = new Set(db.users.filter(u => u.templeId === v.templeId).map(u => u.id)); return db.audit.filter(a => ids.has(a.actor)); }
  throw new AccessDenied('Audit logs are limited to administrators and temple presidents.');
}
export function logEvent(actor: string, action: string, target: string, detail: string) {
  audit(actor, action, target, detail); persist();
  remote('log_event', { p_action: action, p_target: target, p_detail: detail }, false).catch(() => undefined);
}

export function platformStats() {
  const today = todayISO();
  const all = Object.values(db.entries);
  return {
    temples: db.temples.length, users: db.users.length, active: db.users.filter(u => u.active).length,
    submissionsToday: all.filter(e => e.date === today && e.status === 'submitted').length,
    submissions30: all.filter(e => e.date >= addDays(today, -30) && e.status === 'submitted').length,
    drafts: all.filter(e => e.status === 'draft').length,
    byTemple: db.temples.map(t => ({ t, users: db.users.filter(u => u.templeId === t.id).length, subs: all.filter(e => e.status === 'submitted' && e.date >= addDays(today, -30) && userById(e.uid)?.templeId === t.id).length })),
  };
}

export const db_ = () => db;
export const lateFlag = (e: Entry) => !!e.submittedAt && stampDate(e.submittedAt) > e.date;
export type { Role };

// ---------- bulk onboarding and sign-in PINs ----------
export interface OnboardResult { ok: boolean; errors: RowIssue[]; skipped: RowIssue[]; created: number; templeId: string | null; refused?: string }
/** People the viewer can see, for spotting rows that are already registered. */
function existingPeople(): Existing[] { return db.users.map(u => ({ mobile: u.mobile, name: fullName(u), templeId: u.templeId, email: u.email || '' })); }
/** Temples the viewer may add people to. */
export function onboardTemples(viewerId: string): Temple[] {
  const v = userById(viewerId);
  if (v?.role === 'admin') return db.temples;
  if (managesTemple(v)) return db.temples.filter(t => t.id === v!.templeId);
  return [];
}
/**
 * Check (dryRun) or import people from the onboarding sheet. templeId null creates newTemple
 * (administrators only). Nothing is saved unless every row is fine.
 */
export async function importPeople(viewerId: string, templeId: string | null, newTemple: NewTemple | null, rows: OnboardRow[], dryRun: boolean): Promise<OnboardResult> {
  const v = userById(viewerId);
  if (!(v?.role === 'admin' || (managesTemple(v) && templeId === v!.templeId))) throw new AccessDenied('Only the temple president or a platform administrator can do this.');
  const t = templeId ? templeById(templeId) : null;
  const local = checkRows(rows, { templeId, hasPresident: !!t?.presidentId, existing: existingPeople() });
  if (!templeId && !newTemple?.name.trim()) local.errors.unshift({ row: 0, message: 'The Temple sheet needs a temple name.' });
  if (!templeId && db.temples.some(x => x.name.toLowerCase() === newTemple?.name.trim().toLowerCase())) local.errors.unshift({ row: 0, message: `A temple called "${newTemple!.name.trim()}" already exists. Choose it from the list to add people to it.` });
  const payload = rows.map(r => ({ row: r.row, name: r.name, mobile: r.mobile, role: r.role, reportsTo: r.reportsTo, email: r.email, isInitiated: r.isInitiated, initiatedName: r.initiatedName, deekshaGuru: r.deekshaGuru, pin: r.pin }));
  if (isLive()) {
    // The database repeats every check (and knows about people the viewer can't see); circles are found here.
    const circles = local.errors.filter(e => /circle/.test(e.message));
    if (!dryRun && circles.length) return { ok: false, errors: circles, skipped: local.skipped, created: 0, templeId };
    await flush();
    const res = await call<OnboardResult>('import_people', { p_temple: templeId, p_new_temple: newTemple, p_rows: payload, p_dry_run: dryRun });
    if (res.refused) throw new AccessDenied(res.refused);
    res.errors = [...res.errors, ...circles];
    res.ok = res.errors.length === 0;
    if (!dryRun && res.ok) await refresh().catch(() => undefined);
    return res;
  }
  const todo = rows.filter(r => !local.skipped.some(s => s.row === r.row));
  if (local.errors.length || dryRun) return { ok: !local.errors.length, ...local, created: todo.length, templeId };
  // Demo: create the temple and people in this browser.
  const today = todayISO();
  let tid = templeId;
  if (!tid) {
    tid = uidGen('t');
    const base = db.rules.find(r => r.id === 'r_t2_v1') || db.rules[0];
    db.temples.push({ id: tid, name: newTemple!.name.trim(), city: newTemple!.city || '', tz: 'Asia/Kolkata', presidentId: '', backfillDays: newTemple!.backfillDays ?? 1, green: 75, amber: 50, reminder: newTemple!.reminder || '20:30', active: true, created: today });
    db.rules.push({ ...base, id: uidGen('r'), templeId: tid, effectiveFrom: today, createdBy: viewerId, createdAt: nowStamp() });
  }
  const temple = templeById(tid)!;
  const byMobile = new Map<string, User>(db.users.filter(u => u.templeId === tid && normMobile(u.mobile)).map(u => [normMobile(u.mobile), u]));
  const made: User[] = [];
  for (const r of [...todo].sort((a, b) => Number(b.role === 'president') - Number(a.role === 'president'))) {
    const u: User = { id: uidGen('u'), devoteeId: 'SS-' + (2000 + db.users.length), name: r.name, isInitiated: r.isInitiated, initiatedName: r.isInitiated ? r.initiatedName : undefined, deekshaGuru: r.isInitiated ? r.deekshaGuru : undefined,
      email: r.email, mobile: r.mobile, templeId: tid, leaderId: null, role: r.role as Role, groupId: null, joined: today, startDate: today, targets: { rounds: 16, readMin: 120 }, active: true, archetype: 'new', hue: Math.floor(Math.random() * 360), prefs: { reminder: '20:30', weekly: true, monthly: true, lang: 'en' } };
    db.users.push(u); made.push(u); byMobile.set(r.mobile, u);
    if (r.role === 'president') temple.presidentId = u.id;
  }
  for (const r of todo) {
    const u = byMobile.get(r.mobile)!;
    if (r.role === 'president') continue;
    const L = r.reportsTo ? byMobile.get(r.reportsTo) : userById(temple.presidentId);
    u.leaderId = L?.id ?? null; u.groupId = L?.groupId ?? null;
    if (L && L.role === 'devotee') L.role = 'leader';
  }
  audit(viewerId, 'people.import', tid, `Added ${made.length} people from Excel; ${local.skipped.length} already registered`);
  persist();
  return { ok: true, errors: [], skipped: local.skipped, created: made.length, templeId: tid };
}

export interface PinStatus { mobile: string; hasPin: boolean; mustChange: boolean }
export const myPinStatus = () => call<PinStatus>('my_pin_status');
/** Set your own sign-in PIN (live mode). Returns a message when it was not accepted. */
export async function setMyPin(pin: string, mobile?: string): Promise<string | null> {
  const p = pinProblem(pin); if (p) return p;
  try { await call('set_my_pin', { p_pin: pin, p_mobile: mobile ?? null }); return null; } catch (e) { return (e as Error).message; }
}
/** A president or administrator sets someone's sign-in PIN; they choose their own at next sign-in. */
export async function setMemberPin(viewerId: string, uid: string, pin: string): Promise<string | null> {
  const u = userById(uid); if (!u) return 'Unknown member';
  assertTempleAdmin(viewerId, u.templeId);
  try { assertNotShielded(viewerId, uid, 'set the PIN of'); } catch (e) { return (e as Error).message; }
  const p = pinProblem(pin); if (p) return p;
  if (!normMobile(u.mobile)) return `${u.name} has no valid mobile number on file, so they cannot sign in with a PIN.`;
  if (!isLive()) { audit(viewerId, 'pin.reset', uid, `Set a new sign-in PIN for ${u.name}`); persist(); return null; }
  try { await call('set_member_pin', { p_user: uid, p_pin: pin }); return null; } catch (e) { return (e as Error).message; }
}

// ---------- self sign-up and profile completion ----------
/** Waiting for the temple president to approve their sign-up: they may only see and edit their own profile. */
export const isPending = (u?: User) => u?.approval === 'pending';

/** Sign-up requests the viewer may review: their own temple's (president) or every temple's (administrator). */
export function signupRequests(viewerId: string): SignupRequest[] {
  const v = userById(viewerId);
  if (!v) return [];
  return (db.signups || []).filter(r => v.role === 'admin' || (managesTemple(v) && r.templeId === v.templeId));
}

/** Approve a sign-up and choose who the devotee reports to, or turn it down. */
export async function reviewSignup(viewerId: string, id: string, approve: boolean, leaderId?: string, note?: string): Promise<void> {
  const r = (db.signups || []).find(x => x.id === id);
  if (!r) throw new Error('This request was already reviewed.');
  assertTempleAdmin(viewerId, r.templeId);
  const L = leaderId ? userById(leaderId) : undefined;
  if (approve && (!L || L.templeId !== r.templeId || !L.active)) throw new Error('Please choose who this devotee will report to.');
  if (isLive()) {
    await flush();
    await call('review_signup', { p_user: id, p_approve: approve, p_leader: approve ? leaderId : null, p_note: note || null });
    await refresh().catch(() => undefined);
    return;
  }
  db.signups = (db.signups || []).filter(x => x.id !== id);
  if (approve && L) {
    createUser(viewerId, { name: r.name, email: '', mobile: r.mobile, isInitiated: false, leaderId: L.id }, L);
    const u = db.users[db.users.length - 1];
    u.initiationAnswered = false;
    notify(u.id, 'assignment', `Welcome to ${templeById(r.templeId)?.name}! Your request was approved. Your congregation leader is ${displayName(L)}.`, 'home');
    audit(viewerId, 'signup.approve', u.id, `Approved ${r.name}; reports to ${L.name}`);
  } else {
    audit(viewerId, 'signup.reject', id, `Turned down ${r.name}`);
  }
  persist();
}

/** The details a devotee fills in about themselves. */
export interface ProfileInput {
  name: string; isInitiated: boolean | null; initiatedName: string; deekshaGuru: string;
  gender: '' | 'male' | 'female'; birthDate: string; locality: string; occupation: string;
}
/** Save your own profile details. Returns a message when they were not accepted. */
export async function updateMyProfile(viewerId: string, p: ProfileInput): Promise<string | null> {
  const name = p.name.trim().replace(/\s+/g, ' ');
  if (name.length < 2) return 'Please enter your original (legal) name.';
  if (p.isInitiated && (!p.initiatedName.trim() || !p.deekshaGuru.trim())) return 'As an initiated devotee, please give both your initiated name and your Guru Maharaj (Deeksha Guru).';
  if (p.birthDate && (p.birthDate > addDays(todayISO(), -365 * 5) || p.birthDate < '1900-01-01')) return 'Please enter a valid date of birth.';
  const payload: Record<string, unknown> = { name, gender: p.gender || null, birthDate: p.birthDate || null, locality: p.locality.trim(), occupation: p.occupation.trim() };
  if (p.isInitiated !== null) Object.assign(payload, { isInitiated: p.isInitiated, initiatedName: p.isInitiated ? p.initiatedName.trim() : '', deekshaGuru: p.isInitiated ? p.deekshaGuru.trim() : '' });
  if (isLive()) {
    try { await flush(); await call('update_my_profile', { p: payload }); } catch (e) { return (e as Error).message; }
    await refresh().catch(() => undefined);
    return null;
  }
  const u = userById(viewerId)!;
  Object.assign(u, { name, gender: p.gender || null, birthDate: p.birthDate || null, locality: p.locality.trim() || null, occupation: p.occupation.trim() || null });
  if (p.isInitiated !== null) Object.assign(u, { isInitiated: p.isInitiated, initiatedName: p.isInitiated ? p.initiatedName.trim() : undefined, deekshaGuru: p.isInitiated ? p.deekshaGuru.trim() : undefined, initiationAnswered: true });
  audit(viewerId, 'profile.update', viewerId, 'Updated own profile details');
  persist();
  return null;
}

/** How much of their profile a devotee has filled in, and what is still missing. */
export function profileCompletion(u: User): { pct: number; missing: string[] } {
  const items: [string, boolean][] = [
    ['Original (legal) name', !!u.name?.trim()],
    ['Mobile number', !!normMobile(u.mobile)],
    ['Whether you are initiated', u.initiationAnswered !== false],
    ...(u.isInitiated ? [['Initiated name', !!u.initiatedName?.trim()], ['Guru Maharaj (Deeksha Guru)', !!u.deekshaGuru?.trim()]] as [string, boolean][] : []),
    ['Gender', !!u.gender],
    ['Date of birth', !!u.birthDate],
    ['Area or locality', !!u.locality?.trim()],
    ['Occupation', !!u.occupation?.trim()],
  ];
  const done = items.filter(([, ok]) => ok).length;
  return { pct: Math.round((done / items.length) * 100), missing: items.filter(([, ok]) => !ok).map(([k]) => k) };
}

// ---------- chanting totals ----------
export interface LifetimeChanting { rounds: number; days: number; first: string | null }
/**
 * Every round a devotee has chanted, from all their submitted days (imported past Sadhana included).
 * Live mode asks the database, because the app only loads the last 400 days of records.
 */
export async function lifetimeChanting(viewerId: string, uid: string): Promise<LifetimeChanting> {
  assertView(viewerId, uid, 'Read lifetime chanting');
  if (isLive()) {
    const r = await call<{ rounds: number | string; days: number | string; first: string | null } | null>('lifetime_chanting', { p_user: uid });
    return { rounds: Number(r?.rounds ?? 0), days: Number(r?.days ?? 0), first: r?.first ?? null };
  }
  let rounds = 0, days = 0, first: string | null = null;
  for (const k in db.entries) {
    const e = db.entries[k];
    if (e.uid !== uid || e.status !== 'submitted') continue;
    rounds += e.r.reduce((a, b) => a + Math.max(0, Math.floor(Number(b) || 0)), 0); days++;
    if (!first || e.date < first) first = e.date;
  }
  return { rounds, days, first };
}
