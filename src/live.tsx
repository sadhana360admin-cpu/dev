// Sign-in and account screens for the live (Supabase) mode.
import React, { useEffect, useRef, useState } from 'react';
import * as api from './api';
import { sb, call, friendly } from './backend/remote';
import { setMode } from './backend/config';
import { Card, Lotus, Seg } from './ui';
import { normMobile, pinProblem, fmtMobile } from './onboarding';

export type Phase = 'loading' | 'signed-out' | 'pending' | 'none' | 'inactive' | 'rejected' | 'set-pin' | 'ready' | 'error';

/** Follows the Supabase session and turns it into an app user id once their account is ready. */
export function useLiveSession() {
  const [phase, setPhase] = useState<Phase>('loading');
  const [uid, setUid] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [error, setError] = useState('');

  const busy = useRef(false);
  const enter = async () => {
    if (busy.current) return;
    busy.current = true;
    setPhase('loading'); setError('');
    try {
      const { data } = await sb().auth.getUser();
      if (!data.user) { setPhase('signed-out'); return; }
      setEmail(data.user.email || data.user.phone || '');
      const status = await call<string>('claim_invite');
      if (status !== 'ok') { setPhase(status === 'pending' ? 'pending' : 'none'); return; }
      const me = await api.refresh();
      const u = api.userById(me);
      if (!u) { setPhase('none'); return; }
      if (!u.active) { setPhase('inactive'); return; }
      if (u.approval === 'rejected') { setPhase('rejected'); return; }
      setUid(me);
      // A PIN set by the temple president or an administrator is replaced by one of their own first.
      const pin = await api.myPinStatus().catch(() => null);
      setPhase(pin?.mustChange ? 'set-pin' : 'ready');
    } catch (e) { setError((e as Error).message); setPhase('error'); }
    finally { busy.current = false; }
  };
  const signOut = async () => {
    await api.flush().catch(() => undefined);
    await sb().auth.signOut().catch(() => undefined);
    api.clearLive(); setUid(null); setPhase('signed-out');
  };
  useEffect(() => {
    enter();
    const { data } = sb().auth.onAuthStateChange(ev => {
      if (ev === 'SIGNED_OUT') { api.clearLive(); setUid(null); setPhase('signed-out'); }
      // Signed in from an emailed link in another tab: pick it up here too.
      if (ev === 'SIGNED_IN') setTimeout(() => { if (!api.userById(api.currentUserHint())) enter(); }, 0);
    });
    return () => data.subscription.unsubscribe();
  }, []);
  return { phase, uid, email, error, enter, signOut };
}

/** Sign in with mobile number + PIN (testing phase), or with an emailed link. */
export function LiveLogin({ onSignedIn }: { onSignedIn: () => void }) {
  const [how, setHow] = useState<'pin' | 'email'>(() => (localStorage.getItem('sadhanasetu-signin') === 'email' ? 'email' : 'pin'));
  const [joining, setJoining] = useState(() => location.hash === '#signup');
  const join = (on: boolean) => { setJoining(on); try { history.replaceState(null, '', on ? '#signup' : location.pathname); } catch { /* ignore */ } };
  const pick = (h: 'pin' | 'email') => { setHow(h); try { localStorage.setItem('sadhanasetu-signin', h); } catch { /* ignore */ } };
  return (
    <div className="login">
      <div className="login-brand">
        <Lotus size={56} />
        <h1>SadhanaSetu</h1>
        <p>A daily spiritual practice tracker for congregations: record your Sadhana in a minute, see your progress, and receive caring guidance from your leaders.</p>
      </div>
      {joining ? (
        <div className="login-card card">
          <h2>Join SadhanaSetu</h2>
          <p className="small faint">Tell us who you are and choose your temple. Your temple president will approve your request and choose your congregation leader.</p>
          <SignupForm onSignedIn={onSignedIn} />
          <p className="small center mt">Already registered? <button type="button" className="linkish" id="go-signin" onClick={() => join(false)}>Sign in</button></p>
        </div>
      ) : (
        <div className="login-card card">
          <h2>Sign in</h2>
          <Seg label="Sign in with" value={how} onChange={pick} options={[{ v: 'pin', l: 'Mobile + PIN' }, { v: 'email', l: 'Email' }]} />
          {how === 'pin' ? <PinLogin onSignedIn={onSignedIn} /> : <EmailLogin onSignedIn={onSignedIn} />}
          <p className="small center mt">New devotee? <button type="button" className="linkish" id="go-signup" onClick={() => join(true)}>Create an account</button></p>
        </div>
      )}
      <p className="small faint center">Want to look around first? <button className="linkish" onClick={() => setMode('demo')}>Explore the demo with fictional data</button></p>
    </div>
  );
}

