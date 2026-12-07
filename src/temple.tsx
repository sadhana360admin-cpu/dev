import React, { useMemo, useState } from 'react';
import { User, SignupRequest, RuleVersion, addDays, monthStart, fmtDate, fmtDay, fmtStamp, weekStart, avg, sum, computeScore, todayISO, ROLE_LABEL } from './core';
import * as api from './api';
import { useApp, PageHead, Card, Kpi, fmt0, fmt1, fmtPct, fmtHrs, Avatar, Seg, Denied, Empty, Modal } from './ui';
import { LineChart, Legend, Meters } from './charts';
import { buildRows, aggregate, TeamTable } from './leader';
import { SetPinModal } from './onboard';
import { MemberGroupModal } from './groups';

const G_COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)'];

export function PresidentDashboard() {
  const { me, today, go, rev } = useApp();
  const temple = api.templeById(me.templeId)!;
  const members = useMemo(() => [me, ...api.visibleDevotees(me.id)], [rev, me.id]);
  const rows = useMemo(() => buildRows(me.id, members, today), [rev, me.id]);
  const a = aggregate(rows);
  const groups = api.db_().groups.filter(g => g.templeId === temple.id);
  const leaders = members.filter(api.isLeaderish);
  const from = addDays(weekStart(today), -7 * 12);
  const ent = useMemo(() => api.entriesFor(me.id, members.map(m => m.id), from, today), [rev, me.id]);
  const weeks = Array.from({ length: 13 }, (_, i) => addDays(from, i * 7));
  const flat = [...ent.values()].flat().filter(e => e.status === 'submitted');
  const wkAvg = (ids: Set<string> | null) => weeks.map(w => { const x = flat.filter(e => e.date >= w && e.date <= addDays(w, 6) && (!ids || ids.has(e.uid))); return x.length ? avg(x.map(e => e.score!.total)) : null; });
  const gSeries = groups.map((g, i) => ({ name: g.name, color: G_COLORS[i % G_COLORS.length], values: wkAvg(new Set(members.filter(m => m.groupId === g.id).map(m => m.id))) }));
  const days30 = Array.from({ length: 30 }, (_, i) => addDays(today, i - 29));
  const eligible = (d: string) => members.filter(m => m.startDate <= d && m.active).length;
  const daily = days30.map(d => { const n = flat.filter(e => e.date === d).length; return (n / Math.max(1, eligible(d))) * 100; });
  const buckets = [
    { l: '90–100% of days', n: rows.filter(r => r.s30.completion >= 90).length },
    { l: '70–89%', n: rows.filter(r => r.s30.completion >= 70 && r.s30.completion < 90).length },
    { l: '50–69%', n: rows.filter(r => r.s30.completion >= 50 && r.s30.completion < 70).length },
    { l: 'Under 50%', n: rows.filter(r => r.s30.completion < 50).length },
  ];
  const rule = api.ruleForUser(me.id, today);
  const opp = [
    { label: 'Mangala Arati', value: a.comp.mangala, max: rule.mangala },
    { label: 'SB class', value: a.comp.sb, max: rule.sb },
    { label: 'Japa', value: a.comp.chant, max: rule.chantMax },
    { label: 'Reading and hearing', value: a.comp.read, max: rule.readMax },
  ].sort((x, y) => x.value / x.max - y.value / y.max);
  const lows = [...gSeries.flatMap(s => s.values), ...wkAvg(null)].filter((v): v is number => v != null);
  const gLow = lows.length ? Math.max(0, Math.floor((Math.min(...lows) - 5) / 10) * 10) : 0;
  const groupRows = groups.map(g => {
    const ids = new Set(members.filter(m => m.groupId === g.id).map(m => m.id));
    const gr = rows.filter(r => ids.has(r.u.id));
    return { g, a: aggregate(gr), leader: api.userById(g.leaderId) };
  });
  return (
    <div className="page">
      <PageHead eyebrow={`${temple.name} · ${temple.city}`} title="Temple dashboard" sub="Temple-wide figures are calculated from individual submitted records, not from averages of group averages." actions={<button className="btn ghost sm" onClick={() => go('reports')}>Reports and export</button>} />
      <div className="kpis">
        <Kpi label="Registered devotees" value={members.length} note={`${members.filter(m => m.active).length} active accounts`} />
        <Kpi label="Active in Sadhana" value={a.active} note="submitted in last 30 days" />
        <Kpi label="Congregation leaders" value={leaders.filter(l => l.id !== temple.presidentId).length} note={`${groups.length} ${groups.length === 1 ? 'group' : 'groups'}`} onClick={() => go('groups')} />
        <Kpi label="Submitted today" value={fmtPct((a.todaySub / members.length) * 100)} note={`${a.todaySub} of ${members.length}`} />
        <Kpi label="Monthly submission" value={fmtPct(a.completion)} />
        <Kpi label="Temple average score" value={fmt1(a.avgScore)} trend={{ label: (a.avgScore - a.prevAvg >= 0 ? '+' : '') + fmt1(a.avgScore - a.prevAvg), dir: a.avgScore - a.prevAvg >= 2 ? 1 : a.avgScore - a.prevAvg <= -2 ? -1 : 0 }} note=" vs last month" />
        <Kpi label="Chanting target" value={fmtPct(a.chantAch)} note="of submitted days" />
        <Kpi label="Rounds this month" value={a.rounds.toLocaleString('en-IN')} />
        <Kpi label="Reading and hearing" value={fmtHrs(a.readMin)} note="this month" />
        <Kpi label="Mangala Arati" value={fmtPct(a.ma)} />
        <Kpi label="SB class" value={fmtPct(a.sb)} />
        <Kpi label="Asked for guidance" value={a.guide} note="last 14 days" />
      </div>
      <div className="grid2 charts">
        <Card title="Weekly average score by group" sub="Last 13 weeks; dashed line is the whole temple" className="span2">
          <LineChart ariaLabel="Weekly average score by group" labels={weeks} xFmt={l => fmtDate(l)} yMin={gLow} yMax={100} yFmt={v => fmt0(v)}
            series={[...gSeries, { name: 'Temple', color: 'var(--maroon)', values: wkAvg(null), dashed: true, width: 2.5 }]} />
          <Legend items={[...gSeries.map(s => ({ name: s.name, color: s.color })), { name: 'Temple', color: 'var(--maroon)', dashed: true }]} />
        </Card>
        <Card title="Groups this month" sub="Select a group to see its statistics and devotees" actions={<button className="btn ghost sm" onClick={() => go('groups')}>All group statistics</button>}>
          {!groups.length && <p className="small faint">No groups yet. <button className="linklike" onClick={() => go('groups')}>Create the first group</button> to see figures group by group.</p>}
          <div className="grp-table">
            {groupRows.map(({ g, a: ga, leader }) => (
              <button key={g.id} className="grp-row" onClick={() => go('groups', { g: g.id })}>
                <div><b>{g.name}</b><div className="small faint">{leader ? api.displayName(leader) + ' · ' : ''}{ga.n} devotees</div></div>
                <div className="grp-bar"><div style={{ width: (ga.avgScore || 0) + '%' }} /><span>{fmt1(ga.avgScore)}</span></div>
                <div className="small num">{fmtPct(ga.completion)} submitted</div>
              </button>
            ))}
          </div>
        </Card>
        <Card title="Improvement opportunities" sub="Average points earned per submitted day, lowest share first">
          <Meters rows={opp.map((o, i) => ({ label: o.label + (i === 0 ? ' · largest opportunity' : ''), value: o.value, max: o.max, display: `${fmt1(o.value)} / ${o.max}`, tone: i === 0 ? 'var(--amber)' : 'var(--saffron)' }))} />
        </Card>
        <Card title="Daily submission rate" sub="Share of eligible devotees who submitted, last 30 days">
          <LineChart ariaLabel="Daily submission rate" labels={days30} yMin={0} yMax={100} xFmt={l => fmtDate(l)} yFmt={v => fmt0(v) + '%'} height={180}
            series={[{ name: 'Submitted', color: 'var(--green)', values: daily.map((v, i) => (days30[i] === today ? null : v)), dots: true }]} />
        </Card>
        <Card title="Submission consistency" sub="Devotees by share of the last 30 days submitted">
          <div className="dist">
            {buckets.map(b => (
              <div key={b.l} className="dist-row"><span>{b.l}</span><div className="dist-bar"><div style={{ width: (b.n / Math.max(1, rows.length)) * 100 + '%' }} /></div><b>{b.n}</b></div>
            ))}
          </div>
          <p className="small faint">Missing days are counted as not submitted, never as zero practice.</p>
        </Card>
      </div>
      <Card title="All devotees" sub="Drill down to any individual">
        <TeamTable rows={rows.filter(r => r.u.id !== me.id)} onOpen={u => go('devotee', { uid: u.id })} />
      </Card>
    </div>
  );
}

