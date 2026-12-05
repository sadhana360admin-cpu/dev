// Deterministic, entirely fictional demo data: 2 temples, 57 people, 90 days of history.
import {
  DB, User, Temple, Group, RuleVersion, Entry, Activity, Feedback, Notif, Audit, Role,
  addDays, todayISO, computeScore, ruleFor, ekey, fromMin, monthStart, prevMonth, weekStart, nowHM, toMin,
} from './core';

function mulberry32(a: number) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const MALE = ['Srinivas', 'Venkatesh', 'Arjun', 'Rohit', 'Harish', 'Karthik', 'Suresh', 'Vamsi', 'Naveen', 'Sai Teja', 'Manoj', 'Pavan', 'Rakesh', 'Vinay', 'Gopal', 'Aditya', 'Charan', 'Ravi', 'Praveen', 'Tarun', 'Kishore', 'Sandeep', 'Ajay', 'Sridhar', 'Raghav', 'Anil', 'Bharat', 'Mohan'];
const FEMALE = ['Lakshmi', 'Priya', 'Kavya', 'Sneha', 'Divya', 'Meera', 'Pooja', 'Swathi', 'Bhavana', 'Keerthi', 'Anusha', 'Deepika', 'Sravani', 'Haritha', 'Mounika', 'Revathi', 'Lavanya', 'Sirisha', 'Madhavi', 'Nandini', 'Yamini', 'Padma', 'Jyothi', 'Vaishnavi', 'Usha', 'Shilpa', 'Ramya', 'Sowmya'];
const SURN = ['Reddy', 'Rao', 'Sharma', 'Naidu', 'Varma', 'Iyer', 'Kumar', 'Goud', 'Chowdary', 'Menon', 'Murthy', 'Joshi', 'Prasad', 'Pillai', 'Shetty', 'Kulkarni', 'Nair', 'Bhat'];
const INIT_M = ['Madhava Dasa', 'Gaura Hari Dasa', 'Keshava Dasa', 'Nitai Prana Dasa', 'Govinda Charan Dasa', 'Achyuta Dasa', 'Damodara Dasa', 'Murari Dasa'];
const INIT_F = ['Radhika Devi Dasi', 'Vrinda Devi Dasi', 'Lalita Devi Dasi', 'Tulasi Devi Dasi', 'Yamuna Devi Dasi', 'Gopika Devi Dasi'];

const EXP = [
  'Chanting felt peaceful in the early morning.', 'Attended the full Bhagavatam class and took notes.', 'Busy day at work but finished rounds before dinner.',
  'Felt more focused after waking up early.', 'Enjoyed the kirtan at the temple.', 'Read a chapter with my family in the evening.',
];
const CHAL = ['Office meeting ran late, so evening rounds were rushed.', 'Woke up late after travel.', 'Felt sleepy during morning japa.', 'Hard to find quiet time for reading.', 'Children were unwell; schedule was disturbed.'];
const GUIDE = [
  'How can I stay attentive while chanting when I am tired?', 'I keep missing Mangala Arati on weekdays. Any suggestions?', 'Could you suggest a reading plan for Bhagavad Gita?',
  'My rounds are slipping late into the night. How do others manage with office hours?', 'I would like to discuss balancing family duties with sadhana.',
];
const PLAN = ['Sleep by 10 PM to wake up for Mangala Arati.', 'Finish 8 rounds before leaving for work.', 'Keep phone away during japa.', 'Read 20 minutes after breakfast.'];
const ENC = [
  'Wonderful to see your consistency this month. Keep it up!', 'Your early-morning chanting has really improved. Very inspiring.',
  'Thank you for attending Bhagavatam class so regularly.', 'Missed seeing you at Mangala Arati this week. Hope all is well; do reach out anytime.',
  'Try chanting a few rounds on the way to work; many in our group find it helps.', 'Your reading hours are a great example for the group.',
];

