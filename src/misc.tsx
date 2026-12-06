import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Entry, User, addDays, dayRange, fmtDay, fmtMonth, fmtStamp, fmtTime, monthEnd, monthStart, prevMonth, sum, avg, ROLE_LABEL, fmtDate, ekey } from './core';
import * as api from './api';
import { DEMO } from './seed';
import { summarize } from './stats';
import { useApp, PageHead, Card, Seg, fmt1, fmt0, fmtPct, Denied, Empty, Lotus, Avatar } from './ui';
import { PasswordCard, PinCard } from './live';

// ---------- export helpers ----------
// The export libraries are loaded on demand so they don't slow down the first page load.
function saveFile(filename: string, data: Blob) {
  const url = URL.createObjectURL(data);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'saved' as const;
}
export interface Table { title: string; meta: string[]; head: string[]; body: (string | number)[][]; foot?: (string | number)[] }
export async function exportXlsx(t: Table, filename: string) {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SadhanaSetu';
  const ws = wb.addWorksheet('Report');
  ws.addRow([t.title]).font = { bold: true, size: 14, color: { argb: 'FF6B1E2E' } };
  t.meta.forEach(m => ws.addRow([m]));
  ws.addRow([]);
  const head = ws.addRow(t.head);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF6B1E2E' } }; });
  t.body.forEach(r => ws.addRow(r));
  if (t.foot) ws.addRow(t.foot).font = { bold: true };
  ws.columns.forEach((col, i) => { col.width = Math.max(8, Math.min(40, Math.max(t.head[i]?.length ?? 0, ...t.body.map(r => String(r[i] ?? '').length)) + 2)); });
  const out = await wb.xlsx.writeBuffer();
  return saveFile(filename + '.xlsx', new Blob([out], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
}
export async function exportPdf(t: Table, filename: string) {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([import('jspdf'), import('jspdf-autotable')]);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  doc.setFont('helvetica', 'bold'); doc.setFontSize(15); doc.setTextColor(107, 30, 46);
  doc.text(t.title, 36, 40);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(60, 50, 45);
  t.meta.forEach((m, i) => doc.text(m, 36, 58 + i * 12));
  autoTable(doc, {
    startY: 64 + t.meta.length * 12, head: [t.head], body: t.body.map(r => r.map(String)), foot: t.foot ? [t.foot.map(String)] : undefined,
    styles: { fontSize: 7.5, cellPadding: 3, lineColor: [225, 214, 196], lineWidth: 0.4 }, headStyles: { fillColor: [107, 30, 46], textColor: 255 },
    footStyles: { fillColor: [251, 236, 214], textColor: [60, 40, 30], fontStyle: 'bold' }, alternateRowStyles: { fillColor: [253, 250, 244] }, margin: { left: 36, right: 36 },
  });
  const pages = doc.getNumberOfPages();
  for (let i = 1; i <= pages; i++) { doc.setPage(i); doc.setFontSize(7.5); doc.setTextColor(140); doc.text(`SadhanaSetu · generated ${new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} · page ${i} of ${pages} · confidential`, 36, doc.internal.pageSize.getHeight() - 18); }
  return saveFile(filename + '.pdf', doc.output('blob'));
}

export function ExportButtons({ table, filename }: { table: Table; filename: string }) {
  const { toast, me } = useApp();
  const [busy, setBusy] = useState('');
  const run = async (kind: 'pdf' | 'xlsx') => {
    setBusy(kind);
    try {
      const r = kind === 'pdf' ? await exportPdf(table, filename) : await exportXlsx(table, filename);
      api.logEvent(me.id, 'report.export', filename, kind.toUpperCase());
      toast(`${kind === 'pdf' ? 'PDF' : 'Excel'} file saved`); void r;
    } catch (e) { toast((e as Error).message, 'err'); }
    setBusy('');
  };
  return (
    <div className="row gap">
      <button className="btn ghost sm" disabled={!!busy} onClick={() => run('pdf')}>{busy === 'pdf' ? 'Preparing…' : 'Export PDF'}</button>
      <button className="btn ghost sm" disabled={!!busy} onClick={() => run('xlsx')}>{busy === 'xlsx' ? 'Preparing…' : 'Export Excel'}</button>
    </div>
  );
}

// ---------- reports ----------
export function ReportsPage() {
  const { me, today, rev, openRecord } = useApp();
  const people = me.role === 'admin' ? [] : [me, ...api.visibleDevotees(me.id)];
  const [uid, setUid] = useState(me.id);
  const [month, setMonth] = useState(monthStart(today));
  const [kind, setKind] = useState<'monthly' | 'yearly' | 'group'>('monthly');
  const months = Array.from({ length: 6 }, (_, i) => { let m = monthStart(today); for (let k = 0; k < i; k++) m = prevMonth(m); return m; });
  if (me.role === 'admin') return <div className="page"><PageHead title="Reports" /><Denied why="Administrators can't export individual Sadhana reports" /></div>;
  const u = api.userById(uid)!;
  const temple = api.templeById(u.templeId)!;
  const leader = api.userById(u.leaderId);
  let entries: Entry[];
  try { entries = api.getEntries(me.id, uid, today.slice(0, 4) + '-01-01', today); } catch (e) { return <Denied why={(e as Error).message} />; }
  const map = new Map(entries.map(e => [e.date, e]));
  const mEnd = monthEnd(month) > today ? today : monthEnd(month);
  const days = dayRange(month, monthEnd(month));
  const ms = summarize(entries, month, mEnd, u);
  const canRefl = api.canSeeReflection(me.id, uid);

  const head = ['Date', 'Wake', 'MA', 'SB', '<10 AM', '10–6', '6–9', '>9 PM', 'Rounds', 'Japa pts', 'Last round', 'Reading / hearing', 'Min', 'Read pts', 'Bed', 'Total', 'Extra'];
  const body = days.map(d => {
    const e = map.get(d);
    if (!e || e.status !== 'submitted') return [fmtDay(d), d > today ? '' : e ? 'Draft' : 'Not submitted', '', '', '', '', '', '', '', '', '', '', '', '', '', '', ''];
    const s = e.score!;
    return [fmtDay(d), fmtTime(e.wake), s.mangala, s.sb, e.r[0], e.r[1], e.r[2], e.r[3], s.rounds, fmt1(s.chant), fmtTime(e.lastRound), e.acts.map(a => a.name).join('; '), s.readMin + s.hearMin, fmt1(s.read), fmtTime(e.bed), fmt1(s.total), s.bonus ? fmt1(s.bonus) : ''];
  });
  const sc = entries.filter(e => e.status === 'submitted' && e.date >= month && e.date <= mEnd).map(e => e.score!);
  const foot = ['Monthly average', '', fmt1(avg(sc.map(s => s.mangala))), fmt1(avg(sc.map(s => s.sb))), '', '', '', '', fmt1(avg(sc.map(s => s.rounds))), fmt1(avg(sc.map(s => s.chant))), '', '', fmt0(avg(sc.map(s => s.readMin + s.hearMin))), fmt1(avg(sc.map(s => s.read))), '', fmt1(avg(sc.map(s => s.total))), fmt1(avg(sc.map(s => s.bonus)))];
  const monthTable: Table = { title: `Monthly Sadhana chart · ${fmtMonth(month)}`, meta: [`Devotee: ${api.fullName(u)} (${u.devoteeId})`, `Temple: ${temple.name} · Reporting leader: ${api.fullName(leader)}`, `Submitted ${ms.submitted} of ${ms.days} days (${fmtPct(ms.completion)}) · Monthly average ${fmt1(ms.avgScore)} / 100`], head, body, foot };

  const yMonths: string[] = []; for (let m = today.slice(0, 4) + '-01-01'; m <= today; m = monthEnd(m) >= today ? '9999' : addDays(monthEnd(m), 1)) yMonths.push(m);
  const yHead = ['Month', 'Days submitted', 'Completion', 'Average score', 'Average extra', 'Rounds', 'Rounds a day', 'MA', 'SB', 'Reading/hearing hours'];
  const yBody = yMonths.map(m => { const s = summarize(entries, m, monthEnd(m) > today ? today : monthEnd(m), u); return s.submitted ? [fmtMonth(m), `${s.submitted} / ${s.days}`, fmtPct(s.completion), fmt1(s.avgScore), fmt1(s.avgBonus), s.rounds, fmt1(s.avgRounds), fmtPct(s.maPct), fmtPct(s.sbPct), fmt1((s.readMin + s.hearMin) / 60)] : [fmtMonth(m), 'No records', '', '', '', '', '', '', '', '']; });
  const yearTable: Table = { title: `Yearly Sadhana summary · ${today.slice(0, 4)}`, meta: [`Devotee: ${api.fullName(u)} (${u.devoteeId})`, `Temple: ${temple.name} · Reporting leader: ${api.fullName(leader)}`], head: yHead, body: yBody };

  const team = people.filter(p => p.id !== me.id);
  const groupTable: Table | null = team.length ? (() => {
    const m = api.entriesFor(me.id, team.map(t => t.id), month, mEnd);
    const b = team.filter(t => m.has(t.id)).map(t => { const s = summarize(m.get(t.id)!, month, mEnd, t); return [t.name, api.displayName(api.userById(t.leaderId)), api.groupById(t.groupId)?.name || '', `${s.submitted} / ${s.days}`, fmtPct(s.completion), fmt1(s.avgScore), fmt1(s.avgBonus), fmt1(s.avgRounds), fmtPct(s.maPct), fmtPct(s.sbPct), fmt0(s.avgReadMin)]; });
    return { title: `Congregation summary · ${fmtMonth(month)}`, meta: [`Prepared for ${api.fullName(me)} (${ROLE_LABEL[me.role]}) · ${api.templeById(me.templeId)?.name}`, `Includes only devotees in your authorized reporting line (${b.length}).`], head: ['Devotee', 'Leader', 'Group', 'Submitted', 'Completion', 'Avg score', 'Avg extra', 'Rounds/day', 'MA', 'SB', 'Read min/day'], body: b };
  })() : null;

  const table = kind === 'monthly' ? monthTable : kind === 'yearly' ? yearTable : groupTable!;
  const fname = `sadhana-${kind}-${kind === 'group' ? 'congregation' : u.name.toLowerCase().replace(/\s+/g, '-')}-${kind === 'yearly' ? today.slice(0, 4) : month.slice(0, 7)}`;
  return (
    <div className="page">
      <PageHead eyebrow="Historical reports" title="Reports and exports" sub="The digital monthly Sadhana chart, a yearly summary and, for leaders, a congregation summary. Exports follow the same access rules as the screens." />
      <Card>
        <div className="report-ctl">
          <Seg label="Report" value={kind} onChange={setKind} options={[{ v: 'monthly', l: 'Monthly chart' }, { v: 'yearly', l: 'Yearly summary' }, ...(team.length ? [{ v: 'group' as const, l: 'Congregation' }] : [])]} />
          {kind !== 'group' && people.length > 1 && <label className="inline-f">Devotee <select id="rep-u" value={uid} onChange={e => setUid(e.target.value)}>{people.map(p => <option key={p.id} value={p.id}>{p.id === me.id ? 'Me · ' : ''}{p.name}</option>)}</select></label>}
          {kind !== 'yearly' && <label className="inline-f">Month <select id="rep-m" value={month} onChange={e => setMonth(e.target.value)}>{months.map(m => <option key={m} value={m}>{fmtMonth(m)}</option>)}</select></label>}
          <ExportButtons table={table} filename={fname} />
        </div>
      </Card>
      <div className="paper">
        <div className="paper-h">
          <Lotus size={36} />
          <div><h2>{table.title}</h2>{table.meta.map(m => <div key={m} className="small">{m}</div>)}</div>
        </div>
        <div className="tbl-wrap">
          <table className="tbl paper-t">
            <thead><tr>{table.head.map(h => <th key={h}>{h}</th>)}</tr></thead>
            <tbody>{table.body.map((r, i) => (
              <tr key={i} className={kind === 'monthly' && r[1] === 'Not submitted' ? 'missing-row' : kind === 'monthly' ? 'clickable' : ''} onClick={() => kind === 'monthly' && map.get(days[i]) && openRecord(uid, days[i])}>
                {kind === 'monthly' && (r[1] === 'Not submitted' || r[1] === 'Draft') ? <><td>{r[0]}</td><td colSpan={16} className="faint">{r[1]}</td></> : r.map((c, k) => <td key={k} className={typeof c === 'number' || /^[\d.]+$/.test(String(c)) ? 'num' : k === 11 ? 'small wrap' : ''}>{c}</td>)}
              </tr>
            ))}</tbody>
            {table.foot && <tfoot><tr>{table.foot.map((c, k) => <td key={k} className={k > 0 ? 'num' : ''}>{c}</td>)}</tr></tfoot>}
          </table>
        </div>
        {kind === 'monthly' && <p className="small faint">MA = Mangala Arati, SB = Srimad Bhagavatam class (points). Rounds are actual rounds per time period. Extra = additional practice score, kept separate from the standard total. {canRefl ? '' : 'Reflections are not included in reports.'}</p>}
      </div>
      {void rev}
    </div>
  );
}

// ---------- notifications ----------
export function NotificationsPage() {
  const { me, go, today, toast, rev } = useApp();
  const list = api.notifications(me.id);
  const te = me.role !== 'admin' ? api.getEntry(me.id, me.id, today) : undefined;
  const ic: Record<string, string> = { submitted: '✓', guidance: '✉', 'guidance-request': '?', weekly: '▦', monthly: '▤', assignment: '+', correction: '✎', reminder: '⏰' };
  return (
    <div className="page narrow">
      <PageHead eyebrow="In-app" title="Notifications" actions={<button className="btn ghost sm" onClick={() => { api.markRead(me.id); toast('All marked as read'); }}>Mark all read</button>} />
      {me.role !== 'admin' && te?.status !== 'submitted' && (
        <div className="notif reminder"><span className="n-ic">⏰</span><div><b>{te ? 'Your draft for today is waiting' : 'Daily reminder: record today’s Sadhana'}</b><div className="small faint">Reminder set for {fmtTime(me.prefs.reminder)}</div></div><button className="btn primary sm" onClick={() => go('entry')}>Open</button></div>
      )}
      <Card>
        <ul className="notifs">
          {list.slice(0, 60).map(n => (
            <li key={n.id} className={n.read ? '' : 'unread'}>
              <button onClick={() => { api.markRead(me.id, n.id); n.link && go(n.link as never); }}>
                <span className="n-ic" aria-hidden="true">{ic[n.kind] || '•'}</span>
                <div><div>{n.text}</div><div className="small faint">{fmtStamp(n.at)}</div></div>
                {!n.read && <span className="unread-dot" aria-label="Unread" />}
              </button>
            </li>
          ))}
        </ul>
        {!list.length && <Empty title="No notifications" />}
      </Card>
      <Card title="Notification preferences">
        <div className="grid2">
          <div className="field"><label htmlFor="np-rem">Daily reminder time</label><input id="np-rem" type="time" value={me.prefs.reminder} onChange={e => api.updatePrefs(me.id, { reminder: e.target.value })} /></div>
          <div className="field"><div className="lbl">Summaries</div>
            <label className="check"><input type="checkbox" id="np-w" checked={me.prefs.weekly} onChange={e => api.updatePrefs(me.id, { weekly: e.target.checked })} /> Weekly personal summary</label>
            <label className="check"><input type="checkbox" id="np-m" checked={me.prefs.monthly} onChange={e => api.updatePrefs(me.id, { monthly: e.target.checked })} /> Monthly progress summary</label>
          </div>
        </div>
        <div className="lbl">Channels</div>
        <div className="chans"><span className="pill p-sub">In-app · on</span><span className="pill p-missing">WhatsApp · planned</span><span className="pill p-missing">Email · planned</span><span className="pill p-missing">Phone push · planned</span></div>
      </Card>
      {void rev}
    </div>
  );
}

// ---------- profile ----------
const GENDER: Record<string, string> = { male: 'Male', female: 'Female' };
export function ProfilePage({ onLogout }: { onLogout: () => void }) {
  const { me, toast, rev, params } = useApp();
  const [t, setT] = useState(me.targets);
  const [editing, setEditing] = useState(params.edit === '1');
  const pending = api.isPending(me);
  const temple = api.templeById(me.templeId);
  const asked = api.templeById(me.requestedTempleId);
  const leader = api.userById(me.leaderId);
  const done = api.profileCompletion(me);
  const answered = me.initiationAnswered !== false;
  const rows: [string, React.ReactNode][] = [
    ['Devotee ID', me.devoteeId], ['Original (legal) name', me.name], ['Initiated devotee', answered ? (me.isInitiated ? 'Yes' : 'No') : '—'],
    ...(me.isInitiated ? [['Initiated name', me.initiatedName || '—'], ['Guru Maharaj (Deeksha Guru)', me.deekshaGuru || '—']] as [string, React.ReactNode][] : []),
    ['Gender', me.gender ? GENDER[me.gender] : '—'], ['Date of birth', me.birthDate ? fmtDate(me.birthDate, true) : '—'], ['Area or locality', me.locality || '—'], ['Occupation', me.occupation || '—'],
    ['Email', me.email || '—'], ['Mobile', me.mobile || '—'],
    ...(pending ? [['Temple', `${asked?.name || '—'} (waiting for approval)`]] as [string, React.ReactNode][] : [
      ['Temple', temple?.name || 'Platform'], ['Reporting leader', leader ? api.fullName(leader) : '—'], ['Role', ROLE_LABEL[me.role]],
      ['Congregation group', api.groupById(me.groupId)?.name || '—'], ['Date of joining', fmtDate(me.joined, true)], ['Tracking since', fmtDate(me.startDate, true)], ['Status', me.active ? 'Active' : 'Inactive'],
    ] as [string, React.ReactNode][]),
  ];
  return (
    <div className="page narrow">
      <div className="dev-head"><Avatar u={me} size={64} /><div><div className="eyebrow">My profile</div><h1>{api.fullName(me)}</h1><p className="sub">{pending ? 'Waiting for approval' : ROLE_LABEL[me.role]}{temple ? ' · ' + temple.name : asked ? ' · ' + asked.name : ''}</p></div></div>
      {me.role !== 'admin' && (
        <Card title="Profile completion" sub={done.pct < 100 ? `Still to fill in: ${done.missing.join(', ')}.` : 'Thank you, your profile is complete.'}>
          <div className="completion">
            <div className="meter-track" role="progressbar" aria-valuenow={done.pct} aria-valuemin={0} aria-valuemax={100} aria-label="Profile completion"><div className="meter-fill" style={{ width: done.pct + '%', background: done.pct >= 75 ? 'var(--green)' : 'var(--saffron)' }} /></div>
            <b id="profile-done">{done.pct}%</b>
            {!editing && done.pct < 100 && <button className="btn primary sm" onClick={() => setEditing(true)}>Complete now</button>}
          </div>
        </Card>
      )}
      {editing
        ? <ProfileEditor me={me} onDone={(saved) => { setEditing(false); if (saved) toast('Profile saved'); }} />
        : <Card title="Details" actions={<button className="btn ghost sm" id="profile-edit" onClick={() => setEditing(true)}>Edit my details</button>}><dl className="details">{rows.map(([k, v]) => <React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>)}</dl></Card>}
      {me.role !== 'admin' && !pending && (
        <Card title="Personal targets" sub="Used for your target achievement and insights. Scoring follows your temple's rules.">
          <div className="grid2">
            <div className="field"><label htmlFor="pt-r">Chanting rounds a day</label><input id="pt-r" type="number" min={1} max={64} value={t.rounds} onChange={e => setT({ ...t, rounds: Number(e.target.value) })} /></div>
            <div className="field"><label htmlFor="pt-m">Reading and hearing minutes a day</label><input id="pt-m" type="number" min={5} step={5} value={t.readMin} onChange={e => setT({ ...t, readMin: Number(e.target.value) })} /></div>
          </div>
          <div className="row end"><button className="btn primary" onClick={() => { api.updateTargets(me.id, t.rounds, t.readMin); toast('Targets updated'); }}>Save targets</button></div>
        </Card>
      )}
      <Card title="Language">
        <div className="field"><label htmlFor="pf-lang">Display language</label>
          <select id="pf-lang" value={me.prefs.lang} onChange={e => api.updatePrefs(me.id, { lang: e.target.value as 'en' })}><option value="en">English</option><option value="te" disabled>తెలుగు (Telugu) · coming soon</option><option value="hi" disabled>हिन्दी (Hindi) · coming soon</option></select></div>
      </Card>
      {api.isLive() && <PinCard />}
      {api.isLive() && <PasswordCard />}
      <Card title="Privacy">
        <ul className="privacy-list">
          <li>Your Sadhana records are visible only to you, your reporting leaders and your temple president. They are never shown publicly or to other devotees.</li>
          <li>Reflections and guidance requests are visible only to you and your direct reporting leader.</li>
          <li>Platform administrators can't see individual records unless a time-limited, audited support request is approved.</li>
          <li>Submitted records are locked. Corrections create a new version and keep the original.</li>
          <li>Your mobile number and email are used only for sign-in and the notifications you choose.</li>
        </ul>
      </Card>
      <div className="row end"><button className="btn" onClick={onLogout}>Sign out</button></div>
      {void rev}
    </div>
  );
}

/** The devotee edits their own details. */
function ProfileEditor({ me, onDone }: { me: User; onDone: (saved: boolean) => void }) {
  const [f, setF] = useState<api.ProfileInput>({
    name: me.name, isInitiated: me.initiationAnswered === false ? null : me.isInitiated, initiatedName: me.initiatedName || '', deekshaGuru: me.deekshaGuru || '',
    gender: me.gender || '', birthDate: me.birthDate || '', locality: me.locality || '', occupation: me.occupation || '',
  });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { ref.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); ref.current?.querySelector('input')?.focus(); }, []);
  const set = <K extends keyof api.ProfileInput>(k: K, v: api.ProfileInput[K]) => setF(x => ({ ...x, [k]: v }));
  const save = async (ev: React.FormEvent) => {
    ev.preventDefault(); setErr('');
    setBusy(true);
    const m = await api.updateMyProfile(me.id, f);
    setBusy(false);
    if (m) { setErr(m); return; }
    onDone(true);
  };
  return (
    <form ref={ref} onSubmit={save}>
      <Card title="Edit my details">
        <div className="field"><label htmlFor="pe-name">Original (legal) name</label><input id="pe-name" value={f.name} onChange={e => set('name', e.target.value)} autoComplete="name" /></div>
        <div className="field"><span className="lbl" id="pe-init-l">Are you initiated?</span>
          <Seg label="Are you initiated?" value={f.isInitiated === null ? '' : f.isInitiated ? 'yes' : 'no'} onChange={v => set('isInitiated', v === 'yes')} options={[{ v: 'yes', l: 'Yes, initiated' }, { v: 'no', l: 'Not initiated' }]} /></div>
        {f.isInitiated && (
          <div className="grid2">
            <div className="field"><label htmlFor="pe-iname">Initiated name</label><input id="pe-iname" value={f.initiatedName} onChange={e => set('initiatedName', e.target.value)} placeholder="e.g. Govinda Dasa" /></div>
            <div className="field"><label htmlFor="pe-guru">Guru Maharaj (Deeksha Guru)</label><input id="pe-guru" value={f.deekshaGuru} onChange={e => set('deekshaGuru', e.target.value)} /></div>
          </div>
        )}
        <div className="grid2">
          <div className="field"><label htmlFor="pe-gender">Gender</label>
            <select id="pe-gender" value={f.gender} onChange={e => set('gender', e.target.value as api.ProfileInput['gender'])}><option value="">Choose</option><option value="male">Male</option><option value="female">Female</option></select></div>
          <div className="field"><label htmlFor="pe-dob">Date of birth</label><input id="pe-dob" type="date" value={f.birthDate} max={addDays(new Date().toISOString().slice(0, 10), -365 * 5)} onChange={e => set('birthDate', e.target.value)} /></div>
          <div className="field"><label htmlFor="pe-area">Area or locality</label><input id="pe-area" value={f.locality} onChange={e => set('locality', e.target.value)} placeholder="e.g. Miyapur, Hyderabad" /></div>
          <div className="field"><label htmlFor="pe-occ">Occupation</label><input id="pe-occ" value={f.occupation} onChange={e => set('occupation', e.target.value)} placeholder="e.g. Software engineer, student, homemaker" /></div>
        </div>
        <p className="small faint">Your mobile number is changed by your temple president. Your details are seen only by you, your reporting leaders and your temple president.</p>
        {err && <p className="err" role="alert">{err}</p>}
        <div className="row gap end"><button type="button" className="btn ghost" onClick={() => onDone(false)}>Cancel</button><button className="btn primary" type="submit" id="profile-save" disabled={busy}>{busy ? 'Saving…' : 'Save details'}</button></div>
      </Card>
    </form>
  );
}

