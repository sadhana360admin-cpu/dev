// Aggregations and the rule-based insight engine. Averages always use individual submitted records;
// missing days are counted as "not submitted", never as zero practice.
import { Entry, User, addDays, avg, pct, sum, toMin, bedMin, diffDays, round1, fmtTime, fromMin, stampDate } from './core';

export interface Summary {
  days: number; submitted: number; drafts: number; missing: number; late: number;
  avgScore: number; avgBonus: number; rounds: number; avgRounds: number; chantAch: number; earlyPct: number; lateChantPct: number;
  maPct: number; sbPct: number; readMin: number; hearMin: number; avgReadMin: number; targetDays: number; readTargetDays: number;
  avgWake: number; avgBed: number; wakeSd: number; completion: number; comp: { mangala: number; sb: number; chant: number; read: number };
}

export function summarize(entries: Entry[], from: string, to: string, user: User, startClamp = true): Summary {
  const start = startClamp && user.startDate > from ? user.startDate : from;
  const days = Math.max(0, diffDays(to, start) + 1);
  const inR = entries.filter(e => e.date >= start && e.date <= to);
  const sub = inR.filter(e => e.status === 'submitted' && e.score);
  const sc = sub.map(e => e.score!);
  const rounds = sum(sc.map(s => s.rounds));
  const wakes = sub.map(e => toMin(e.wake)).filter((x): x is number => x != null);
  const beds = sub.map(e => bedMin(e.bed)).filter((x): x is number => x != null);
  const mw = avg(wakes);
  return {
    days, submitted: sub.length, drafts: inR.filter(e => e.status === 'draft').length, missing: Math.max(0, days - sub.length - inR.filter(e => e.status === 'draft').length),
    late: sub.filter(e => e.submittedAt && stampDate(e.submittedAt) > e.date).length,
    avgScore: avg(sc.map(s => s.total)), avgBonus: avg(sc.map(s => s.bonus)), rounds, avgRounds: sub.length ? rounds / sub.length : NaN,
    chantAch: pct(sc.filter(s => s.rounds >= user.targets.rounds).length, sc.length),
    earlyPct: pct(sum(sc.map(s => s.early)), rounds),
    lateChantPct: pct(sum(sub.map(e => e.r[2] + e.r[3])), rounds),
    maPct: pct(sub.filter(e => e.mangala).length, sub.length), sbPct: pct(sub.filter(e => e.sb).length, sub.length),
    readMin: sum(sc.map(s => s.readMin)), hearMin: sum(sc.map(s => s.hearMin)), avgReadMin: avg(sc.map(s => s.readMin + s.hearMin)),
    targetDays: sc.filter(s => s.rounds >= user.targets.rounds).length,
    readTargetDays: sc.filter(s => s.readMin + s.hearMin >= user.targets.readMin).length,
    avgWake: mw, avgBed: avg(beds), wakeSd: wakes.length > 1 ? Math.sqrt(avg(wakes.map(w => (w - mw) ** 2))) : NaN,
    completion: pct(sub.length, days),
    comp: { mangala: avg(sc.map(s => s.mangala)), sb: avg(sc.map(s => s.sb)), chant: avg(sc.map(s => s.chant)), read: avg(sc.map(s => s.read)) },
  };
}

export function streak(entries: Entry[], today: string): number {
  const set = new Set(entries.filter(e => e.status === 'submitted').map(e => e.date));
  let d = set.has(today) ? today : addDays(today, -1);
  let n = 0;
  while (set.has(d)) { n++; d = addDays(d, -1); }
  return n;
}

export type DayState = 'green' | 'amber' | 'red' | 'grey' | 'blue' | 'future' | 'before';
export function dayState(e: Entry | undefined, date: string, today: string, green: number, amber: number, start: string): DayState {
  if (date > today) return 'future';
  if (date < start) return 'before';
  if (!e) return 'grey';
  if (e.status === 'draft') return 'blue';
  const t = e.score!.total;
  return t >= green ? 'green' : t >= amber ? 'amber' : 'red';
}

// ---------- insights ----------
export interface Insight { kind: 'strength' | 'opportunity' | 'recommendation' | 'info'; title: string; data: string; window: string }

