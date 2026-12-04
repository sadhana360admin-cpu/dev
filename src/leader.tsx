import React, { useMemo, useState } from 'react';
import { Entry, User, addDays, monthStart, monthEnd, prevMonth, fmtDay, fmtDate, fmtStamp, avg, sum, fmtTime } from './core';
import * as api from './api';
import { summarize, Summary } from './stats';
import { InviteModal } from './temple';
import { useApp, PageHead, Card, Kpi, fmt0, fmt1, fmtPct, Avatar, Seg, Denied, Empty, Modal } from './ui';
import { Spark } from './charts';
import { PersonalDashboard, CalendarPage, HistoryPage, InsightsPage } from './personal';

export interface Row {
  u: User; leader?: User; last?: string; today?: Entry; cur: Summary; prev: Summary; change: number; s30: Summary; guide: boolean; spark: (number | null)[];
}

export function buildRows(viewerId: string, members: User[], today: string): Row[] {
  const from = addDays(prevMonth(today), -1);
  const m = api.entriesFor(viewerId, members.map(u => u.id), from < addDays(today, -60) ? from : addDays(today, -60), today);
  return members.filter(u => m.has(u.id)).map(u => {
    const es = m.get(u.id)!;
    const sub = es.filter(e => e.status === 'submitted');
    const cur = summarize(es, monthStart(today), today, u);
    const prev = summarize(es, prevMonth(today), monthEnd(prevMonth(today)), u);
    const s30 = summarize(es, addDays(today, -29), today, u);
    const spark: (number | null)[] = [];
    const map = new Map(es.map(e => [e.date, e]));
    for (let i = 27; i >= 0; i--) { const e = map.get(addDays(today, -i)); spark.push(e?.status === 'submitted' ? e.score!.total : null); }
    return {
      u, leader: api.userById(u.leaderId), last: sub[sub.length - 1]?.date, today: map.get(today), cur, prev, change: cur.avgScore - prev.avgScore, s30,
      guide: es.some(e => e.date >= addDays(today, -14) && !!e.refl.guide) || api.db_().feedback.some(f => f.from === u.id && f.kind === 'question' && f.at >= new Date(Date.now() - 14 * 864e5).toISOString()),
      spark,
    };
  });
}

/** Aggregate over individual eligible records (never an average of group averages). */
export function aggregate(rows: Row[]) {
  const subs = rows.map(r => r.cur);
  const allSubmitted = sum(subs.map(s => s.submitted));
  const wavg = (f: (s: Summary) => number, w: (s: Summary) => number) => { const tw = sum(subs.map(w)); return tw ? sum(subs.map(s => (isFinite(f(s)) ? f(s) * w(s) : 0))) / tw : NaN; };
  return {
    n: rows.length,
    active: rows.filter(r => r.s30.submitted > 0).length,
    todaySub: rows.filter(r => r.today?.status === 'submitted').length,
    todayDraft: rows.filter(r => r.today?.status === 'draft').length,
    completion: sum(subs.map(s => s.days)) ? (allSubmitted / sum(subs.map(s => s.days))) * 100 : NaN,
    avgScore: wavg(s => s.avgScore, s => s.submitted),
    prevAvg: (() => { const ps = rows.map(r => r.prev); const tw = sum(ps.map(p => p.submitted)); return tw ? sum(ps.map(p => (isFinite(p.avgScore) ? p.avgScore * p.submitted : 0))) / tw : NaN; })(),
    chantAch: wavg(s => s.chantAch, s => s.submitted),
    ma: wavg(s => s.maPct, s => s.submitted), sb: wavg(s => s.sbPct, s => s.submitted),
    read: wavg(s => s.avgReadMin, s => s.submitted),
    rounds: sum(subs.map(s => s.rounds)), readMin: sum(subs.map(s => s.readMin + s.hearMin)),
    guide: rows.filter(r => r.guide).length,
    down: rows.filter(r => r.change <= -8).length, up: rows.filter(r => r.change >= 8).length,
    comp: { mangala: wavg(s => s.comp.mangala, s => s.submitted), sb: wavg(s => s.comp.sb, s => s.submitted), chant: wavg(s => s.comp.chant, s => s.submitted), read: wavg(s => s.comp.read, s => s.submitted) },
  };
}

type SortKey = 'name' | 'leader' | 'last' | 'cur' | 'prev' | 'change' | 'chant' | 'ma' | 'sb' | 'read' | 'cons';