// ---------- login ----------
const DEMO_OTP = '246810';
export function LoginPage({ onLogin }: { onLogin: (uid: string) => void }) {
  const [mode, setMode] = useState<'otp' | 'password'>('otp');
  const [step, setStep] = useState<'id' | 'code' | 'forgot' | 'reset'>('id');
  const [ident, setIdent] = useState('ananya.reddy@example.org');
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [err, setErr] = useState('');
  const [consent, setConsent] = useState(true);
  const find = () => { const q = ident.trim().toLowerCase(); const digits = q.replace(/\D/g, ''); return api.db_().users.find(u => u.email.toLowerCase() === q || (digits.length >= 10 && u.mobile.replace(/\D/g, '').endsWith(digits.slice(-10)))); };
  const go = () => {
    setErr('');
    const u = find();
    if (!u) { setErr('No account found for that mobile number or email. Ask your congregation leader for an invitation.'); return; }
    if (!u.active) { setErr('This account is inactive. Please contact your temple office.'); return; }
    if (!consent) { setErr('Please accept the privacy notice to continue.'); return; }
    if (mode === 'password' && step === 'id') { if (pw !== 'demo1234') { setErr('Incorrect password. In this demo the password is demo1234.'); return; } api.logEvent(u.id, 'auth.login', u.id, 'Password sign-in'); onLogin(u.id); return; }
    if (step === 'id' || step === 'forgot') { setStep(step === 'forgot' ? 'reset' : 'code'); return; }
    if (code !== DEMO_OTP) { setErr('That code is not correct. Check the message and try again.'); return; }
    if (step === 'reset') { api.logEvent(u.id, 'auth.password_reset', u.id, 'Password reset by OTP'); setStep('id'); setMode('password'); setCode(''); setErr(''); alertOk('Password updated. Sign in with your new password.'); return; }
    api.logEvent(u.id, 'auth.login', u.id, 'OTP sign-in'); onLogin(u.id);
  };
  const [ok, setOk] = useState('');
  const alertOk = (m: string) => setOk(m);
  const quick: { id: string; role: string; desc: string }[] = [
    { id: DEMO.devotee, role: 'Devotee', desc: 'Enter today’s Sadhana, see progress and insights' },
    { id: DEMO.leader, role: 'Congregation leader', desc: 'Monitor a group, give guidance, review corrections' },
    { id: DEMO.president, role: 'Temple president', desc: 'Temple-wide dashboard, hierarchy, scoring rules' },
    { id: DEMO.admin, role: 'Platform administrator', desc: 'Temples, accounts, audit log; no individual data' },
  ];
  return (
    <div className="login">
      <div className="login-brand">
        <Lotus size={56} />
        <h1>SadhanaSetu</h1>
        <p>A daily spiritual practice tracker for congregations: record your Sadhana in a minute, see your progress, and receive caring guidance from your leaders.</p>
      </div>
      <div className="login-card card">
        {(step === 'id' || step === 'code') && <Seg label="Sign-in method" value={mode} onChange={m => { setMode(m); setStep('id'); setErr(''); }} options={[{ v: 'otp', l: 'One-time code' }, { v: 'password', l: 'Password' }]} />}
        {(step === 'forgot' || step === 'reset') && <h2>Reset your password</h2>}
        <form onSubmit={e => { e.preventDefault(); go(); }}>
          <div className="field"><label htmlFor="lg-id">Mobile number or email</label><input id="lg-id" value={ident} onChange={e => setIdent(e.target.value)} autoComplete="username" disabled={step === 'code' || step === 'reset'} /></div>
          {mode === 'password' && step === 'id' && <div className="field"><label htmlFor="lg-pw">Password</label><input id="lg-pw" type="password" value={pw} onChange={e => setPw(e.target.value)} autoComplete="current-password" placeholder="demo1234" /></div>}
          {(step === 'code' || step === 'reset') && (
            <div className="field"><label htmlFor="lg-code">6-digit code</label><input id="lg-code" inputMode="numeric" maxLength={6} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} autoComplete="one-time-code" className="otp" />
              <div className="small faint">We sent a code to {ident}. <b>Demo code: {DEMO_OTP}</b></div></div>
          )}
          {step === 'reset' && <div className="field"><label htmlFor="lg-new">New password</label><input id="lg-new" type="password" autoComplete="new-password" /></div>}
          {step === 'id' && <label className="check small"><input type="checkbox" id="lg-consent" checked={consent} onChange={e => setConsent(e.target.checked)} /> I agree to the privacy notice: my Sadhana records are shared only with my reporting leaders and temple president.</label>}
          {err && <p className="err" role="alert">{err}</p>}
          {ok && <p className="okmsg" role="status">{ok}</p>}
          <button className="btn primary lg block" type="submit">{step === 'id' ? (mode === 'otp' ? 'Send code' : 'Sign in') : step === 'forgot' ? 'Send reset code' : step === 'reset' ? 'Update password' : 'Verify and sign in'}</button>
          <div className="row between small mt">
            {step === 'id' ? <button type="button" className="linkish" onClick={() => { setStep('forgot'); setErr(''); }}>Forgot password?</button> : <button type="button" className="linkish" onClick={() => { setStep('id'); setCode(''); setErr(''); }}>‹ Back</button>}
            <span className="faint">New here? Ask your leader for an invitation.</span>
          </div>
        </form>
      </div>
      <div className="demo-accounts card">
        <div className="eyebrow">Demo environment · fictional data</div>
        <h2>Try a demo account</h2>
        <div className="demo-grid">
          {quick.map(q => { const u = api.userById(q.id)!; return (
            <button key={q.id} className="demo-acc" onClick={() => { api.logEvent(u.id, 'auth.login', u.id, 'Demo account sign-in'); onLogin(u.id); }}>
              <Avatar u={u} size={36} /><div><b>{q.role}</b><div className="small">{api.fullName(u)}</div><div className="small faint">{q.desc}</div></div>
            </button>); })}
        </div>
      </div>
    </div>
  );
}

