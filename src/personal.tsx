import React, { useEffect, useMemo, useState } from 'react';
import { Entry, User, addDays, dayRange, diffDays, fmtDate, fmtDay, fmtMonth, fmtMonthShort, fmtTime, fromMin, monthEnd, monthStart, nextMonth, prevMonth, toMin, bedMin, weekStart, avg, sum, fmtStamp } from './core';
import * as api from './api';
import { summarize, streak, dayState, insights, trendLabel, Insight } from './stats';
import { useApp, PageHead, Card, Kpi, RangeBar, RangeKey, rangeOf, fmt0, fmt1, fmtPct, fmtHrs, StatusPill, Seg, Empty, Denied, Lotus, Avatar } from './ui';
import { LineChart, BarChart, Legend, Meters, Compare, Ring } from './charts';
import { AnnouncementCard } from './announce';
import { MANTRAS_PER_ROUND, fmtInt } from './chanting';

const W_COLORS = ['var(--w1)', 'var(--w2)', 'var(--w3)', 'var(--w4)'];
const W_NAMES = ['Before 10 AM', '10 AM–6 PM', '6–9 PM', 'After 9 PM'];

// ---------- Home ----------
export function HomePage() {
  const { me, today, go, rev } = useApp();
  const temple = api.templeById(me.templeId);
  const leader = api.userById(me.leaderId);
  const entries = useMemo(() => api.getEntries(me.id, me.id, addDays(today, -60), today), [rev, me.id]);
  const te = entries.find(e => e.date === today);
  const ms = summarize(entries, monthStart(today), today, me);
  const ins = useMemo(() => insights(entries, me, today), [entries]);
  const fb = api.feedbackThread(me.id, me.id).filter(f => f.to === me.id).slice(-1)[0];
  const team = api.visibleDevotees(me.id);
  // Important announcements from the last 30 days first, then any from the last week.
  const anns = api.announcements(me.id).filter(a => Date.now() - Date.parse(a.at) < (a.important ? 30 : 7) * 86400000).slice(0, 2);
  const teamToday = team.length ? api.entriesFor(me.id, team.map(t => t.id), today, today) : new Map();
  const teamSub = [...teamToday.values()].filter(a => a[0]?.status === 'submitted').length;
  const hour = Number(new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }));
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  return (
    <div className="page">
      <div className="hero">
        <div>
          <div className="eyebrow">{fmtDay(today)} · {temple?.name}</div>
          <h1>Hare Krishna, {(me.initiatedName || me.name).split(' ')[0]}</h1>
          <p className="sub">{greet}. {leader ? <>Your reporting leader is <b>{api.fullName(leader)}</b>.</> : 'You lead this temple community.'}</p>
        </div>
        <Lotus size={64} className="hero-lotus" />
      </div>
      <div className="home-grid">
        <Card className="today-card" title="Today's Sadhana">
          {te?.status === 'submitted' ? (
            <div className="today-in">
              <Ring value={te.score!.total} size={84} />
              <div><p><b>Submitted and locked</b> at {fmtStamp(te.submittedAt)}.</p><p className="small faint">{te.score!.rounds} rounds · {te.score!.readMin + te.score!.hearMin} min reading and hearing{te.score!.bonus ? ` · +${fmt1(te.score!.bonus)} additional` : ''}</p>
                <button className="btn ghost" onClick={() => go('entry')}>View today's record</button></div>
            </div>
          ) : (
            <div className="today-in">
              <div className={'big-ic ' + (te ? 'draft' : '')}>{te ? '✎' : '+'}</div>
              <div><p><b>{te ? 'You have a draft in progress.' : 'Not recorded yet.'}</b></p><p className="small faint">It takes about a minute. Your score is calculated as you fill it in.</p>
                <button className="btn primary lg" onClick={() => go('entry')}>{te ? 'Continue today’s entry' : 'Record today’s Sadhana'}</button></div>
            </div>
          )}
        </Card>
        <div className="kpis three">
          <Kpi label="This month's average" value={fmt0(ms.avgScore)} unit="/100" onClick={() => go('dashboard')} />
          <Kpi label="Submission streak" value={streak(entries, today)} unit=" days" onClick={() => go('calendar')} />
          <Kpi label="Rounds this month" value={ms.rounds} note={`${fmt1(ms.avgRounds)} a day`} onClick={() => go('dashboard')} />
        </div>
        {team.length > 0 && (
          <Card title="Your congregation today" actions={<button className="btn ghost sm" onClick={() => go(me.role === 'president' ? 'president' : 'leader')}>Open dashboard</button>}>
            <div className="team-today"><b>{teamSub}</b> of {team.length} devotees have submitted today.<div className="bar"><div style={{ width: (teamSub / team.length) * 100 + '%' }} /></div></div>
          </Card>
        )}
        {anns.length > 0 && (
          <Card title="Announcements" actions={<button className="btn ghost sm" onClick={() => go('announcements')}>See all</button>}>
            <div className="home-ann">{anns.map(a => <AnnouncementCard key={a.id} a={a} compact />)}</div>
          </Card>
        )}
        <Card title="Insights for you" actions={<button className="btn ghost sm" onClick={() => go('insights')}>See all</button>}>
          <InsightList items={ins.filter(i => i.kind !== 'recommendation').slice(0, 3)} compact />
        </Card>
        {fb && (
          <Card title="From your leader" actions={<button className="btn ghost sm" onClick={() => go('guidance')}>Open guidance</button>}>
            <blockquote className="quote">{fb.text}<cite>— {api.displayName(api.userById(fb.from))}, {fmtStamp(fb.at)}</cite></blockquote>
          </Card>
        )}
        <Card title="Last 4 weeks" actions={<button className="btn ghost sm" onClick={() => go('calendar')}>Calendar</button>}>
          <MiniWeeks entries={entries} user={me} />
        </Card>
      </div>
    </div>
  );
}

