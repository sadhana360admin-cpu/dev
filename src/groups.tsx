// Congregation groups: the temple president names groups, picks each group's leader, places people
// in groups and sees statistics group by group.
//
// A group is a congregation leader and everyone in their reporting line. If a leader further down
// that line leads a group of their own, their part of the line belongs to that group instead.
// The president can also place one person in a group by hand.
import React, { useMemo, useState } from 'react';
import { User, Group, addDays, weekStart, avg, fmtDate, fmtMonth } from './core';
import * as api from './api';
import { useApp, PageHead, Card, Kpi, fmt0, fmt1, fmtPct, fmtHrs, Avatar, Empty, Modal } from './ui';
import { LineChart, Legend } from './charts';
import { buildRows, aggregate, TeamTable, Row } from './leader';

const G_COLORS = ['var(--s1)', 'var(--s2)', 'var(--s3)', 'var(--s4)', 'var(--s5)', 'var(--s6)'];
const NONE = 'none';

/** Who would be in a group led by `leaderId`, as things stand (people placed by hand are left where they are). */
function wouldJoin(leaderId: string, groupId?: string): User[] {
  const L = api.userById(leaderId);
  if (!L) return [];
  const leadsOther = (u: User) => api.db_().groups.some(g => g.leaderId === u.id && g.id !== groupId && g.templeId === L.templeId);
  return [L, ...api.descendants(L.id)].filter(p => {
    if (p.groupPinned) return p.groupId === groupId && !!groupId;
    for (let x: User | undefined = p; x && x.id !== L.id; x = api.userById(x.leaderId)) if (leadsOther(x)) return false;
    return true;
  });
}

export function GroupModal({ group, onClose, onSaved }: { group?: Group; onClose: () => void; onSaved?: (g: string) => void }) {
  const { me, toast } = useApp();
  const t = group?.templeId ?? me.templeId!;
  const [name, setName] = useState(group?.name ?? '');
  const [leader, setLeader] = useState(group?.leaderId ?? '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const groups = api.templeGroups(t);
  const people = api.db_().users.filter(u => u.templeId === t && u.active && u.role !== 'admin' && !api.isPending(u))
    .sort((a, b) => Number(api.isLeaderish(b)) - Number(api.isLeaderish(a)) || api.displayName(a).localeCompare(api.displayName(b)));
  const joining = leader ? wouldJoin(leader, group?.id) : [];
  const save = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setErr(''); setBusy(true);
    try {
      await api.saveGroup(me.id, { id: group?.id, templeId: t, name, leaderId: leader });
      toast(group ? 'Group saved' : `Group "${name.trim()}" created`);
      const saved = api.templeGroups(t).find(g => g.name.toLowerCase() === name.trim().replace(/\s+/g, ' ').toLowerCase());
      onClose();
      if (saved) onSaved?.(saved.id);
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={group ? `Edit group · ${group.name}` : 'New group'} onClose={onClose}>
      <form onSubmit={save}>
        <div className="field">
          <label htmlFor="grp-name">Group name</label>
          <input id="grp-name" maxLength={60} value={name} onChange={e => setName(e.target.value)} placeholder="For example: Kukatpally Sanga" autoFocus />
        </div>
        <div className="field">
          <label htmlFor="grp-leader">Group leader</label>
          <select id="grp-leader" value={leader} onChange={e => setLeader(e.target.value)}>
            <option value="">Choose a leader…</option>
            {people.map(u => {
              const leads = groups.find(g => g.leaderId === u.id && g.id !== group?.id);
              return <option key={u.id} value={u.id} disabled={!!leads}>{api.fullName(u)}{api.children(u.id).length ? ` · ${api.descendants(u.id).length} in line` : ''}{leads ? ` · already leads ${leads.name}` : ''}</option>;
            })}
          </select>
        </div>
        {leader && (
          <p className="small" id="grp-preview">
            <b>{joining.length}</b> {joining.length === 1 ? 'person' : 'people'} will be in this group: {api.displayName(api.userById(leader))}
            {joining.length > 1 ? ' and everyone in their reporting line' : ''}{joining.length > 1 && groups.some(g => g.id !== group?.id) ? ', except anyone in another group\'s line or placed by hand' : ''}.
            New devotees who report to them join automatically.
          </p>
        )}
        {err && <p className="err" role="alert">{err}</p>}
        <div className="row gap end">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : group ? 'Save group' : 'Create group'}</button>
        </div>
      </form>
    </Modal>
  );
}

