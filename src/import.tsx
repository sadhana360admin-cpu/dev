// Temple president: import past Sadhana from an Excel sheet (for example a paper chart typed into Excel).
import React, { useMemo, useState } from 'react';
import { fmtDate, fmtDay, fmtMonth, fmtTime, ruleFor, todayISO } from './core';
import * as api from './api';
import { useApp, PageHead, Card, Seg, Denied, fmt1 } from './ui';
import { InviteModal } from './temple';
import { ParsedSheet, buildDays, nameMatch, parseSheets, readWorkbook, scoreOf, templateWorkbook, toPayload } from './importer';

type Targets = ReturnType<typeof api.importTargets>;
/** The devotee or invitation whose name best matches the sheet ('u:<id>' or 'i:<id>'), or '' when none is close. */
function bestMatch(p: ParsedSheet, { people, invites }: Targets): string {
  const name = p.devoteeName || p.sheet;
  let best = '', score = 0;
  for (const u of people) { const s = Math.max(nameMatch(name, u.name), nameMatch(name, u.initiatedName || '')); if (s > score) { score = s; best = 'u:' + u.id; } }
  for (const i of invites) { const s = Math.max(nameMatch(name, i.name), nameMatch(name, i.initiatedName || '')); if (s > score) { score = s; best = 'i:' + i.id; } }
  return score >= 0.5 ? best : '';
}
function TargetOptions({ people, invites }: Targets) {
  return <>
    <option value="">Choose…</option>
    <optgroup label="Devotees">{people.map(u => <option key={u.id} value={'u:' + u.id}>{api.fullName(u)} · {u.devoteeId}</option>)}</optgroup>
    {invites.length > 0 && <optgroup label="Invited, not signed in yet">{invites.map(i => <option key={i.id} value={'i:' + i.id}>{i.initiatedName ? `${i.initiatedName} (${i.name})` : i.name} · {i.email}</option>)}</optgroup>}
  </>;
}
const targetName = (t: string, { invites }: Targets) => {
  if (t.startsWith('u:')) return api.displayName(api.userById(t.slice(2)));
  const i = invites.find(x => x.id === t.slice(2));
  return i?.initiatedName || i?.name || '';
};