function MiniWeeks({ entries, user }: { entries: Entry[]; user: User }) {
  const { today, openRecord } = useApp();
  const t = api.templeById(user.templeId)!;
  const start = addDays(weekStart(today), -21);
  const days = dayRange(start, addDays(weekStart(today), 6));
  const map = new Map(entries.map(e => [e.date, e]));
  return (
    <div>
      <div className="miniweeks">
        {['M', 'T', 'W', 'T', 'F', 'S', 'S'].map((d, i) => <div key={i} className="mw-h">{d}</div>)}
        {days.map(d => {
          const st = dayState(map.get(d), d, today, t.green, t.amber, user.startDate);
          return <button key={d} className={'mw c-' + st + (d === today ? ' today' : '')} disabled={st === 'future' || st === 'before' || !map.get(d)} onClick={() => openRecord(user.id, d)} aria-label={`${fmtDay(d)}: ${stateLabel(st)}`} title={`${fmtDay(d)}: ${stateLabel(st)}`} />;
        })}
      </div>
      <HeatLegend />
    </div>
  );
}

export const stateLabel = (s: string) => ({ green: 'Target achieved', amber: 'Partly achieved', red: 'Significant gaps', grey: 'Not submitted', blue: 'Draft', future: 'Upcoming', before: 'Before tracking started' } as Record<string, string>)[s];
export function HeatLegend() {
  return (
    <div className="heat-legend">
      {['green', 'amber', 'red', 'grey', 'blue'].map(s => <span key={s}><i className={'c-' + s} />{stateLabel(s)}</span>)}
    </div>
  );
}

// ---------- Insights ----------
export function InsightList({ items, compact }: { items: Insight[]; compact?: boolean }) {
  if (!items.length) return <p className="faint">No insights for this period.</p>;
  const ic = { strength: '✦', opportunity: '◐', recommendation: '→', info: 'i' };
  return (
    <ul className={'insights' + (compact ? ' compact' : '')}>
      {items.map((i, k) => (
        <li key={k} className={'ins ins-' + i.kind}>
          <span className="ins-ic" aria-hidden="true">{ic[i.kind]}</span>
          <div><b>{i.title}</b><div className="ins-d">{i.data}</div>{!compact && <div className="ins-w">{i.window}</div>}</div>
        </li>
      ))}
    </ul>
  );
}