interface Arch { sub: number; ma: number; sb: number; wake: number; wakeSd: number; bed: number; rounds: number; early: number; late: number; read: number; guide: number }
const ARCH: Record<string, Arch> = {
  consistent: { sub: 0.97, ma: 0.9, sb: 0.88, wake: 255, wakeSd: 12, bed: 1290, rounds: 16, early: 0.85, late: 0.02, read: 95, guide: 0.01 },
  improving: { sub: 0.9, ma: 0.35, sb: 0.55, wake: 330, wakeSd: 25, bed: 1350, rounds: 11, early: 0.3, late: 0.25, read: 40, guide: 0.04 },
  declining: { sub: 0.9, ma: 0.85, sb: 0.85, wake: 270, wakeSd: 20, bed: 1300, rounds: 16, early: 0.8, late: 0.05, read: 90, guide: 0.03 },
  irregularMA: { sub: 0.92, ma: 0.45, sb: 0.7, wake: 300, wakeSd: 45, bed: 1320, rounds: 16, early: 0.6, late: 0.08, read: 70, guide: 0.02 },
  missing: { sub: 0.62, ma: 0.5, sb: 0.5, wake: 315, wakeSd: 30, bed: 1340, rounds: 14, early: 0.5, late: 0.15, read: 50, guide: 0.02 },
  reader: { sub: 0.95, ma: 0.75, sb: 0.9, wake: 270, wakeSd: 15, bed: 1290, rounds: 16, early: 0.7, late: 0.05, read: 175, guide: 0.01 },
  extra: { sub: 0.96, ma: 0.85, sb: 0.8, wake: 240, wakeSd: 12, bed: 1280, rounds: 24, early: 0.7, late: 0.05, read: 80, guide: 0.01 },
  late: { sub: 0.88, ma: 0.15, sb: 0.35, wake: 390, wakeSd: 25, bed: 1410, rounds: 15, early: 0.15, late: 0.45, read: 45, guide: 0.03 },
  guidance: { sub: 0.85, ma: 0.55, sb: 0.6, wake: 320, wakeSd: 30, bed: 1340, rounds: 13, early: 0.45, late: 0.2, read: 55, guide: 0.18 },
  steady: { sub: 0.93, ma: 0.7, sb: 0.75, wake: 285, wakeSd: 20, bed: 1310, rounds: 16, early: 0.65, late: 0.06, read: 75, guide: 0.02 },
};
const DEV_ARCHS = ['consistent', 'improving', 'irregularMA', 'missing', 'reader', 'extra', 'late', 'declining', 'guidance', 'steady'];

export const DEMO = { admin: 'u_admin', president: 'u_p1', leader: 'u_l1', devotee: 'u_d1' };

