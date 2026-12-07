// Core types, date helpers and the scoring engine.

export type Role = 'admin' | 'president' | 'senior' | 'leader' | 'devotee';
export type ActType = 'Reading' | 'Hearing' | 'Class';

export interface User {
  id: string;
  devoteeId: string;
  /** Legal / original name. */
  name: string;
  /** Has the devotee received initiation (harinama / diksha)? */
  isInitiated: boolean;
  /** Initiated (spiritual) name, only when isInitiated. */
  initiatedName?: string;
  /** Guru Maharaj (Deeksha Guru), only when isInitiated. */
  deekshaGuru?: string;
  email: string;
  mobile: string;
  templeId: string | null;
  leaderId: string | null;
  role: Role;
  groupId: string | null;
  /** true when the temple president placed this person in a group by hand (otherwise they follow their leader's group) */
  groupPinned?: boolean;
  joined: string;
  startDate: string;
  targets: { rounds: number; readMin: number };
  active: boolean;
  archetype: string;
  hue: number;
  prefs: { reminder: string; weekly: boolean; monthly: boolean; lang: 'en' | 'te' | 'hi' };
  /** Self sign-ups are 'pending' (no temple, leader or role yet) until the temple president approves. Missing means approved. */
  approval?: 'pending' | 'approved' | 'rejected';
  /** The temple a pending sign-up asked to join. */
  requestedTempleId?: string | null;
  /** False until a self-registered devotee has said whether they are initiated. Missing means answered. */
  initiationAnswered?: boolean;
  gender?: 'male' | 'female' | null;
  birthDate?: string | null;
  /** Area or locality where they live. */
  locality?: string | null;
  occupation?: string | null;
}

export interface RuleVersion {
  id: string;
  templeId: string;
  effectiveFrom: string;
  mangala: number;
  sb: number;
  w1: number; // before 10 AM, per round
  w2: number; // 10 AM to 6 PM
  w3: number; // 6 PM to 9 PM
  w4: number; // after 9 PM
  scoreAfter9: boolean;
  chantMax: number;
  readMax: number;
  chantTarget: number;
  readTarget: number;
  bonusPerRound: number;
  bonusMax: number;
  createdBy: string;
  createdAt: string;
}

export interface Temple {
  id: string;
  name: string;
  city: string;
  tz: string;
  presidentId: string;
  backfillDays: number;
  green: number;
  amber: number;
  reminder: string;
  active: boolean;
  created: string;
}

export interface Group { id: string; templeId: string; name: string; leaderId: string }

export interface Activity { id: string; type: ActType; name: string; min: number; notes: string }

export interface Reflection { exp: string; chal: string; refl: string; guide: string; plan: string }

export interface Score {
  mangala: number; sb: number; chant: number; read: number; total: number; bonus: number;
  rounds: number; early: number; extra: number; readMin: number; hearMin: number; ruleId: string;
}

export interface Entry {
  uid: string;
  date: string;
  status: 'draft' | 'submitted';
  wake: string;
  mangala: boolean | null;
  sb: boolean | null;
  bed: string;
  r: [number, number, number, number];
  lastRound: string;
  acts: Activity[];
  refl: Reflection;
  savedAt: string;
  submittedAt?: string;
  submittedBy?: string;
  score?: Score;
  version: number;
  history?: { version: number; entry: Omit<Entry, 'history'>; replacedAt: string; by: string; reason: string }[];
}