export function InsightsPage({ uid }: { uid?: string }) {
  const { me, today, rev } = useApp();
  const target = api.userById(uid || me.id)!;
  let entries: Entry[] = [];
  try { entries = api.getEntries(me.id, target.id, addDays(today, -180), today); } catch (e) { return <Denied why={(e as Error).message} />; }
  const ins = insights(entries, target, today);
  const g = (k: Insight['kind']) => ins.filter(i => i.kind === k);
  return (
    <div className="page">
      {!uid && <PageHead eyebrow="Personalised" title="Insights" sub="Patterns from your last 7, 30 and 90 days, each with the numbers behind it." />}
      {g('info').length > 0 && <Card><InsightList items={g('info')} /></Card>}
      <div className="grid3">
        <Card title="Strengths" className="ins-card"><InsightList items={g('strength')} /></Card>
        <Card title="Opportunities" className="ins-card"><InsightList items={g('opportunity')} /></Card>
        <Card title="Suggestions" className="ins-card"><InsightList items={g('recommendation')} /></Card>
      </div>
      <p className="disclaimer">These observations are calculated from recorded numbers using simple rules. They say nothing about anyone's sincerity or spiritual advancement, and they are not spiritual instruction. For guidance, please speak with your congregation leader. {void rev}</p>
    </div>
  );
}

// ---------- Dashboard ----------
type Gran = 'day' | 'week' | 'month';
function buckets(from: string, to: string, g: Gran) {
  const out: { key: string; from: string; to: string }[] = [];
  if (g === 'day') return dayRange(from, to).map(d => ({ key: d, from: d, to: d }));
  let cur = g === 'week' ? weekStart(from) : monthStart(from);
  while (cur <= to) {
    const end = g === 'week' ? addDays(cur, 6) : monthEnd(cur);
    out.push({ key: cur, from: cur < from ? from : cur, to: end > to ? to : end });
    cur = g === 'week' ? addDays(cur, 7) : nextMonth(cur);
  }
  return out;
}

export function DashboardPage() {
  const { me } = useApp();
  return <PersonalDashboard uid={me.id} own />;
}

/** Every round chanted on all submitted days, loaded separately because it reaches past the last 400 days. */
function useLifetime(viewerId: string, uid: string, rev: number) {
  const [v, setV] = useState<api.LifetimeChanting | 'error' | null>(null);
  useEffect(() => {
    let live = true;
    api.lifetimeChanting(viewerId, uid).then(x => { if (live) setV(x); }).catch(() => { if (live) setV('error'); });
    return () => { live = false; };
  }, [viewerId, uid, rev]);
  return v;
}

