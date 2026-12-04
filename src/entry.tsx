import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Entry, Activity, ActType, blankEntry, addDays, fmtDay, fmtTime, nowHM, SUGGESTED, uidGen, fmtStamp, sum } from './core';
import * as api from './api';
import { useApp, PageHead, Card, Seg, RecordView, fmt1, Modal, StatusPill } from './ui';
import { Ring } from './charts';
import { streak } from './stats';

function Stepper({ id, value, onChange, label, hint }: { id: string; value: number; onChange: (n: number) => void; label: string; hint?: string }) {
  return (
    <div className="stepper">
      <label htmlFor={id}>{label}{hint && <span className="hint">{hint}</span>}</label>
      <div className="step-ctl">
        <button type="button" aria-label={`Fewer rounds ${label}`} onClick={() => onChange(Math.max(0, value - 1))}>−</button>
        <input id={id} inputMode="numeric" pattern="[0-9]*" value={value} onChange={e => onChange(Math.max(0, Math.min(64, parseInt(e.target.value.replace(/\D/g, '') || '0', 10))))} onFocus={e => e.target.select()} />
        <button type="button" aria-label={`More rounds ${label}`} onClick={() => onChange(Math.min(64, value + 1))}>+</button>
      </div>
    </div>
  );
}

function TimeField({ id, label, value, onChange, quick, hint }: { id: string; label: string; value: string; onChange: (v: string) => void; quick: string[]; hint?: string }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}{hint && <span className="hint">{hint}</span>}</label>
      <input id={id} type="time" value={value} onChange={e => onChange(e.target.value)} className="time-in" />
      <div className="chips quick">{quick.map((q, i) => <button type="button" key={q + i} className={'chip sm' + (value === q ? ' on' : '')} onClick={() => onChange(q === 'now' ? nowHM() : q)}>{q === 'now' ? 'Now' : fmtTime(q)}</button>)}</div>
    </div>
  );
}

function YesNo({ label, value, onChange, pts }: { label: string; value: boolean | null; onChange: (v: boolean) => void; pts: number }) {
  return (
    <div className="field">
      <div className="lbl">{label}<span className="hint">{pts} points</span></div>
      <div className="yn" role="radiogroup" aria-label={label}>
        <button type="button" role="radio" aria-checked={value === true} className={value === true ? 'on yes' : ''} onClick={() => onChange(true)}>Yes</button>
        <button type="button" role="radio" aria-checked={value === false} className={value === false ? 'on no' : ''} onClick={() => onChange(false)}>No</button>
      </div>
    </div>
  );
}

export function EntryPage() {
  const { me, today, params, go, toast, rev } = useApp();
  const temple = api.templeById(me.templeId);
  const back = temple?.backfillDays ?? 1;
  const [date, setDate] = useState(params.date && params.date <= today ? params.date : today);
  const existing = useMemo(() => api.getEntry(me.id, me.id, date), [date, rev, me.id]);
  const policy = api.datePolicy(me.id, date);
  const [final, setFinal] = useState<Entry | null>(null);
  if (final && final.date === date) return <SuccessView final={final} />;
  if (existing?.status === 'submitted') return <LockedView e={existing} date={date} setDate={setDate} back={back} />;
  return <EntryForm key={me.id + date} date={date} setDate={setDate} back={back} initial={existing} policyOk={policy.ok} policyWhy={policy.why} onSubmitted={setFinal} />;
}

function DateChips({ date, setDate, back }: { date: string; setDate: (d: string) => void; back: number }) {
  const { me, today, rev } = useApp();
  const days = Array.from({ length: back + 1 }, (_, i) => addDays(today, -i));
  return (
    <div className="datechips" role="radiogroup" aria-label="Entry date">
      {days.map((d, i) => {
        const e = api.getEntry(me.id, me.id, d);
        return (
          <button key={d + rev} type="button" role="radio" aria-checked={date === d} className={'datechip' + (date === d ? ' on' : '')} onClick={() => setDate(d)}>
            <b>{i === 0 ? 'Today' : i === 1 ? 'Yesterday' : fmtDay(d).split(',')[0]}</b>
            <span>{fmtDay(d)}</span>
            <em className={'dot ' + (!e ? 'd-missing' : e.status === 'draft' ? 'd-draft' : 'd-sub')}>{!e ? 'Not started' : e.status === 'draft' ? 'Draft' : 'Submitted'}</em>
          </button>
        );
      })}
    </div>
  );
}