function save(name: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ImportPage() {
  const { me, toast, rev, go, today } = useApp();
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState(false);
  const [sheets, setSheets] = useState<ParsedSheet[] | null>(null);
  const [si, setSi] = useState(0);
  const [month, setMonth] = useState('');
  const [marks, setMarks] = useState(true);
  const [target, setTarget] = useState('');
  const [skip, setSkip] = useState<Set<string>>(new Set());
  const [checked, setChecked] = useState(false);
  const [inv, setInv] = useState(false);
  const [result, setResult] = useState<(api.ImportResult & { who: string; total: number }) | null>(null);

  const targets = useMemo(() => api.importTargets(me.id), [rev, me.id]);
  const { people, invites } = targets;
  const [mode, setMode] = useState<'all' | 'one'>('all');
  const sheet = sheets?.[si];
  const rule = ruleFor(api.db_().rules, me.templeId, month ? month + '-01' : today);
  const days = useMemo(() => (sheet && month ? buildDays(sheet, month, rule, marks) : []), [sheet, month, marks, rule]);
  const targetKind = target.startsWith('i:') ? 'invite' : 'user';
  const targetId = target.slice(2);
  const invited = invites.find(i => i.id === targetId);
  const who = targetKind === 'user' ? api.displayName(api.userById(targetId)) : invited?.initiatedName || invited?.name || '';
  const existing = (d: string) => targetKind === 'user' && !!targetId && !!api.db_().entries[`${targetId}|${d}`];
  const chosen = days.filter(d => !skip.has(d.date) && !existing(d.date) && d.date <= todayISO());

  if (!api.managesTemple(me)) return <div className="page"><Denied why="Only the temple president or a temple coordinator can import past Sadhana." /></div>;

  const pickBest = (p: ParsedSheet) => setTarget(bestMatch(p, targets));
  const choose = (p: ParsedSheet[], i: number) => {
    setSi(i); setMonth(p[i].month || ''); setMarks(p[i].chantAsMarks); setSkip(new Set()); setChecked(false); setResult(null); pickBest(p[i]);
  };
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true); setFile(f.name); setSheets(null); setResult(null);
    try {
      const p = parseSheets(await readWorkbook(await f.arrayBuffer()));
      if (!p.length) throw new Error('No Sadhana table was found. The table needs a header row that starts with "Day" and has a "Wake-up time" or "Before 10 AM" column.');
      setSheets(p); choose(p, 0); setMode(p.length > 1 ? 'all' : 'one');
    } catch (e) { toast((e as Error).message, 'err'); setFile(''); }
    finally { setBusy(false); }
  };
  const run = async () => {
    setBusy(true);
    try {
      const res = await api.importSadhana(me.id, { kind: targetKind, id: targetId }, chosen.map(toPayload));
      setResult({ ...res, who, total: chosen.length });
      toast(res.waiting ? `${res.waiting} days kept for ${who}` : `${res.imported} days imported for ${who}`);
    } catch (e) { toast((e as Error).message, 'err'); }
    finally { setBusy(false); }
  };
  const differs = days.filter(d => { const s = scoreOf(d, rule); return d.sheetTotal != null && Math.abs(d.sheetTotal - s.total) > 0.5 && Math.abs(d.sheetTotal - (s.total + s.bonus)) > 0.5; }).length;

  return (
    <div className="page">
      <PageHead eyebrow={api.templeById(me.templeId)?.name} title="Import past Sadhana" sub="Add earlier months from an Excel sheet, such as a paper chart typed into Excel. One sheet holds one devotee's month."
        actions={<button className="btn ghost" onClick={async () => save(`sadhana-chart-${(month || today).slice(0, 7)}.xlsx`, await templateWorkbook((month || today).slice(0, 7)))}>Download blank chart</button>} />

      <Card title="1. Choose the Excel file" sub="The sheet needs a header row starting with “Day”, with columns such as Wake-up time, Mangala Arati, SB class, the chanting time slots, reading and To bed.">
        <div className="row gap">
          <label className="btn primary" htmlFor="imp-file">{busy && !sheets ? 'Reading…' : file ? 'Choose another file' : 'Choose Excel file'}</label>
          <input id="imp-file" type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} onChange={e => { onFile(e.target.files?.[0]); e.target.value = ''; }} />
          {file && <span className="small">{file}</span>}
        </div>
        {sheets && sheets.length > 1 && <div className="field mt"><label>This file has {sheets.length} sheets</label>
          <Seg label="How to import the sheets" value={mode} options={[{ v: 'all', l: 'All sheets at once' }, { v: 'one', l: 'One sheet at a time' }]} onChange={v => { setMode(v); setResult(null); }} /></div>}
        {sheets && sheets.length > 1 && mode === 'one' && <div className="field mt"><label htmlFor="imp-sheet">Sheet</label>
          <select id="imp-sheet" value={si} onChange={e => choose(sheets, Number(e.target.value))}>{sheets.map((s, i) => <option key={i} value={i}>{s.sheet}{s.devoteeName ? ` · ${s.devoteeName}` : ''} ({s.rows.length} days)</option>)}</select></div>}
      </Card>

      {sheets && sheets.length > 1 && mode === 'all' && <AllSheets key={file} sheets={sheets} targets={targets} onInvite={() => setInv(true)} />}

      {sheet && mode === 'one' && (
        <Card title="2. Whose Sadhana is this, and which month?" sub={sheet.devoteeName ? <>The sheet says: <b>{sheet.devoteeName}</b></> : 'The sheet does not name the devotee.'}>
          <div className="grid2">
            <div className="field"><label htmlFor="imp-who">Devotee</label>
              <select id="imp-who" value={target} onChange={e => { setTarget(e.target.value); setChecked(false); setResult(null); }}>
                <option value="">Choose…</option>
                <optgroup label="Devotees">{people.map(u => <option key={u.id} value={'u:' + u.id}>{api.fullName(u)} · {u.devoteeId}</option>)}</optgroup>
                {invites.length > 0 && <optgroup label="Invited, not signed in yet">{invites.map(i => <option key={i.id} value={'i:' + i.id}>{i.initiatedName ? `${i.initiatedName} (${i.name})` : i.name} · {i.email}</option>)}</optgroup>}
              </select>
              <div className="small faint mt">Not in the list? <button className="linkish" onClick={() => setInv(true)}>Invite them first</button>. You can import straight away; the days appear in their record when they first sign in.</div>
            </div>
            <div className="field"><label htmlFor="imp-month">Month</label>
              <input id="imp-month" type="month" max={today.slice(0, 7)} value={month} onChange={e => { setMonth(e.target.value); setResult(null); }} />
              {!sheet.month && <div className="small warn-t mt">The sheet does not say which month it is. Please choose it.</div>}
            </div>
          </div>
          <div className="field"><label>The chanting columns hold</label>
            <Seg label="Chanting columns" value={marks ? 'marks' : 'rounds'} options={[{ v: 'marks', l: 'Marks (e.g. 48 = 16 rounds before 10 AM)' }, { v: 'rounds', l: 'Number of rounds' }]} onChange={v => setMarks(v === 'marks')} /></div>
        </Card>
      )}

      {sheet && month && mode === 'one' && (
        <Card title={`3. Check the days · ${fmtMonth(month + '-01')}`}
          sub={<>{days.length} days found. Scores are worked out again with your temple's scoring rules, so they can differ from totals written on the chart{differs ? <> (<span className="warn-t">{differs === 1 ? '1 day differs' : `${differs} days differ`}</span>; extra rounds beyond the target show as “+”)</> : ''}. Rounds in brackets are before 10 AM · 10 AM–6 PM · 6–9 PM · after 9 PM. Untick any day you don't want to import.</>}>
          <div className="tbl-wrap">
            <table className="tbl">
              <thead><tr><th></th><th>Date</th><th>Wake · bed</th><th>Arati</th><th>SB</th><th>Rounds</th><th>Reading / hearing</th><th>App score</th><th>Chart</th></tr></thead>
              <tbody>{days.map(d => {
                const s = scoreOf(d, rule);
                const had = existing(d.date);
                const diff = d.sheetTotal != null && Math.abs(d.sheetTotal - s.total) > 0.5 && Math.abs(d.sheetTotal - (s.total + s.bonus)) > 0.5;
                return (
                  <tr key={d.date} className={had || skip.has(d.date) ? 'missing-row' : ''}>
                    <td><input type="checkbox" aria-label={`Import ${d.date}`} disabled={had} checked={!had && !skip.has(d.date)} onChange={e => { const n = new Set(skip); e.target.checked ? n.delete(d.date) : n.add(d.date); setSkip(n); }} /></td>
                    <td className="small">{fmtDay(d.date)}{had && <div className="faint">already recorded</div>}</td>
                    <td className="small">{d.wake ? fmtTime(d.wake) : '—'}<div className="faint">{d.bed ? fmtTime(d.bed) : '—'}</div></td>
                    <td>{d.mangala ? 'Yes' : 'No'}</td>
                    <td>{d.sb ? 'Yes' : 'No'}</td>
                    <td className="small"><b>{d.r.reduce((a, b) => a + b, 0)}</b> <span className="faint" title="before 10 AM · 10 AM–6 PM · 6–9 PM · after 9 PM">({d.r.join(' · ')})</span>{d.lastRound && <div className="faint">last {fmtTime(d.lastRound)}</div>}</td>
                    <td className="small wrap">{d.acts.map(a => `${a.name} · ${a.min} min`).join(', ') || '—'}</td>
                    <td className="num"><b>{fmt1(s.total)}</b>{s.bonus > 0 && <span className="faint"> +{fmt1(s.bonus)}</span>}</td>
                    <td className={'num' + (diff ? ' warn-t' : '')}>{d.sheetTotal ?? '—'}{d.notes.length > 0 && <div className="small faint">{d.notes.join('; ')}</div>}</td>
                  </tr>
                );
              })}</tbody>
            </table>
          </div>
          <p className="small faint mt">Times without AM/PM are read as morning for wake-up, and as evening for bedtimes from 5 to 11. Imported days are saved as submitted, so they can't be edited afterwards except through a correction request.</p>
          {!result && <div className="row gap mt" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
            <label className="row gap small" style={{ alignItems: 'center' }}><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /> I have checked these days{who ? ` for ${who}` : ''}</label>
            <button id="imp-go" className="btn primary" disabled={busy || !target || !checked || !chosen.length} onClick={run}>{busy ? 'Importing…' : `Import ${chosen.length} days`}</button>
            {!target && <span className="small warn-t">Choose the devotee first.</span>}
          </div>}
        </Card>
      )}

      {result && mode === 'one' && (
        <Card title="Done" className="okmsg">
          {result.waiting > 0
            ? <p>{result.waiting} days are saved for <b>{result.who}</b>. They will appear in their record the first time they sign in.</p>
            : <p><b>{result.imported}</b> days imported for <b>{result.who}</b>{result.skipped.length > 0 && <> ({result.skipped.length} skipped because those dates were already recorded: {result.skipped.map(d => fmtDate(d)).join(', ')})</>}.</p>}
          <div className="row gap">
            {sheets && si + 1 < sheets.length && <button id="imp-next" className="btn primary" onClick={() => choose(sheets, si + 1)}>Next sheet: {sheets[si + 1].devoteeName || sheets[si + 1].sheet}</button>}
            <button className="btn ghost" onClick={() => { setSheets(null); setFile(''); setResult(null); setTarget(''); }}>Choose another file</button>
            {targetKind === 'user' && result.imported > 0 && <button className="btn primary" onClick={() => go(targetId === me.id ? 'calendar' : 'devotee', { uid: targetId })}>See their record</button>}
          </div>
        </Card>
      )}
      {inv && <InviteModal onClose={() => setInv(false)} />}
    </div>
  );
}