// ---------- demo guide ----------
interface Check { name: string; expect: 'allow' | 'deny'; run: () => string }
export function DemoGuide({ switchTo }: { switchTo: (uid: string, view: string, p?: Record<string, string>) => void }) {
  const { today } = useApp();
  const [results, setResults] = useState<{ name: string; expect: string; got: string; detail: string }[] | null>(null);
  const otherDev = 'u_dt1_2_3'; // same temple, different leader's group
  const otherTemple = 'u_dt2_1_2';
  const checks: Check[] = [
    { name: 'Devotee opens another devotee’s records', expect: 'deny', run: () => { api.getEntries(DEMO.devotee, otherDev); return 'Returned data'; } },
    { name: 'Leader opens a devotee in their own group', expect: 'allow', run: () => `Returned ${api.getEntries(DEMO.leader, DEMO.devotee).length} records` },
    { name: 'Leader opens a devotee in a sibling group (outside hierarchy)', expect: 'deny', run: () => { api.getEntries(DEMO.leader, otherDev); return 'Returned data'; } },
    { name: 'Leader opens a devotee in another temple', expect: 'deny', run: () => { api.getEntries(DEMO.leader, otherTemple); return 'Returned data'; } },
    { name: 'Temple president opens any devotee in own temple', expect: 'allow', run: () => `Returned ${api.getEntries(DEMO.president, otherDev).length} records` },
    { name: 'Temple president opens a devotee in another temple', expect: 'deny', run: () => { api.getEntries(DEMO.president, otherTemple); return 'Returned data'; } },
    { name: 'Administrator opens individual records without support access', expect: 'deny', run: () => { const g = api.db_().grants.find(x => x.adminId === DEMO.admin && x.uid === otherDev && Date.parse(x.until) > Date.now()); if (g) return 'Skipped: a support grant is active'; api.getEntries(DEMO.admin, otherDev); return 'Returned data'; } },
    { name: 'Leader edits a devotee’s record', expect: 'deny', run: () => { const e = api.getEntries(DEMO.leader, DEMO.devotee).slice(-1)[0]; api.saveDraft(DEMO.leader, { ...e }); return 'Saved'; } },
    { name: 'Devotee edits their own submitted (locked) record', expect: 'deny', run: () => { const e = api.getEntries(DEMO.devotee, DEMO.devotee).filter(x => x.status === 'submitted' && x.date >= addDays(today, -1)).slice(-1)[0] || api.getEntries(DEMO.devotee, DEMO.devotee).filter(x => x.status === 'submitted').slice(-1)[0]; api.saveDraft(DEMO.devotee, { ...e, r: [20, 0, 0, 0] }); return 'Saved'; } },
    { name: 'Devotee submits a second final record for the same date', expect: 'deny', run: () => { const e = api.getEntries(DEMO.devotee, DEMO.devotee).filter(x => x.status === 'submitted').slice(-1)[0]; api.submit(DEMO.devotee, { ...e }); return 'Saved'; } },
    { name: 'Devotee records a future date', expect: 'deny', run: () => { api.saveDraft(DEMO.devotee, { ...api.getEntries(DEMO.devotee, DEMO.devotee).slice(-1)[0], date: addDays(today, 1), status: 'draft' }); return 'Saved'; } },
    { name: 'Leader reads a devotee’s private reflection (not their direct leader)', expect: 'deny', run: () => { const sub = api.getEntries('u_s11', 'u_sub_1').find(e => e.refl.guide); return sub && sub.refl.guide !== '(private)' ? 'Reflection visible' : (() => { throw new api.AccessDenied('Reflection redacted for indirect leaders'); })(); } },
    { name: 'Leader moves someone into a circular reporting line', expect: 'deny', run: () => { api.reassign(DEMO.president, DEMO.leader, 'u_dt1_1_2'); return 'Saved'; } },
  ];
  const runAll = () => setResults(checks.map(c => {
    try { const r = c.run(); return { name: c.name, expect: c.expect, got: r.startsWith('Skipped') ? 'skipped' : 'allow', detail: r }; }
    catch (e) { return { name: c.name, expect: c.expect, got: 'deny', detail: (e as Error).message }; }
  }));
  const scenarios: { n: string; who: string; uid: string; view: string; p?: Record<string, string> }[] = [
    { n: 'A devotee logs in and opens today’s entry form', who: 'Devotee', uid: DEMO.devotee, view: 'entry' },
    { n: 'The score is calculated as they enter data; they review and submit', who: 'Devotee', uid: DEMO.devotee, view: 'entry' },
    { n: 'The record is locked; the dashboard and calendar reflect it', who: 'Devotee', uid: DEMO.devotee, view: 'dashboard' },
    { n: 'The reporting leader sees the devotee’s progress', who: 'Leader', uid: DEMO.leader, view: 'devotee', p: { uid: DEMO.devotee } },
    { n: 'The temple president sees aggregated temple statistics', who: 'President', uid: DEMO.president, view: 'president' },
    { n: 'Insights identify strengths and opportunities', who: 'Devotee', uid: DEMO.devotee, view: 'insights' },
    { n: 'Monthly reports can be viewed and exported', who: 'Devotee', uid: DEMO.devotee, view: 'reports' },
    { n: 'Missing days are shown apart from low-score days', who: 'Devotee', uid: DEMO.devotee, view: 'history' },
    { n: 'A leader reviews a correction request', who: 'Leader', uid: DEMO.leader, view: 'corrections' },
    { n: 'Blocked access attempts appear in the audit log', who: 'President', uid: DEMO.president, view: 'audit' },
  ];
  return (
    <div className="page">
      <PageHead eyebrow="Demo environment" title="Demo guide" sub="Walk through the acceptance scenarios, and run the access checks against the same rules the database enforces." />
      <div className="grid2">
        <Card title="Scenarios">
          <ol className="scen">{scenarios.map((s, i) => <li key={i}><div><b>{s.n}</b><div className="small faint">As {s.who.toLowerCase()}</div></div><button className="btn ghost sm" onClick={() => switchTo(s.uid, s.view, s.p)}>Open</button></li>)}</ol>
        </Card>
        <Card title="Access checks" sub="Each check calls the mock backend as that user. Expected results: allowed or blocked." actions={<button className="btn primary sm" onClick={runAll}>Run checks</button>}>
          {!results ? <p className="faint">Run the checks to see each request allowed or blocked. Blocked requests are written to the audit log.</p> : (
            <ul className="checks">{results.map(r => { const pass = r.got === r.expect || r.got === 'skipped'; return (
              <li key={r.name} className={pass ? 'pass' : 'fail'}><span className="ck">{pass ? '✓' : '✗'}</span><div><b>{r.name}</b><div className="small">Expected {r.expect === 'allow' ? 'allowed' : 'blocked'} · got {r.got === 'allow' ? 'allowed' : r.got === 'deny' ? 'blocked' : 'skipped'} · <span className="faint">{r.detail}</span></div></div></li>); })}</ul>
          )}
        </Card>
      </div>
    </div>
  );
}