// ---------- hierarchy ----------
function TreeNode({ u, depth, stats, onMove, onGroup }: { u: User; depth: number; stats: Map<string, { avg: number; today: string }>; onMove: (u: User) => void; onGroup: (u: User) => void }) {
  const { go, me } = useApp();
  const kids = api.children(u.id);
  const [open, setOpen] = useState(depth < 2);
  const st = stats.get(u.id);
  const total = api.descendants(u.id).length;
  return (
    <li className="tnode">
      <div className="trow">
        {kids.length ? <button className="tog" aria-expanded={open} aria-label={(open ? 'Collapse ' : 'Expand ') + u.name} onClick={() => setOpen(!open)}>{open ? '▾' : '▸'}</button> : <span className="tog-sp" />}
        <Avatar u={u} size={28} />
        <button className="tname" onClick={() => (kids.length && u.id !== me.id ? go('leader', { root: u.id }) : u.id !== me.id ? go('devotee', { uid: u.id }) : go('dashboard'))}>
          <b>{api.displayName(u)}</b><span className="small faint">{u.initiatedName ? u.name + ' · ' : ''}{ROLE_LABEL[u.role === 'devotee' && kids.length ? 'leader' : u.role]}{kids.length ? ` · ${total} in line` : ''}</span>
        </button>
        {api.groupById(u.groupId) && <span className="tag-g" title={u.groupPinned ? 'Placed in this group by hand' : 'Group'}>{api.groupById(u.groupId)!.name}{u.groupPinned ? ' (by hand)' : ''}</span>}
        <span className={'dot-s ' + (st?.today || 'missing')} title={st?.today === 'sub' ? 'Submitted today' : st?.today === 'draft' ? 'Draft today' : 'Not yet today'} />
        <span className="num small tavg">{st ? fmt0(st.avg) : '—'}</span>
        {u.id !== me.id && api.managesTemple(me) && (me.role === 'president' || u.role !== 'president') && <button className="btn ghost xs" onClick={() => onMove(u)}>Move</button>}
        {api.managesTemple(me) && <button className="btn ghost xs" onClick={() => onGroup(u)}>Group</button>}
        {!u.active && <span className="pill p-missing">Inactive</span>}
      </div>
      {open && kids.length > 0 && <ul>{kids.map(k => <TreeNode key={k.id} u={k} depth={depth + 1} stats={stats} onMove={onMove} onGroup={onGroup} />)}</ul>}
    </li>
  );
}