export function TeamTable({ rows, onOpen }: { rows: Row[]; onOpen: (u: User) => void }) {
  const { today } = useApp();
  const [q, setQ] = useState('');
  const [f, setF] = useState<'all' | 'pending' | 'guide' | 'down' | 'up'>('all');
  const [sort, setSort] = useState<{ k: SortKey; dir: 1 | -1 }>({ k: 'name', dir: 1 });
  const val = (r: Row, k: SortKey): number | string => ({ name: r.u.name, leader: r.leader?.name || '', last: r.last || '', cur: r.cur.avgScore, prev: r.prev.avgScore, change: r.change, chant: r.cur.chantAch, ma: r.cur.maPct, sb: r.cur.sbPct, read: r.cur.avgReadMin, cons: r.s30.completion }[k]);
  const list = rows
    .filter(r => !q || (r.u.name + ' ' + (r.u.initiatedName || '')).toLowerCase().includes(q.toLowerCase()))
    .filter(r => f === 'all' || (f === 'pending' && r.today?.status !== 'submitted') || (f === 'guide' && r.guide) || (f === 'down' && r.change <= -8) || (f === 'up' && r.change >= 8))
    .sort((a, b) => {
      const x = val(a, sort.k), y = val(b, sort.k);
      const xn = typeof x === 'number' && !isFinite(x), yn = typeof y === 'number' && !isFinite(y);
      if (xn || yn) return xn && yn ? 0 : xn ? 1 : -1;
      return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
    });
  const H = ({ k, children, num }: { k: SortKey; children: React.ReactNode; num?: boolean }) => (
    <th className={num ? 'num' : ''} aria-sort={sort.k === k ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
      <button className="th-btn" onClick={() => setSort(s => ({ k, dir: s.k === k ? (-s.dir as 1 | -1) : 1 }))}>{children}{sort.k === k ? (sort.dir === 1 ? ' ↑' : ' ↓') : ''}</button>
    </th>
  );
  return (
    <div>
      <div className="tbl-tools">
        <input type="search" id="team-search" placeholder="Search devotees" value={q} onChange={e => setQ(e.target.value)} aria-label="Search devotees" />
        <Seg label="Filter" value={f} onChange={setF} options={[{ v: 'all', l: 'All' }, { v: 'pending', l: 'Not submitted today' }, { v: 'guide', l: 'Asked for guidance' }, { v: 'down', l: 'Lower than last month' }, { v: 'up', l: 'Higher than last month' }]} />
      </div>
      <div className="tbl-wrap">
        <table className="tbl team">
          <thead><tr>
            <H k="name">Devotee</H><H k="leader">Reporting leader</H><H k="last">Last submitted</H><th>Today</th>
            <H k="cur" num>This month</H><H k="prev" num>Last month</H><H k="change" num>Change</H><th>28 days</th>
            <H k="chant" num>Chanting target</H><H k="ma" num>MA</H><H k="sb" num>SB</H><H k="read" num>Read/hear</H><H k="cons" num>Consistency</H><th>Guidance</th>
          </tr></thead>
          <tbody>
            {list.map(r => (
              <tr key={r.u.id} className="clickable" onClick={() => onOpen(r.u)} tabIndex={0} onKeyDown={e => e.key === 'Enter' && onOpen(r.u)}>
                <td><div className="who"><Avatar u={r.u} size={28} /><div><b>{r.u.name}</b>{r.u.initiatedName && <div className="small faint">{r.u.initiatedName}</div>}</div></div></td>
                <td className="small">{api.displayName(r.leader)}</td>
                <td className="small">{r.last ? (r.last === today ? 'Today' : fmtDate(r.last)) : '—'}</td>
                <td>{r.today?.status === 'submitted' ? <span className="pill p-sub">Submitted</span> : r.today ? <span className="pill p-draft">Draft</span> : <span className="pill p-missing">Pending</span>}</td>
                <td className="num"><b>{fmt1(r.cur.avgScore)}</b></td>
                <td className="num">{fmt1(r.prev.avgScore)}</td>
                <td className={'num chg ' + (r.change >= 5 ? 'up' : r.change <= -5 ? 'down' : '')}>{isFinite(r.change) ? (r.change > 0 ? '+' : '') + r.change.toFixed(0) : '—'}</td>
                <td><Spark values={r.spark} /></td>
                <td className="num">{fmtPct(r.cur.chantAch)}</td>
                <td className="num">{fmtPct(r.cur.maPct)}</td>
                <td className="num">{fmtPct(r.cur.sbPct)}</td>
                <td className="num">{fmt0(r.cur.avgReadMin)}m</td>
                <td className="num">{fmtPct(r.s30.completion)}</td>
                <td>{r.guide ? <span className="pill p-guide">Requested</span> : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!list.length && <Empty title="No devotees match" />}
      <p className="small faint mt">Change compares this month's average with last month's. Consistency is the share of the last 30 days with a submission. There are no rankings: sorting is only to help you find people.</p>
    </div>
  );
}

export function LeaderDashboard() {
  const { me, today, go, params, rev } = useApp();
  const rootId = params.root || me.id;
  const root = api.userById(rootId)!;
  const [inviting, setInviting] = useState(false);
  const acc = rootId === me.id ? { ok: true, why: '' } : api.canView(me.id, rootId);
  const members = acc.ok ? api.descendants(rootId) : [];
  const rows = useMemo(() => buildRows(me.id, members, today), [rev, rootId, me.id]);
  if (!acc.ok) return <Denied why={acc.why} />;
  const a = aggregate(rows);
  const direct = members.filter(m => m.leaderId === rootId);
  const subgroups = direct.filter(d => api.children(d.id).length > 0);
  const crumbs: User[] = [];
  if (rootId !== me.id) { let c: User | undefined = root; while (c && c.id !== me.id) { crumbs.unshift(c); c = api.userById(c.leaderId); } }
  const pendingCorr = api.correctionsFor(me.id).filter(c => c.status === 'pending' && c.uid !== me.id);
  const group = api.groupById(root.groupId);
  return (
    <div className="page">
      <PageHead eyebrow={rootId === me.id ? 'Leader dashboard' : 'Sub-group'} title={rootId === me.id ? 'My congregation' : `${api.displayName(root)}'s group`}
        actions={rootId === me.id && me.role !== 'president' ? <button className="btn primary" onClick={() => setInviting(true)}>Invite a devotee</button> : undefined}
        sub={<>{group ? group.name + ' · ' : ''}{a.n} devotees in this reporting line. You see only people who report to {rootId === me.id ? 'you' : 'this leader'}, directly or indirectly.</>} />
      {crumbs.length > 0 && (
        <nav className="crumbs" aria-label="Drill-down">
          <button onClick={() => go(me.role === 'president' ? 'president' : 'leader')}>{me.role === 'president' ? 'Temple' : 'My congregation'}</button>
          {crumbs.map(c => <React.Fragment key={c.id}><span>›</span><button onClick={() => go('leader', { root: c.id })} disabled={c.id === rootId}>{api.displayName(c)}</button></React.Fragment>)}
        </nav>
      )}
      <div className="kpis">
        <Kpi label="Devotees" value={a.n} note={`${direct.length} direct · ${a.n - direct.length} indirect`} />
        <Kpi label="Active participants" value={a.active} note="submitted in last 30 days" />
        <Kpi label="Submitted today" value={a.todaySub} note={`${a.n - a.todaySub} pending${a.todayDraft ? ` (${a.todayDraft} drafts)` : ''}`} />
        <Kpi label="Monthly completion" value={fmtPct(a.completion)} note="days with a submission" />
        <Kpi label="Group average score" value={fmt1(a.avgScore)} note={`last month ${fmt1(a.prevAvg)}`} />
        <Kpi label="Chanting target" value={fmtPct(a.chantAch)} note="of submitted days" />
        <Kpi label="Mangala Arati" value={fmtPct(a.ma)} />
        <Kpi label="SB class" value={fmtPct(a.sb)} />
        <Kpi label="Reading and hearing" value={fmt0(a.read)} unit=" min" note="average a day" />
        <Kpi label="Asked for guidance" value={a.guide} note="last 14 days" onClick={() => go('guidance')} />
        <Kpi label="Lower than last month" value={a.down} note="by 8+ points" />
        <Kpi label="Higher than last month" value={a.up} note="by 8+ points" />
      </div>
      {pendingCorr.length > 0 && <div className="notice action"><b>{pendingCorr.length} correction request{pendingCorr.length > 1 ? 's' : ''}</b> waiting for your review. <button className="btn sm" onClick={() => go('corrections')}>Review</button></div>}
      {subgroups.length > 0 && (
        <Card title="Sub-groups" sub="Open a sub-group to see its own summary">
          <div className="subgroups">
            {subgroups.map(sg => {
              const ids = new Set([sg.id, ...api.descendants(sg.id).map(d => d.id)]);
              const sr = rows.filter(r => ids.has(r.u.id));
              const sa = aggregate(sr);
              return (
                <button key={sg.id} className="subgroup" onClick={() => go('leader', { root: sg.id })}>
                  <div className="who"><Avatar u={sg} size={32} /><div><b>{api.displayName(sg)}</b><div className="small faint">{api.groupById(sg.groupId)?.name || ''}</div></div></div>
                  <div className="sg-stats"><span><b>{sa.n}</b> people</span><span><b>{fmt1(sa.avgScore)}</b> avg</span><span><b>{sa.todaySub}</b> today</span><span><b>{fmtPct(sa.completion)}</b> completion</span></div>
                </button>
              );
            })}
          </div>
        </Card>
      )}
      <Card title="Team" sub="Select a devotee to see their progress and records">
        <TeamTable rows={rows} onOpen={u => go('devotee', { uid: u.id })} />
      </Card>
      {rootId === me.id && me.role !== 'president' && <MyInvites />}
      {inviting && <InviteModal onClose={() => setInviting(false)} />}
    </div>
  );
}

/** Invitations this leader sent that haven't become accounts yet. */
function MyInvites() {
  const { me } = useApp();
  const open = api.invitesFor(me.id).filter(i => i.by === me.id && !i.claimed && (i.status === 'pending' || (api.isLive() && i.status === 'approved')));
  if (!open.length) return null;
  return (
    <Card title="My invitations" sub="The temple president approves each invitation. After that, the person signs in with their email to join.">
      {open.map(i => (
        <div key={i.id} className="corr"><div className="who"><div><b>{i.name}</b><div className="small faint">{i.email} · {i.status === 'pending' ? 'waiting for the president' : 'approved, not signed in yet'}</div></div></div></div>
      ))}
    </Card>
  );
}

// ---------- individual devotee ----------
export function DevoteePage() {
  const { me, params, go } = useApp();
  const uid = params.uid;
  const u = api.userById(uid);
  const [tab, setTab] = useState<'overview' | 'calendar' | 'history' | 'insights' | 'guidance'>('overview');
  if (!u) return <Empty title="Devotee not found" />;
  const acc = api.canView(me.id, uid);
  if (!acc.ok) { try { api.getEntries(me.id, uid); } catch { /* logs denial */ } return <Denied why={acc.why} />; }
  const leader = api.userById(u.leaderId);
  return (
    <div className="page">
      <div className="dev-head">
        <Avatar u={u} size={56} />
        <div>
          <div className="eyebrow">{api.groupById(u.groupId)?.name || api.templeById(u.templeId)?.name} · {u.devoteeId}</div>
          <h1>{api.fullName(u)}</h1>
          <p className="sub">Reports to {api.fullName(leader)} · tracking since {fmtDate(u.startDate, true)} · targets {u.targets.rounds} rounds, {u.targets.readMin} min</p>
        </div>
        <div className="ph-actions"><button className="btn ghost sm" onClick={() => history.length && go(me.role === 'president' ? 'president' : 'leader')}>‹ Back</button></div>
      </div>
      <Seg label="Section" value={tab} onChange={setTab} options={[{ v: 'overview', l: 'Overview' }, { v: 'calendar', l: 'Calendar' }, { v: 'history', l: 'Records' }, { v: 'insights', l: 'Insights' }, { v: 'guidance', l: 'Guidance' }]} />
      <div className="mt">
        {tab === 'overview' && <PersonalDashboard uid={uid} />}
        {tab === 'calendar' && <CalendarPage uid={uid} />}
        {tab === 'history' && <HistoryPage uid={uid} />}
        {tab === 'insights' && <InsightsPage uid={uid} />}
        {tab === 'guidance' && <Thread devotee={u} />}
      </div>
    </div>
  );
}

// ---------- guidance ----------
export function Thread({ devotee }: { devotee: User }) {
  const { me, toast, rev, today } = useApp();
  const [text, setText] = useState('');
  const [kind, setKind] = useState<'encouragement' | 'guidance'>('encouragement');
  let msgs;
  try { msgs = api.feedbackThread(me.id, devotee.id); } catch (e) { return <Denied why={(e as Error).message} />; }
  const isSelf = me.id === devotee.id;
  const leader = api.userById(devotee.leaderId);
  const reqs = api.canSeeReflection(me.id, devotee.id) ? api.getEntries(me.id, devotee.id, addDays(today, -60), today).filter(e => e.refl.guide && e.refl.guide !== '(private)') : [];
  const items = [
    ...msgs.map(m => ({ at: m.at, from: m.from, text: m.text, kind: m.kind as string })),
    ...reqs.map(e => ({ at: e.submittedAt || e.savedAt, from: devotee.id, text: e.refl.guide, kind: 'request' })),
  ].sort((a, b) => (a.at < b.at ? -1 : 1));
  const send = () => {
    if (!text.trim()) return;
    try {
      api.sendFeedback(me.id, isSelf ? leader!.id : devotee.id, text.trim(), isSelf ? 'question' : kind);
      setText(''); toast(isSelf ? 'Sent privately to your leader' : 'Sent privately to ' + devotee.name);
    } catch (e) { toast((e as Error).message, 'err'); }
  };
  return (
    <Card title={isSelf ? `Guidance with ${api.displayName(leader)}` : `Private guidance · ${devotee.name}`} sub={isSelf ? 'Only you and your reporting leader see these messages.' : `Only ${devotee.name} and their reporting line see these messages.`}>
      <div className="thread" aria-live="polite">
        {!items.length && <p className="faint">No messages yet.</p>}
        {items.map((m, i) => {
          const mine = m.from === me.id;
          return (
            <div key={i} className={'msg' + (mine ? ' mine' : '')}>
              <div className="msg-h"><b>{mine ? 'You' : api.displayName(api.userById(m.from))}</b><span className={'tag t-' + m.kind}>{m.kind === 'request' ? 'Guidance request (from daily entry)' : m.kind === 'question' ? 'Question' : m.kind === 'guidance' ? 'Guidance' : 'Encouragement'}</span><time>{fmtStamp(m.at)}</time></div>
              <p>{m.text}</p>
            </div>
          );
        })}
      </div>
      {(isSelf ? !!leader : true) && (
        <div className="compose">
          {!isSelf && <Seg label="Message type" value={kind} onChange={setKind} options={[{ v: 'encouragement', l: 'Encouragement' }, { v: 'guidance', l: 'Guidance' }]} />}
          <textarea id={'compose-' + devotee.id} rows={3} value={text} onChange={e => setText(e.target.value)} placeholder={isSelf ? 'Ask your leader a question…' : 'Write a kind, private note…'} aria-label="Message" />
          <div className="row end"><button className="btn primary" onClick={send} disabled={!text.trim()}>Send privately</button></div>
        </div>
      )}
      {void rev}
    </Card>
  );
}

export function GuidancePage() {
  const { me, today, rev } = useApp();
  const direct = api.children(me.id);
  const isLeader = direct.length > 0;
  const [tab, setTab] = useState<'requests' | 'mine'>(isLeader ? 'requests' : 'mine');
  const [sel, setSel] = useState<string | null>(null);
  const reqs = useMemo(() => {
    if (!isLeader) return [];
    const m = api.entriesFor(me.id, direct.map(d => d.id), addDays(today, -45), today);
    const qs = api.db_().feedback;
    return direct.map(d => {
      const es = (m.get(d.id) || []).filter(e => e.refl.guide);
      const lastReq = es[es.length - 1];
      const lastQ = qs.filter(f => f.from === d.id && f.kind === 'question').slice(-1)[0];
      const lastAt = [lastReq?.submittedAt || lastReq?.savedAt, lastQ?.at].filter(Boolean).sort().pop();
      const replied = qs.some(f => f.from === me.id && f.to === d.id && lastAt && f.at > lastAt);
      return { d, n: es.length + qs.filter(f => f.from === d.id && f.kind === 'question').length, lastAt, replied, preview: lastQ && (!lastReq || lastQ.at > (lastReq.submittedAt || '')) ? lastQ.text : lastReq?.refl.guide };
    }).sort((a, b) => (a.replied === b.replied ? ((b.lastAt || '') > (a.lastAt || '') ? 1 : -1) : a.replied ? 1 : -1));
  }, [rev, me.id]);
  const selected = sel ? api.userById(sel) : undefined;
  return (
    <div className="page">
      <PageHead eyebrow="Private" title="Guidance" sub="Encouragement and guidance are private between a devotee and their reporting leader." />
      {isLeader && <Seg label="View" value={tab} onChange={setTab} options={[{ v: 'requests', l: 'From my devotees' }, ...(me.leaderId ? [{ v: 'mine' as const, l: 'With my leader' }] : [])]} />}
      <div className="mt">
        {tab === 'mine' && me.leaderId && <Thread devotee={me} />}
        {tab === 'mine' && !me.leaderId && <Empty title="You don't report to a leader" />}
        {tab === 'requests' && (
          <div className="split">
            <Card title="Devotees" className="list-card">
              <ul className="plist">
                {reqs.map(r => (
                  <li key={r.d.id}><button className={sel === r.d.id ? 'on' : ''} onClick={() => setSel(r.d.id)}>
                    <Avatar u={r.d} size={32} />
                    <div><b>{r.d.name}</b><div className="small faint ellipsis">{r.preview || 'No recent requests'}</div></div>
                    {r.n > 0 && !r.replied && <span className="pill p-guide">Awaiting reply</span>}
                  </button></li>
                ))}
              </ul>
            </Card>
            <div>{selected ? <Thread devotee={selected} /> : <Card><Empty title="Choose a devotee">Requests written in daily entries and direct questions appear in one private thread.</Empty></Card>}</div>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------- corrections ----------
export function CorrectionsPage() {
  const { me, toast, rev, openRecord } = useApp();
  const list = api.correctionsFor(me.id);
  const [note, setNote] = useState<Record<string, string>>({});
  const toReview = list.filter(c => c.uid !== me.id);
  const mine = list.filter(c => c.uid === me.id);
  const desc = (p: Record<string, unknown>) => Object.entries(p).map(([k, v]) => k === 'r' ? `rounds ${(v as number[]).join(' / ')}` : k === 'mangala' ? `Mangala Arati: ${v ? 'Yes' : 'No'}` : k === 'sb' ? `SB class: ${v ? 'Yes' : 'No'}` : `${k}: ${String(v)}`).join(', ');
  return (
    <div className="page">
      <PageHead eyebrow="Exceptional process" title="Correction requests" sub="Submitted records stay locked. An approved correction creates a new version; the original is kept for audit." />
      {toReview.length > 0 && (
        <Card title="To review">
          <div className="corr-list">
            {toReview.map(c => {
              const u = api.userById(c.uid)!;
              const e = api.getEntry(me.id, c.uid, c.date);
              return (
                <div className="corr" key={c.id}>
                  <div className="who"><Avatar u={u} size={32} /><div><b>{u.name}</b><div className="small faint">{fmtDay(c.date)} · requested {fmtStamp(c.at)}</div></div>
                    <span className={'pill ' + (c.status === 'pending' ? 'p-draft' : c.status === 'approved' ? 'p-sub' : 'p-missing')}>{c.status}</span></div>
                  <p>“{c.reason}”</p>
                  {e && <p className="small">Original: MA {e.mangala ? 'Yes' : 'No'}, SB {e.sb ? 'Yes' : 'No'}, rounds {e.r.join(' / ')}. Proposed: <b>{desc(c.proposed) || 'see note'}</b></p>}
                  {c.status === 'pending' ? (
                    <div className="row gap wrap">
                      <input placeholder="Note (optional)" value={note[c.id] || ''} onChange={ev => setNote({ ...note, [c.id]: ev.target.value })} aria-label="Review note" id={'cn-' + c.id} />
                      <button className="btn ghost sm" onClick={() => openRecord(c.uid, c.date)}>View record</button>
                      <button className="btn ghost sm" onClick={() => { try { api.reviewCorrection(me.id, c.id, false, note[c.id] || ''); toast('Request declined'); } catch (er) { toast((er as Error).message, 'err'); } }}>Decline</button>
                      <button className="btn primary sm" onClick={() => { try { api.reviewCorrection(me.id, c.id, true, note[c.id] || ''); toast('Correction approved; original version preserved'); } catch (er) { toast((er as Error).message, 'err'); } }}>Approve</button>
                    </div>
                  ) : <p className="small faint">Reviewed by {api.userById(c.reviewer)?.name} {fmtStamp(c.reviewedAt)}{c.note ? ` · “${c.note}”` : ''}</p>}
                </div>
              );
            })}
          </div>
        </Card>
      )}
      <Card title="My requests">
        {mine.length ? mine.map(c => <div key={c.id} className="corr"><div className="who"><div><b>{fmtDay(c.date)}</b><div className="small faint">{c.reason}</div></div><span className={'pill ' + (c.status === 'pending' ? 'p-draft' : c.status === 'approved' ? 'p-sub' : 'p-missing')}>{c.status}</span></div></div>) : <p className="faint">You haven't requested any corrections. To request one, open a submitted day and choose “Request a correction”.</p>}
      </Card>
      {void rev}
    </div>
  );
}