/**
 * Sign in with a mobile number and PIN. Returns a message when it was refused.
 * (When sign-in moves to SMS codes, this is the one place that changes.)
 */
async function signInWithPin(mobile: string, pin: string): Promise<string | null> {
  const { data, error } = await sb().rpc('pin_login', { p_mobile: mobile, p_pin: pin });
  if (error) throw new Error(error.message);
  const r = data as { ok: boolean; message?: string; email?: string; password?: string };
  if (!r.ok) return r.message || 'Could not sign in.';
  const { error: e2 } = await sb().auth.signInWithPassword({ email: r.email!, password: r.password! });
  if (e2) throw new Error(e2.message);
  await call('finish_pin_login');
  try { localStorage.setItem('sadhanasetu-mobile', mobile); } catch { /* ignore */ }
  return null;
}

/** A new devotee asks to join a temple. They are signed in straight away and wait for approval. */
function SignupForm({ onSignedIn }: { onSignedIn: () => void }) {
  const [temples, setTemples] = useState<{ id: string; name: string; city: string }[] | null>(null);
  const [f, setF] = useState({ name: '', mobile: '', pin: '', pin2: '', temple: '' });
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    sb().rpc('signup_temples').then(({ data, error }) => {
      if (error) { setErr(friendly(error.message)); setTemples([]); return; }
      setTemples(data as { id: string; name: string; city: string }[]);
    });
  }, []);
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault(); setErr('');
    const name = f.name.trim().replace(/\s+/g, ' ');
    const m = normMobile(f.mobile);
    if (name.length < 2) { setErr('Please enter your full name.'); return; }
    if (!m) { setErr('Please enter your 10-digit mobile number.'); return; }
    const p = pinProblem(f.pin); if (p) { setErr(p); return; }
    if (f.pin !== f.pin2) { setErr('The two PINs don’t match.'); return; }
    if (!f.temple) { setErr('Please choose your temple.'); return; }
    if (!consent) { setErr('Please accept the privacy notice to continue.'); return; }
    setBusy(true);
    try {
      const { data, error } = await sb().rpc('self_signup', { p_name: name, p_mobile: m, p_pin: f.pin, p_temple: f.temple });
      if (error) throw new Error(error.message);
      const r = data as { ok: boolean; message?: string };
      if (!r.ok) { setErr(r.message || 'Could not sign you up.'); setBusy(false); return; }
      const refused = await signInWithPin(m, f.pin);
      if (refused) { setErr(refused); setBusy(false); return; }
      try { history.replaceState(null, '', location.pathname + '#profile'); } catch { /* ignore */ }
      onSignedIn();
    } catch (e) { setErr(friendly((e as Error).message)); }
    setBusy(false);
  };
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: k.startsWith('pin') ? e.target.value.replace(/\D/g, '') : e.target.value });
  return (
    <form onSubmit={submit}>
      <div className="field"><label htmlFor="su-name">Full name</label>
        <input id="su-name" autoComplete="name" value={f.name} onChange={set('name')} placeholder="Your name" /></div>
      <div className="field"><label htmlFor="su-mobile">Mobile number</label>
        <input id="su-mobile" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="98480 12345" value={f.mobile} onChange={set('mobile')} /></div>
      <div className="grid2">
        <div className="field"><label htmlFor="su-pin">Choose a 6-digit PIN</label>
          <input id="su-pin" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} className="otp" value={f.pin} onChange={set('pin')} /></div>
        <div className="field"><label htmlFor="su-pin2">Confirm PIN</label>
          <input id="su-pin2" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} className="otp" value={f.pin2} onChange={set('pin2')} /></div>
      </div>
      <div className="field"><label htmlFor="su-temple">Your temple</label>
        <select id="su-temple" value={f.temple} onChange={set('temple')} disabled={!temples}>
          <option value="">{temples ? 'Choose your temple' : 'Loading temples…'}</option>
          {(temples || []).map(t => <option key={t.id} value={t.id}>{t.name}{t.city ? ` · ${t.city}` : ''}</option>)}
        </select></div>
      <label className="check small"><input type="checkbox" id="su-consent" checked={consent} onChange={e => setConsent(e.target.checked)} /> {CONSENT}</label>
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn primary lg block" type="submit" disabled={busy}>{busy ? 'Please wait…' : 'Send my request'}</button>
      <p className="small faint">You will use your mobile number and this PIN to sign in.</p>
    </form>
  );
}