export function MoveModal({ u, onClose }: { u: User; onClose: () => void }) {
  const { me, toast } = useApp();
  const [to, setTo] = useState(u.leaderId || '');
  const candidates = api.db_().users.filter(x => x.id !== u.id && x.role !== 'admin').sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Modal title={`Change reporting leader · ${u.name}`} onClose={onClose}>
      <p className="small">Circular reporting and cross-temple reporting are blocked. Every change is kept in the hierarchy history.</p>
      <div className="field">
        <label htmlFor="move-to">New reporting leader</label>
        <select id="move-to" value={to} onChange={e => setTo(e.target.value)}>
          {candidates.map(c => <option key={c.id} value={c.id}>{c.name}{c.initiatedName ? ` (${c.initiatedName})` : ''} · {api.templeById(c.templeId)?.name}</option>)}
        </select>
      </div>
      <div className="row gap end"><button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" onClick={() => { try { api.reassign(me.id, u.id, to); toast(`${u.name} now reports to ${api.userById(to)?.name}`); onClose(); } catch (e) { toast((e as Error).message, 'err'); } }}>Save change</button></div>
    </Modal>
  );
}

export function HierarchyPage() {
  const { me, today, rev, go } = useApp();
  const [move, setMove] = useState<User | null>(null);
  const [grp, setGrp] = useState<User | null>(null);
  const temple = api.templeById(me.templeId)!;
  const pres = api.userById(temple.presidentId)!;
  const members = [pres, ...api.descendants(pres.id)];
  const stats = useMemo(() => {
    const m = api.entriesFor(me.id, members.map(x => x.id), monthStart(today), today);
    const out = new Map<string, { avg: number; today: string }>();
    m.forEach((es, id) => { const s = es.filter(e => e.status === 'submitted'); const t = es.find(e => e.date === today); out.set(id, { avg: avg(s.map(e => e.score!.total)), today: t ? (t.status === 'submitted' ? 'sub' : 'draft') : 'missing' }); });
    return out;
  }, [rev, me.id]);
  const hist = api.db_().hier.filter(h => api.userById(h.uid)?.templeId === temple.id);
  return (
    <div className="page">
      <PageHead eyebrow={temple.name} title="Congregation hierarchy" sub="Any depth is supported. Numbers show this month's average score; the dot shows today's submission. The tag shows each person's group."
        actions={<button className="btn ghost sm" onClick={() => go('groups')}>Manage groups</button>} />
      <Card>
        <ul className="tree"><TreeNode u={pres} depth={0} stats={stats} onMove={setMove} onGroup={setGrp} /></ul>
      </Card>
      <Card title="Assignment history">
        {hist.length ? <ul className="hist">{hist.map((h, i) => <li key={i}>{fmtStamp(h.at)}: <b>{api.userById(h.uid)?.name}</b> moved from {api.userById(h.from)?.name || '—'} to {api.userById(h.to)?.name} by {api.userById(h.by)?.name}</li>)}</ul> : <p className="faint">No changes yet.</p>}
      </Card>
      {move && <MoveModal u={move} onClose={() => setMove(null)} />}
      {grp && <MemberGroupModal u={grp} onClose={() => setGrp(null)} />}
    </div>
  );
}

