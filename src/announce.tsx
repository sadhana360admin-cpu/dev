// Temple announcements: the president, senior leaders and leaders post important updates or
// guidance; every member of the temple reads them. The database enforces who may post.
import React, { useState } from 'react';
import { Announcement, fmtStamp } from './core';
import * as api from './api';
import { useApp, PageHead, Card, Empty, Modal, Avatar } from './ui';

export function AnnouncementsPage() {
  const { me, rev } = useApp();
  void rev;
  const list = api.announcements(me.id);
  const mayPost = api.canAnnounce(me);
  const [editing, setEditing] = useState<Announcement | null>(null);
  return (
    <div className="page">
      <PageHead eyebrow={api.templeById(me.templeId)?.name} title="Announcements"
        sub={mayPost ? 'Share important updates or guidance with every member of your temple.' : 'Important updates and guidance from your temple’s leaders.'} />
      {mayPost && <Composer key="new" />}
      <div className="ann-list mt">
        {list.length === 0 && <Card><Empty title="No announcements yet">{mayPost ? 'Your first announcement will appear here for everyone in the temple.' : 'When your temple’s leaders post an update, it will appear here.'}</Empty></Card>}
        {list.map(a => <AnnouncementCard key={a.id} a={a} onEdit={() => setEditing(a)} />)}
      </div>
      {editing && (
        <Modal title="Edit announcement" onClose={() => setEditing(null)}>
          <Composer key={editing.id} existing={editing} onDone={() => setEditing(null)} />
        </Modal>
      )}
    </div>
  );
}

export function AnnouncementCard({ a, onEdit, compact }: { a: Announcement; onEdit?: () => void; compact?: boolean }) {
  const { me, toast } = useApp();
  const author = api.userById(a.author);
  const [confirm, setConfirm] = useState(false);
  const manage = !compact && api.canManageAnnouncement(me, a);
  const remove = () => {
    if (!confirm) { setConfirm(true); setTimeout(() => setConfirm(false), 4000); return; }
    try { api.deleteAnnouncement(me.id, a.id).then(() => toast('Announcement removed')).catch(() => undefined); }
    catch (e) { toast((e as Error).message, 'err'); }
  };
  return (
    <article className={'card ann' + (a.important ? ' important' : '')} aria-label={a.title}>
      <header className="ann-h">
        {a.important && <span className="pill p-guide">Important</span>}
        <h3>{a.title}</h3>
      </header>
      <p className={'ann-text' + (compact ? ' clamp' : '')}>{a.text}</p>
      <footer className="ann-f">
        <Avatar u={author} size={24} />
        <span className="small faint">{api.displayName(author)} · {fmtStamp(a.at)}{a.edited ? ' · edited' : ''}</span>
        {manage && (
          <span className="ann-actions">
            {onEdit && <button className="btn ghost xs" onClick={onEdit}>Edit</button>}
            <button className={'btn ghost xs' + (confirm ? ' danger' : '')} onClick={remove}>{confirm ? 'Tap again to remove' : 'Remove'}</button>
          </span>
        )}
      </footer>
    </article>
  );
}

function Composer({ existing, onDone }: { existing?: Announcement; onDone?: () => void }) {
  const { me, toast } = useApp();
  const [title, setTitle] = useState(existing?.title ?? '');
  const [text, setText] = useState(existing?.text ?? '');
  const [important, setImportant] = useState(existing?.important ?? false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const id = existing ? 'ann-edit' : 'ann-new';
  const send = async (ev: React.FormEvent) => {
    ev.preventDefault();
    setErr('');
    setBusy(true);
    try {
      const saving = api.saveAnnouncement(me.id, { id: existing?.id, title, text, important });
      if (!existing) { setTitle(''); setText(''); setImportant(false); }
      await saving;
      toast(existing ? 'Announcement updated' : 'Announcement posted. Everyone in your temple will see it.');
      onDone?.();
    } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); }
  };
  const form = (
    <form onSubmit={send} className="ann-form">
      <div className="field">
        <label htmlFor={id + '-title'}>Title</label>
        <input id={id + '-title'} maxLength={140} value={title} onChange={e => setTitle(e.target.value)} placeholder="For example: Ekadashi fasting this Friday" />
      </div>
      <div className="field">
        <label htmlFor={id + '-text'}>Message</label>
        <textarea id={id + '-text'} rows={4} maxLength={4000} value={text} onChange={e => setText(e.target.value)} placeholder="Write the update or guidance you want everyone to see…" />
      </div>
      <label className="row gap small" style={{ alignItems: 'center' }}>
        <input type="checkbox" checked={important} onChange={e => setImportant(e.target.checked)} /> Mark as important (shown first and on everyone’s home page)
      </label>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="row gap end">
        {onDone && <button type="button" className="btn ghost" onClick={onDone}>Cancel</button>}
        <button className="btn primary" disabled={busy}>{existing ? 'Save changes' : 'Post to everyone'}</button>
      </div>
    </form>
  );
  return existing ? form : <Card title="New announcement">{form}</Card>;
}