const CONSENT = 'I agree to the privacy notice: my Sadhana records are shared only with my reporting leaders and temple president.';

function PinLogin({ onSignedIn }: { onSignedIn: () => void }) {
  const [mobile, setMobile] = useState(() => { try { return localStorage.getItem('sadhanasetu-mobile') || ''; } catch { return ''; } });
  const [pin, setPin] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault(); setErr('');
    const m = normMobile(mobile);
    if (!m) { setErr('Please enter your 10-digit mobile number.'); return; }
    if (!/^\d{6}$/.test(pin)) { setErr('Please enter your 6-digit PIN.'); return; }
    if (!consent) { setErr('Please accept the privacy notice to continue.'); return; }
    setBusy(true);
    try {
      const refused = await signInWithPin(m, pin);
      if (refused) { setErr(refused); setBusy(false); return; }
      setPin('');
      onSignedIn();
    } catch (e) { setErr(friendly((e as Error).message)); }
    setBusy(false);
  };
  return (
    <form onSubmit={submit}>
      <div className="field"><label htmlFor="lv-mobile">Mobile number</label>
        <input id="lv-mobile" type="tel" inputMode="tel" autoComplete="tel-national" placeholder="98480 12345" value={mobile} onChange={e => setMobile(e.target.value)} /></div>
      <div className="field"><label htmlFor="lv-pin">PIN</label>
        <input id="lv-pin" type="password" inputMode="numeric" autoComplete="current-password" maxLength={6} className="otp" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} /></div>
      <label className="check small"><input type="checkbox" id="lv-consent" checked={consent} onChange={e => setConsent(e.target.checked)} /> {CONSENT}</label>
      {err && <p className="err" role="alert">{err}</p>}
      <button className="btn primary lg block" type="submit" disabled={busy}>{busy ? 'Please wait…' : 'Sign in'}</button>
      <p className="small faint">Forgot your PIN? Ask your temple president to set a new one.</p>
    </form>
  );
}