export function PersonalDashboard({ uid, own }: { uid: string; own?: boolean }) {
  const { me, today, rev, go } = useApp();
  const user = api.userById(uid)!;
  const temple = api.templeById(user.templeId)!;
  const [rk, setRk] = useState<RangeKey>('month');
  const [custom, setCustom] = useState({ from: addDays(today, -29), to: today });
  const [gran, setGran] = useState<Gran>('day');
  const r = rangeOf(rk, today, custom);
  const lifetime = useLifetime(me.id, uid, rev);
  let all: Entry[];
  try { all = api.getEntries(me.id, uid, addDays(today, -400), today); }
  catch (e) { return <Denied why={(e as Error).message} />; }
  void rev;
  // trends need at least 2 weeks of context
  const tFrom = diffDays(r.to, r.from) < 13 ? addDays(r.to, -13) : r.from;
  const s = summarize(all, r.from, r.to, user);
  const cm = summarize(all, monthStart(today), today, user);
  const pm = summarize(all, prevMonth(today), monthEnd(prevMonth(today)), user);
  const map = new Map(all.map(e => [e.date, e]));
  const te = map.get(today);
  const autoGran: Gran = diffDays(r.to, tFrom) > 120 ? (gran === 'day' ? 'week' : gran) : gran;
  const bks = buckets(tFrom, r.to, autoGran);
  const subIn = (b: { from: string; to: string }) => all.filter(e => e.status === 'submitted' && e.date >= b.from && e.date <= b.to);
  const scoreVals = bks.map(b => { const x = subIn(b); return x.length ? avg(x.map(e => e.score!.total)) : null; });
  const ma7 = autoGran === 'day' ? bks.map((b, i) => { const win = all.filter(e => e.status === 'submitted' && e.date <= b.from && e.date > addDays(b.from, -7)); return i >= 3 && win.length >= 3 ? avg(win.map(e => e.score!.total)) : null; }) : null;
  const barG: Gran = diffDays(r.to, tFrom) > 45 ? 'week' : 'day';
  const bb = buckets(tFrom, r.to, barG);
  const chantVals = bb.map(b => { const x = subIn(b); const n = Math.max(1, barG === 'week' ? x.length : 1); return [0, 1, 2, 3].map(i => sum(x.map(e => e.r[i])) / n); });
  const readVals = bb.map(b => { const x = subIn(b); const n = Math.max(1, barG === 'week' ? x.length : 1); return [sum(x.map(e => e.score!.readMin)) / n, sum(x.map(e => e.score!.hearMin)) / n]; });
  const emptyB = bb.map(b => subIn(b).length === 0);
  const days = dayRange(tFrom, r.to);
  const wakeV = days.map(d => { const e = map.get(d); return e?.status === 'submitted' ? toMin(e.wake) : null; });
  const bedV = days.map(d => { const e = map.get(d); return e?.status === 'submitted' ? bedMin(e.bed) : null; });
  const lblFmt = (l: string) => (autoGran === 'month' ? fmtMonthShort(l) : fmtDate(l));
  const timeFmt = (v: number) => fmtTime(fromMin(v)).replace(':00', '');
  const wv = wakeV.filter((x): x is number => x != null), bv = bedV.filter((x): x is number => x != null);
  const rule = api.ruleForUser(uid, today);

  return (
    <div className="page">
      {own && <PageHead eyebrow="Personal dashboard" title="My progress" sub="Averages use only the days you submitted. Days without a record are shown as gaps, not as zero." />}
      <RangeBar value={rk} onChange={setRk} custom={custom} onCustom={setCustom} today={today} />
      <div className="kpis">
        <Kpi label="Today's score" value={te?.status === 'submitted' ? fmt1(te.score!.total) : te ? 'Draft' : '—'} unit={te?.status === 'submitted' ? '/100' : ''} note={te?.status === 'submitted' && te.score!.bonus ? `+${fmt1(te.score!.bonus)} additional` : !te ? 'Not yet submitted' : undefined} />
        <Kpi label="This month average" value={fmt1(cm.avgScore)} trend={trendLabel(cm.avgScore, pm.avgScore)} note=" vs last month" />
        <Kpi label="Last month average" value={fmt1(pm.avgScore)} note={`${pm.submitted} days submitted`} />
        <Kpi label="Rounds chanted to date" value={lifetime === 'error' ? '—' : lifetime ? fmtInt(lifetime.rounds) : '…'}
          note={lifetime === 'error' ? 'Not available right now' : lifetime ? <span id="lifetime-mantras">{fmtInt(lifetime.rounds * MANTRAS_PER_ROUND)} mahamantras{lifetime.first ? ` since ${fmtDate(lifetime.first, true)}` : ''}</span> : 'Counting…'}
          onClick={() => go('mahamantra')} />
        <Kpi label="Rounds this month" value={cm.rounds} note={`${cm.submitted} days`} />
        <Kpi label="Average daily rounds" value={fmt1(s.avgRounds)} note={r.label} />
        <Kpi label="Chanting target reached" value={fmtPct(s.chantAch)} note={`${s.targetDays} of ${s.submitted} days`} />
        <Kpi label="Rounds before 10 AM" value={fmtPct(s.earlyPct)} note="of all rounds" />
        <Kpi label="Mangala Arati" value={fmtPct(s.maPct)} note="of submitted days" />
        <Kpi label="SB class" value={fmtPct(s.sbPct)} note="of submitted days" />
        <Kpi label="Reading and hearing" value={fmtHrs(s.readMin + s.hearMin)} note={`${fmt0(s.avgReadMin)} min a day`} />
        <Kpi label="Current streak" value={streak(all, today)} unit=" days" />
        <Kpi label="Days submitted" value={fmtPct(s.completion)} note={`${s.submitted} of ${s.days} · ${s.missing} missing`} />
      </div>

      <div className="grid2 charts">
        <Card title="Sadhana score" sub={autoGran === 'day' ? 'Daily score with 7-day average. Gaps are days without a submission.' : `Average score per ${autoGran}`} className="span2"
          actions={<Seg label="Granularity" value={gran} onChange={setGran} options={[{ v: 'day', l: 'Daily' }, { v: 'week', l: 'Weekly' }, { v: 'month', l: 'Monthly' }]} />}>
          <LineChart ariaLabel="Sadhana score trend" labels={bks.map(b => b.key)} yMin={0} yMax={100} xFmt={lblFmt} yFmt={v => fmt0(v)}
            refLine={{ y: temple.green, label: `Target ${temple.green}` }}
            series={[{ name: autoGran === 'day' ? 'Daily score' : 'Average score', color: 'var(--saffron)', values: scoreVals, dots: true }, ...(ma7 ? [{ name: '7-day average', color: 'var(--maroon)', values: ma7, dashed: true }] : [])]} />
          <Legend items={[{ name: autoGran === 'day' ? 'Daily score' : 'Average score', color: 'var(--saffron)' }, ...(ma7 ? [{ name: '7-day average', color: 'var(--maroon)', dashed: true }] : [])]} />
        </Card>
        <Card title="Where your points come from" sub={`Average points per submitted day, ${r.label.toLowerCase()}`}>
          <Meters rows={[
            { label: 'Mangala Arati', value: s.comp.mangala, max: rule.mangala, display: `${fmt1(s.comp.mangala)} / ${rule.mangala}` },
            { label: 'SB class', value: s.comp.sb, max: rule.sb, display: `${fmt1(s.comp.sb)} / ${rule.sb}` },
            { label: 'Japa', value: s.comp.chant, max: rule.chantMax, display: `${fmt1(s.comp.chant)} / ${rule.chantMax}` },
            { label: 'Reading and hearing', value: s.comp.read, max: rule.readMax, display: `${fmt1(s.comp.read)} / ${rule.readMax}` },
          ]} />
        </Card>
        <Card title="Target and actual" sub="Your personal targets">
          <Meters rows={[
            { label: 'Rounds a day', value: s.avgRounds, max: user.targets.rounds, display: `${fmt1(s.avgRounds)} of ${user.targets.rounds}`, tone: 'var(--green)' },
            { label: 'Reading and hearing a day', value: s.avgReadMin, max: user.targets.readMin, display: `${fmt0(s.avgReadMin)} of ${user.targets.readMin} min`, tone: 'var(--green)' },
            { label: 'Mangala Arati attendance', value: s.maPct, max: 100, display: fmtPct(s.maPct), tone: 'var(--green)' },
            { label: 'SB class attendance', value: s.sbPct, max: 100, display: fmtPct(s.sbPct), tone: 'var(--green)' },
            { label: 'Days submitted', value: s.completion, max: 100, display: fmtPct(s.completion), tone: 'var(--green)' },
          ]} />
        </Card>
        <Card title="Rounds by time of day" sub={barG === 'week' ? 'Average rounds per submitted day, by week' : 'Rounds each day'}>
          <BarChart ariaLabel="Chanting rounds by time period" labels={bb.map(b => b.key)} xFmt={l => fmtDate(l)} series={W_NAMES.map((n, i) => ({ name: n, color: W_COLORS[i] }))} values={chantVals} empty={emptyB} yFmt={v => (Number.isInteger(v) ? String(v) : v.toFixed(1))}
            tipTitle={i => (barG === 'week' ? 'Week of ' : '') + fmtDay(bb[i].key)} />
          <Legend items={W_NAMES.map((n, i) => ({ name: n, color: W_COLORS[i] }))} />
        </Card>
        <Card title="Reading and hearing" sub={barG === 'week' ? 'Average minutes per submitted day, by week' : 'Minutes each day'}>
          <BarChart ariaLabel="Reading and hearing minutes" labels={bb.map(b => b.key)} xFmt={l => fmtDate(l)} series={[{ name: 'Reading', color: 'var(--c-read)' }, { name: 'Hearing and class', color: 'var(--c-hear)' }]} values={readVals} empty={emptyB}
            tipTitle={i => (barG === 'week' ? 'Week of ' : '') + fmtDay(bb[i].key)} yFmt={v => Math.round(v) + 'm'} />
          <Legend items={[{ name: 'Reading', color: 'var(--c-read)' }, { name: 'Hearing and class', color: 'var(--c-hear)' }]} />
        </Card>
        <Card title="Wake-up time" sub="Earlier is higher on the chart">
          <LineChart ariaLabel="Wake-up time trend" labels={days} invert yMin={Math.floor(Math.min(240, ...wv) / 60) * 60} yMax={Math.ceil(Math.max(360, ...wv) / 60) * 60} xFmt={l => fmtDate(l)} yFmt={timeFmt} ticks={[180, 240, 300, 360, 420, 480, 540]}
            series={[{ name: 'Wake-up', color: 'var(--c-hear)', values: wakeV, dots: true }]} height={180} />
        </Card>
        <Card title="Bedtime" sub="Earlier is higher on the chart">
          <LineChart ariaLabel="Bedtime trend" labels={days} invert yMin={Math.floor(Math.min(1260, ...bv) / 60) * 60} yMax={Math.ceil(Math.max(1380, ...bv) / 60) * 60} xFmt={l => fmtDate(l)} yFmt={timeFmt} ticks={[1200, 1260, 1320, 1380, 1440, 1500, 1560]}
            series={[{ name: 'Bedtime', color: 'var(--maroon)', values: bedV, dots: true }]} height={180} />
        </Card>
        <Card title="This month and last month">
          <Compare aName={fmtMonth(today)} bName={fmtMonth(prevMonth(today))} rows={[
            { label: 'Average score', a: cm.avgScore, b: pm.avgScore, max: 100, fmt: v => fmt1(v) },
            { label: 'Rounds a day', a: cm.avgRounds, b: pm.avgRounds, max: Math.max(24, cm.avgRounds || 0, pm.avgRounds || 0), fmt: v => fmt1(v) },
            { label: 'Mangala Arati', a: cm.maPct, b: pm.maPct, max: 100, fmt: fmtPct },
            { label: 'SB class', a: cm.sbPct, b: pm.sbPct, max: 100, fmt: fmtPct },
            { label: 'Reading min a day', a: cm.avgReadMin, b: pm.avgReadMin, max: Math.max(180, cm.avgReadMin || 0, pm.avgReadMin || 0), fmt: v => fmt0(v) },
            { label: 'Days submitted', a: cm.completion, b: pm.completion, max: 100, fmt: fmtPct },
          ]} />
        </Card>
        <Card title={fmtMonth(today)} sub="Tap a day to see the full record">
          <MonthGrid uid={uid} month={monthStart(today)} entries={all} compact />
        </Card>
      </div>
    </div>
  );
}