/** Change which group one person is in. */
export function MemberGroupModal({ u, onClose }: { u: User; onClose: () => void }) {
  const { me, toast } = useApp();
  const groups = api.templeGroups(u.templeId);
  const [to, setTo] = useState<string>(u.groupPinned && u.groupId ? u.groupId : 'auto');
  const [busy, setBusy] = useState(false);
  const auto = api.groupById(api.autoGroupFor(u.id));
  const save = async () => {
    setBusy(true);
    try {
      await api.setMemberGroup(me.id, u.id, to === 'auto' ? null : to);
      const g = api.groupById(api.userById(u.id)?.groupId);
      toast(g ? `${api.displayName(u)} is now in ${g.name}` : `${api.displayName(u)} is not in any group`);
      onClose();
    } catch (e) { toast((e as Error).message, 'err'); }
    finally { setBusy(false); }
  };
  return (
    <Modal title={`Group · ${api.displayName(u)}`} onClose={onClose}>
      <p className="small">Currently: <b>{api.groupById(u.groupId)?.name || 'not in a group'}</b>{u.groupPinned ? ' (placed by hand)' : ''}.</p>
      <div className="field">
        <label htmlFor="mg-to">Group</label>
        <select id="mg-to" value={to} onChange={e => setTo(e.target.value)}>
          <option value="auto">Automatic: follow their reporting leader ({auto ? auto.name : 'no group'})</option>
          {groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select>
      </div>
      <p className="small faint">Automatic is best for most people: they move with their reporting leader. Choose a group only when someone should be counted in a different group from their leader's.</p>
      <div className="row gap end">
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy} onClick={save}>Save</button>
      </div>
    </Modal>
  );
}

interface GroupStat { id: string; name: string; leader?: User; members: User[]; rows: Row[]; a: ReturnType<typeof aggregate> }