export function seed(): DB {
  const rnd = mulberry32(108);
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
  const gauss = () => { let u = 0; for (let i = 0; i < 6; i++) u += rnd(); return u - 3; };
  const today = todayISO();
  const start = addDays(today, -90);
  const used = new Set<string>();
  let devNo = 1001;

  const users: User[] = [];
  // Demo Guru Maharaj names are placeholders, not real people.
  const GURUS = ['Demo Guru Maharaj A', 'Demo Guru Maharaj B', 'Demo Guru Maharaj C'];
  const initiate = (u: User, initiatedName: string) => { u.isInitiated = true; u.initiatedName = initiatedName; u.deekshaGuru = pick(GURUS); };
  const groups: Group[] = [];
  const mk = (id: string, role: Role, templeId: string | null, leaderId: string | null, groupId: string | null, arch: string, opts: Partial<User> = {}): User => {
    let first = '', last = '', female = rnd() < 0.5;
    do { female = rnd() < 0.5; first = female ? pick(FEMALE) : pick(MALE); last = pick(SURN); } while (used.has(first + last));
    used.add(first + last);
    const u: User = {
      id, devoteeId: 'SS-' + devNo++, name: first + ' ' + last, email: (first + '.' + last).toLowerCase().replace(/\s/g, '') + '@example.org',
      mobile: '+91 9' + String(Math.floor(rnd() * 1e9)).padStart(9, '0').replace(/(\d{4})(\d{5})/, '$1 $2'),
      templeId, leaderId, role, groupId, joined: addDays(today, -400 - Math.floor(rnd() * 900)), startDate: addDays(start, -Math.floor(rnd() * 120)),
      targets: { rounds: 16, readMin: 120 }, active: true, archetype: arch, hue: Math.floor(rnd() * 360),
      prefs: { reminder: '20:30', weekly: true, monthly: true, lang: 'en' }, isInitiated: false, ...opts,
    };
    if ((role === 'leader' || role === 'senior' || role === 'president') && rnd() < 0.75) initiate(u, female ? pick(INIT_F) : pick(INIT_M));
    users.push(u);
    return u;
  };

  const temples: Temple[] = [
    { id: 't1', name: 'Miyapur Temple', city: 'Hyderabad', tz: 'Asia/Kolkata', presidentId: 'u_p1', backfillDays: 2, green: 75, amber: 50, reminder: '20:30', active: true, created: '2025-06-01' },
    { id: 't2', name: 'Kondapur Temple', city: 'Hyderabad', tz: 'Asia/Kolkata', presidentId: 'u_p2', backfillDays: 1, green: 75, amber: 50, reminder: '21:00', active: true, created: '2025-09-15' },
  ];
  const AREAS: Record<string, string[]> = { t1: ['Chandanagar', 'Madinaguda', 'Nizampet', 'Bachupally'], t2: ['Kothaguda', 'Hafeezpet', 'Gachibowli', 'Kukatpally'] };

  mk('u_admin', 'admin', null, null, null, 'consistent', { name: 'Kiran Joshi', email: 'admin@example.org', devoteeId: 'SS-0001' });
  let dn = 1;
  for (const t of temples) {
    const tn = t.id.slice(1);
    const pres = mk('u_p' + tn, 'president', t.id, null, null, 'consistent');
    for (let s = 1; s <= 2; s++) {
      const sid = `u_s${tn}${s}`;
      mk(sid, 'senior', t.id, pres.id, null, 'extra');
      for (let l = 1; l <= 2; l++) {
        const li = (s - 1) * 2 + l;
        const lid = t.id === 't1' && li === 1 ? 'u_l1' : `u_l${tn}${li}`;
        const gid = `g_${t.id}_${li}`;
        groups.push({ id: gid, templeId: t.id, name: AREAS[t.id][li - 1] + ' Sanga', leaderId: lid });
        mk(lid, 'leader', t.id, sid, gid, li % 2 ? 'consistent' : 'reader');
        for (let d = 1; d <= 5; d++) {
          let id = `u_d${t.id}_${li}_${d}`;
          let arch = DEV_ARCHS[(dn++) % DEV_ARCHS.length];
          let role: Role = 'devotee';
          if (t.id === 't1' && li === 1 && d === 1) { id = DEMO.devotee; arch = 'improving'; }
          if (t.id === 't1' && li === 1 && d === 2) { role = 'leader'; arch = 'steady'; }
          const u = mk(id, role, t.id, lid, gid, arch);
          if (id === DEMO.devotee) { u.name = 'Ananya Reddy'; u.email = 'ananya.reddy@example.org'; }
          if (role === 'leader') {
            for (let k = 1; k <= 2; k++) mk(`u_sub_${k}`, 'devotee', t.id, u.id, gid, k === 1 ? 'guidance' : 'extra');
          }
        }
      }
    }
  }
  const lead = users.find(u => u.id === DEMO.leader)!; lead.name = 'Mahesh Varma'; initiate(lead, 'Madhava Dasa');
  const pres1 = users.find(u => u.id === DEMO.president)!; pres1.name = 'Raghunath Rao'; initiate(pres1, 'Rasika Govinda Dasa');
  const demoDev = users.find(u => u.id === DEMO.devotee)!; demoDev.startDate = addDays(start, -30); demoDev.joined = '2024-03-10';

  // Scoring rules: Miyapur changed its additional-round bonus at the start of last month, to demonstrate rule versioning.
  const base = { mangala: 24, sb: 8, w1: 3, w2: 2, w3: 1, w4: 0, scoreAfter9: false, chantMax: 48, readMax: 20, chantTarget: 16, readTarget: 120, bonusMax: 16, createdAt: '2026-01-01T00:00:00.000Z' };
  const rules: RuleVersion[] = [
    { ...base, id: 'r_t1_v1', templeId: 't1', effectiveFrom: '2026-01-01', bonusPerRound: 0.5, createdBy: 'u_p1' },
    { ...base, id: 'r_t1_v2', templeId: 't1', effectiveFrom: prevMonth(today), bonusPerRound: 1, createdBy: 'u_p1', createdAt: new Date(prevMonth(today) + 'T04:00:00Z').toISOString() },
    { ...base, id: 'r_t2_v1', templeId: 't2', effectiveFrom: '2026-01-01', bonusPerRound: 1, createdBy: 'u_p2' },
  ];

  const entries: Record<string, Entry> = {};
  const nowMin = toMin(nowHM()) || 600;
  const stampAt = (date: string, min: number) => new Date(`${date}T${fromMin(min)}:00+05:30`).getTime();
  const actId = () => 'a_' + Math.floor(rnd() * 1e9).toString(36);

  for (const u of users) {
    if (u.role === 'admin') continue;
    const A = ARCH[u.archetype] || ARCH.steady;
    let gapLeft = 0;
    for (let i = 0; i <= 90; i++) {
      const date = addDays(start, i);
      const p = i / 90;
      const isToday = date === today;
      if (date < u.startDate) continue;
      // submission behaviour
      if (gapLeft > 0) { gapLeft--; continue; }
      if (u.archetype === 'missing' && rnd() < 0.05) { gapLeft = 2 + Math.floor(rnd() * 4); continue; }
      if (!isToday && rnd() > A.sub) continue;
      let ma = A.ma, rounds = A.rounds, early = A.early, wake = A.wake, read = A.read, sbp = A.sb;
      if (u.archetype === 'improving') { ma = 0.25 + 0.6 * p; rounds = 9 + 7.5 * p; early = 0.25 + 0.55 * p; wake = 345 - 80 * p; read = 35 + 70 * p; sbp = 0.5 + 0.35 * p; }
      if (u.archetype === 'declining') { ma = 0.9 - 0.6 * p; rounds = 16 - 5 * p; early = 0.8 - 0.4 * p; wake = 265 + 70 * p; read = 100 - 55 * p; }
      const weekend = new Date(date + 'T00:00:00Z').getUTCDay() % 6 === 0;
      if (weekend) { ma += 0.08; read += 20; }
      const T = Math.max(0, Math.round(rounds + gauss() * (u.archetype === 'extra' ? 3 : 1.6)));
      const total = u.archetype === 'consistent' || u.archetype === 'reader' ? Math.max(16, T) : T;
      let r1 = Math.min(total, Math.round(total * Math.min(1, Math.max(0, early + gauss() * 0.12))));
      let rest = total - r1;
      let r4 = Math.min(rest, Math.round(rest * Math.min(1, A.late * 1.6 + gauss() * 0.1)));
      if (r4 < 0) r4 = 0;
      rest -= r4;
      let r2 = Math.round(rest * (0.4 + rnd() * 0.4));
      let r3 = rest - r2;
      const wakeM = Math.round(wake + gauss() * A.wakeSd);
      const bedM = Math.round(A.bed + gauss() * 25);
      const lastWin = r4 ? 3 : r3 ? 2 : r2 ? 1 : 0;
      const lastRoundM = [360 + rnd() * 230, 760 + rnd() * 300, 1110 + rnd() * 140, 1270 + rnd() * 90][lastWin];
      const readMin = Math.max(0, Math.round((read + gauss() * 22) / 5) * 5);
      const acts: Activity[] = [];
      if (readMin > 0) {
        const parts = readMin > 90 ? 3 : readMin > 40 ? 2 : 1;
        let left = readMin;
        const names = u.archetype === 'reader' ? ['Srimad Bhagavatam', 'Chaitanya Charitamrita', 'Srila Prabhupada Lectures'] : ['Bhagavad Gita', 'Srila Prabhupada Lectures', 'Srimad Bhagavatam', 'Srila Prabhupada Lilamrita'];
        for (let k = 0; k < parts; k++) {
          const m = k === parts - 1 ? left : Math.round(left / (parts - k) / 5) * 5;
          left -= m;
          const name = names[(k + i) % names.length];
          acts.push({ id: actId(), type: name.includes('Lectures') ? 'Hearing' : 'Reading', name, min: m, notes: '' });
        }
      }
      const sbAtt = rnd() < sbp;
      if (sbAtt && rnd() < 0.3) acts.push({ id: actId(), type: 'Class', name: 'Temple Class', min: 45, notes: '' });
      const refl = { exp: '', chal: '', refl: '', guide: '', plan: '' };
      if (rnd() < 0.12) refl.exp = pick(EXP);
      if (rnd() < 0.08) refl.chal = pick(CHAL);
      if (rnd() < A.guide) { refl.guide = pick(GUIDE); refl.plan = pick(PLAN); }
      const e: Entry = {
        uid: u.id, date, status: 'submitted', wake: fromMin(wakeM), mangala: rnd() < Math.min(0.97, ma), sb: sbAtt, bed: fromMin(bedM),
        r: [r1, r2, r3, r4], lastRound: total ? fromMin(lastRoundM) : '', acts, refl, savedAt: '', version: 1,
      };
      if (!e.mangala && wakeM < 270 && rnd() < 0.5) e.mangala = true;
      // submission timestamp: usually same night, sometimes next morning (late)
      const lateSub = rnd() < 0.1;
      let ts = lateSub ? stampAt(addDays(date, 1), 400 + rnd() * 300) : stampAt(date, Math.max(lastRoundM + 10, 1230) + rnd() * 60);
      if (isToday) {
        // today: some have already submitted, some have a draft, others not yet
        if (u.id === DEMO.devotee) continue;
        const roll = rnd();
        const dayFrac = Math.min(1, nowMin / 1320);
        if (roll < 0.15 + 0.45 * dayFrac) { ts = Date.now() - (5 + rnd() * 90) * 60000; e.r = [Math.min(16, r1 + r2), 0, 0, 0]; e.bed = ''; }
        else if (roll < 0.72) { e.status = 'draft'; e.bed = ''; e.r = [r1, 0, 0, 0]; e.acts = acts.slice(0, 1); }
        else continue;
      }
      if (e.status === 'submitted') {
        e.submittedAt = new Date(Math.min(ts, Date.now() - 60000)).toISOString();
        e.submittedBy = u.id;
        e.savedAt = e.submittedAt;
        e.score = computeScore(e, ruleFor(rules, u.templeId, date));
      } else e.savedAt = new Date(Date.now() - 3600000).toISOString();
      entries[ekey(u.id, date)] = e;
    }
  }
  // Demo devotee: an approved correction (version 2) 20 days ago, preserving the original
  const ck = ekey(DEMO.devotee, addDays(today, -20));
  if (entries[ck]) {
    const orig = entries[ck];
    const { history: _h, ...snap } = orig;
    const fixed: Entry = { ...orig, r: [orig.r[0] + 4, orig.r[1], orig.r[2], orig.r[3]], version: 2 };
    fixed.score = computeScore(fixed, ruleFor(rules, 't1', fixed.date));
    fixed.history = [{ version: 1, entry: snap, replacedAt: new Date(Date.parse(orig.submittedAt!) + 86400000).toISOString(), by: DEMO.leader, reason: 'Entered 4 early rounds in the wrong time slot (counted as zero).' }];
    entries[ck] = fixed;
  }
  // make sure the demo devotee has a draft-free yesterday submission
  const yk = ekey(DEMO.devotee, addDays(today, -1));
  if (!entries[yk]) {
    const e: Entry = { uid: DEMO.devotee, date: addDays(today, -1), status: 'submitted', wake: '04:35', mangala: true, sb: true, bed: '21:50', r: [12, 2, 2, 0], lastRound: '19:20',
      acts: [{ id: 'a_y1', type: 'Reading', name: 'Bhagavad Gita', min: 40, notes: 'Chapter 2' }, { id: 'a_y2', type: 'Hearing', name: 'Srila Prabhupada Lectures', min: 35, notes: '' }],
      refl: { exp: 'Felt more focused after waking up early.', chal: '', refl: '', guide: '', plan: '' }, savedAt: '', version: 1 };
    e.submittedAt = new Date(stampAt(e.date, 1290)).toISOString(); e.submittedBy = DEMO.devotee; e.savedAt = e.submittedAt;
    e.score = computeScore(e, ruleFor(rules, 't1', e.date));
    entries[yk] = e;
  }

  // Leader feedback
  const feedback: Feedback[] = [];
  const notifs: Notif[] = [];
  let fid = 1;
  const note = (uid: string, at: string, kind: string, text: string, read = true, link?: string) => notifs.push({ id: 'n' + notifs.length, uid, at, kind, text, read, link });
  for (const L of users.filter(u => ['leader', 'senior', 'president'].includes(u.role))) {
    const reports = users.filter(u => u.leaderId === L.id);
    for (const d of reports) {
      // replies to guidance requests
      const reqs = Object.values(entries).filter(e => e.uid === d.id && e.refl.guide).sort((a, b) => (a.date < b.date ? 1 : -1));
      reqs.forEach((e, idx) => {
        const at = new Date(Date.parse(e.submittedAt || e.savedAt) + 3600000 * 2).toISOString();
        note(L.id, e.submittedAt || e.savedAt, 'guidance-request', `${d.name} asked for guidance (${e.date}).`, idx > 0, 'guidance');
        if (idx === 0 && d.id === 'u_sub_1') return; // leave one unanswered for demo
        if (rnd() < 0.7 || idx === 0) {
          feedback.push({ id: 'f' + fid++, from: L.id, to: d.id, at, kind: 'guidance', text: 'Thank you for sharing this. ' + pick(['Let us speak after Sunday program.', 'Try chanting 4 rounds right after waking, before checking your phone.', 'Many devotees find a fixed reading slot after breakfast helps.', 'Do not be discouraged; small steady steps matter most.']) });
          note(d.id, at, 'guidance', `${L.initiatedName || L.name} replied to your guidance request.`, true, 'guidance');
        }
      });
      if (rnd() < 0.6) {
        const at = new Date(Date.now() - (2 + rnd() * 50) * 86400000).toISOString();
        feedback.push({ id: 'f' + fid++, from: L.id, to: d.id, at, kind: 'encouragement', text: pick(ENC) });
        note(d.id, at, 'guidance', `New encouragement from ${L.initiatedName || L.name}.`, rnd() < 0.7, 'guidance');
      }
    }
  }
  feedback.push({ id: 'f' + fid++, from: DEMO.leader, to: DEMO.devotee, at: new Date(Date.now() - 2 * 86400000).toISOString(), kind: 'encouragement', text: 'Your early-morning chanting has really improved over the last few weeks. Very inspiring to the whole Sanga!' });
  note(DEMO.devotee, new Date(Date.now() - 2 * 86400000).toISOString(), 'guidance', 'New encouragement from Madhava Dasa.', false, 'guidance');
  for (const u of users) {
    if (u.role === 'admin') continue;
    const ws = addDays(weekStart(today), -7);
    note(u.id, new Date(`${weekStart(today)}T07:00:00+05:30`).toISOString(), 'weekly', `Your weekly summary for ${ws} to ${addDays(ws, 6)} is ready.`, u.id !== DEMO.devotee, 'dashboard');
    note(u.id, new Date(`${monthStart(today)}T07:00:00+05:30`).toISOString(), 'monthly', `Your monthly progress summary for last month is ready.`, true, 'reports');
  }
  note(DEMO.leader, new Date(Date.now() - 6 * 86400000).toISOString(), 'assignment', 'A new devotee was assigned to you: Vaishnavi (pending invite).', true, 'congregation');

  const audit: Audit[] = [];
  const log = (at: string, actor: string, action: string, target: string, detail: string, outcome: 'ok' | 'denied' = 'ok') => audit.push({ id: 'au' + audit.length, at, actor, action, target, outcome, detail });
  log(rules[1].createdAt, 'u_p1', 'scoring_rule.create', 'r_t1_v2', 'Additional round score 0.5 → 1 point per round, effective ' + rules[1].effectiveFrom);
  log(new Date(Date.now() - 40 * 86400000).toISOString(), 'u_admin', 'temple.update', 't2', 'Assigned temple president');
  log(new Date(Date.now() - 19 * 86400000).toISOString(), DEMO.leader, 'correction.approve', ck, 'Correction approved; original version preserved');
  log(new Date(Date.now() - 3 * 86400000).toISOString(), 'u_l12', 'access.read', 'u_dt2_1_1', 'Leader attempted to open a devotee in another temple', 'denied');

  const corrections = [
    { id: 'c1', uid: 'u_sub_1', date: addDays(today, -3), at: new Date(Date.now() - 86400000).toISOString(), reason: 'I attended Mangala Arati but forgot to tick it.', proposed: { mangala: true }, status: 'pending' as const },
    { id: 'c0', uid: DEMO.devotee, date: addDays(today, -20), at: new Date(Date.now() - 20 * 86400000).toISOString(), reason: 'Entered 4 early rounds in the wrong time slot (counted as zero).', proposed: {}, status: 'approved' as const, reviewer: DEMO.leader, reviewedAt: new Date(Date.now() - 19 * 86400000).toISOString() },
  ];
  const sub2 = users.find(u => u.id === 'u_sub_2');
  return {
    version: 4, seededOn: today, temples, users, groups, rules, entries, feedback, notifs, corrections, audit,
    hier: sub2 ? [{ uid: sub2.id, from: 'u_l12', to: 'u_dt1_1_2', at: new Date(Date.now() - 45 * 86400000).toISOString(), by: 'u_p1' }] : [],
    invites: [{ id: 'i1', name: 'Vaishnavi Kulkarni', email: 'vaishnavi.k@example.org', mobile: '+91 98480 11223', isInitiated: false, templeId: 't1', leaderId: DEMO.leader, at: new Date(Date.now() - 6 * 86400000).toISOString(), by: DEMO.leader, status: 'pending' }],
    grants: [],
    signups: [{ id: 'u_signup_1', name: 'Harini Venkatesh', mobile: '9848033445', templeId: 't1', at: new Date(Date.now() - 1 * 86400000).toISOString() }],
    announcements: [
      { id: 'a1', templeId: 't1', author: DEMO.president, title: 'Ekadashi fasting this Friday', text: 'Ekadashi falls on Friday. Please try to chant a few extra rounds, and break the fast after sunrise on Saturday. Evening kirtan starts at 6:30 PM.', important: true, at: new Date(Date.now() - 2 * 86400000).toISOString() },
      { id: 'a0', templeId: 't1', author: DEMO.leader, title: 'Reading circle on Sunday', text: 'We will read Bhagavad Gita chapter 12 together after the Sunday feast. Bring your questions.', important: false, at: new Date(Date.now() - 5 * 86400000).toISOString() },
    ],
  };
}