// ---------- Calendar ----------
export function MonthGrid({ uid, month, entries, compact }: { uid: string; month: string; entries: Entry[]; compact?: boolean }) {
  const { today, openRecord } = useApp();
  const user = api.userById(uid)!;
  const t = api.templeById(user.templeId)!;
  const first = monthStart(month), last = monthEnd(month);
  const lead = (new Date(first + 'T00:00:00Z').getUTCDay() + 6) % 7;
  const map = new Map(entries.map(e => [e.date, e]));
  const days = dayRange(first, last);
  return (
    <div className={'calendar' + (compact ? ' compact' : '')}>
      <div className="cal-grid" role="grid" aria-label={fmtMonth(month)}>
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map(d => <div key={d} className="cal-h" role="columnheader">{compact ? d[0] : d}</div>)}
        {Array.from({ length: lead }).map((_, i) => <div key={'l' + i} />)}
        {days.map(d => {
          const e = map.get(d);
          const st = dayState(e, d, today, t.green, t.amber, user.startDate);
          const label = `${fmtDay(d)}: ${stateLabel(st)}${e?.score ? `, score ${e.score.total}` : ''}`;
          return (
            <button key={d} role="gridcell" className={'cal-d c-' + st + (d === today ? ' today' : '')} aria-label={label} title={label}
              disabled={st === 'future' || st === 'before'} onClick={() => openRecord(uid, d)}>
              <span className="cal-n">{Number(d.slice(8))}</span>
              {!compact && e?.status === 'submitted' && <span className="cal-s">{Math.round(e.score!.total)}</span>}
              {!compact && e?.status === 'draft' && <span className="cal-s">Draft</span>}
              {!compact && !e && st === 'grey' && <span className="cal-s">—</span>}
            </button>
          );
        })}
      </div>
      <HeatLegend />
    </div>
  );
}