// ---------- devotee management ----------
export function InviteModal({ onClose }: { onClose: () => void }) {
  const { me, toast } = useApp();
  // Anyone in the president's temple, or in a leader's own reporting line, can be chosen. Choosing
  // someone with nobody under them yet makes them a leader once the invited devotee joins.
  const leaders = [me, ...api.visibleDevotees(me.id).filter(u => u.active).sort((a, b) => api.fullName(a).localeCompare(api.fullName(b)))];
  const [f, setF] = useState({ name: '', email: '', mobile: '', isInitiated: false, initiatedName: '', deekshaGuru: '', leaderId: leaders[0]?.id || me.id });
  const initOk = !f.isInitiated || (f.initiatedName.trim() && f.deekshaGuru.trim());
  return (
    <Modal title="Invite a devotee" onClose={onClose}>
      <p className="small">{api.managesTemple(me) ? 'Invitations you send are approved immediately. To make someone a leader, choose them as the reporting leader.' : 'Your temple president approves the invitation before the account is created.'}</p>
      <div className="grid2">
        <div className="field"><label htmlFor="inv-name">Original (legal) name</label><input id="inv-name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></div>
        <div className="field"><label htmlFor="inv-email">Email</label><input id="inv-email" type="email" value={f.email} onChange={e => setF({ ...f, email: e.target.value })} /></div>
        <div className="field"><label htmlFor="inv-mobile">Mobile</label><input id="inv-mobile" type="tel" value={f.mobile} onChange={e => setF({ ...f, mobile: e.target.value })} /></div>
        <div className="field"><label htmlFor="inv-leader">Reporting leader</label><select id="inv-leader" value={f.leaderId} onChange={e => setF({ ...f, leaderId: e.target.value })}>{leaders.map(l => <option key={l.id} value={l.id}>{api.fullName(l)}</option>)}</select></div>
      </div>
      <div className="field"><label>Is this an initiated devotee?</label>
        <Seg label="Initiated devotee" value={f.isInitiated ? 'yes' : 'no'} options={[{ v: 'no', l: 'Not initiated' }, { v: 'yes', l: 'Initiated' }]} onChange={v => setF({ ...f, isInitiated: v === 'yes' })} /></div>
      {f.isInitiated && <div className="grid2">
        <div className="field"><label htmlFor="inv-iname">Initiated name</label><input id="inv-iname" placeholder="e.g. Madhava Dasa" value={f.initiatedName} onChange={e => setF({ ...f, initiatedName: e.target.value })} /></div>
        <div className="field"><label htmlFor="inv-guru">Guru Maharaj (Deeksha Guru)</label><input id="inv-guru" value={f.deekshaGuru} onChange={e => setF({ ...f, deekshaGuru: e.target.value })} /></div>
      </div>}
      <div className="row gap end"><button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!f.name || !(api.isLive() ? f.email : f.email || f.mobile) || !initOk} onClick={() => { try { api.invite(me.id, f).catch(() => undefined); toast(api.isLive() ? (api.managesTemple(me) ? 'Invitation sent. They can now sign in with their email.' : 'Invitation sent for approval') : 'Invitation sent'); onClose(); } catch (e) { toast((e as Error).message, 'err'); } }}>Send invitation</button></div>
    </Modal>
  );
}