// ---------- every sheet of a file in one go ----------
interface SheetPlan { include: boolean; target: string; month: string; marks: boolean }
type SheetResult = { ok: boolean; text: string };

function AllSheets({ sheets, targets, onInvite }: { sheets: ParsedSheet[]; targets: Targets; onInvite: () => void }) {
  const { me, toast, today, rev } = useApp();
  const [plans, setPlans] = useState<SheetPlan[]>(() => sheets.map(p => ({ include: true, target: bestMatch(p, targets), month: p.month || '', marks: p.chantAsMarks })));
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<(SheetResult | null)[]>(() => sheets.map(() => null));
  const set = (i: number, patch: Partial<SheetPlan>) => { setPlans(plans.map((p, k) => (k === i ? { ...p, ...patch } : p))); setChecked(false); };

  const rows = useMemo(() => sheets.map((sh, i) => {
    const pl = plans[i];
    const rule = ruleFor(api.db_().rules, me.templeId, pl.month ? pl.month + '-01' : today);
    const days = pl.month ? buildDays(sh, pl.month, rule, pl.marks).filter(d => d.date <= todayISO()) : [];
    const uid = pl.target.startsWith('u:') ? pl.target.slice(2) : '';
    const had = uid ? days.filter(d => !!api.db_().entries[`${uid}|${d.date}`]).length : 0;
    const scores = days.map(d => scoreOf(d, rule).total);
    const avgScore = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : NaN;
    const dup = pl.include && !!pl.target && !!pl.month && plans.some((q, k) => k < i && q.include && q.target === pl.target && q.month === pl.month);
    const problem = !pl.include ? '' : !pl.target ? 'Choose the devotee' : !pl.month ? 'Choose the month' : !days.length ? 'No days to import' : dup ? 'Same devotee and month as an earlier sheet' : '';
    return { sh, pl, days, had, avgScore, problem };
  }), [sheets, plans, rev, today, me.templeId]);
  const todo = rows.filter((r, i) => r.pl.include && !results[i]?.ok);
  const newDays = todo.reduce((n, r) => n + r.days.length - r.had, 0);
  const blocked = todo.some(r => r.problem);
  const allDone = results.some(r => r) && !todo.length;

  const run = async () => {
    setBusy(true);
    const out = [...results];
    let imported = 0, waiting = 0, failed = 0;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r.pl.include || out[i]?.ok) continue;
      const who = targetName(r.pl.target, targets);
      try {
        const res = await api.importSadhana(me.id, { kind: r.pl.target.startsWith('i:') ? 'invite' : 'user', id: r.pl.target.slice(2) }, r.days.map(toPayload));
        imported += res.imported; waiting += res.waiting;
        out[i] = { ok: true, text: res.waiting ? `${res.waiting} days kept until ${who} signs in` : `${res.imported} days imported${res.skipped.length ? `, ${res.skipped.length} already recorded` : ''}` };
      } catch (e) { failed++; out[i] = { ok: false, text: (e as Error).message }; }
      setResults([...out]);
    }
    setBusy(false);
    toast(failed ? `${failed} sheet(s) could not be imported. See the table.` : `${imported + waiting} days imported`, failed ? 'err' : 'ok');
  };

  return (
    <Card title="2. Check every sheet" sub="Each sheet is matched to a devotee by the name written on it, and its month is read from the title. Fix anything marked in red, or untick a sheet to leave it out. Scores are worked out again with your temple's scoring rules.">
      <div className="tbl-wrap">
        <table className="tbl">
          <thead><tr><th></th><th>Sheet</th><th>Devotee</th><th>Month</th><th>Chanting columns</th><th>Days</th><th>Average app score</th><th>Status</th></tr></thead>
          <tbody>{rows.map(({ sh, pl, days, had, avgScore, problem }, i) => (
            <tr key={i} className={pl.include ? '' : 'missing-row'}>
              <td><input type="checkbox" aria-label={`Import sheet ${sh.sheet}`} checked={pl.include} disabled={busy || !!results[i]?.ok} onChange={e => set(i, { include: e.target.checked })} /></td>
              <td className="small"><b>{sh.sheet}</b>{sh.devoteeName && <div className="faint">says: {sh.devoteeName}</div>}</td>
              <td><select aria-label={`Devotee for ${sh.sheet}`} value={pl.target} disabled={busy || !!results[i]?.ok} onChange={e => set(i, { target: e.target.value })}><TargetOptions {...targets} /></select></td>
              <td><input type="month" aria-label={`Month for ${sh.sheet}`} max={today.slice(0, 7)} value={pl.month} disabled={busy || !!results[i]?.ok} onChange={e => set(i, { month: e.target.value })} /></td>
              <td><select aria-label={`Chanting columns for ${sh.sheet}`} value={pl.marks ? 'marks' : 'rounds'} disabled={busy || !!results[i]?.ok} onChange={e => set(i, { marks: e.target.value === 'marks' })}><option value="marks">Marks</option><option value="rounds">Rounds</option></select></td>
              <td className="num">{days.length - had}{had > 0 && <div className="small faint">{had} already recorded</div>}</td>
              <td className="num">{fmt1(avgScore)}</td>
              <td className="small">{results[i] ? <span className={results[i]!.ok ? '' : 'warn-t'}>{results[i]!.ok ? '✓ ' : ''}{results[i]!.text}</span> : problem && <span className="warn-t">{problem}</span>}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="small faint mt">Someone not in the list? <button className="linkish" onClick={onInvite}>Invite them first</button>. Their days appear in their record when they first sign in. Days already recorded are never overwritten. Imported days are saved as submitted, so they can be changed afterwards only through a correction request. To look at a sheet day by day first, choose <b>One sheet at a time</b> above.</p>
      {!allDone ? <div className="row gap mt" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
        <label className="row gap small" style={{ alignItems: 'center' }}><input type="checkbox" checked={checked} onChange={e => setChecked(e.target.checked)} /> I have checked these sheets</label>
        <button id="imp-all" className="btn primary" disabled={busy || !checked || blocked || !todo.length} onClick={run}>{busy ? 'Importing…' : `Import ${todo.length} sheets (${newDays} days)`}</button>
        {blocked && <span className="small warn-t">Fix the sheets marked in red, or untick them.</span>}
      </div> : <p className="mt"><b>All done.</b> Every ticked sheet was imported.</p>}
    </Card>
  );
}
