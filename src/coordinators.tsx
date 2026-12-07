// Temple coordinators: the temple president picks members of the temple to help with the
// president's admin work (sign-ups, devotee management, groups, announcements, reports, past
// Sadhana). Only the president appoints or removes them. Temple settings, scoring rules and this
// page stay with the president, and every coordinator action is marked in the audit log.
import React, { useState } from 'react';
import { User, fmtStamp, ROLE_LABEL } from './core';
import * as api from './api';
import { useApp, PageHead, Card, Avatar, Empty, Modal, Denied } from './ui';

const POWERS = [
  'Approve or turn down sign-up requests and invitations',
  'Invite devotees, bulk upload from Excel and set sign-in PINs',
  'Move devotees and leaders, and activate or deactivate accounts',
  'Create and change groups',
  'Post, edit and remove announcements',
  'See the temple dashboard, hierarchy, chanting report and reports',
  'Import past Sadhana and review correction requests',
];
const KEPT = ['Temple settings and scoring rules', 'Appointing or removing coordinators', 'The audit log', 'Deactivating, moving or resetting the PIN of the temple president'];

const ACTION: Record<string, string> = {
  'signup.approve': 'Approved a sign-up', 'signup.reject': 'Turned down a sign-up', 'invite.create': 'Sent an invitation', 'invite.approve': 'Approved an invitation',
  'invite.decline': 'Declined an invitation', 'user.activate': 'Activated', 'user.deactivate': 'Deactivated', 'hierarchy.reassign': 'Changed the leader of',
  'pin.reset': 'Set a sign-in PIN', 'people.import': 'Bulk upload', 'group.create': 'Created a group', 'group.update': 'Changed a group', 'group.delete': 'Removed a group',
  'group.member': 'Placed in a group', 'announcement.post': 'Posted an announcement', 'announcement.edit': 'Edited an announcement', 'announcement.delete': 'Removed an announcement',
  'sadhana.import': 'Imported past Sadhana', 'correction.review': 'Reviewed a correction',
};
const roleOf = (u: User) => ROLE_LABEL[u.role === 'devotee' && api.children(u.id).length ? 'leader' : u.role];

function AppointModal({ onClose }: { onClose: () => void }) {
  const { me, toast } = useApp();
  const [uid, setUid] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const current = new Set(api.coordinatorsOf(me.templeId).map(c => c.uid));
  const people = api.db_().users
    .filter(u => u.templeId === me.templeId && u.id !== me.id && u.active && u.role !== 'admin' && !api.isPending(u) && !current.has(u.id))
    .sort((a, b) => Number(api.isLeaderish(b)) - Number(api.isLeaderish(a)) || api.displayName(a).localeCompare(api.displayName(b)));
  const save = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setErr(''); setBusy(true);
    try {
      await api.setCoordinator(me.id, uid, true);
      toast(`${api.displayName(api.userById(uid))} is now a temple coordinator`);
      onClose();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <Modal title="Appoint a temple coordinator" onClose={onClose}>
      <form onSubmit={save}>
        <div className="field">
          <label htmlFor="coord-user">Devotee or leader</label>
          <select id="coord-user" value={uid} onChange={e => setUid(e.target.value)} autoFocus>
            <option value="">Choose someone from your temple…</option>
            {people.map(u => <option key={u.id} value={u.id}>{api.fullName(u)} · {roleOf(u)}</option>)}
          </select>
        </div>
        <p className="small">They will see the whole temple's Sadhana and can do the admin work listed on this page. You can remove them at any time.</p>
        {err && <p className="err" role="alert">{err}</p>}
        <div className="row gap end">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn primary" disabled={busy || !uid}>{busy ? 'Saving…' : 'Appoint coordinator'}</button>
        </div>
      </form>
    </Modal>
  );
}

