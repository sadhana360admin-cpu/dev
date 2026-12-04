// Bulk onboarding page: upload the Excel template for a new or existing temple, check every row,
// then create everyone at once and hand out their starting sign-in PINs.
import React, { useEffect, useMemo, useState } from 'react';
import * as api from './api';
import { User } from './core';
import { useApp, PageHead, Card, Modal, Kpi } from './ui';
import { OnboardRow, NewTemple, RowIssue, ROLE_NAMES, parseWorkbook, templateWorkbook, fillPins, pinSheet, saveBytes, fmtMobile, generatePin, pinProblem } from './onboarding';

const NEW = '__new__';

export function OnboardPage() {
  const { me, toast, go } = useApp();
  const temples = api.onboardTemples(me.id);
  const isAdmin = me.role === 'admin';
  const [target, setTarget] = useState<string>(isAdmin ? NEW : me.templeId || '');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<{ temple: NewTemple | null; rows: OnboardRow[]; issues: RowIssue[] } | null>(null);
  const [autoPins, setAutoPins] = useState(true);
  const [check, setCheck] = useState<api.OnboardResult | null>(null);
  const [busy, setBusy] = useState('');
  const [done, setDone] = useState<{ result: api.OnboardResult; rows: OnboardRow[]; templeName: string } | null>(null);
  const [confirm, setConfirm] = useState(false);

  const templeId = target === NEW ? null : target;
  const rows = useMemo(() => (parsed ? (autoPins ? fillPins(parsed.rows) : parsed.rows) : []), [parsed, autoPins]);

  // Check the rows whenever the file, the temple or the PIN option changes.
  useEffect(() => {
    if (!parsed) { setCheck(null); return; }
    let live = true;
    setBusy('Checking…');
    api.importPeople(me.id, templeId, target === NEW ? parsed.temple : null, rows, true)
      .then(r => { if (live) setCheck({ ...r, errors: [...parsed.issues, ...r.errors], ok: r.ok && !parsed.issues.length }); })
      .catch(e => { if (live) { setCheck(null); toast((e as Error).message, 'err'); } })
      .finally(() => { if (live) setBusy(''); });
    return () => { live = false; };
  }, [parsed, rows, target]);

  const onFile = async (f: File | undefined) => {
    setDone(null); setParsed(null); setCheck(null);
    if (!f) return;
    setFileName(f.name); setBusy('Reading the file…');
    try { setParsed(await parseWorkbook(await f.arrayBuffer())); }
    catch (e) { toast((e as Error).message, 'err'); setBusy(''); }
  };
  const download = async () => {
    setBusy('Preparing the template…');
    try { saveBytes(target === NEW ? 'SadhanaSetu new temple template.xlsx' : 'SadhanaSetu devotees template.xlsx', await templateWorkbook(target === NEW)); }
    catch (e) { toast((e as Error).message, 'err'); }
    setBusy('');
  };
  const run = async () => {
    setConfirm(false); setBusy('Importing…');
    try {
      const r = await api.importPeople(me.id, templeId, target === NEW ? parsed!.temple : null, rows, false);
      if (!r.ok) { setCheck({ ...r, errors: r.errors }); toast('Nothing was saved. Please fix the rows marked below.', 'err'); }
      else {
        const skipped = new Set(r.skipped.map(s => s.row));
        const created = rows.filter(x => !skipped.has(x.row));
        const name = api.templeById(r.templeId)?.name || parsed?.temple?.name || '';
        setDone({ result: r, rows: created, templeName: name });
        setParsed(null); setCheck(null); setFileName('');
        if (r.templeId) setTarget(r.templeId);
        toast(`${r.created} people added`);
      }
    } catch (e) { toast((e as Error).message, 'err'); }
    setBusy('');
  };
  const pinsFile = async () => {
    if (!done) return;
    saveBytes(`${done.templeName || 'SadhanaSetu'} sign-in PINs.xlsx`, await pinSheet(done.templeName, done.rows.filter(r => r.pin), location.origin + location.pathname));
  };

  const errorsFor = (row: number) => (check?.errors || []).filter(e => e.row === row);
  const skippedFor = (row: number) => (check?.skipped || []).find(s => s.row === row);
  const byMobile = new Map(rows.map(r => [r.mobile, r]));
  const leaderName = (r: OnboardRow) => {
    if (r.role === 'president') return '—';
    if (!r.reportsTo) return 'Temple president';
    if (r.reportsTo === '!') return 'Not a valid number';
    return byMobile.get(r.reportsTo)?.name || api.db_().users.find(u => u.mobile.replace(/\D/g, '').endsWith(r.reportsTo))?.name || fmtMobile(r.reportsTo);
  };
  const general = (check?.errors || []).filter(e => e.row === 0);
  const ready = check ? check.created : 0;
  const badRows = new Set((check?.errors || []).filter(e => e.row > 0).map(e => e.row)).size;

  return (
    <div className="page">
      <PageHead eyebrow={isAdmin ? 'Platform administration' : api.templeById(me.templeId)?.name} title="Bulk onboarding"
        sub="Add a temple's leaders and devotees from one Excel sheet, with who reports to whom. Name, mobile number and role are required; everything else is optional." />
      <Card title="1. Where are these people going?">
        <div className="grid2">
          <div className="field"><label htmlFor="ob-target">Temple</label>
            <select id="ob-target" value={target} onChange={e => { setTarget(e.target.value); setDone(null); }} disabled={!isAdmin}>
              {isAdmin && <option value={NEW}>A new temple (details on the Temple sheet)</option>}
              {temples.map(t => <option key={t.id} value={t.id}>{t.name}{t.city ? ` · ${t.city}` : ''}</option>)}
            </select></div>
          <div className="field"><label>Template</label>
            <button className="btn" onClick={download} disabled={!!busy}>⇩ Download the Excel template</button></div>
        </div>
        <p className="small faint">{target === NEW
          ? 'For a new temple, fill in the Temple sheet (temple name, city) and the Devotees sheet. One person must have the role President.'
          : 'People are added to this temple. Leave "Reports to" empty to report directly to the temple president.'}</p>
      </Card>

      <Card title="2. Upload the filled-in sheet">
        <div className="row gap wrap">
          <label className="btn primary" htmlFor="ob-file" style={{ cursor: 'pointer' }}>Choose Excel file</label>
          <input id="ob-file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style={{ display: 'none' }}
            onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
          <span className="small">{fileName || 'No file chosen'}</span>
          {busy && <span className="small faint" role="status">{busy}</span>}
        </div>
        <label className="check small mt"><input type="checkbox" id="ob-autopin" checked={autoPins} onChange={e => setAutoPins(e.target.checked)} /> Create a starting PIN for anyone without one in the sheet</label>
      </Card>

      {parsed && check && (
        <Card title="3. Check and import" sub="Nothing is saved until you press Import, and only if every row is fine.">
          {target === NEW && parsed.temple && <p><b>New temple:</b> {parsed.temple.name || <span className="warn-t">no name</span>}{parsed.temple.city ? `, ${parsed.temple.city}` : ''}</p>}
          <div className="kpis">
            <Kpi label="Rows in the sheet" value={rows.length} />
            <Kpi label="Ready to add" value={check.ok ? ready : ready - badRows} />
            <Kpi label="Already registered" value={check.skipped.length} note="will be skipped" />
            <Kpi label="Rows to fix" value={badRows + (general.length ? 1 : 0)} />
          </div>
          {general.map((e, i) => <p key={i} className="err" role="alert">{e.message}</p>)}
          <div className="tbl-wrap"><table className="tbl compact">
            <thead><tr><th>Row</th><th>Name</th><th>Mobile</th><th>Role</th><th>Reports to</th><th>Initiated</th><th>Email</th><th>PIN</th><th>Status</th></tr></thead>
            <tbody>{rows.map(r => {
              const errs = errorsFor(r.row), sk = skippedFor(r.row);
              return (
                <tr key={r.row} className={errs.length ? 'row-bad' : ''}>
                  <td className="small">{r.row}</td>
                  <td>{r.name || <span className="warn-t">missing</span>}</td>
                  <td className="small">{r.mobile ? fmtMobile(r.mobile) : <span className="warn-t">invalid</span>}</td>
                  <td className="small">{r.role ? ROLE_NAMES[r.role] : <span className="warn-t">{r.roleText || 'missing'}</span>}</td>
                  <td className="small">{leaderName(r)}</td>
                  <td className="small">{r.isInitiated ? `${r.initiatedName || '?'} · ${r.deekshaGuru || '?'}` : 'No'}</td>
                  <td className="small">{r.email || '—'}</td>
                  <td className="small">{sk ? '—' : r.pin ? (r.pinGenerated ? 'New' : 'From sheet') : 'None'}</td>
                  <td className="small">{errs.length ? <span className="warn-t">{errs.map(e => e.message).join(' ')}</span> : sk ? <span className="faint">{sk.message}</span> : <span className="pill p-sub">OK</span>}</td>
                </tr>
              );
            })}</tbody>
          </table></div>
          <div className="row gap end mt">
            <button className="btn ghost" onClick={() => { setParsed(null); setCheck(null); setFileName(''); }}>Cancel</button>
            <button className="btn primary" disabled={!check.ok || !ready || !!busy} onClick={() => setConfirm(true)}>Import {ready} {ready === 1 ? 'person' : 'people'}</button>
          </div>
        </Card>
      )}

      {done && (
        <Card title="Done" className="ok-card">
          <p><b>{done.result.created}</b> {done.result.created === 1 ? 'person was' : 'people were'} added to {done.templeName}{done.result.skipped.length ? `, and ${done.result.skipped.length} already registered ${done.result.skipped.length === 1 ? 'was' : 'were'} left as they were` : ''}.</p>
          {api.isLive() && done.rows.some(r => r.pin) && <>
            <p><b>Download the sign-in PINs now.</b> They are stored scrambled and can't be shown again. Share each PIN only with that person; they choose their own PIN the first time they sign in.</p>
            <div className="row gap"><button className="btn primary" onClick={pinsFile}>⇩ Download sign-in PINs</button>
              <button className="btn ghost" onClick={() => go(isAdmin ? 'admin' : 'people')}>{isAdmin ? 'Back to Administration' : 'Go to Devotee management'}</button></div>
          </>}
        </Card>
      )}

      {confirm && (
        <Modal title="Import these people?" onClose={() => setConfirm(false)}>
          <p>{ready} {ready === 1 ? 'person' : 'people'} will be added{target === NEW ? ` to the new temple “${parsed?.temple?.name}”` : ` to ${api.templeById(templeId)?.name}`}. Their accounts are ready straight away.</p>
          <div className="row gap end"><button className="btn ghost" onClick={() => setConfirm(false)}>Cancel</button><button className="btn primary" onClick={run}>Import</button></div>
        </Modal>
      )}
    </div>
  );
}

