import React, { createContext, useContext, useEffect, useState } from 'react';
import { User, Entry, fmtTime, fmtDay, fmtStamp, addDays, monthStart, monthEnd, prevMonth, weekStart, round1 } from './core';
import * as api from './api';

export type View =
  | 'home' | 'entry' | 'review' | 'dashboard' | 'calendar' | 'history' | 'insights' | 'profile' | 'notifications' | 'guidance'
  | 'leader' | 'congregation' | 'devotee' | 'president' | 'hierarchy' | 'people' | 'temple' | 'scoring' | 'reports' | 'admin' | 'audit' | 'corrections' | 'guide' | 'onboard' | 'import' | 'announcements' | 'groups' | 'mahamantra' | 'chanting' | 'coordinators';

export interface Ctx {
  me: User; today: string; view: View; params: Record<string, string>;
  go: (v: View, p?: Record<string, string>) => void; toast: (m: string, tone?: 'ok' | 'warn' | 'err') => void;
  openRecord: (uid: string, date: string) => void; rev: number;
}
export const AppCtx = createContext<Ctx>(null as unknown as Ctx);
export const useApp = () => useContext(AppCtx);

export const fmt0 = (n: number) => (isFinite(n) ? Math.round(n).toString() : '—');
export const fmt1 = (n: number) => (isFinite(n) ? round1(n).toFixed(1) : '—');
export const fmtPct = (n: number) => (isFinite(n) ? Math.round(n) + '%' : '—');
export const fmtHrs = (min: number) => (isFinite(min) ? (min / 60 >= 10 ? Math.round(min / 60) : round1(min / 60)) + ' h' : '—');

export function Lotus({ size = 28, className = '' }: { size?: number; className?: string }) {
  // Minimal lotus mark built from five rotated petals.
  const petals = [-60, -30, 0, 30, 60];
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className={'lotus ' + className}>
      {petals.map((a, i) => (
        <ellipse key={a} cx="24" cy="22" rx={i === 2 ? 6.5 : 5.5} ry="14" transform={`rotate(${a} 24 36)`} fill={i === 2 ? 'var(--saffron)' : 'none'} stroke="var(--saffron)" strokeWidth="2" opacity={i === 2 ? 1 : 0.9} />
      ))}
      <path d="M8 38 Q24 46 40 38" fill="none" stroke="var(--maroon)" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}

export function Avatar({ u, size = 36 }: { u?: User; size?: number }) {
  if (!u) return null;
  const parts = u.name.split(' ');
  const ini = (parts[0][0] + (parts[1]?.[0] || '')).toUpperCase();
  return <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.38, ['--h' as string]: u.hue } as React.CSSProperties} aria-hidden="true">{ini}</span>;
}

export function PageHead({ title, sub, actions, eyebrow }: { title: string; sub?: React.ReactNode; actions?: React.ReactNode; eyebrow?: string }) {
  return (
    <div className="pagehead">
      <div className="ph-text">
        {eyebrow && <div className="eyebrow">{eyebrow}</div>}
        <h1>{title}</h1>
        {sub && <p className="sub">{sub}</p>}
      </div>
      {actions && <div className="ph-actions">{actions}</div>}
    </div>
  );
}

