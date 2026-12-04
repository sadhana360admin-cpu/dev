// Sign-in and account screens for the live (Supabase) mode.
import React, { useEffect, useRef, useState } from 'react';
import * as api from './api';
import { sb, call, friendly } from './backend/remote';
import { setMode } from './backend/config';
import { Card, Lotus } from './ui';

export type Phase = 'loading' | 'signed-out' | 'pending' | 'none' | 'inactive' | 'ready' | 'error';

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
      setUid(me); setPhase('ready');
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

export function LiveLogin({ onSignedIn }: { onSignedIn: () => void }) {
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
    <div className="login">
      <div className="login-brand">
        <Lotus size={56} />
        <h1>SadhanaSetu</h1>
        <p>A daily spiritual practice tracker for congregations: record your Sadhana in a minute, see your progress, and receive caring guidance from your leaders.</p>
      </div>
      <div className="login-card card">
        <h2>Sign in</h2>
        <form onSubmit={submit}>
          <div className="field"><label htmlFor="lv-email">Email</label>
            <input id="lv-email" type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" disabled={step === 'code'} placeholder="you@example.com" /></div>
          {method === 'password' && <div className="field"><label htmlFor="lv-pw">Password</label><input id="lv-pw" type="password" value={pw} onChange={e => setPw(e.target.value)} autoComplete="current-password" /></div>}
          {method === 'code' && step === 'code' && (
            <div className="field"><label htmlFor="lv-code">Code from the email (if it has one)</label>
              <input id="lv-code" inputMode="numeric" maxLength={10} value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} autoComplete="one-time-code" className="otp" autoFocus /></div>
          )}
          {step === 'email' && <label className="check small"><input type="checkbox" id="lv-consent" checked={consent} onChange={e => setConsent(e.target.checked)} /> I agree to the privacy notice: my Sadhana records are shared only with my reporting leaders and temple president.</label>}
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
      </div>
      <p className="small faint center">Want to look around first? <button className="linkish" onClick={() => setMode('demo')}>Explore the demo with fictional data</button></p>
    </div>
  );
}

const STATUS: Record<'pending' | 'none' | 'inactive' | 'error', { title: string; body: string }> = {
  pending: { title: 'Your invitation is waiting for approval', body: 'Your leader has invited you. Your temple president needs to approve the invitation; then you can sign in here with the same email.' },
  none: { title: 'No invitation found for this email', body: 'SadhanaSetu accounts are created by invitation. Please ask your congregation leader or temple president to invite you with this email address, then sign in again.' },
  inactive: { title: 'This account is inactive', body: 'Please contact your temple office if you think this is a mistake.' },
  error: { title: 'Something went wrong', body: '' },
};
export function AccountStatus({ phase, email, error, onRetry, onSignOut }: { phase: 'pending' | 'none' | 'inactive' | 'error'; email: string; error: string; onRetry: () => void; onSignOut: () => void }) {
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
