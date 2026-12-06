// The temple president's chanting report: initiated devotees by Guru Maharaj, and everyone else
// by how many rounds they chant a day.
//
// "Rounds a day" is the average number of rounds on the days a devotee submitted Sadhana in the
// last 30 days (today included), rounded to the nearest whole round. Days without a submission
// are left out, never counted as zero, the same as every other average in the app.
import { Entry, User, addDays } from './core';

export const MANTRAS_PER_ROUND = 108;
export const NAMES_PER_MANTRA = 16;
export const WINDOW_DAYS = 30;
export const fmtInt = (n: number) => (isFinite(n) ? Math.round(n).toLocaleString('en-IN') : '—');

export interface Band { key: string; label: string; min: number; max: number }
/** Bands for devotees who are not initiated, highest first. */
export const BANDS: Band[] = [
  { key: '16', label: '16 rounds or more', min: 16, max: Infinity },
  { key: '12', label: '12 to 15 rounds', min: 12, max: 15 },
  { key: '8', label: '8 to 11 rounds', min: 8, max: 11 },
  { key: '4', label: '4 to 7 rounds', min: 4, max: 7 },
  { key: '2', label: '2 or 3 rounds', min: 2, max: 3 },
  { key: '1', label: '1 round', min: 1, max: 1 },
  { key: '0', label: 'Not chanting yet (0 rounds)', min: 0, max: 0 },
];
export const NO_RECENT = { key: 'none', label: 'No Sadhana submitted in the last 30 days' };
export const GURU_UNKNOWN = 'Guru Maharaj not recorded';

export interface ChantRow {
  user: User;
  /** Days submitted in the window. */
  days: number;
  /** Average rounds on submitted days, or NaN when none were submitted. */
  avg: number;
  /** avg rounded to whole rounds, or null when none were submitted. */
  daily: number | null;
}
export interface GuruGroup { guru: string; rows: ChantRow[] }
export interface BandGroup { key: string; label: string; rows: ChantRow[] }
export interface ChantingReport {
  from: string; to: string;
  total: number;
  initiated: GuruGroup[];
  initiatedCount: number;
  bands: BandGroup[];
  nonInitiatedCount: number;
}

export const windowOf = (today: string) => ({ from: addDays(today, -(WINDOW_DAYS - 1)), to: today });

export function chantRow(user: User, entries: Entry[], from: string, to: string): ChantRow {
  const sub = entries.filter(e => e.status === 'submitted' && e.date >= from && e.date <= to);
  const rounds = sub.reduce((a, e) => a + (e.score?.rounds ?? e.r.reduce((x, y) => x + (Number(y) || 0), 0)), 0);
  const avg = sub.length ? rounds / sub.length : NaN;
  return { user, days: sub.length, avg, daily: sub.length ? Math.round(avg) : null };
}

export function bandOf(daily: number | null): string {
  if (daily == null) return NO_RECENT.key;
  return (BANDS.find(b => daily >= b.min && daily <= b.max) ?? BANDS[BANDS.length - 1]).key;
}

const byName = (name: (u: User) => string) => (a: ChantRow, b: ChantRow) => name(a.user).localeCompare(name(b.user));

/** Build the report for `people` (active members of one temple) from their records. */
export function buildChantingReport(people: User[], entriesOf: (uid: string) => Entry[], today: string, name: (u: User) => string): ChantingReport {
  const { from, to } = windowOf(today);
  const rows = people.map(u => chantRow(u, entriesOf(u.id), from, to));
  const sortRows = (a: ChantRow, b: ChantRow) => (b.daily ?? -1) - (a.daily ?? -1) || byName(name)(a, b);

  // Initiated devotees, grouped by Guru Maharaj (spelling and spacing differences ignored).
  const gurus = new Map<string, GuruGroup>();
  for (const r of rows.filter(r => r.user.isInitiated)) {
    const label = (r.user.deekshaGuru || '').trim().replace(/\s+/g, ' ') || GURU_UNKNOWN;
    const key = label.toLowerCase();
    if (!gurus.has(key)) gurus.set(key, { guru: label, rows: [] });
    gurus.get(key)!.rows.push(r);
  }
  const initiated = [...gurus.values()]
    .map(g => ({ ...g, rows: g.rows.sort(byName(name)) }))
    .sort((a, b) => Number(a.guru === GURU_UNKNOWN) - Number(b.guru === GURU_UNKNOWN) || b.rows.length - a.rows.length || a.guru.localeCompare(b.guru));

  const non = rows.filter(r => !r.user.isInitiated);
  const bands: BandGroup[] = [...BANDS, NO_RECENT].map(b => ({ key: b.key, label: b.label, rows: non.filter(r => bandOf(r.daily) === b.key).sort(sortRows) }));

  return { from, to, total: rows.length, initiated, initiatedCount: rows.length - non.length, bands, nonInitiatedCount: non.length };
}