export interface Feedback { id: string; from: string; to: string; at: string; text: string; kind: 'encouragement' | 'guidance' | 'question' }
/** An update or guidance from a temple's president, senior leader or leader, seen by every member of the temple. */
export interface Announcement { id: string; templeId: string; author: string; title: string; text: string; important: boolean; at: string; edited?: string | null }
export interface Notif { id: string; uid: string; at: string; kind: string; text: string; read: boolean; link?: string }
export interface Correction {
  id: string; uid: string; date: string; at: string; reason: string;
  proposed: Partial<Pick<Entry, 'wake' | 'bed' | 'mangala' | 'sb' | 'r' | 'lastRound' | 'acts'>>;
  status: 'pending' | 'approved' | 'rejected'; reviewer?: string; reviewedAt?: string; note?: string;
}
export interface Audit { id: string; at: string; actor: string; action: string; target: string; outcome: 'ok' | 'denied'; detail: string; /** Done by a temple coordinator on the president's behalf. */ coord?: boolean }
export interface HierChange { uid: string; from: string | null; to: string | null; at: string; by: string }
/** Details collected when a devotee is added. Initiated devotees also give their initiated name and Guru Maharaj (Deeksha Guru). */
export interface DevoteeDetails { name: string; email: string; mobile: string; isInitiated: boolean; initiatedName?: string; deekshaGuru?: string }
export interface Invite extends DevoteeDetails { id: string; templeId: string; leaderId: string; at: string; by: string; status: 'pending' | 'approved' | 'declined'; /** live mode: the person has signed in and has an account */ claimed?: boolean }
/** A devotee who signed themselves up and is waiting for the temple president's approval. */
export interface SignupRequest { id: string; name: string; mobile: string; templeId: string; at: string }
export interface SupportGrant { id: string; adminId: string; uid: string; reason: string; at: string; until: string; approvedBy: string }

export interface DB {
  version: number;
  seededOn: string;
  temples: Temple[];
  users: User[];
  groups: Group[];
  rules: RuleVersion[];
  entries: Record<string, Entry>;
  feedback: Feedback[];
  notifs: Notif[];
  corrections: Correction[];
  audit: Audit[];
  hier: HierChange[];
  invites: Invite[];
  grants: SupportGrant[];
  announcements: Announcement[];
  /** Sign-up requests the viewer may review (temple president or platform administrator). */
  signups?: SignupRequest[];
  /** Temple coordinators: members the temple president chose to share the temple's admin work. */
  coordinators?: Coordinator[];
}
export interface Coordinator { templeId: string; uid: string; by: string; at: string }

// ---------- date helpers (all dates are YYYY-MM-DD in the temple time zone) ----------
export const TZ = 'Asia/Kolkata';
export function todayISO(tz = TZ): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}
export function nowStamp(): string { return new Date().toISOString(); }
export function nowHM(tz = TZ): string {
  return new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
}
export function addDays(iso: string, n: number): string {
  const d = new Date(iso + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
export function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86400000);
}
export function monthKey(iso: string) { return iso.slice(0, 7); }
export function monthStart(iso: string) { return iso.slice(0, 8) + '01'; }
export function monthEnd(iso: string) {
  const [y, m] = iso.split('-').map(Number);
  const d = new Date(Date.UTC(y, m, 0));
  return d.toISOString().slice(0, 10);
}
export function prevMonth(iso: string) { return addDays(monthStart(iso), -1).slice(0, 8) + '01'; }
export function nextMonth(iso: string) { return addDays(monthEnd(iso), 1); }
export function weekStart(iso: string) {
  const d = new Date(iso + 'T00:00:00Z');
  const dow = (d.getUTCDay() + 6) % 7; // Monday = 0
  return addDays(iso, -dow);
}
export function dayRange(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export function fmtMonth(iso: string) { return MONTHS[Number(iso.slice(5, 7)) - 1] + ' ' + iso.slice(0, 4); }
export function fmtMonthShort(iso: string) { return MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3); }
export function fmtDate(iso: string, withYear = false) {
  const d = new Date(iso + 'T00:00:00Z');
  return d.toLocaleDateString('en-IN', { timeZone: 'UTC', day: 'numeric', month: 'short', ...(withYear ? { year: 'numeric' } : {}) });
}
export function fmtDay(iso: string) {
  const d = new Date(iso + 'T00:00:00Z');
  return d.toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
}
export function fmtStamp(stamp?: string) {
  if (!stamp) return '';
  const d = new Date(stamp);
  return d.toLocaleString('en-IN', { timeZone: TZ, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}
export function stampDate(stamp: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(stamp));
}

// time strings "HH:MM"
export function toMin(t: string): number | null {
  if (!t || !/^\d{1,2}:\d{2}$/.test(t)) return null;
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
}
export function fromMin(m: number): string {
  m = ((Math.round(m) % 1440) + 1440) % 1440;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}
export function fmtTime(t: string): string {
  const m = toMin(t);
  if (m == null) return '—';
  const h = Math.floor(m / 60), mm = m % 60;
  const ap = h < 12 ? 'AM' : 'PM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(mm).padStart(2, '0')} ${ap}`;
}
/** Bedtime on a continuous evening scale: times before noon are treated as after midnight. */
export function bedMin(t: string): number | null {
  const m = toMin(t);
  if (m == null) return null;
  return m < 720 ? m + 1440 : m;
}

export const round1 = (n: number) => Math.round(n * 10) / 10;
export const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
export const avg = (a: number[]) => (a.length ? sum(a) / a.length : NaN);
export const pct = (n: number, d: number) => (d ? (n / d) * 100 : NaN);

// ---------- scoring engine ----------
export function ruleFor(rules: RuleVersion[], templeId: string | null, date: string): RuleVersion {
  const list = rules.filter(r => r.templeId === templeId && r.effectiveFrom <= date).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? 1 : -1));
  return list[0] || rules.filter(r => r.templeId === templeId).sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1))[0] || rules[0];
}