export function CalendarPage({ uid }: { uid?: string }) {
  const { me, today, rev } = useApp();
  const id = uid || me.id;
  const [month, setMonth] = useState(monthStart(today));
  let entries: Entry[];
  try { entries = api.getEntries(me.id, id, addDays(month, -1), monthEnd(month)); } catch (e) { return <Denied why={(e as Error).message} />; }
  const user = api.userById(id)!;
  const s = summarize(entries, month, monthEnd(month) > today ? today : monthEnd(month), user);
  return (
    <div className="page">
      {!uid && <PageHead eyebrow="Monthly calendar" title={fmtMonth(month)} sub="Colours show how each day went. Grey days had no submission and are not counted as zero." />}
      <Card actions={<div className="row gap"><button className="btn ghost sm" onClick={() => setMonth(prevMonth(month))} aria-label="Previous month">‹ {fmtMonthShort(prevMonth(month))}</button><button className="btn ghost sm" disabled={nextMonth(month) > today} onClick={() => setMonth(nextMonth(month))} aria-label="Next month">{fmtMonthShort(nextMonth(month))} ›</button></div>}
        title={uid ? fmtMonth(month) : undefined} sub={`${s.submitted} submitted · ${s.drafts} draft · ${s.missing} not submitted · average ${fmt1(s.avgScore)}`}>
        <MonthGrid uid={id} month={month} entries={entries} />
      </Card>
      {void rev}
    </div>
  );
}