const f0 = (n: number) => (isFinite(n) ? Math.round(n).toString() : '—');

export function insights(entries: Entry[], user: User, today: string): Insight[] {
  const out: Insight[] = [];
  const W = (n: number) => ({ from: addDays(today, -n), to: addDays(today, -1), pfrom: addDays(today, -2 * n), pto: addDays(today, -n - 1) });
  const w30 = W(30), w7 = W(7), w90 = W(90);
  const s30 = summarize(entries, w30.from, w30.to, user);
  const p30 = summarize(entries, w30.pfrom, w30.pto, user);
  const s7 = summarize(entries, w7.from, w7.to, user);
  const p7 = summarize(entries, w7.pfrom, w7.pto, user);
  const s90 = summarize(entries, w90.from, w90.to, user);
  if (s30.submitted < 5) {
    out.push({ kind: 'info', title: 'Not enough records yet for personalised insights', data: `${s30.submitted} submitted day${s30.submitted === 1 ? '' : 's'} in the last 30 days. Insights appear after at least 5.`, window: 'Last 30 days' });
    return out;
  }
  const comparable = p30.submitted >= 5;

  // strengths
  if (s30.chantAch >= 75) out.push({ kind: 'strength', title: `You reached your chanting target on ${s30.targetDays} of ${s30.submitted} submitted days`, data: `Target: ${user.targets.rounds} rounds. Average ${s30.avgRounds.toFixed(1)} rounds a day.`, window: 'Last 30 days' });
  if (s30.sbPct >= 75) out.push({ kind: 'strength', title: 'Your Srimad Bhagavatam class attendance has been consistent', data: `Attended on ${f0(s30.sbPct)}% of submitted days.`, window: 'Last 30 days' });
  // reading streak
  const subs = entries.filter(e => e.status === 'submitted' && e.score).sort((a, b) => (a.date < b.date ? -1 : 1));
  let best = 0, run = 0, prev = '';
  for (const e of subs.filter(e => e.date >= w30.from)) {
    const hit = e.score!.readMin + e.score!.hearMin >= user.targets.readMin;
    run = hit && prev && diffDays(e.date, prev) === 1 ? run + 1 : hit ? 1 : 0;
    prev = e.date; best = Math.max(best, run);
  }
  if (best >= 5) out.push({ kind: 'strength', title: `You kept your reading and hearing target for ${best} consecutive days`, data: `Target: ${user.targets.readMin} minutes a day.`, window: 'Last 30 days' });
  if (comparable && s30.earlyPct - p30.earlyPct >= 8) out.push({ kind: 'strength', title: 'Your morning chanting has grown compared with the previous month', data: `Rounds before 10 AM: ${f0(p30.earlyPct)}% → ${f0(s30.earlyPct)}% of all rounds.`, window: '30 days vs previous 30' });
  if (comparable && s30.avgScore - p30.avgScore >= 5) out.push({ kind: 'strength', title: 'Your overall Sadhana has been rising', data: `Average daily score ${f0(p30.avgScore)} → ${f0(s30.avgScore)}.`, window: '30 days vs previous 30' });
  if (s30.maPct >= 80) out.push({ kind: 'strength', title: 'Regular Mangala Arati participation', data: `Attended on ${f0(s30.maPct)}% of submitted days.`, window: 'Last 30 days' });
  if (s30.avgBonus > 0.5 && s30.avgRounds > user.targets.rounds) out.push({ kind: 'strength', title: 'You are chanting additional rounds beyond your target', data: `Average ${s30.avgRounds.toFixed(1)} rounds a day; shown separately as additional practice.`, window: 'Last 30 days' });

  // opportunities
  if (comparable && p30.maPct - s30.maPct >= 15) out.push({ kind: 'opportunity', title: 'Mangala Arati participation is lower than last month', data: `${f0(p30.maPct)}% → ${f0(s30.maPct)}% of submitted days.`, window: '30 days vs previous 30' });
  else if (s30.maPct < 40) out.push({ kind: 'opportunity', title: 'Mangala Arati is the activity most often missed', data: `Attended on ${f0(s30.maPct)}% of submitted days (24 points each day).`, window: 'Last 30 days' });
  if (s30.lateChantPct >= 30) out.push({ kind: 'opportunity', title: 'A large share of your chanting happens late in the day', data: `${f0(s30.lateChantPct)}% of rounds were after 6 PM, when each round carries fewer points.`, window: 'Last 30 days' });
  if (s30.avgReadMin < user.targets.readMin * 0.6) out.push({ kind: 'opportunity', title: 'Reading and hearing is below your personal target', data: `Average ${f0(s30.avgReadMin)} minutes a day against a target of ${user.targets.readMin}.`, window: 'Last 30 days' });
  if (s7.submitted >= 4 && s7.wakeSd > 35) out.push({ kind: 'opportunity', title: 'Your wake-up time has varied this week', data: `Average ${fmtTime(fromMin(s7.avgWake))}, varying by about ${f0(s7.wakeSd)} minutes day to day.`, window: 'Last 7 days' });
  if (s30.completion < 80) out.push({ kind: 'opportunity', title: 'Daily submission consistency could improve', data: `${s30.submitted} of ${s30.days} days submitted (${f0(s30.completion)}%). Missing days are not counted as zero practice.`, window: 'Last 30 days' });
  // consecutive missing
  const set = new Set(entries.filter(e => e.status === 'submitted').map(e => e.date));
  let gap = 0; for (let d = addDays(today, -1); !set.has(d) && gap < 30 && d >= user.startDate; d = addDays(d, -1)) gap++;
  if (gap >= 3) out.push({ kind: 'opportunity', title: `No Sadhana submitted for the last ${gap} days`, data: 'If something has come up, your leader is happy to help. You can still submit today.', window: 'Recent days' });
  if (p7.submitted >= 4 && s7.submitted >= 4 && p7.avgScore - s7.avgScore >= 10) out.push({ kind: 'opportunity', title: 'This week was lighter than last week', data: `Average score ${f0(p7.avgScore)} → ${f0(s7.avgScore)}.`, window: '7 days vs previous 7' });

  // recommendations
  if (s30.lateChantPct >= 30 || s30.earlyPct < 50) out.push({ kind: 'recommendation', title: 'Consider completing more chanting rounds earlier in the day', data: `Moving 4 rounds from after 6 PM to before 10 AM would add about 8 points a day.`, window: 'Based on last 30 days' });
  if (s30.avgReadMin < user.targets.readMin * 0.8) out.push({ kind: 'recommendation', title: 'Try setting aside a fixed time for spiritual reading', data: `Even 20 minutes after breakfast would add about ${round1(20 / 120 * 20)} points a day.`, window: 'Based on last 30 days' });
  if (s30.avgBed > 1350 || (s7.wakeSd > 35)) out.push({ kind: 'recommendation', title: 'Review your evening routine to support a steady morning', data: `Average bedtime ${fmtTime(fromMin(s30.avgBed))}, average wake-up ${fmtTime(fromMin(s30.avgWake))}.`, window: 'Based on last 30 days' });
  const chal = entries.filter(e => e.date >= w30.from && (e.refl.chal || e.refl.guide) && e.refl.guide !== '(private)').length;
  if (chal >= 3) out.push({ kind: 'recommendation', title: 'Consider talking through recurring challenges with your congregation leader', data: `You noted challenges or questions on ${chal} days this month.`, window: 'Based on last 30 days' });
  if (s30.sbPct >= 75) out.push({ kind: 'recommendation', title: 'Keep up your steady SB class participation', data: `It adds 8 points on each day you attend.`, window: 'Based on last 30 days' });
  if (s90.submitted >= 20 && !out.some(o => o.kind === 'recommendation')) out.push({ kind: 'recommendation', title: 'Your practice is well balanced; continue as you are', data: `Average score ${f0(s90.avgScore)} across ${s90.submitted} days.`, window: 'Last 90 days' });
  return out;
}

export function trendLabel(cur: number, prev: number) {
  if (!isFinite(cur) || !isFinite(prev)) return { label: 'Not enough data', dir: 0 };
  const d = cur - prev;
  if (d >= 5) return { label: `+${d.toFixed(0)}`, dir: 1 };
  if (d <= -5) return { label: d.toFixed(0), dir: -1 };
  return { label: (d >= 0 ? '+' : '') + d.toFixed(0), dir: 0 };
}
