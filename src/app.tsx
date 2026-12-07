import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { todayISO, ROLE_LABEL, fmtDay, User } from './core';
import * as api from './api';
import { DEMO } from './seed';
import { AppCtx, Ctx, View, Lotus, Avatar, Modal, RecordView, Denied } from './ui';
import { EntryPage, CorrectionModal } from './entry';
import { HomePage, DashboardPage, CalendarPage, HistoryPage, InsightsPage } from './personal';
import { LeaderDashboard, DevoteePage, GuidancePage, CorrectionsPage } from './leader';
import { PresidentDashboard, HierarchyPage, PeoplePage, TemplePage, ScoringPage, AdminPage, AuditPage } from './temple';
import { ReportsPage, NotificationsPage, ProfilePage, LoginPage, DemoGuide } from './misc';
import { ImportPage } from './import';
import { useLiveSession, LiveLogin, AccountStatus, Loading, ChoosePin } from './live';
import { OnboardPage } from './onboard';
import { AnnouncementsPage } from './announce';
import { GroupsPage } from './groups';
import { MahamantraPage, ChantingReportPage } from './japa';
import { CoordinatorsPage } from './coordinators';
import { setMode } from './backend/config';

interface NavItem { v: View; l: string; ic: string }
function navFor(me: User): { title: string; items: NavItem[] }[] {
  const out: { title: string; items: NavItem[] }[] = [];
  if (me.role === 'admin') {
    out.push({ title: 'Platform', items: [{ v: 'admin', l: 'Administration', ic: '⚙' }, { v: 'onboard', l: 'Bulk onboarding', ic: '⇧' }, { v: 'audit', l: 'Audit log', ic: '☰' }, { v: 'notifications', l: 'Notifications', ic: '🔔' }, { v: 'profile', l: 'My profile', ic: '◯' }, { v: 'mahamantra', l: 'The mahamantra', ic: '❁' }] });
    return out;
  }
  out.push({ title: 'My Sadhana', items: [
    { v: 'home', l: 'Home', ic: '⌂' }, { v: 'entry', l: "Today's Sadhana", ic: '✎' }, { v: 'dashboard', l: 'My progress', ic: '↗' }, { v: 'calendar', l: 'Calendar', ic: '▦' },
    { v: 'history', l: 'History', ic: '≡' }, { v: 'insights', l: 'Insights', ic: '✦' }, { v: 'guidance', l: 'Guidance', ic: '✉' }, { v: 'announcements', l: 'Announcements', ic: '📢' }, { v: 'reports', l: 'Reports', ic: '⎙' }, { v: 'mahamantra', l: 'The mahamantra', ic: '❁' },
  ] });
  const lead: NavItem[] = [];
  // The temple president and temple coordinators run the temple's admin work.
  const manager = api.managesTemple(me);
  if (api.children(me.id).length && me.role !== 'president') lead.push({ v: 'leader', l: 'My congregation', ic: '◎' });
  if (manager) lead.push({ v: 'president', l: 'Temple dashboard', ic: '◎' }, { v: 'hierarchy', l: 'Hierarchy', ic: '⑂' }, { v: 'groups', l: 'Groups', ic: '◈' }, { v: 'chanting', l: 'Chanting report', ic: '❁' }, { v: 'people', l: 'Devotee management', ic: '☺' }, { v: 'import', l: 'Import past Sadhana', ic: '⇪' });
  if (api.children(me.id).length || manager) lead.push({ v: 'corrections', l: 'Corrections', ic: '✓' });
  if (lead.length) out.push({ title: manager ? 'Temple' : 'Leadership', items: lead });
  if (me.role === 'president') out.push({ title: 'Configuration', items: [{ v: 'temple', l: 'Temple settings', ic: '⚙' }, { v: 'onboard', l: 'Bulk onboarding', ic: '⇧' }, { v: 'scoring', l: 'Scoring rules', ic: '∑' }, { v: 'coordinators', l: 'Temple coordinators', ic: '★' }, { v: 'audit', l: 'Audit log', ic: '☰' }] });
  else if (manager) out.push({ title: 'Temple coordinator', items: [{ v: 'onboard', l: 'Bulk onboarding', ic: '⇧' }] });
  out.push({ title: 'Account', items: [{ v: 'notifications', l: 'Notifications', ic: '🔔' }, { v: 'profile', l: 'My profile', ic: '◯' }] });
  return out;
}
const VIEWS: View[] = ['home', 'entry', 'review', 'dashboard', 'calendar', 'history', 'insights', 'profile', 'notifications', 'guidance', 'leader', 'congregation', 'devotee', 'president', 'hierarchy', 'people', 'temple', 'scoring', 'reports', 'admin', 'audit', 'corrections', 'guide', 'onboard', 'import', 'announcements', 'groups', 'mahamantra', 'chanting', 'coordinators'];
function allowed(me: User, v: View): boolean {
  // Waiting for approval: only their own profile until the temple president approves.
  if (api.isPending(me)) return v === 'profile' || v === 'guide' || v === 'mahamantra';
  if (v === 'guide' || v === 'profile' || v === 'notifications' || v === 'mahamantra') return true;
  if (v === 'devotee') return me.role !== 'admin';
  if (v === 'leader' && api.managesTemple(me)) return true;
  return navFor(me).some(s => s.items.some(i => i.v === v));
}
const home = (me: User): View => (api.isPending(me) ? 'profile' : me.role === 'admin' ? 'admin' : 'home');