// ---------- History ----------
export function HistoryPage({ uid }: { uid?: string }) {
  const { me, today, rev, openRecord, go } = useApp();
  const id = uid || me.id;
  const user = api.userById(id)!;
  const [rk, setRk] = useState<RangeKey>('month');
  const [custom, setCustom] = useState({ from: addDays(today, -29), to: today });
  const [filter, setFilter] = useState<'all' | 'submitted' | 'late' | 'draft' | 'missing'>('all');
  const r = rangeOf(rk, today, custom);
  let entries: Entry[];
  try { entries = api.getEntries(me.id, id, r.from, r.to); } catch (e) { return <Denied why={(e as Error).message} />; }
  const map = new Map(entries.map(e => [e.date, e]));
  const days = dayRange(r.from < user.startDate ? user.startDate : r.from, r.to).reverse();
  const rows = days.filter(d => {
    const e = map.get(d);
    if (filter === 'all') return true;
    if (filter === 'missing') return !e;
    if (filter === 'draft') return e?.status === 'draft';
    if (filter === 'late') return e?.status === 'submitted' && api.lateFlag(e);
    return e?.status === 'submitted';
  });
  const back = api.templeById(user.templeId)?.backfillDays ?? 1;
  return (
    <div className="page">
      {!uid && <PageHead eyebrow="Records" title="Sadhana history" sub="Every day in the period, including days without a record." />}
      <RangeBar value={rk} onChange={setRk} custom={custom} onCustom={setCustom} today={today} />
      <Card actions={<Seg label="Status filter" value={filter} onChange={setFilter} options={[{ v: 'all', l: 'All' }, { v: 'submitted', l: 'Submitted' }, { v: 'late', l: 'Late' }, { v: 'draft', l: 'Draft' }, { v: 'missing', l: 'Missing' }]} />} title={`${rows.length} days`}>
        <div className="tbl-wrap">
          <table className="tbl">
            <thead><tr><th>Date</th><th>Status</th><th className="num">Score</th><th className="num">Extra</th><th className="num">Rounds</th><th>MA</th><th>SB</th><th className="num">Read/hear</th><th>Wake</th><th>Submitted</th></tr></thead>
            <tbody>
              {rows.map(d => {
                const e = map.get(d);
                return (
                  <tr key={d} className={e ? 'clickable' : ''} onClick={() => e && openRecord(id, d)}>
                    <td>{fmtDay(d)}</td>
                    <td><StatusPill e={e} date={d} today={today} /></td>
                    <td className="num">{e?.score ? fmt1(e.score.total) : '—'}</td>
                    <td className="num">{e?.score?.bonus ? '+' + fmt1(e.score.bonus) : ''}</td>
                    <td className="num">{e ? sum(e.r) : '—'}</td>
                    <td>{e ? (e.mangala ? 'Yes' : e.mangala === false ? 'No' : '—') : '—'}</td>
                    <td>{e ? (e.sb ? 'Yes' : e.sb === false ? 'No' : '—') : '—'}</td>
                    <td className="num">{e ? sum(e.acts.map(a => a.min)) + 'm' : '—'}</td>
                    <td>{e ? fmtTime(e.wake) : '—'}</td>
                    <td className="small">{e?.submittedAt ? fmtStamp(e.submittedAt) : !e && !uid && d >= addDays(today, -back) ? <button className="btn sm" onClick={ev => { ev.stopPropagation(); go('entry', { date: d }); }}>Enter now</button> : ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        {!rows.length && <Empty title="No days match this filter" />}
      </Card>
      {void rev}
    </div>
  );
}