export function Card({ title, sub, children, actions, className = '', id }: { title?: React.ReactNode; sub?: React.ReactNode; children: React.ReactNode; actions?: React.ReactNode; className?: string; id?: string }) {
  return (
    <section className={'card ' + className} id={id}>
      {(title || actions) && (
        <div className="card-h">
          <div><h2>{title}</h2>{sub && <p className="card-sub">{sub}</p>}</div>
          {actions && <div className="card-actions">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Kpi({ label, value, unit, note, trend, onClick }: { label: string; value: React.ReactNode; unit?: string; note?: React.ReactNode; trend?: { label: string; dir: number }; onClick?: () => void }) {
  const El = onClick ? 'button' : 'div';
  return (
    <El className={'kpi' + (onClick ? ' clickable' : '')} onClick={onClick} type={onClick ? 'button' : undefined}>
      <div className="kpi-l">{label}</div>
      <div className="kpi-v">{value}{unit && <span className="kpi-u">{unit}</span>}</div>
      {(note || trend) && <div className="kpi-n">{trend && <span className={'trend t' + trend.dir}>{trend.dir > 0 ? '▲' : trend.dir < 0 ? '▼' : '●'} {trend.label}</span>}{note}</div>}
    </El>
  );
}

export function StatusPill({ e, date, today }: { e?: Entry; date: string; today: string }) {
  if (!e) return <span className="pill p-missing">{date === today ? 'Not yet submitted' : 'Not submitted'}</span>;
  if (e.status === 'draft') return <span className="pill p-draft">Draft</span>;
  return <span className={'pill p-sub'}>{api.lateFlag(e) ? 'Submitted late' : 'Submitted'}{e.version > 1 ? ` · v${e.version}` : ''}</span>;
}

export function Seg<T extends string>({ value, options, onChange, label, size }: { value: T; options: { v: T; l: string }[]; onChange: (v: T) => void; label: string; size?: 'lg' }) {
  return (
    <div className={'seg' + (size === 'lg' ? ' seg-lg' : '')} role="radiogroup" aria-label={label}>
      {options.map(o => (
        <button key={o.v} type="button" role="radio" aria-checked={value === o.v} className={value === o.v ? 'on' : ''} onClick={() => onChange(o.v)}>{o.l}</button>
      ))}
    </div>
  );
}

export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: React.ReactNode; wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-bg" onClick={onClose}>
      <div className={'modal' + (wide ? ' wide' : '')} role="dialog" aria-modal="true" aria-label={title} onClick={e => e.stopPropagation()}>
        <div className="modal-h"><h2>{title}</h2><button className="icon-btn" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="modal-b">{children}</div>
      </div>
    </div>
  );
}

export function Empty({ title, children }: { title: string; children?: React.ReactNode }) {
  return <div className="empty"><Lotus size={36} /><h3>{title}</h3>{children && <p>{children}</p>}</div>;
}

export function Denied({ why }: { why: string }) {
  return (
    <div className="denied" role="alert">
      <div className="denied-ic" aria-hidden="true">🔒</div>
      <div><h3>Access restricted</h3><p>{why}. This request was blocked by the server and recorded in the audit log.</p></div>
    </div>
  );
}

// ---------- date range filter ----------
export type RangeKey = 'today' | 'week' | 'month' | 'prev' | '3m' | '6m' | 'year' | 'custom';
export function rangeOf(k: RangeKey, today: string, custom?: { from: string; to: string }): { from: string; to: string; label: string } {
  switch (k) {
    case 'today': return { from: today, to: today, label: 'Today' };
    case 'week': return { from: weekStart(today), to: today, label: 'This week' };
    case 'month': return { from: monthStart(today), to: today, label: 'This month' };
    case 'prev': return { from: prevMonth(today), to: monthEnd(prevMonth(today)), label: 'Previous month' };
    case '3m': return { from: addDays(today, -89), to: today, label: 'Last 3 months' };
    case '6m': return { from: addDays(today, -181), to: today, label: 'Last 6 months' };
    case 'year': return { from: today.slice(0, 4) + '-01-01', to: today, label: 'This year' };
    default: return { from: custom?.from || addDays(today, -29), to: custom?.to || today, label: 'Custom range' };
  }
}
export function RangeBar({ value, onChange, custom, onCustom, today }: { value: RangeKey; onChange: (k: RangeKey) => void; custom: { from: string; to: string }; onCustom: (c: { from: string; to: string }) => void; today: string }) {
  const opts: { v: RangeKey; l: string }[] = [
    { v: 'today', l: 'Today' }, { v: 'week', l: 'This week' }, { v: 'month', l: 'This month' }, { v: 'prev', l: 'Previous month' },
    { v: '3m', l: '3 months' }, { v: '6m', l: '6 months' }, { v: 'year', l: 'This year' }, { v: 'custom', l: 'Custom' },
  ];
  return (
    <div className="rangebar">
      <div className="chips" role="radiogroup" aria-label="Date range">
        {opts.map(o => <button key={o.v} type="button" role="radio" aria-checked={value === o.v} className={'chip' + (value === o.v ? ' on' : '')} onClick={() => onChange(o.v)}>{o.l}</button>)}
      </div>
      {value === 'custom' && (
        <div className="custom-range">
          <label>From <input type="date" id="range-from" value={custom.from} max={custom.to} onChange={e => onCustom({ ...custom, from: e.target.value })} /></label>
          <label>To <input type="date" id="range-to" value={custom.to} min={custom.from} max={today} onChange={e => onCustom({ ...custom, to: e.target.value })} /></label>
        </div>
      )}
    </div>
  );
}

/** Full read-only daily record, used in the record drawer. */
export function RecordView({ e, viewerId, owner }: { e: Entry; viewerId: string; owner: User }) {
  const s = e.score || api.previewScore(e.uid, e);
  const rule = api.ruleForUser(e.uid, e.date);
  const canRefl = api.canSeeReflection(viewerId, e.uid);
  const [showV, setShowV] = useState<number | null>(null);
  const shown = showV != null ? (e.history?.find(h => h.version === showV)?.entry as Entry) : e;
  return (
    <div className="record">
      <div className="rec-top">
        <div>
          <div className="eyebrow">{fmtDay(e.date)} · {owner.name}</div>
          <div className="rec-score"><b>{fmt1(s.total)}</b><span>/ 100</span>{s.bonus > 0 && <em>+{fmt1(s.bonus)} additional</em>}</div>
        </div>
        <div className="rec-meta">
          {e.status === 'submitted' ? <span className="pill p-sub">🔒 Locked · submitted {fmtStamp(e.submittedAt)}</span> : <span className="pill p-draft">Draft · saved {fmtStamp(e.savedAt)}</span>}
          {e.status === 'draft' && <div className="faint small">Score shown is a preview until submitted.</div>}
        </div>
      </div>
      {e.history && e.history.length > 0 && (
        <div className="notice">
          <b>Corrected record (version {e.version}).</b> The original is preserved.{' '}
          <span className="chips inline">
            <button className={'chip' + (showV == null ? ' on' : '')} onClick={() => setShowV(null)}>Current v{e.version}</button>
            {e.history.map(h => <button key={h.version} className={'chip' + (showV === h.version ? ' on' : '')} onClick={() => setShowV(h.version)}>Original v{h.version}</button>)}
          </span>
          {showV != null && <div className="small">Replaced {fmtStamp(e.history.find(h => h.version === showV)?.replacedAt)} by {api.userById(e.history.find(h => h.version === showV)?.by)?.name}: {e.history.find(h => h.version === showV)?.reason}</div>}
        </div>
      )}
      <div className="rec-grid">
        <div><span>Wake-up</span><b>{fmtTime(shown.wake)}</b></div>
        <div><span>Mangala Arati</span><b>{shown.mangala ? `Yes · ${rule.mangala} pts` : shown.mangala === false ? 'No' : '—'}</b></div>
        <div><span>SB class</span><b>{shown.sb ? `Yes · ${rule.sb} pts` : shown.sb === false ? 'No' : '—'}</b></div>
        <div><span>Bedtime</span><b>{fmtTime(shown.bed)}</b></div>
      </div>
      <h3 className="rec-h">Japa</h3>
      <table className="tbl compact">
        <thead><tr><th>Before 10 AM</th><th>10 AM–6 PM</th><th>6–9 PM</th><th>After 9 PM</th><th>Total</th><th>Last round</th></tr></thead>
        <tbody><tr>{shown.r.map((x, i) => <td key={i} className="num">{x}</td>)}<td className="num"><b>{shown.r.reduce((a, b) => a + b, 0)}</b></td><td>{fmtTime(shown.lastRound)}</td></tr></tbody>
      </table>
      <div className="small faint">Chanting score {fmt1(s.chant)} / {rule.chantMax}{s.extra > 0 ? ` · ${s.extra} additional rounds` : ''}</div>
      <h3 className="rec-h">Reading and hearing</h3>
      {shown.acts.length ? (
        <ul className="acts-list">{shown.acts.map(a => <li key={a.id}><span className={'tag t-' + a.type.toLowerCase()}>{a.type}</span>{a.name}<b>{a.min} min</b>{a.notes && <em>{a.notes}</em>}</li>)}</ul>
      ) : <p className="faint">No reading or hearing recorded.</p>}
      <div className="small faint">Reading {s.readMin} min · hearing {s.hearMin} min · score {fmt1(s.read)} / {rule.readMax}</div>
      <h3 className="rec-h">Reflection</h3>
      {canRefl ? (
        Object.values(shown.refl).some(Boolean) ? (
          <dl className="refl">
            {shown.refl.exp && <><dt>Experience</dt><dd>{shown.refl.exp}</dd></>}
            {shown.refl.chal && <><dt>Challenges</dt><dd>{shown.refl.chal}</dd></>}
            {shown.refl.refl && <><dt>Reflection</dt><dd>{shown.refl.refl}</dd></>}
            {shown.refl.guide && <><dt>Guidance request</dt><dd className="guide-q">{shown.refl.guide}</dd></>}
            {shown.refl.plan && <><dt>Plan</dt><dd>{shown.refl.plan}</dd></>}
          </dl>
        ) : <p className="faint">No reflection written.</p>
      ) : <p className="faint">🔒 Reflections are visible only to the devotee and their reporting leader.{e.refl.guide ? ' A guidance request was made.' : ''}</p>}
    </div>
  );
}