function EmailLogin({ onSignedIn }: { onSignedIn: () => void }) {
  const [method, setMethod] = useState<'code' | 'password'>('code');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [pw, setPw] = useState('');
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [info, setInfo] = useState('');

  const submit = async (ev: React.FormEvent) => {
    ev.preventDefault(); setErr(''); setInfo('');
    const em = email.trim().toLowerCase();
    if (!/^\S+@\S+\.\S+$/.test(em)) { setErr('Please enter your email address.'); return; }
    if (!consent) { setErr('Please accept the privacy notice to continue.'); return; }
    setBusy(true);
    try {
      if (method === 'password') {
        const { error } = await sb().auth.signInWithPassword({ email: em, password: pw });
        if (error) throw new Error(/invalid/i.test(error.message) ? 'That email and password don’t match. You can sign in with a one-time code instead.' : error.message);
        onSignedIn();
      } else if (step === 'email') {
        const { error } = await sb().auth.signInWithOtp({ email: em, options: { shouldCreateUser: true, emailRedirectTo: location.origin + location.pathname } });
        if (error) throw new Error(/rate|seconds/i.test(error.message) ? 'Too many codes were requested. Please wait a minute and try again.' : error.message);
        setStep('code'); setInfo(`We emailed ${em} a sign-in link. Open it to sign in (it can take a minute to arrive). If the email shows a code instead, type it here.`);
      } else {
        const { error } = await sb().auth.verifyOtp({ email: em, token: code.trim(), type: 'email' });
        if (error) throw new Error(/expired|invalid/i.test(error.message) ? 'That code is not correct or has expired. Check the email, or ask for a new code.' : error.message);
        onSignedIn();
      }
    } catch (e) { setErr(friendly((e as Error).message)); }
    setBusy(false);
  };

  return (
    <form onSubmit={submit}>
      <div className="field"><label htmlFor="lv-email">Email</label>
        <input id="lv-email" type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" disabled={step === 'code'} placeholder="you@example.com" /></div>
      {method === 'password' && <div className="field"><label htmlFor="lv-pw">Password</label><input id="lv-pw" type="password" value={pw} onChange={e => setPw(e.target.value)} autoComplete="current-password" /></div>}
      {method === 'code' && step === 'code' && (
        <div className="field"><label htmlFor="lv-code">Code from the email (if it has one)</label>
          <input id="lv-code" inputMode="numeric" maxLength={10} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} autoComplete="one-time-code" className="otp" autoFocus /></div>
      )}
      {step === 'email' && <label className="check small"><input type="checkbox" id="lv-consent" checked={consent} onChange={e => setConsent(e.target.checked)} /> {CONSENT}</label>}
      {err && <p className="err" role="alert">{err}</p>}
      {info && <p className="okmsg" role="status">{info}</p>}
      <button className="btn primary lg block" type="submit" disabled={busy}>
        {busy ? 'Please wait…' : method === 'password' ? 'Sign in' : step === 'email' ? 'Email me a sign-in link' : 'Sign in with this code'}
      </button>
      <div className="row between small mt">
        {step === 'code'
          ? <button type="button" className="linkish" onClick={() => { setStep('email'); setCode(''); setErr(''); setInfo(''); }}>‹ Use a different email</button>
          : <button type="button" className="linkish" onClick={() => { setMethod(method === 'code' ? 'password' : 'code'); setErr(''); }}>{method === 'code' ? 'Sign in with a password instead' : 'Forgot your password? Use a code'}</button>}
        <span className="faint">New here? Ask your leader for an invitation.</span>
      </div>
    </form>
  );
}

/** First sign-in with a PIN someone else set: the person chooses their own. */
export function ChoosePin({ onDone, onSignOut }: { onDone: () => void; onSignOut: () => void }) {
  return (
    <div className="login">
      <div className="login-brand"><Lotus size={56} /><h1>SadhanaSetu</h1>
        <p>Welcome! Your PIN was set by your temple. Please choose your own 6-digit PIN so that only you can open your Sadhana records.</p></div>
      <div className="login-card card">
        <h2>Choose your PIN</h2>
        <PinForm needMobile={false} onSaved={onDone} submitLabel="Save and continue" />
        <button className="linkish small" onClick={onSignOut}>Sign out</button>
      </div>
    </div>
  );
}

function PinForm({ needMobile, onSaved, submitLabel }: { needMobile: boolean; onSaved: () => void; submitLabel: string }) {
  const [mobile, setMobile] = useState('');
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async (ev: React.FormEvent) => {
    ev.preventDefault(); setErr('');
    if (needMobile && !normMobile(mobile)) { setErr('Please enter a valid 10-digit mobile number.'); return; }
    const p = pinProblem(pin); if (p) { setErr(p); return; }
    if (pin !== pin2) { setErr('The two PINs don’t match.'); return; }
    setBusy(true);
    const m = await api.setMyPin(pin, needMobile ? normMobile(mobile) : undefined);
    setBusy(false);
    if (m) { setErr(m); return; }
    setPin(''); setPin2('');
    onSaved();
  };
  return (
    <form onSubmit={save}>
      {needMobile && <div className="field"><label htmlFor="pin-mobile">Mobile number</label><input id="pin-mobile" type="tel" inputMode="tel" value={mobile} onChange={e => setMobile(e.target.value)} placeholder="98480 12345" /></div>}
      <div className="grid2">
        <div className="field"><label htmlFor="pin-new">New PIN (6 digits)</label><input id="pin-new" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} className="otp" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} /></div>
        <div className="field"><label htmlFor="pin-new2">Repeat new PIN</label><input id="pin-new2" type="password" inputMode="numeric" autoComplete="new-password" maxLength={6} className="otp" value={pin2} onChange={e => setPin2(e.target.value.replace(/\D/g, ''))} /></div>
      </div>
      {err && <p className="err" role="alert">{err}</p>}
      <div className="row end"><button className="btn primary" type="submit" disabled={busy || !pin}>{busy ? 'Saving…' : submitLabel}</button></div>
    </form>
  );
}