function LockedView({ e, date, setDate, back }: { e: Entry; date: string; setDate: (d: string) => void; back: number }) {
  const { me, go, toast, today } = useApp();
  const [ask, setAsk] = useState(false);
  const pending = api.correctionsFor(me.id).find(c => c.uid === me.id && c.date === date && c.status === 'pending');
  return (
    <div className="page">
      <PageHead eyebrow="Daily Sadhana" title={date === today ? "Today's Sadhana" : fmtDay(date)} sub="This record is submitted and locked. It can't be edited or deleted." />
      <DateChips date={date} setDate={setDate} back={back} />
      <Card>
        <RecordView e={e} viewerId={me.id} owner={me} />
        <div className="row gap wrap mt">
          <button className="btn" onClick={() => go('dashboard')}>View my progress</button>
          <button className="btn ghost" onClick={() => go('calendar')}>Open calendar</button>
          {pending ? <span className="pill p-draft">Correction requested · awaiting leader review</span> : <button className="btn ghost" onClick={() => setAsk(true)}>Request a correction</button>}
        </div>
      </Card>
      {ask && <CorrectionModal e={e} onClose={() => setAsk(false)} onDone={() => { setAsk(false); toast('Correction request sent to your leader'); }} />}
    </div>
  );
}

export function CorrectionModal({ e, onClose, onDone }: { e: Entry; onClose: () => void; onDone: () => void }) {
  const { me, toast } = useApp();
  const [reason, setReason] = useState('');
  const [mangala, setMangala] = useState(e.mangala);
  const [sb, setSb] = useState(e.sb);
  const [r, setR] = useState<[number, number, number, number]>([...e.r] as [number, number, number, number]);
  const submit = () => {
    try {
      const p: Record<string, unknown> = {};
      if (mangala !== e.mangala) p.mangala = mangala;
      if (sb !== e.sb) p.sb = sb;
      if (r.some((x, i) => x !== e.r[i])) p.r = r;
      if (!reason.trim()) { toast('Please describe what was entered incorrectly', 'warn'); return; }
      if (!Object.keys(p).length) { toast('Change at least one value', 'warn'); return; }
      api.requestCorrection(me.id, me.id, e.date, reason.trim(), p);
      onDone();
    } catch (err) { toast((err as Error).message, 'err'); }
  };
  return (
    <Modal title={`Request a correction · ${fmtDay(e.date)}`} onClose={onClose}>
      <p className="small">Corrections are for genuine data-entry mistakes. Your leader reviews the request. If approved, a new version is created and the original is preserved.</p>
      <div className="grid2">
        <YesNo label="Mangala Arati" value={mangala} onChange={setMangala} pts={24} />
        <YesNo label="SB class" value={sb} onChange={setSb} pts={8} />
      </div>
      <div className="steppers four">
        {(['Before 10 AM', '10 AM–6 PM', '6–9 PM', 'After 9 PM'] as const).map((l, i) => (
          <Stepper key={l} id={'cr-r' + i} label={l} value={r[i]} onChange={n => { const x = [...r] as typeof r; x[i] = n; setR(x); }} />
        ))}
      </div>
      <div className="field">
        <label htmlFor="cr-reason">What was entered incorrectly?</label>
        <textarea id="cr-reason" rows={3} value={reason} onChange={ev => setReason(ev.target.value)} placeholder="For example: I attended Mangala Arati but forgot to tick it." />
      </div>
      <div className="row gap end"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={submit}>Send request</button></div>
    </Modal>
  );
}

function SuccessView({ final }: { final: Entry }) {
  const { me, today, go } = useApp();
  const date = final.date;
    const all = api.getEntries(me.id, me.id);
    return (
      <div className="page">
        <Card className="success">
          <div className="success-in">
            <Ring value={final.score!.total} size={96} label={`Score ${final.score!.total} of 100`} />
            <div>
              <div className="eyebrow">Submitted · {fmtStamp(final.submittedAt)}</div>
              <h1>Hare Krishna! Your Sadhana for {date === today ? 'today' : fmtDay(date)} is recorded.</h1>
              <p>Standard score <b>{fmt1(final.score!.total)}/100</b>{final.score!.bonus > 0 && <> · additional practice <b>+{fmt1(final.score!.bonus)}</b></>}. Submission streak: <b>{streak(all, today)} days</b>.</p>
              <p className="small faint">🔒 The record is now locked. If something was entered by mistake, you can request a correction from your leader.</p>
              <div className="row gap wrap mt">
                <button className="btn primary" onClick={() => go('dashboard')}>See my progress</button>
                <button className="btn ghost" onClick={() => go('calendar')}>Open calendar</button>
                <button className="btn ghost" onClick={() => go('home')}>Home</button>
              </div>
            </div>
          </div>
        </Card>
      </div>
    );
  }