const SKEY = 'sadhanasetu-session';
const readSession = () => { try { return localStorage.getItem(SKEY); } catch { return null; } };
const writeSession = (v: string | null) => { try { v ? localStorage.setItem(SKEY, v) : localStorage.removeItem(SKEY); } catch { /* ignore */ } };

export function App() { return api.isLive() ? <LiveRoot /> : <Shell />; }

/** Live mode: sign in with Supabase, then show the app for that person. */
function LiveRoot() {
  const s = useLiveSession();
  if (s.phase === 'loading') return <Loading />;
  if (s.phase === 'signed-out') return <LiveLogin onSignedIn={s.enter} />;
  if (s.phase === 'set-pin') return <ChoosePin onDone={s.enter} onSignOut={s.signOut} />;
  if (s.phase !== 'ready' || !s.uid) return <AccountStatus phase={s.phase === 'ready' ? 'error' : s.phase} email={s.email} error={s.error} onRetry={s.enter} onSignOut={s.signOut} />;
  return <Shell key={s.uid} liveUid={s.uid} onLiveSignOut={s.signOut} />;
}

function Shell({ liveUid, onLiveSignOut }: { liveUid?: string; onLiveSignOut?: () => void }) {
  const live = !!liveUid;
  const [uid, setUid] = useState<string | null>(() => { if (liveUid) return liveUid; const s = readSession(); return s && api.userById(s) ? s : null; });
  const [rev, setRev] = useState(api.revision());
  const initial = (location.hash.slice(1) as View) || 'home';
  const [view, setView] = useState<View>(() => {
    const first = liveUid ? api.userById(liveUid) : undefined;
    if (first && api.isPending(first)) return 'profile';
    return VIEWS.includes(initial) ? initial : 'home';
  });
  const [params, setParams] = useState<Record<string, string>>({});
  const [record, setRecord] = useState<{ uid: string; date: string } | null>(null);
  const [toasts, setToasts] = useState<{ id: number; m: string; tone: string }[]>([]);
  const [drawer, setDrawer] = useState(false);
  const [resetArm, setResetArm] = useState(false);
  const today = todayISO();
  useEffect(() => api.subscribe(() => setRev(api.revision())), []);
  useEffect(() => {
    const h = () => { const v = location.hash.slice(1) as View; if (VIEWS.includes(v)) { setView(v); } };
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  const me = uid ? api.userById(uid) : undefined;
  const go = useCallback((v: View, p: Record<string, string> = {}) => {
    setView(v); setParams(p); setDrawer(false);
    try { if (location.hash.slice(1) !== v) history.replaceState(null, '', '#' + v); } catch { /* ignore */ }
    window.scrollTo({ top: 0 });
  }, []);
  const toast = useCallback((m: string, tone: 'ok' | 'warn' | 'err' = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts(t => [...t, { id, m, tone }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), tone === 'err' ? 6000 : 3500);
  }, []);
  useEffect(() => api.onRemoteError(m => toast(m, 'err')), [toast]);
  const login = (id: string) => { setUid(id); writeSession(id); const u = api.userById(id)!; go(home(u)); };
  const logout = () => { if (live) { onLiveSignOut?.(); return; } setUid(null); writeSession(null); go('home'); };
  const switchTo = (id: string, v: string, p?: Record<string, string>) => { setUid(id); writeSession(id); go(v as View, p || {}); toast(`Now viewing as ${api.userById(id)?.name}`); };

  const ctx: Ctx | null = me ? { me, today, view, params, go, toast, openRecord: (u, d) => setRecord({ uid: u, date: d }), rev } : null;
  const unread = me ? api.notifications(me.id).filter(n => !n.read).length : 0;
  const waitingSignups = me ? api.signupRequests(me.id).length : 0;
  const pending = api.isPending(me);
  // Every sign-in (and each time the app is opened), remind people with an unfinished profile.
  const [askProfile, setAskProfile] = useState(false);
  useEffect(() => {
    if (!me || me.role === 'admin') return;
    const key = 'sadhanasetu-profile-asked-' + me.id;
    try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch { /* ignore */ }
    if (api.profileCompletion(me).pct < 100) setAskProfile(true);
  }, [me?.id]);

  const banner = live ? null : (
    <div className="demo-banner" role="note">
      <span className="db-tag">Demo</span>
      <span className="db-txt">Demo mode with fictional data. Changes stay in this browser.</span>
      {me && (
        <label className="db-switch">Viewing as
          <select id="role-switch" value={me.id} onChange={e => switchTo(e.target.value, home(api.userById(e.target.value)!))}>
            <optgroup label="Demo accounts">
              {[DEMO.devotee, DEMO.leader, DEMO.president, DEMO.admin].map(id => { const u = api.userById(id)!; return <option key={id} value={id}>{ROLE_LABEL[u.role === 'leader' ? 'leader' : u.role]} · {u.name}</option>; })}
            </optgroup>
            {api.db_().temples.map(t => (
              <optgroup key={t.id} label={t.name}>
                {api.db_().users.filter(u => u.templeId === t.id && ![DEMO.devotee, DEMO.leader, DEMO.president].includes(u.id)).map(u => <option key={u.id} value={u.id}>{u.name} · {ROLE_LABEL[u.role]}</option>)}
              </optgroup>
            ))}
          </select>
        </label>
      )}
      {me && <button className="db-btn" onClick={() => go('guide')}>Demo guide</button>}
      <button className="db-btn" onClick={() => setMode('live')}>Exit demo</button>
      <button className={'db-btn' + (resetArm ? ' arm' : '')} onClick={() => { if (!resetArm) { setResetArm(true); setTimeout(() => setResetArm(false), 4000); return; } api.resetDemo(); setResetArm(false); toast('Demo data reset'); }}>{resetArm ? 'Tap again to reset' : 'Reset data'}</button>
    </div>
  );

  if (!me || !ctx) return <>{banner}<LoginPage onLogin={login} /></>;

  const v: View = view === 'congregation' ? 'leader' : view === 'review' ? 'entry' : view;
  let page: React.ReactNode;
  if (!allowed(me, v)) page = <div className="page"><Denied why={`This page isn't available to a ${ROLE_LABEL[me.role].toLowerCase()}`} /></div>;
  else switch (v) {
    case 'home': page = <HomePage />; break;
    case 'entry': page = <EntryPage key={params.date || 'today'} />; break;
    case 'dashboard': page = <DashboardPage />; break;
    case 'calendar': page = <CalendarPage />; break;
    case 'history': page = <HistoryPage />; break;
    case 'insights': page = <InsightsPage />; break;
    case 'guidance': page = <GuidancePage />; break;
    case 'reports': page = <ReportsPage />; break;
    case 'notifications': page = <NotificationsPage />; break;
    case 'profile': page = <ProfilePage onLogout={logout} />; break;
    case 'leader': page = <LeaderDashboard key={params.root || 'me'} />; break;
    case 'devotee': page = params.uid ? <DevoteePage key={params.uid} /> : <LeaderDashboard />; break;
    case 'corrections': page = <CorrectionsPage />; break;
    case 'president': page = <PresidentDashboard />; break;
    case 'hierarchy': page = <HierarchyPage />; break;
    case 'groups': page = <GroupsPage />; break;
    case 'mahamantra': page = <MahamantraPage />; break;
    case 'chanting': page = <ChantingReportPage />; break;
    case 'coordinators': page = <CoordinatorsPage />; break;
    case 'people': page = <PeoplePage />; break;
    case 'temple': page = <TemplePage />; break;
    case 'scoring': page = <ScoringPage />; break;
    case 'admin': page = <AdminPage />; break;
    case 'audit': page = <AuditPage />; break;
    case 'import': page = <ImportPage />; break;
    case 'onboard': page = <OnboardPage />; break;
    case 'announcements': page = <AnnouncementsPage />; break;
    case 'guide': page = <DemoGuide switchTo={switchTo} />; break;
    default: page = <HomePage />;
  }
  const nav = navFor(me);
  const isLead = nav.some(s => s.items.some(i => i.v === 'leader' || i.v === 'president'));
  const bottom: NavItem[] = me.role === 'admin'
    ? [{ v: 'admin', l: 'Admin', ic: '⚙' }, { v: 'audit', l: 'Audit', ic: '☰' }, { v: 'notifications', l: 'Alerts', ic: '🔔' }]
    : [{ v: 'home', l: 'Home', ic: '⌂' }, { v: 'dashboard', l: 'Progress', ic: '↗' }, { v: 'entry', l: 'Today', ic: '+' }, isLead ? { v: api.managesTemple(me) ? 'president' : 'leader', l: api.managesTemple(me) ? 'Temple' : 'Team', ic: '◎' } : { v: 'calendar', l: 'Calendar', ic: '▦' }];
  const temple = api.templeById(me.templeId);

  return (
    <AppCtx.Provider value={ctx}>
      {banner}
      <div className="shell">
        <aside className={'side' + (drawer ? ' open' : '')} aria-label="Main navigation">
          <div className="brand"><Lotus size={34} /><div><b>SadhanaSetu</b><span>{temple?.name || api.templeById(me.requestedTempleId)?.name || 'Platform'}</span></div></div>
          <nav>
            {nav.map(s => (
              <div key={s.title} className="nav-sec">
                <div className="nav-t">{s.title}</div>
                {s.items.map(i => {
                  const locked = pending && i.v !== 'profile' && i.v !== 'mahamantra';
                  return (
                    <button key={i.v} className={'nav-i' + (v === i.v || (i.v === 'leader' && v === 'devotee') ? ' on' : '') + (locked ? ' locked' : '')} aria-current={v === i.v ? 'page' : undefined}
                      disabled={locked} title={locked ? 'Available after your temple president approves your request' : undefined} onClick={() => go(i.v)}>
                      <span className="nav-ic" aria-hidden="true">{i.ic}</span>{i.l}
                      {locked && <span className="nav-lock" aria-hidden="true">🔒</span>}
                      {i.v === 'notifications' && unread > 0 && !locked && <span className="badge">{unread}</span>}
                      {i.v === 'people' && waitingSignups > 0 && <span className="badge" title="Sign-up requests waiting">{waitingSignups}</span>}
                    </button>
                  );
                })}
              </div>
            ))}
          </nav>
          <button className="side-user" onClick={() => go('profile')}><Avatar u={me} size={34} /><div><b>{me.name}</b><span>{ROLE_LABEL[me.role === 'devotee' && api.children(me.id).length ? 'leader' : me.role]}</span></div></button>
        </aside>
        {drawer && <div className="scrim" onClick={() => setDrawer(false)} />}
        <div className="main">
          <header className="topbar">
            <button className="icon-btn menu-btn" aria-label="Open menu" onClick={() => setDrawer(true)}>☰</button>
            <div className="tb-brand"><Lotus size={26} /><b>SadhanaSetu</b></div>
            <div className="tb-date">{fmtDay(today)}</div>
            <button className="icon-btn bell" aria-label={`Notifications, ${unread} unread`} disabled={pending} onClick={() => go('notifications')}>🔔{unread > 0 && <span className="badge">{unread}</span>}</button>
            <button className="tb-user" onClick={() => go('profile')} aria-label="My profile"><Avatar u={me} size={32} /></button>
          </header>
          <main id="content">
            {pending && <PendingBanner me={me} />}
            {page}
          </main>
        </div>
      </div>
      <nav className="bottomnav" aria-label="Quick navigation">
        {bottom.map(b => <button key={b.v} className={(v === b.v ? 'on ' : '') + (b.v === 'entry' ? 'primary' : '')} disabled={pending} onClick={() => go(b.v)}><span aria-hidden="true">{b.ic}</span>{b.l}</button>)}
        <button onClick={() => setDrawer(true)}><span aria-hidden="true">☰</span>More</button>
      </nav>
      {askProfile && <ProfileReminder me={me} onClose={() => setAskProfile(false)} onFill={() => { setAskProfile(false); go('profile', { edit: '1' }); }} />}
      {record && <RecordModal uid={record.uid} date={record.date} onClose={() => setRecord(null)} />}
      <div className="toasts" aria-live="polite">{toasts.map(t => <div key={t.id} className={'toast ' + t.tone}>{t.m}</div>)}</div>
    </AppCtx.Provider>
  );
}

function RecordModal({ uid, date, onClose }: { uid: string; date: string; onClose: () => void }) {
  const ctx = React.useContext(AppCtx);
  const [corr, setCorr] = useState(false);
  let body: React.ReactNode;
  const owner = api.userById(uid)!;
  let e;
  try { e = api.getEntry(ctx.me.id, uid, date); } catch (err) { body = <Denied why={(err as Error).message} />; }
  if (!body) body = e ? <RecordView e={e} viewerId={ctx.me.id} owner={owner} /> : <p>No Sadhana was submitted for this day. Missing days are not counted as zero practice.</p>;
  const own = uid === ctx.me.id;
  const back = api.templeById(owner.templeId)?.backfillDays ?? 1;
  const canEnter = own && (!e || e.status === 'draft') && api.datePolicy(uid, date).ok;
  return (
    <Modal title={fmtDay(date) + (own ? '' : ` · ${owner.name}`)} onClose={onClose} wide>
      {body}
      <div className="row gap end mt">
        {canEnter && <button className="btn primary" onClick={() => { onClose(); ctx.go('entry', { date }); }}>{e ? 'Continue draft' : 'Enter this day'}</button>}
        {own && e?.status === 'submitted' && <button className="btn ghost" onClick={() => setCorr(true)}>Request a correction</button>}
        <button className="btn ghost" onClick={onClose}>Close</button>
      </div>
      {corr && e && <CorrectionModal e={e} onClose={() => setCorr(false)} onDone={() => { setCorr(false); ctx.toast('Correction request sent to your leader'); }} />}
      {void back}
    </Modal>
  );
}



/** Shown at the top of every page while a self sign-up waits for the temple president. */
function PendingBanner({ me }: { me: User }) {
  const t = api.templeById(me.requestedTempleId);
  return (
    <div className="pending-banner" role="status">
      <b>Your request to join {t?.name || 'your temple'} is waiting for approval.</b>
      <span>Your temple president will approve it and choose your congregation leader. Until then you can see and update your profile and read about the Hare Krishna mahamantra. The other pages open once you are approved.</span>
    </div>
  );
}

/** Reminds a devotee to finish their profile; they may skip it for now. */
function ProfileReminder({ me, onClose, onFill }: { me: User; onClose: () => void; onFill: () => void }) {
  const { pct, missing } = api.profileCompletion(me);
  return (
    <Modal title="Please complete your profile" onClose={onClose}>
      <div className="meter-top"><span>Your profile is</span><b id="profile-pct">{pct}% complete</b></div>
      <div className="meter-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Profile completion">
        <div className="meter-fill" style={{ width: pct + '%', background: pct >= 75 ? 'var(--green)' : 'var(--saffron)' }} />
      </div>
      <p className="mt">A complete profile helps your temple and congregation leader know you and guide you well. Still to fill in:</p>
      <ul className="privacy-list">{missing.map(m => <li key={m}>{m}</li>)}</ul>
      <p className="small faint">We recommend doing it now. It takes about a minute.</p>
      <div className="row gap end mt">
        <button className="btn ghost" id="profile-skip" onClick={onClose}>Skip for now</button>
        <button className="btn primary" id="profile-fill" onClick={onFill}>Complete my profile</button>
      </div>
    </Modal>
  );
}