export function PeoplePage() {
  const { me, toast, rev, go } = useApp();
  const [q, setQ] = useState('');
  const [move, setMove] = useState<User | null>(null);
  const [inv, setInv] = useState(false);
  const [pinFor, setPinFor] = useState<User | null>(null);
  const [review, setReview] = useState<{ r: SignupRequest; approve: boolean } | null>(null);
  const signups = api.signupRequests(me.id);
  const people = [me, ...api.visibleDevotees(me.id)].filter(u => !q || (u.name + u.email + (u.initiatedName || '')).toLowerCase().includes(q.toLowerCase()));
  const invites = api.invitesFor(me.id);
  return (
    <div className="page">
      <PageHead eyebrow={api.templeById(me.templeId)?.name} title="Devotee management" sub="Create and manage leaders and devotees, approve invitations, and activate or deactivate accounts." actions={<><button className="btn ghost" onClick={() => go('onboard')}>Bulk upload from Excel</button><button className="btn ghost" onClick={() => go('import')}>Import past Sadhana</button><button className="btn primary" onClick={() => setInv(true)}>Invite devotee</button></>} />
      {signups.length > 0 && (
        <Card title={`Sign-up requests (${signups.length})`} sub="These devotees signed themselves up. Approve to add them to the temple and choose who they report to." id="signup-requests">
          {signups.map(r => (
            <div key={r.id} className="signup-req">
              <div><b>{r.name}</b><div className="small faint">{fmtMobileShort(r.mobile)} · asked {fmtStamp(r.at)}{me.role === 'admin' ? ` · ${api.templeById(r.templeId)?.name}` : ''}</div></div>
              <div className="row gap"><button className="btn ghost sm" onClick={() => setReview({ r, approve: false })}>Reject</button><button className="btn primary sm" onClick={() => setReview({ r, approve: true })}>Approve…</button></div>
            </div>
          ))}
        </Card>
      )}
      {invites.filter(i => i.status === 'pending').length > 0 && (
        <Card title="Invitations awaiting approval">
          {invites.filter(i => i.status === 'pending').map(i => (
            <div key={i.id} className="corr"><div className="who"><div><b>{i.name}</b><div className="small faint">{i.email} · {i.mobile} · invited by {api.userById(i.by)?.name} to report to {api.displayName(api.userById(i.leaderId))}</div></div></div>
              <div className="row gap"><button className="btn ghost sm" onClick={() => { api.reviewInvite(me.id, i.id, false); toast('Invitation declined'); }}>Decline</button><button className="btn primary sm" onClick={() => { api.reviewInvite(me.id, i.id, true); toast(`${i.name} added`); }}>Approve</button></div></div>
          ))}
        </Card>
      )}
      {api.isLive() && invites.some(i => i.status === 'approved' && !i.claimed) && (
        <Card title="Invited, not signed in yet" sub="Their account is created the first time they sign in with this email.">
          {invites.filter(i => i.status === 'approved' && !i.claimed).map(i => (
            <div key={i.id} className="corr"><div className="who"><div><b>{i.name}</b><div className="small faint">{i.email}{i.leaderId ? ` · will report to ${api.displayName(api.userById(i.leaderId))}` : ''}</div></div></div></div>
          ))}
        </Card>
      )}
      <Card title={`${people.length} people`} actions={<input type="search" id="people-q" placeholder="Search name or email" value={q} onChange={e => setQ(e.target.value)} aria-label="Search people" />}>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Name</th><th>Devotee ID</th><th>Role</th><th>Reporting leader</th><th>Group</th><th>Contact</th><th>Joined</th><th>Status</th><th></th></tr></thead>
            <tbody>{people.map(u => (
              <tr key={u.id}>
                <td><div className="who"><Avatar u={u} size={26} /><button className="linkish" onClick={() => go(u.id === me.id ? 'profile' : 'devotee', { uid: u.id })}>{api.fullName(u)}</button></div></td>
                <td className="small">{u.devoteeId}</td>
                <td className="small">{ROLE_LABEL[u.role === 'devotee' && api.children(u.id).length ? 'leader' : u.role]}{api.isCoordinator(u) && <span className="pill p-sub coord-tag">Temple coordinator</span>}</td>
                <td className="small">{api.displayName(api.userById(u.leaderId))}</td>
                <td className="small">{api.groupById(u.groupId)?.name || '—'}</td>
                <td className="small">{u.email}<br />{u.mobile}</td>
                <td className="small">{fmtDate(u.joined, true)}</td>
                <td>{u.active ? <span className="pill p-sub">Active</span> : <span className="pill p-missing">Inactive</span>}</td>
                <td className="row gap">{u.id !== me.id && (me.role !== 'president' && me.role !== 'admin' ? u.role !== 'president' && !api.isCoordinator(u) : true) && <><button className="btn ghost xs" onClick={() => setMove(u)}>Change leader</button>{api.isLive() && <button className="btn ghost xs" onClick={() => setPinFor(u)}>Set PIN</button>}<button className="btn ghost xs" onClick={() => { api.setActive(me.id, u.id, !u.active); toast(`${u.name} ${u.active ? 'activated' : 'deactivated'}`); }}>{u.active ? 'Deactivate' : 'Activate'}</button></>}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      </Card>
      {move && <MoveModal u={move} onClose={() => setMove(null)} />}
      {inv && <InviteModal onClose={() => setInv(false)} />}
      {pinFor && <SetPinModal u={pinFor} onClose={() => setPinFor(null)} />}
      {review && <ReviewSignupModal r={review.r} approve={review.approve} onClose={() => setReview(null)} />}
      {void rev}
    </div>
  );
}

const fmtMobileShort = (m: string) => { const d = m.replace(/\D/g, '').slice(-10); return d.length === 10 ? `${d.slice(0, 5)} ${d.slice(5)}` : m; };

/** Approve a sign-up (choosing the reporting leader) or turn it down. */
function ReviewSignupModal({ r, approve, onClose }: { r: SignupRequest; approve: boolean; onClose: () => void }) {
  const { me, toast } = useApp();
  const temple = api.templeById(r.templeId);
  const candidates = api.db_().users.filter(u => u.templeId === r.templeId && u.active && u.role !== 'admin').sort((a, b) => api.displayName(a).localeCompare(api.displayName(b)));
  const [leader, setLeader] = useState(temple?.presidentId && candidates.some(c => c.id === temple.presidentId) ? temple.presidentId : candidates[0]?.id || '');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setErr(''); setBusy(true);
    try {
      await api.reviewSignup(me.id, r.id, approve, approve ? leader : undefined, note);
      toast(approve ? `${r.name} approved and now reports to ${api.displayName(api.userById(leader))}` : `${r.name}'s request was turned down`);
      onClose();
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  return (
    <Modal title={(approve ? 'Approve ' : 'Turn down ') + r.name} onClose={onClose}>
      {approve ? (
        <>
          <p className="small">{r.name} ({fmtMobileShort(r.mobile)}) will join {temple?.name}. Choose the congregation leader they will report to. You can change it later under Devotee management.</p>
          <div className="field"><label htmlFor="su-leader">Reporting leader</label>
            <select id="su-leader" value={leader} onChange={e => setLeader(e.target.value)}>
              {candidates.map(c => <option key={c.id} value={c.id}>{api.fullName(c)} · {c.id === temple?.presidentId ? 'Temple president' : ROLE_LABEL[c.role === 'devotee' && api.children(c.id).length ? 'leader' : c.role]}</option>)}
            </select></div>
        </>
      ) : (
        <>
          <p className="small">{r.name} will not be able to sign in. They may send a new request later.</p>
          <div className="field"><label htmlFor="su-note">Reason (optional)</label><input id="su-note" value={note} onChange={e => setNote(e.target.value)} /></div>
        </>
      )}
      {err && <p className="err" role="alert">{err}</p>}
      <div className="row gap end"><button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className={'btn ' + (approve ? 'primary' : 'danger')} id="su-confirm" disabled={busy || (approve && !leader)} onClick={go}>{busy ? 'Saving…' : approve ? 'Approve and add' : 'Turn down'}</button></div>
    </Modal>
  );
}

// ---------- temple settings ----------
export function TemplePage() {
  const { me, toast, rev, go } = useApp();
  const t = api.templeById(me.templeId)!;
  const [f, setF] = useState({ name: t.name, city: t.city, backfillDays: t.backfillDays, green: t.green, amber: t.amber, reminder: t.reminder, tz: t.tz });
  const groups = api.db_().groups.filter(g => g.templeId === t.id);
  return (
    <div className="page narrow">
      <PageHead eyebrow="Temple management" title={t.name} sub="Settings that apply to everyone in this temple." />
      <Card title="Temple settings">
        <div className="grid2">
          <div className="field"><label htmlFor="t-name">Temple name</label><input id="t-name" value={f.name} onChange={e => setF({ ...f, name: e.target.value })} /></div>
          <div className="field"><label htmlFor="t-city">City</label><input id="t-city" value={f.city} onChange={e => setF({ ...f, city: e.target.value })} /></div>
          <div className="field"><label htmlFor="t-tz">Time zone</label><select id="t-tz" value={f.tz} onChange={e => setF({ ...f, tz: e.target.value })}><option value="Asia/Kolkata">Asia/Kolkata (IST)</option></select></div>
          <div className="field"><label htmlFor="t-back">Previous-day entries allowed</label><select id="t-back" value={f.backfillDays} onChange={e => setF({ ...f, backfillDays: Number(e.target.value) })}>{[0, 1, 2, 3, 7].map(n => <option key={n} value={n}>{n === 0 ? 'Same day only' : `Up to ${n} day${n > 1 ? 's' : ''} back`}</option>)}</select></div>
          <div className="field"><label htmlFor="t-green">“Target achieved” from score</label><input id="t-green" type="number" min={1} max={100} value={f.green} onChange={e => setF({ ...f, green: Number(e.target.value) })} /></div>
          <div className="field"><label htmlFor="t-amber">“Partly achieved” from score</label><input id="t-amber" type="number" min={1} max={100} value={f.amber} onChange={e => setF({ ...f, amber: Number(e.target.value) })} /></div>
          <div className="field"><label htmlFor="t-rem">Default reminder time</label><input id="t-rem" type="time" value={f.reminder} onChange={e => setF({ ...f, reminder: e.target.value })} /></div>
        </div>
        <div className="row end"><button className="btn primary" onClick={() => { if (f.amber >= f.green) { toast('“Partly achieved” must be lower than “Target achieved”', 'warn'); return; } api.updateTemple(me.id, t.id, f); toast('Temple settings saved'); }}>Save settings</button></div>
      </Card>
      <Card title="Congregation groups" actions={<button className="btn ghost sm" onClick={() => go('groups')}>Manage groups</button>}>
        {!groups.length && <p className="small faint">No groups yet.</p>}
        <ul className="hist">{groups.map(g => <li key={g.id}><b>{g.name}</b> · led by {api.fullName(api.userById(g.leaderId))} · {api.groupMembers(g.id).length} members</li>)}</ul>
      </Card>
      {void rev}
    </div>
  );
}

// ---------- scoring configuration ----------
export function ScoringPage() {
  const { me, toast, rev, today } = useApp();
  const t = api.templeById(me.templeId)!;
  const versions = api.rulesFor(t.id);
  const cur = api.ruleForUser(me.id, today);
  const [f, setF] = useState<RuleVersion>({ ...cur, effectiveFrom: addDays(today, 1) });
  const total = f.mangala + f.sb + f.chantMax + f.readMax;
  const sample = { mangala: true, sb: false, r: [10, 4, 2, 2] as [number, number, number, number], acts: [{ id: 'x', type: 'Reading' as const, name: 'Bhagavad Gita', min: 60, notes: '' }] };
  const prevS = computeScore(sample, cur), nextS = computeScore(sample, f);
  const num = (k: keyof RuleVersion, label: string, step = 1) => (
    <div className="field" key={k}><label htmlFor={'sc-' + k}>{label}</label><input id={'sc-' + k} type="number" step={step} min={0} value={f[k] as number} onChange={e => setF({ ...f, [k]: Number(e.target.value) })} /></div>
  );
  return (
    <div className="page">
      <PageHead eyebrow={t.name} title="Scoring rules" sub="Rules are versioned by effective date. Each record keeps the score calculated under the rules in force on its date." />
      <div className="grid2">
        <Card title="Create a new version">
          <div className="grid2 tight">
            {num('mangala', 'Mangala Arati points')}
            {num('sb', 'SB class points')}
            {num('w1', 'Per round before 10 AM')}
            {num('w2', 'Per round 10 AM–6 PM')}
            {num('w3', 'Per round 6–9 PM')}
            {num('w4', 'Per round after 9 PM')}
            {num('chantMax', 'Maximum chanting score')}
            {num('readMax', 'Maximum reading score')}
            {num('chantTarget', 'Chanting target (rounds)')}
            {num('readTarget', 'Reading/hearing target (min)', 5)}
            {num('bonusPerRound', 'Additional points per extra round', 0.5)}
            {num('bonusMax', 'Maximum additional points')}
            <div className="field"><label htmlFor="sc-a9">Score rounds after 9 PM</label><select id="sc-a9" value={f.scoreAfter9 ? 'y' : 'n'} onChange={e => setF({ ...f, scoreAfter9: e.target.value === 'y' })}><option value="n">No, record only</option><option value="y">Yes</option></select></div>
            <div className="field"><label htmlFor="sc-eff">Effective from</label><input id="sc-eff" type="date" min={today} value={f.effectiveFrom} onChange={e => setF({ ...f, effectiveFrom: e.target.value })} /></div>
          </div>
          <p className={'small ' + (total === 100 ? 'faint' : 'warn-t')}>Activity maximums total {total} (must be 100).</p>
          <div className="row end"><button className="btn primary" onClick={() => { try { api.addRuleVersion(me.id, { ...f, templeId: t.id }); toast('New scoring version saved'); } catch (e) { toast((e as Error).message, 'err'); } }}>Save version</button></div>
        </Card>
        <div className="stack">
          <Card title="Preview on a sample day" sub="Mangala Arati yes, SB no, rounds 10 / 4 / 2 / 2, 60 min reading">
            <table className="tbl compact"><thead><tr><th></th><th className="num">Current</th><th className="num">New</th></tr></thead>
              <tbody>{(['mangala', 'sb', 'chant', 'read', 'total', 'bonus'] as const).map(k => <tr key={k}><td>{{ mangala: 'Mangala Arati', sb: 'SB class', chant: 'Japa', read: 'Reading', total: 'Standard total', bonus: 'Additional' }[k]}</td><td className="num">{fmt1(prevS[k])}</td><td className="num"><b>{fmt1(nextS[k])}</b></td></tr>)}</tbody></table>
          </Card>
          <Card title="Version history">
            <ul className="hist">{versions.map(v => <li key={v.id}><b>From {fmtDate(v.effectiveFrom, true)}</b>{v.id === cur.id ? <span className="pill p-sub">In force</span> : v.effectiveFrom > today ? <span className="pill p-draft">Scheduled</span> : ''}<div className="small faint">MA {v.mangala}, SB {v.sb}, rounds {v.w1}/{v.w2}/{v.w3}/{v.scoreAfter9 ? v.w4 : '–'}, chant max {v.chantMax}, reading {v.readMax} for {v.readTarget} min, target {v.chantTarget} rounds, +{v.bonusPerRound} per extra round (max {v.bonusMax}) · by {api.userById(v.createdBy)?.name}</div></li>)}</ul>
          </Card>
        </div>
      </div>
      {void rev}
    </div>
  );
}

// ---------- administration ----------
export function AdminPage() {
  const { me, toast, rev, go } = useApp();
  const [pinFor, setPinFor] = useState<User | null>(null);
  const st = api.platformStats();
  const [nt, setNt] = useState({ name: '', city: 'Hyderabad', pres: '', email: '' });
  const [q, setQ] = useState('');
  const [grant, setGrant] = useState({ uid: '', reason: '' });
  const users = api.db_().users.filter(u => u.role !== 'admin' && (!q || (u.name + u.email).toLowerCase().includes(q.toLowerCase())));
  const grants = api.db_().grants.filter(g => g.adminId === me.id);
  return (
    <div className="page">
      <PageHead eyebrow="Platform administration" title="Administration" sub="Operational figures only. Individual Sadhana data is hidden from administrators unless a time-limited support grant is approved." />
      <div className="kpis">
        <Kpi label="Temples" value={st.temples} />
        <Kpi label="User accounts" value={st.users} note={`${st.active} active`} />
        <Kpi label="Submissions today" value={st.submissionsToday} />
        <Kpi label="Submissions, 30 days" value={st.submissions30.toLocaleString('en-IN')} />
        <Kpi label="Open drafts" value={st.drafts} />
      </div>
      <div className="grid2">
        <Card title="Temples">
          <table className="tbl compact"><thead><tr><th>Temple</th><th>President</th><th className="num">Users</th><th className="num">30-day submissions</th><th>Status</th></tr></thead>
            <tbody>{st.byTemple.map(({ t, users: n, subs }) => <tr key={t.id}><td><b>{t.name}</b><div className="small faint">{t.city} · since {fmtDate(t.created, true)}</div></td><td className="small">{api.fullName(api.userById(t.presidentId))}</td><td className="num">{n}</td><td className="num">{subs}</td>
              <td><button className="btn ghost xs" onClick={() => { api.updateTemple(me.id, t.id, { active: !t.active }); toast(`${t.name} ${t.active ? 'activated' : 'deactivated'}`); }}>{t.active ? 'Active · deactivate' : 'Inactive · activate'}</button></td></tr>)}</tbody></table>
          <h3 className="rec-h">Onboard a whole temple from Excel</h3>
          <p className="small">Upload the temple's details, leaders and devotees with who reports to whom, in one sheet.</p>
          <div className="row"><button className="btn" onClick={() => go('onboard')}>Open bulk onboarding</button></div>
          <h3 className="rec-h">Add a temple</h3>
          <div className="grid2 tight">
            <div className="field"><label htmlFor="nt-name">Temple name</label><input id="nt-name" value={nt.name} onChange={e => setNt({ ...nt, name: e.target.value })} /></div>
            <div className="field"><label htmlFor="nt-city">City</label><input id="nt-city" value={nt.city} onChange={e => setNt({ ...nt, city: e.target.value })} /></div>
            <div className="field"><label htmlFor="nt-pres">Temple president</label><input id="nt-pres" value={nt.pres} onChange={e => setNt({ ...nt, pres: e.target.value })} /></div>
            <div className="field"><label htmlFor="nt-email">President's email</label><input id="nt-email" type="email" value={nt.email} onChange={e => setNt({ ...nt, email: e.target.value })} /></div>
          </div>
          <div className="row end"><button className="btn primary" disabled={!nt.name || !nt.pres || (api.isLive() && !nt.email)} onClick={() => { api.createTemple(me.id, nt.name, nt.city, nt.pres, nt.email).catch(() => undefined); setNt({ name: '', city: 'Hyderabad', pres: '', email: '' }); toast(api.isLive() ? 'Temple created with default scoring rules. The president can now sign in with their email.' : 'Temple created with default scoring rules'); }}>Create temple</button></div>
        </Card>
        <Card title="Support access" sub="For troubleshooting a specific account. Needs a reason, is approved by the temple president, expires after 1 hour, and is audited.">
          <div className="field"><label htmlFor="ga-u">Account</label><select id="ga-u" value={grant.uid} onChange={e => setGrant({ ...grant, uid: e.target.value })}><option value="">Choose an account</option>{api.db_().users.filter(u => u.role !== 'admin').map(u => <option key={u.id} value={u.id}>{u.name} · {api.templeById(u.templeId)?.name}</option>)}</select></div>
          <div className="field"><label htmlFor="ga-r">Reason</label><input id="ga-r" value={grant.reason} onChange={e => setGrant({ ...grant, reason: e.target.value })} placeholder="e.g. Devotee reports missing submission from 12 Nov" /></div>
          <div className="row end"><button className="btn" disabled={!grant.uid || grant.reason.length < 8} onClick={() => { api.grantSupport(me.id, grant.uid, grant.reason); toast('Support access granted for 1 hour'); setGrant({ uid: '', reason: '' }); }}>Request and grant</button></div>
          {grants.length > 0 && <ul className="hist">{grants.map(g => <li key={g.id}><b>{api.userById(g.uid)?.name}</b> · {g.reason} · until {fmtStamp(g.until)} {Date.parse(g.until) < Date.now() ? <span className="pill p-missing">Expired</span> : <span className="pill p-sub">Active</span>}</li>)}</ul>}
        </Card>
      </div>
      <Card title="Accounts" actions={<input type="search" id="adm-q" placeholder="Search accounts" value={q} onChange={e => setQ(e.target.value)} aria-label="Search accounts" />}>
        <div className="tbl-wrap"><table className="tbl compact"><thead><tr><th>Name</th><th>Temple</th><th>Role</th><th>Email / mobile</th><th>Status</th></tr></thead>
          <tbody>{users.slice(0, 80).map(u => <tr key={u.id}><td>{api.fullName(u)}</td><td className="small">{api.templeById(u.templeId)?.name}</td><td className="small">{ROLE_LABEL[u.role]}</td><td className="small">{u.email}{u.email && u.mobile ? <br /> : null}{u.mobile}</td>
            <td className="row gap"><button className="btn ghost xs" onClick={() => { api.setActive(me.id, u.id, !u.active); toast(`${u.name} ${u.active ? 'activated' : 'deactivated'}`); }}>{u.active ? 'Active · deactivate' : 'Inactive · activate'}</button>{api.isLive() && <button className="btn ghost xs" onClick={() => setPinFor(u)}>Set PIN</button>}</td></tr>)}</tbody></table></div>
      </Card>
      {pinFor && <SetPinModal u={pinFor} onClose={() => setPinFor(null)} />}
      {void rev}
    </div>
  );
}

export function AuditPage() {
  const { me, rev } = useApp();
  const [f, setF] = useState<'all' | 'denied' | 'coord'>('all');
  const [q, setQ] = useState('');
  let log;
  try { log = api.auditLog(me.id); } catch (e) { return <Denied why={(e as Error).message} />; }
  const rows = log.filter(a => (f === 'all' || (f === 'denied' ? a.outcome === 'denied' : a.coord)) && (!q || (a.action + a.detail + (api.userById(a.actor)?.name || '')).toLowerCase().includes(q.toLowerCase())));
  return (
    <div className="page">
      <PageHead eyebrow={me.role === 'admin' ? 'Platform' : api.templeById(me.templeId)?.name} title="Audit log" sub="Submissions, corrections, configuration changes and blocked access attempts." />
      <Card actions={<div className="row gap wrap"><input type="search" id="audit-q" placeholder="Search" value={q} onChange={e => setQ(e.target.value)} aria-label="Search audit log" /><Seg label="Outcome" value={f} onChange={setF} options={[{ v: 'all', l: 'All events' }, { v: 'denied', l: 'Blocked only' }, ...(me.role === 'president' ? [{ v: 'coord' as const, l: 'Coordinators' }] : [])]} /></div>}>
        <div className="tbl-wrap"><table className="tbl compact">
          <thead><tr><th>When</th><th>Who</th><th>Action</th><th>Target</th><th>Outcome</th><th>Detail</th></tr></thead>
          <tbody>{rows.slice(0, 200).map(a => <tr key={a.id}><td className="small">{fmtStamp(a.at)}</td><td className="small">{api.userById(a.actor)?.name || a.actor}{a.coord && <span className="pill p-sub coord-tag" title="Done as temple coordinator">Coordinator</span>}</td><td className="small mono">{a.action}</td><td className="small">{api.userById(a.target.split('|')[0])?.name || a.target}{a.target.includes('|') ? ' · ' + a.target.split('|')[1] : ''}</td>
            <td>{a.outcome === 'ok' ? <span className="pill p-sub">Allowed</span> : <span className="pill p-red">Blocked</span>}</td><td className="small">{a.detail}</td></tr>)}</tbody>
        </table></div>
        {!rows.length && <Empty title="No events" />}
      </Card>
      {void rev}
    </div>
  );
}