function EntryForm({ date, setDate, back, initial, policyOk, policyWhy, onSubmitted }: { date: string; setDate: (d: string) => void; back: number; initial?: Entry; policyOk: boolean; policyWhy: string; onSubmitted: (e: Entry) => void }) {
  const { me, go, toast, today } = useApp();
  const [e, setE] = useState<Entry>(() => initial ? { ...initial } : blankEntry(me.id, date));
  const [savedAt, setSavedAt] = useState<string | undefined>(initial?.savedAt);
  const [step, setStep] = useState<'form' | 'review'>('form');
  const [confirm, setConfirm] = useState(false);
  const first = useRef(true);
  const rule = api.ruleForUser(me.id, date);
  const score = api.previewScore(me.id, e);
  const leader = api.userById(me.leaderId);
  const up = (patch: Partial<Entry>) => setE(x => ({ ...x, ...patch }));

  // auto-save drafts
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (!policyOk || step !== 'form') return;
    const t = setTimeout(() => {
      try { const s = api.saveDraft(me.id, e); setSavedAt(s.savedAt); } catch (err) { toast((err as Error).message, 'err'); }
    }, 700);
    return () => clearTimeout(t);
  }, [e]);

  const prev = useMemo(() => {
    const all = api.getEntries(me.id, me.id, addDays(date, -14), addDays(date, -1)).filter(x => x.status === 'submitted');
    return all[all.length - 1];
  }, [date]);
  const copyPrev = () => {
    if (!prev) return;
    up({ wake: prev.wake, mangala: prev.mangala, sb: prev.sb, bed: prev.bed, r: [...prev.r] as Entry['r'], lastRound: prev.lastRound, acts: prev.acts.map(a => ({ ...a, id: uidGen('a') })) });
    toast(`Copied your routine from ${fmtDay(prev.date)}. Adjust anything that differs.`);
  };

  const setR = (i: number, n: number) => { const r = [...e.r] as Entry['r']; r[i] = n; up({ r }); };
  const addAct = (name: string, type: ActType) => up({ acts: [...e.acts, { id: uidGen('a'), type, name, min: type === 'Class' ? 45 : 30, notes: '' }] });
  const setAct = (id: string, patch: Partial<Activity>) => up({ acts: e.acts.map(a => (a.id === id ? { ...a, ...patch } : a)) });
  const rmAct = (id: string) => up({ acts: e.acts.filter(a => a.id !== id) });

  const missing: string[] = [];
  if (!e.wake) missing.push('wake-up time');
  if (e.mangala == null) missing.push('Mangala Arati');
  if (e.sb == null) missing.push('SB class');
  const pctTarget = me.targets.rounds ? Math.round((score.rounds / me.targets.rounds) * 100) : 0;

  const doSubmit = () => {
    try {
      const f = api.submit(me.id, { ...e, bed: e.bed });
      onSubmitted(f); window.scrollTo({ top: 0 });
    } catch (err) { toast((err as Error).message, 'err'); }
  };

  if (!policyOk) {
    return (
      <div className="page">
        <PageHead eyebrow="Daily Sadhana" title={fmtDay(date)} />
        <DateChips date={date} setDate={setDate} back={back} />
        <Card><p>{policyWhy}</p></Card>
      </div>
    );
  }

  if (step === 'review') {
    const rows = [
      { a: 'Mangala Arati', d: e.mangala ? 'Attended' : 'Not attended', p: score.mangala, m: rule.mangala },
      { a: 'Srimad Bhagavatam class', d: e.sb ? 'Attended' : 'Not attended', p: score.sb, m: rule.sb },
      { a: 'Japa', d: `${score.rounds} rounds (${e.r.join(' / ')})`, p: score.chant, m: rule.chantMax },
      { a: 'Reading and hearing', d: `${score.readMin + score.hearMin} minutes`, p: score.read, m: rule.readMax },
    ];
    return (
      <div className="page narrow">
        <PageHead eyebrow={`Step 2 of 2 · ${fmtDay(date)}`} title="Review and submit" sub="Check your entry. After you submit, the record is locked and can't be edited." />
        <Card>
          <div className="review-score"><Ring value={score.total} size={84} /><div><b>{fmt1(score.total)} / 100</b> standard Sadhana score{score.bonus > 0 && <div className="bonus">+{fmt1(score.bonus)} additional practice ({score.extra} rounds beyond {rule.chantTarget})</div>}</div></div>
          <table className="tbl">
            <thead><tr><th>Activity</th><th>Recorded</th><th className="num">Points</th></tr></thead>
            <tbody>
              {rows.map(r => <tr key={r.a}><td>{r.a}</td><td>{r.d}</td><td className="num">{fmt1(r.p)} <span className="faint">/ {r.m}</span></td></tr>)}
              <tr className="tot"><td>Standard total</td><td></td><td className="num">{fmt1(score.total)} <span className="faint">/ 100</span></td></tr>
            </tbody>
          </table>
          <div className="rec-grid mt">
            <div><span>Wake-up</span><b>{fmtTime(e.wake)}</b></div>
            <div><span>Bedtime</span><b>{fmtTime(e.bed)}</b></div>
            <div><span>Last round</span><b>{fmtTime(e.lastRound)}</b></div>
            <div><span>Of your target</span><b>{pctTarget}%</b></div>
          </div>
          {e.refl.guide && <div className="notice mt">Your guidance request will be shared privately with {leader ? api.displayName(leader) : 'your leader'}.</div>}
          <label className="confirm mt"><input type="checkbox" id="confirm-final" checked={confirm} onChange={ev => setConfirm(ev.target.checked)} /> I confirm this is an accurate record of my Sadhana for {fmtDay(date)}. I understand it can't be edited after submission.</label>
          <div className="row gap end mt">
            <button className="btn ghost" onClick={() => setStep('form')}>Back to edit</button>
            <button className="btn primary" disabled={!confirm} onClick={doSubmit}>🔒 Submit final record</button>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="page entry">
      <PageHead eyebrow="Daily Sadhana" title={date === today ? "Today's Sadhana" : fmtDay(date)}
        sub={<>Record what you practised. Your score is calculated as you go. <span className="saved">{savedAt ? `Draft saved ${fmtStamp(savedAt)}` : 'Not saved yet'}</span></>}
        actions={prev && <button className="btn ghost sm" onClick={copyPrev}>Copy {fmtDay(prev.date).split(',')[0]}'s routine</button>} />
      <DateChips date={date} setDate={setDate} back={back} />

      <Card title="Daily routine" sub="When did your day begin and end?" className="sec">
        <div className="grid2">
          <TimeField id="f-wake" label="Wake-up time" value={e.wake} onChange={v => up({ wake: v })} quick={['04:00', '04:30', '05:00', '05:30', '06:00']} />
          <TimeField id="f-bed" label="Bedtime" hint="Planned, if not yet" value={e.bed} onChange={v => up({ bed: v })} quick={['21:00', '21:30', '22:00', '22:30', '23:00']} />
          <YesNo label="Mangala Arati" value={e.mangala} onChange={v => up({ mangala: v })} pts={rule.mangala} />
          <YesNo label="Srimad Bhagavatam class" value={e.sb} onChange={v => up({ sb: v })} pts={rule.sb} />
        </div>
      </Card>

      <Card title="Japa" sub={`Rounds you actually chanted in each time period. Target: ${me.targets.rounds} rounds.`} className="sec">
        <div className="steppers four">
          <Stepper id="f-r1" label="Before 10 AM" hint={`${rule.w1} pts/round`} value={e.r[0]} onChange={n => setR(0, n)} />
          <Stepper id="f-r2" label="10 AM – 6 PM" hint={`${rule.w2} pts/round`} value={e.r[1]} onChange={n => setR(1, n)} />
          <Stepper id="f-r3" label="6 PM – 9 PM" hint={`${rule.w3} pt/round`} value={e.r[2]} onChange={n => setR(2, n)} />
          <Stepper id="f-r4" label="After 9 PM" hint={rule.scoreAfter9 ? `${rule.w4} pts/round` : 'Recorded, not scored'} value={e.r[3]} onChange={n => setR(3, n)} />
        </div>
        <div className="calc">
          <div><span>Total rounds</span><b>{score.rounds}</b></div>
          <div><span>Of your target</span><b>{pctTarget}%</b></div>
          <div><span>Before 10 AM</span><b>{e.r[0]}</b></div>
          <div><span>Chanting score</span><b>{fmt1(score.chant)}<small>/{rule.chantMax}</small></b></div>
          <div><span>Additional rounds</span><b>{score.extra}</b></div>
        </div>
        <div className="grid2">
          <TimeField id="f-last" label="Last round completed at" value={e.lastRound} onChange={v => up({ lastRound: v })} quick={['now', '09:30', '18:00', '21:00']} />
        </div>
      </Card>

      <Card title="Reading and hearing" sub={`Add each book, lecture or class. Target: ${rule.readTarget} minutes for full ${rule.readMax} points.`} className="sec">
        <div className="chips suggest">
          {SUGGESTED.map(s => <button type="button" key={s.name} className="chip add" onClick={() => addAct(s.name, s.type)}>+ {s.name}</button>)}
        </div>
        {e.acts.length === 0 && <p className="faint small">Tap a suggestion above to add it, then set the minutes.</p>}
        <datalist id="act-names">{SUGGESTED.map(s => <option key={s.name} value={s.name} />)}</datalist>
        <div className="acts">
          {e.acts.map(a => (
            <div className="act" key={a.id}>
              <div className="act-top">
                <Seg label="Activity type" value={a.type} options={[{ v: 'Reading', l: 'Reading' }, { v: 'Hearing', l: 'Hearing' }, { v: 'Class', l: 'Class' }]} onChange={v => setAct(a.id, { type: v })} />
                <button type="button" className="icon-btn" aria-label={`Remove ${a.name}`} onClick={() => rmAct(a.id)}>✕</button>
              </div>
              <input aria-label="Book, lecture or session" list="act-names" value={a.name} onChange={ev => setAct(a.id, { name: ev.target.value })} id={'act-n-' + a.id} />
              <div className="act-min">
                <button type="button" onClick={() => setAct(a.id, { min: Math.max(0, a.min - 15) })} aria-label="15 minutes less">−15</button>
                <label><input inputMode="numeric" value={a.min} id={'act-m-' + a.id} onChange={ev => setAct(a.id, { min: Math.min(600, parseInt(ev.target.value.replace(/\D/g, '') || '0', 10)) })} aria-label="Minutes" /> min</label>
                <button type="button" onClick={() => setAct(a.id, { min: Math.min(600, a.min + 15) })} aria-label="15 minutes more">+15</button>
              </div>
              <input className="notes" placeholder="Notes (optional), e.g. chapter or verse" value={a.notes} onChange={ev => setAct(a.id, { notes: ev.target.value })} aria-label="Notes" id={'act-x-' + a.id} />
            </div>
          ))}
        </div>
        <div className="calc">
          <div><span>Reading</span><b>{score.readMin}<small> min</small></b></div>
          <div><span>Hearing and class</span><b>{score.hearMin}<small> min</small></b></div>
          <div><span>Combined</span><b>{score.readMin + score.hearMin}<small> min</small></b></div>
          <div><span>Score</span><b>{fmt1(score.read)}<small>/{rule.readMax}</small></b></div>
        </div>
      </Card>

      <Card className="sec" title="Personal reflection" sub="Optional">
        <div className="privacy">🔒 Visible only to you and your reporting leader{leader ? `, ${api.fullName(leader)}` : ''}. Other devotees never see it. The temple president sees scores, not reflections.</div>
        <details open={!!(e.refl.exp || e.refl.guide)}>
          <summary>Write a reflection or ask for guidance</summary>
          <div className="refl-fields">
            {([['exp', "Today's spiritual practice experience"], ['chal', 'Challenges faced'], ['refl', 'Personal reflection'], ['guide', 'Request for guidance from my leader'], ['plan', 'Plan for improvement']] as const).map(([k, l]) => (
              <div className="field" key={k}>
                <label htmlFor={'refl-' + k}>{l}</label>
                <textarea id={'refl-' + k} rows={2} value={e.refl[k]} onChange={ev => up({ refl: { ...e.refl, [k]: ev.target.value } })} />
              </div>
            ))}
          </div>
        </details>
      </Card>

      <div className="sticky-sum" role="region" aria-label="Score summary">
        <Ring value={score.total} size={52} label={`Score ${score.total} of 100`} />
        <div className="ss-txt">
          <b>{fmt1(score.total)}<small> / 100</small></b>
          <span>MA {score.mangala} · SB {score.sb} · Japa {fmt1(score.chant)} · Read {fmt1(score.read)}{score.bonus > 0 ? ` · +${fmt1(score.bonus)} extra` : ''}</span>
        </div>
        <button className="btn primary" onClick={() => { if (missing.length) { toast('Please answer: ' + missing.join(', '), 'warn'); return; } setStep('review'); window.scrollTo({ top: 0 }); }}>Review</button>
      </div>
    </div>
  );
}
