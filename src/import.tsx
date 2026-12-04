// Temple president: import past Sadhana from an Excel sheet (for example a paper chart typed into Excel).
import React, { useMemo, useState } from 'react';
import { fmtDate, fmtDay, fmtMonth, fmtTime, ruleFor, todayISO } from './core';
import * as api from './api';
import { useApp, PageHead, Card, Seg, Denied, fmt1 } from './ui';
import { InviteModal } from './temple';
import { ParsedSheet, buildDays, nameMatch, parseSheets, readWorkbook, scoreOf, templateWorkbook, toPayload } from './importer';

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

  const { people, invites } = useMemo(() => api.importTargets(me.id), [rev, me.id]);
  const sheet = sheets?.[si];
  const rule = ruleFor(api.db_().rules, me.templeId, month ? month + '-01' : today);
  const days = useMemo(() => (sheet && month ? buildDays(sheet, month, rule, marks) : []), [sheet, month, marks, rule]);
  const targetKind = target.startsWith('i:') ? 'invite' : 'user';
  const targetId = target.slice(2);
  const invited = invites.find(i => i.id === targetId);
  const who = targetKind === 'user' ? api.displayName(api.userById(targetId)) : invited?.initiatedName || invited?.name || '';
  const existing = (d: string) => targetKind === 'user' && !!targetId && !!api.db_().entries[`${targetId}|${d}`];
  const chosen = days.filter(d => !skip.has(d.date) && !existing(d.date) && d.date <= todayISO());

  if (me.role !== 'president') return <div className="page"><Denied why="Only the temple president can import past Sadhana." /></div>;

  const pickBest = (p: ParsedSheet) => {
    const name = p.devoteeName || p.sheet;
    let best = '', score = 0;
    for (const u of people) { const s = Math.max(nameMatch(name, u.name), nameMatch(name, u.initiatedName || '')); if (s > score) { score = s; best = 'u:' + u.id; } }
    for (const i of invites) { const s = Math.max(nameMatch(name, i.name), nameMatch(name, i.initiatedName || '')); if (s > score) { score = s; best = 'i:' + i.id; } }
    setTarget(score >= 0.5 ? best : '');
  };
  const choose = (p: ParsedSheet[], i: number) => {
    setSi(i); setMonth(p[i].month || ''); setMarks(p[i].chantAsMarks); setSkip(new Set()); setChecked(false); setResult(null); pickBest(p[i]);
  };
  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setBusy(true); setFile(f.name); setSheets(null); setResult(null);
    try {
      const p = parseSheets(await readWorkbook(await f.arrayBuffer()));
      if (!p.length) throw new Error('No Sadhana table was found. The table needs a header row that starts with "Day" and has a "Wake-up time" or "Before 10 AM" column.');
      setSheets(p); choose(p, 0);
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
        {sheets && sheets.length > 1 && <div className="field mt"><label htmlFor="imp-sheet">Sheet</label>
          <select id="imp-sheet" value={si} onChange={e => choose(sheets, Number(e.target.value))}>{sheets.map((s, i) => <option key={i} value={i}>{s.sheet}{s.devoteeName ? ` · ${s.devoteeName}` : ''} ({s.rows.length} days)</option>)}</select></div>}
      </Card>

      {sheet && (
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

      {sheet && month && (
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

      {result && (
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