/** A president or administrator gives someone a new starting PIN. */
export function SetPinModal({ u, onClose }: { u: User; onClose: () => void }) {
  const { me, toast } = useApp();
  const [pin, setPin] = useState(generatePin);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const save = async () => {
    setErr('');
    const p = pinProblem(pin); if (p) { setErr(p); return; }
    setBusy(true);
    const m = await api.setMemberPin(me.id, u.id, pin);
    setBusy(false);
    if (m) { setErr(m); return; }
    setSaved(true); toast(`New PIN set for ${u.name}`);
  };
  return (
    <Modal title={`Sign-in PIN for ${api.fullName(u)}`} onClose={onClose}>
      {saved ? <>
        <p>{u.name} can now sign in with <b>{fmtMobile(u.mobile.replace(/\D/g, '').slice(-10))}</b> and PIN <b className="mono">{pin}</b>. Please share it with them privately. They will choose their own PIN when they sign in.</p>
        <div className="row end"><button className="btn primary" onClick={onClose}>Done</button></div>
      </> : <>
        <p className="small">Use this if {u.name} forgot their PIN or has never signed in. Their old PIN stops working.</p>
        <div className="field"><label htmlFor="sp-pin">New PIN (6 digits)</label>
          <div className="row gap"><input id="sp-pin" inputMode="numeric" maxLength={6} className="otp" value={pin} onChange={e => setPin(e.target.value.replace(/\D/g, ''))} />
            <button className="btn ghost sm" onClick={() => setPin(generatePin())}>New random PIN</button></div></div>
        {err && <p className="err" role="alert">{err}</p>}
        <div className="row gap end"><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Set PIN'}</button></div>
      </>}
    </Modal>
  );
}