export function CoordinatorsPage() {
  const { me, toast, rev } = useApp();
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<User | null>(null);
  if (me.role !== 'president' || !me.templeId) return <div className="page"><Denied why="Only the temple president can appoint temple coordinators." /></div>;
  const temple = api.templeById(me.templeId);
  const list = api.coordinatorsOf(me.templeId).map(c => ({ c, u: api.userById(c.uid) })).filter((x): x is { c: typeof x.c; u: User } => !!x.u);
  const activity = api.coordinatorActivity(me.id);
  const targetName = (t: string) => api.userById(t.split('|')[0])?.name || '';
  const remove = async (u: User) => {
    try { await api.setCoordinator(me.id, u.id, false); toast(`${api.displayName(u)} is no longer a temple coordinator`); }
    catch (e) { toast((e as Error).message, 'err'); }
    setRemoving(null);
  };
  return (
    <div className="page">
      <PageHead eyebrow={temple?.name} title="Temple coordinators"
        sub="Choose devotees or leaders you trust to help with the temple's admin work while you are busy. Everything they do is recorded here and in the audit log."
        actions={<button className="btn primary" onClick={() => setAdding(true)}>Appoint coordinator</button>} />
      <Card title={`Coordinators (${list.length})`} id="coord-list">
        {list.length ? list.map(({ c, u }) => (
          <div key={u.id} className="coord-row">
            <div className="who"><Avatar u={u} size={30} /><div><b>{api.fullName(u)}</b>
              <div className="small faint">{roleOf(u)} · appointed {fmtStamp(c.at)}{c.by && c.by !== me.id ? ` by ${api.displayName(api.userById(c.by))}` : ''}{!u.active ? ' · account inactive, so no powers for now' : ''}</div></div></div>
            <button className="btn ghost sm" onClick={() => setRemoving(u)}>Remove</button>
          </div>
        )) : <Empty title="No coordinators yet">Appoint someone to approve sign-ups, manage devotees and post announcements on your behalf.</Empty>}
      </Card>
      <div className="grid2">
        <Card title="What a coordinator can do">
          <ul className="small coord-powers">{POWERS.map(p => <li key={p}>{p}</li>)}</ul>
        </Card>
        <Card title="What stays with you">
          <ul className="small coord-powers">{KEPT.map(p => <li key={p}>{p}</li>)}</ul>
        </Card>
      </div>
      <Card title="Coordinator activity" sub="The latest actions coordinators took for the temple, newest first." id="coord-activity">
        {activity.length ? (
          <div className="tbl-wrap"><table className="tbl compact">
            <thead><tr><th>When</th><th>Coordinator</th><th>What</th><th>Outcome</th></tr></thead>
            <tbody>{activity.slice(0, 100).map(a => (
              <tr key={a.id}><td className="small">{fmtStamp(a.at)}</td><td className="small">{api.displayName(api.userById(a.actor))}</td>
                <td className="small" title={a.action}><b>{ACTION[a.action] || a.action}</b>{targetName(a.target) && !a.detail.includes(targetName(a.target)) ? ` · ${targetName(a.target)}` : ''}{a.detail ? ` · ${a.detail}` : ''}</td>
                <td>{a.outcome === 'ok' ? <span className="pill p-sub">Done</span> : <span className="pill p-red">Blocked</span>}</td></tr>
            ))}</tbody>
          </table></div>
        ) : <Empty title="Nothing yet">Actions your coordinators take will appear here.</Empty>}
      </Card>
      {adding && <AppointModal onClose={() => setAdding(false)} />}
      {removing && (
        <Modal title="Remove temple coordinator" onClose={() => setRemoving(null)}>
          <p>{api.fullName(removing)} will lose the coordinator powers straight away. Their own Sadhana and place in the hierarchy stay as they are.</p>
          <div className="row gap end">
            <button className="btn ghost" onClick={() => setRemoving(null)}>Cancel</button>
            <button className="btn primary" onClick={() => remove(removing)}>Remove coordinator</button>
          </div>
        </Modal>
      )}
      {void rev}
    </div>
  );
}