export function computeScore(e: Pick<Entry, 'mangala' | 'sb' | 'r' | 'acts'>, rule: RuleVersion): Score {
  const r = e.r.map(x => Math.max(0, Math.floor(Number(x) || 0)));
  const rounds = sum(r);
  const per = [rule.w1, rule.w2, rule.w3, rule.scoreAfter9 ? rule.w4 : 0];
  // Standard score counts the first `chantTarget` rounds in time order; rounds beyond target are additional practice.
  let remaining = rule.chantTarget;
  let chant = 0;
  for (let i = 0; i < 4; i++) {
    const take = Math.min(r[i], remaining);
    chant += take * per[i];
    remaining -= take;
  }
  chant = Math.min(chant, rule.chantMax);
  const extra = Math.max(0, rounds - rule.chantTarget);
  const bonus = Math.min(extra * rule.bonusPerRound, rule.bonusMax);
  const readMin = sum(e.acts.filter(a => a.type === 'Reading').map(a => Number(a.min) || 0));
  const hearMin = sum(e.acts.filter(a => a.type !== 'Reading').map(a => Number(a.min) || 0));
  const read = round1(Math.min(rule.readMax, ((readMin + hearMin) / rule.readTarget) * rule.readMax));
  const mangala = e.mangala ? rule.mangala : 0;
  const sb = e.sb ? rule.sb : 0;
  const total = round1(Math.min(100, mangala + sb + chant + read));
  return { mangala, sb, chant, read, total, bonus, rounds, early: r[0], extra, readMin, hearMin, ruleId: rule.id };
}

export function blankEntry(uid: string, date: string): Entry {
  return {
    uid, date, status: 'draft', wake: '', mangala: null, sb: null, bed: '', r: [0, 0, 0, 0], lastRound: '', acts: [],
    refl: { exp: '', chal: '', refl: '', guide: '', plan: '' }, savedAt: nowStamp(), version: 1,
  };
}

export const ekey = (uid: string, date: string) => uid + '|' + date;
export const uidGen = (p: string) => p + '_' + Math.random().toString(36).slice(2, 9);

export const SUGGESTED: { name: string; type: ActType }[] = [
  { name: 'Srimad Bhagavatam', type: 'Reading' },
  { name: 'Bhagavad Gita', type: 'Reading' },
  { name: 'Chaitanya Charitamrita', type: 'Reading' },
  { name: 'Srila Prabhupada Lilamrita', type: 'Reading' },
  { name: 'Srila Prabhupada Lectures', type: 'Hearing' },
  { name: 'Temple Class', type: 'Class' },
  { name: 'Other spiritual book or lecture', type: 'Reading' },
];

export const ROLE_LABEL: Record<Role, string> = {
  admin: 'Platform administrator', president: 'Temple president', senior: 'Senior congregation leader', leader: 'Congregation leader', devotee: 'Devotee',
};