/** Profile card: set or change the mobile + PIN used to sign in. */
export function PinCard() {
  const [st, setSt] = useState<api.PinStatus | null>(null);
  const [ok, setOk] = useState('');
  const load = () => api.myPinStatus().then(setSt).catch(() => undefined);
  useEffect(() => { load(); }, []);
  if (!st) return null;
  const needMobile = !normMobile(st.mobile);
  return (
    <Card title="Mobile sign-in PIN" sub={st.hasPin ? `You sign in with ${fmtMobile(normMobile(st.mobile))} and your PIN. You can change the PIN here.` : 'Set a 6-digit PIN to sign in with your mobile number.'}>
      <PinForm needMobile={needMobile} submitLabel={st.hasPin ? 'Change PIN' : 'Save PIN'} onSaved={() => { setOk('PIN saved. Use it the next time you sign in.'); load(); }} />
      {ok && <p className="okmsg" role="status">{ok}</p>}
    </Card>
  );
}

const STATUS: Record<'pending' | 'none' | 'inactive' | 'rejected' | 'error', { title: string; body: string }> = {
  pending: { title: 'Your invitation is waiting for approval', body: 'Your leader has invited you. Your temple president needs to approve the invitation; then you can sign in here with the same email.' },
  none: { title: 'No account found', body: 'SadhanaSetu accounts are created by your temple. Please ask your congregation leader or temple president to add you, then sign in again.' },
  inactive: { title: 'This account is inactive', body: 'Please contact your temple office if you think this is a mistake.' },
  rejected: { title: 'Your request to join was not approved', body: 'Please contact your temple office. You can also sign out and sign up again.' },
  error: { title: 'Something went wrong', body: '' },
};
export function AccountStatus({ phase, email, error, onRetry, onSignOut }: { phase: 'pending' | 'none' | 'inactive' | 'rejected' | 'error'; email: string; error: string; onRetry: () => void; onSignOut: () => void }) {
  const s = STATUS[phase];
  return (
    <div className="login">
      <div className="login-brand"><Lotus size={56} /><h1>SadhanaSetu</h1></div>
      <div className="login-card card" role="status">
        <h2>{s.title}</h2>
        <p>{phase === 'error' ? error : s.body}</p>
        {email && <p className="small faint">Signed in as {email}</p>}
        <div className="row gap end mt">
          <button className="btn ghost" onClick={onSignOut}>Sign out</button>
          <button className="btn primary" onClick={onRetry}>Try again</button>
        </div>
      </div>
    </div>
  );
}

export function Loading() {
  return <div className="login"><div className="login-brand"><Lotus size={56} /><p>Loading SadhanaSetu…</p></div></div>;
}

/** Lets a signed-in person set or change a password, as an alternative to email codes. */
export function PasswordCard() {
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; t: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setMsg(null);
    if (pw.length < 8) { setMsg({ ok: false, t: 'Use at least 8 characters.' }); return; }
    if (pw !== pw2) { setMsg({ ok: false, t: 'The two passwords don’t match.' }); return; }
    setBusy(true);
    const { error } = await sb().auth.updateUser({ password: pw });
    setBusy(false);
    if (error) { setMsg({ ok: false, t: friendly(error.message) }); return; }
    setPw(''); setPw2(''); setMsg({ ok: true, t: 'Password saved. You can now sign in with your email and this password.' });
  };
  return (
    <Card title="Sign-in password" sub="Optional. You can always sign in with a link sent to your email.">
      <div className="grid2">
        <div className="field"><label htmlFor="pw-new">New password</label><input id="pw-new" type="password" autoComplete="new-password" value={pw} onChange={e => setPw(e.target.value)} /></div>
        <div className="field"><label htmlFor="pw-new2">Repeat new password</label><input id="pw-new2" type="password" autoComplete="new-password" value={pw2} onChange={e => setPw2(e.target.value)} /></div>
      </div>
      {msg && <p className={msg.ok ? 'okmsg' : 'err'} role="status">{msg.t}</p>}
      <div className="row end"><button className="btn primary" disabled={busy || !pw} onClick={save}>{busy ? 'Saving…' : 'Save password'}</button></div>
    </Card>
  );
}