export function GroupsPage() {
  const { me, today, go, params, rev, toast } = useApp();
  const temple = api.templeById(me.templeId)!;
  const [editing, setEditing] = useState<Group | 'new' | null>(null);
  const [placing, setPlacing] = useState<User | null>(null);
  const sel = params.g || '';
  const groups = api.templeGroups(temple.id);
  const members = useMemo(() => [me, ...api.visibleDevotees(me.id)].filter(u => u.templeId === temple.id), [rev, me.id]);
  const rows = useMemo(() => buildRows(me.id, members, today), [rev, me.id]);
  const stats: GroupStat[] = groups.map(g => {
    const ms = members.filter(m => m.groupId === g.id);
    const ids = new Set(ms.map(m => m.id));
    const gr = rows.filter(r => ids.has(r.u.id));
    return { id: g.id, name: g.name, leader: api.userById(g.leaderId), members: ms, rows: gr, a: aggregate(gr) };
  });
  const ungrouped = members.filter(m => !m.groupId || !groups.some(g => g.id === m.groupId));
  const ugIds = new Set(ungrouped.map(m => m.id));
  const ugRows = rows.filter(r => ugIds.has(r.u.id));
  const noneStat: GroupStat = { id: NONE, name: 'Not in a group', members: ungrouped, rows: ugRows, a: aggregate(ugRows) };
  const all = aggregate(rows);
  const cur = sel === NONE ? noneStat : stats.find(s => s.id === sel);

  // Weekly average score per group, last 13 weeks.
  const from = addDays(weekStart(today), -7 * 12);
  const weeks = Array.from({ length: 13 }, (_, i) => addDays(from, i * 7));
  const flat = useMemo(() => [...api.entriesFor(me.id, members.map(m => m.id), from, today).values()].flat().filter(e => e.status === 'submitted'), [rev, me.id]);
  const wkAvg = (ids: Set<string> | null) => weeks.map(w => { const x = flat.filter(e => e.date >= w && e.date <= addDays(w, 6) && (!ids || ids.has(e.uid))); return x.length ? avg(x.map(e => e.score!.total)) : null; });
  const series: { name: string; color: string; values: (number | null)[]; dashed?: boolean; width?: number }[] = [...stats.map((s, i) => ({ name: s.name, color: G_COLORS[i % G_COLORS.length], values: wkAvg(new Set(s.members.map(m => m.id))) })),
    { name: 'Whole temple', color: 'var(--maroon)', values: wkAvg(null), dashed: true, width: 2.5 }];
  const lows = series.flatMap(s => s.values.filter((v): v is number => v != null));
  const yMin = lows.length ? Math.max(0, Math.floor((Math.min(...lows) - 5) / 10) * 10) : 0;

  const remove = (g: Group) => {
    if (!window.confirm(`Remove the group "${g.name}"? Its members are not removed: they go back to their leader's group, or to no group.`)) return;
    try { api.deleteGroup(me.id, g.id).then(() => toast(`Group "${g.name}" removed`)).catch(() => undefined); go('groups'); }
    catch (e) { toast((e as Error).message, 'err'); }
  };
  const statRow = (s: GroupStat, cls = '', open = true) => (
    <tr key={s.id} className={(open ? 'clickable ' : '') + cls + (s.id === sel ? ' sel' : '')} aria-selected={open ? s.id === sel : undefined}
      onClick={open ? () => go('groups', s.id === sel ? {} : { g: s.id }) : undefined} tabIndex={open ? 0 : undefined} onKeyDown={open ? e => e.key === 'Enter' && go('groups', { g: s.id }) : undefined}>
      <td><b>{s.name}</b>{s.leader && <div className="small faint">Led by {api.displayName(s.leader)}</div>}</td>
      <td className="num">{s.members.length}</td>
      <td className="num">{s.a.active}</td>
      <td className="num">{s.a.todaySub} / {s.a.n}</td>
      <td className="num">{fmtPct(s.a.completion)}</td>
      <td className="num"><b>{fmt1(s.a.avgScore)}</b></td>
      <td className={'num chg ' + (s.a.avgScore - s.a.prevAvg >= 2 ? 'up' : s.a.avgScore - s.a.prevAvg <= -2 ? 'down' : '')}>{isFinite(s.a.avgScore - s.a.prevAvg) ? (s.a.avgScore - s.a.prevAvg > 0 ? '+' : '') + fmt1(s.a.avgScore - s.a.prevAvg) : '—'}</td>
      <td className="num">{fmtPct(s.a.chantAch)}</td>
      <td className="num">{s.a.rounds.toLocaleString('en-IN')}</td>
      <td className="num">{fmtPct(s.a.ma)}</td>
      <td className="num">{fmtPct(s.a.sb)}</td>
      <td className="num">{fmtHrs(s.a.readMin)}</td>
      <td className="num">{s.a.guide}</td>
    </tr>
  );
  return (
    <div className="page">
      <PageHead eyebrow={temple.name} title="Congregation groups"
        sub="A group is a congregation leader and everyone in their reporting line. Create a group, give it a name and choose its leader: the people who report to that leader join automatically."
        actions={<button className="btn primary sm" id="grp-new" onClick={() => setEditing('new')}>+ New group</button>} />
      <div className="kpis">
        <Kpi label="Groups" value={groups.length} />
        <Kpi label="Devotees in a group" value={members.length - ungrouped.length} note={`of ${members.length}`} />
        <Kpi label="Not in a group" value={ungrouped.length} onClick={ungrouped.length ? () => go('groups', { g: NONE }) : undefined} />
        <Kpi label="Temple average score" value={fmt1(all.avgScore)} note="this month" />
      </div>

      {!groups.length ? (
        <Card>
          <Empty title="No groups yet">Start with <b>+ New group</b>: name it (for example, after an area or a programme) and choose its leader. Everyone who reports to that leader, directly or indirectly, joins the group.</Empty>
        </Card>
      ) : (
        <>
          <Card title={`Statistics by group · ${fmtMonth(today)}`} sub="This month so far. Every figure is calculated from individual submitted records, not from averages of averages. Select a group to see its devotees." id="group-stats">
            <div className="tbl-wrap">
              <table className="tbl grp-stats">
                <thead><tr>
                  <th>Group</th><th className="num">Members</th><th className="num">Active (30 days)</th><th className="num">Submitted today</th><th className="num">Monthly submission</th>
                  <th className="num">Avg score</th><th className="num">vs last month</th><th className="num">Chanting target</th><th className="num">Rounds</th><th className="num">MA</th><th className="num">SB</th><th className="num">Read/hear</th><th className="num">Asked for guidance</th>
                </tr></thead>
                <tbody>
                  {stats.map(s => statRow(s))}
                  {ungrouped.length > 0 && statRow(noneStat, 'faint-row')}
                </tbody>
                <tfoot>{statRow({ id: 'all', name: 'Whole temple', members, rows, a: all }, '', false)}</tfoot>
              </table>
            </div>
            <p className="small faint mt">Active means at least one submission in the last 30 days. Chanting target, MA and SB are shares of submitted days. There are no rankings between groups: the figures are to help each group's leader care for their devotees.</p>
          </Card>
          <Card title="Weekly average score by group" sub="Last 13 weeks; the dashed line is the whole temple">
            <LineChart ariaLabel="Weekly average score by group" labels={weeks} xFmt={l => fmtDate(l)} yMin={yMin} yMax={100} yFmt={v => fmt0(v)} series={series} />
            <Legend items={series.map(s => ({ name: s.name, color: s.color, dashed: s.dashed }))} />
          </Card>
        </>
      )}

      {cur && (
        <Card id="group-detail" title={cur.id === NONE ? `Not in a group (${cur.members.length})` : `${cur.name} · ${cur.members.length} ${cur.members.length === 1 ? 'member' : 'members'}`}
          sub={cur.id === NONE ? 'Put these devotees in a group by making their reporting leader a group leader, or place them one by one.' : <>Led by {api.fullName(cur.leader)}</>}
          actions={cur.id !== NONE && (() => { const g = api.groupById(cur.id)!; return <div className="row gap"><button className="btn ghost sm" onClick={() => setEditing(g)}>Rename or change leader</button><button className="btn ghost sm danger" onClick={() => remove(g)}>Remove group</button></div>; })()}>
          {cur.id !== NONE && (
            <div className="kpis mb">
              <Kpi label="Average score" value={fmt1(cur.a.avgScore)} note={`last month ${fmt1(cur.a.prevAvg)}`} />
              <Kpi label="Monthly submission" value={fmtPct(cur.a.completion)} />
              <Kpi label="Submitted today" value={`${cur.a.todaySub} / ${cur.a.n}`} />
              <Kpi label="Chanting target" value={fmtPct(cur.a.chantAch)} />
              <Kpi label="Mangala Arati" value={fmtPct(cur.a.ma)} />
              <Kpi label="Reading and hearing" value={fmtHrs(cur.a.readMin)} note="this month" />
            </div>
          )}
          <h3 className="h-sub">Members</h3>
          <div className="tbl-wrap">
            <table className="tbl compact" id="group-members">
              <thead><tr><th>Name</th><th>Reporting leader</th><th>How they are in this group</th><th></th></tr></thead>
              <tbody>
                {cur.members.slice().sort((a, b) => api.displayName(a).localeCompare(api.displayName(b))).map(u => (
                  <tr key={u.id}>
                    <td><div className="who"><Avatar u={u} size={26} /><div><b>{api.displayName(u)}</b>{u.initiatedName && <div className="small faint">{u.name}</div>}</div></div></td>
                    <td className="small">{api.displayName(api.userById(u.leaderId))}</td>
                    <td className="small">{cur.id === NONE ? (u.groupPinned ? 'Placed by hand' : 'Their leader has no group') : u.groupPinned ? 'Placed by hand' : u.id === cur.leader?.id ? 'Group leader' : 'Reports to the group leader'}</td>
                    <td><button className="btn ghost xs" onClick={() => setPlacing(u)}>Change group</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {cur.rows.length > 0 && <>
            <h3 className="h-sub mt">Sadhana this month</h3>
            <TeamTable rows={cur.rows} onOpen={u => go(u.id === me.id ? 'dashboard' : 'devotee', u.id === me.id ? {} : { uid: u.id })} />
          </>}
        </Card>
      )}

      {groups.length > 0 && !cur && (
        <Card title="All groups">
          <ul className="hist">{groups.map(g => (
            <li key={g.id}><button className="linklike" onClick={() => go('groups', { g: g.id })}><b>{g.name}</b></button> · led by {api.fullName(api.userById(g.leaderId))} · {members.filter(u => u.groupId === g.id).length} members
              {' '}<button className="btn ghost xs" onClick={() => setEditing(g)}>Edit</button></li>
          ))}</ul>
        </Card>
      )}

      {editing && <GroupModal group={editing === 'new' ? undefined : editing} onClose={() => setEditing(null)} onSaved={id => go('groups', { g: id })} />}
      {placing && <MemberGroupModal u={placing} onClose={() => setPlacing(null)} />}
    </div>
  );
}
