// Reading past Sadhana from an Excel sheet (for example a paper chart typed into Excel).
//
// Expected layout, one sheet per devotee per month:
//   - a title row anywhere above the table naming the month ("October 2026") and, ideally,
//     the devotee ("Devotee: Name");
//   - a header row whose first column is "Day" (day of the month, or a full date);
//   - columns recognised by their header text: Wake-up time, Mangala Arati, SB class,
//     Before 10 AM, 10 AM–6 PM, 6–9 PM, After 9 PM, Last round, Book reading / hearing,
//     Duration (minutes or hours), To bed, Total score. Other columns are ignored.
// Chanting columns may hold marks (for example "Before 10 AM (×3 M)" = 3 marks a round)
// or round counts. Scores are always recalculated with the temple's scoring rules.
import { Activity, ActType, RuleVersion, computeScore, monthEnd } from './core';

export type Raw = string | number | boolean | Date | null;
export interface SheetRows { name: string; rows: Raw[][] }

export interface ImportDay {
  date: string;
  wake: string;
  mangala: boolean;
  sb: boolean;
  bed: string;
  lastRound: string;
  r: [number, number, number, number];
  acts: Activity[];
  /** Total written on the sheet, for comparison only. */
  sheetTotal: number | null;
  /** Things the reader had to interpret or could not read. */
  notes: string[];
}
export interface ParsedSheet {
  sheet: string;
  /** YYYY-MM, when the title or sheet name names a month. */
  month: string | null;
  devoteeName: string;
  /** Whether the chanting columns look like marks (true) or round counts (false). */
  chantAsMarks: boolean;
  /** Marks per round written in the chanting headers, e.g. "(×3 M)"; null where not written. */
  headerWeights: (number | null)[];
  found: string[];
  /** Header of the duration column, which says whether it holds minutes or hours. */
  durationHeader: string;
  rows: RawDay[];
}
/** One table row, before the month and scoring rules are applied. */
export interface RawDay { day: number | null; date: string | null; cells: Partial<Record<Col, Raw>> }

type Col = 'day' | 'wake' | 'mangala' | 'sb' | 'w1' | 'w2' | 'w3' | 'w4' | 'last' | 'readName' | 'readMin' | 'bed' | 'total';
const COL_LABEL: Record<Col, string> = {
  day: 'Day', wake: 'Wake-up time', mangala: 'Mangala Arati', sb: 'SB class', w1: 'Before 10 AM', w2: '10 AM–6 PM', w3: '6–9 PM', w4: 'After 9 PM',
  last: 'Last round', readName: 'Reading / hearing', readMin: 'Duration', bed: 'To bed', total: 'Total score',
};
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

// ---------- reading the file ----------
function plain(v: unknown): Raw {
  if (v == null) return null;
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v instanceof Date) return v;
  if (typeof v === 'object') {
    const o = v as { result?: unknown; richText?: { text: string }[]; text?: unknown; error?: unknown };
    if ('result' in o) return plain(o.result);
    if (Array.isArray(o.richText)) return o.richText.map(t => t.text).join('');
    if ('text' in o) return plain(o.text);
    if ('error' in o) return null;
  }
  return String(v);
}
/**
 * Some programs write .xlsx files that Excel opens but the reader here does not: parts that start
 * with a byte-order mark, prefixed tags, or links between parts written as absolute paths. Tidy those first.
 */
async function tidyZip(data: ArrayBuffer): Promise<ArrayBuffer> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(data);
  let changed = false;
  for (const f of Object.values(zip.files)) {
    if (f.dir || !/\.(xml|rels)$/i.test(f.name)) continue;
    const before = await f.async('string');
    let after = before.replace(/^\uFEFF/, '');
    // Tags written with a prefix for the spreadsheet namespace (<x:row>) become plain tags (<row>).
    const pre = /xmlns:(\w+)="http:\/\/schemas\.openxmlformats\.org\/spreadsheetml\/2006\/main"/.exec(after)?.[1];
    if (pre) after = after.replace(new RegExp(`<(/?)${pre}:`, 'g'), '<$1').replace(`xmlns:${pre}=`, 'xmlns=');
    if (f.name.endsWith('.rels')) {
      const base = f.name.replace(/_rels\/[^/]+$/, ''); // folder the links are relative to, e.g. "xl/"
      after = after.replace(/Target="\/([^"]+)"/g, (_m, t: string) => `Target="${t.startsWith(base) ? t.slice(base.length) : '../'.repeat(base.split('/').length - 1) + t}"`);
    }
    if (after !== before) { zip.file(f.name, after); changed = true; }
  }
  return changed ? zip.generateAsync({ type: 'arraybuffer' }) : data;
}

/** Read every sheet of an .xlsx file into plain rows. */
export async function readWorkbook(data: ArrayBuffer): Promise<SheetRows[]> {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(await tidyZip(data)); }
  catch { throw new Error('This file could not be read. Please open it in Excel or Google Sheets, save it again as .xlsx, and try once more.'); }
  const out: SheetRows[] = [];
  wb.eachSheet(ws => {
    const rows: Raw[][] = [];
    ws.eachRow({ includeEmpty: true }, (row, n) => {
      const vals: Raw[] = [];
      row.eachCell({ includeEmpty: true }, (c, i) => { vals[i - 1] = plain(c.value); });
      rows[n - 1] = Array.from(vals, x => x ?? null);
    });
    out.push({ name: ws.name, rows: Array.from(rows, r => r ?? []) });
  });
  return out;
}

// ---------- finding the table ----------
const text = (v: Raw) => (v == null ? '' : v instanceof Date ? v.toISOString() : String(v)).trim();
function classify(h: string): Col | null {
  const s = h.toLowerCase().replace(/\s+/g, ' ');
  if (/^(day|date)\b/.test(s)) return 'day';
  if (/wake|rise|rising/.test(s)) return 'wake';
  if (/mangal/.test(s)) return 'mangala';
  if (/total/.test(s) && !/chant|read/.test(s)) return 'total';
  if (/score|max/.test(s) && !/\(×|x\d/.test(s)) return null; // chanting score, reading score: recalculated
  if (/before 10/.test(s)) return 'w1';
  if (/10\s*(am)?\s*[-–to ]+\s*6/.test(s)) return 'w2';
  if (/6\s*(pm)?\s*[-–to ]+\s*9/.test(s)) return 'w3';
  if (/after 9/.test(s)) return 'w4';
  if (/last round/.test(s)) return 'last';
  if (/\bsb\b|bhagavatam/.test(s) && /class/.test(s)) return 'sb';
  if (/bed|sleep/.test(s)) return 'bed';
  if (/duration|minutes|\bmins?\b|hours|\bhrs?\b/.test(s)) return 'readMin';
  if (/book|reading|hearing/.test(s)) return 'readName';
  return null;
}
function headerWeight(h: string): number | null {
  const m = /[(\s][×x*]\s*(\d+(?:\.\d+)?)\s*m?\b/i.exec(h);
  return m ? Number(m[1]) : null;
}
function findMonth(texts: string[]): string | null {
  for (const t of texts) {
    const m = /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?[\s,-]+(\d{4})\b/i.exec(t);
    if (m) {
      const idx = MONTHS.findIndex(x => x.startsWith(m[1].toLowerCase().slice(0, 3)));
      return `${m[2]}-${String(idx + 1).padStart(2, '0')}`;
    }
    const n = /\b(\d{4})-(\d{2})\b/.exec(t);
    if (n) return `${n[1]}-${n[2]}`;
  }
  return null;
}
function findName(texts: string[]): string {
  for (const t of texts) {
    const m = /devotee\s*(?:name)?\s*[:\-–]\s*([^•|(\n]+)/i.exec(t);
    if (m) return m[1].trim();
  }
  return '';
}

/** Find the Sadhana table on each sheet. Sheets without one are left out. */
export function parseSheets(sheets: SheetRows[]): ParsedSheet[] {
  const out: ParsedSheet[] = [];
  for (const sh of sheets) {
    const hi = sh.rows.findIndex(r => r.length > 2 && classify(text(r[0]) || '') === 'day' && r.some(c => classify(text(c)) === 'wake' || classify(text(c)) === 'w1'));
    if (hi < 0) continue;
    const header = sh.rows[hi].map(text);
    const cols: Partial<Record<Col, number>> = {};
    header.forEach((h, i) => { const c = classify(h); if (c && cols[c] == null) cols[c] = i; });
    const above = sh.rows.slice(0, hi).flat().map(text).filter(Boolean);
    const weights = (['w1', 'w2', 'w3', 'w4'] as const).map(k => (cols[k] != null ? headerWeight(header[cols[k]!]) : null));
    const marksHint = weights.some(w => w != null) || /point|mark/i.test(above.join(' ')) || header.some(h => /chanting score/i.test(h));
    const rows: RawDay[] = [];
    for (const r of sh.rows.slice(hi + 1)) {
      const d = r[cols.day!];
      let day: number | null = null, date: string | null = null;
      if (d instanceof Date) date = d.toISOString().slice(0, 10);
      else if (typeof d === 'number' && d >= 1 && d <= 31 && Number.isInteger(d)) day = d;
      else if (/^\d{1,2}$/.test(text(d))) day = Number(text(d));
      else if (/^\d{4}-\d{2}-\d{2}$/.test(text(d))) date = text(d);
      else continue;
      const cells: RawDay['cells'] = {};
      (Object.keys(cols) as Col[]).forEach(k => { if (k !== 'day') cells[k] = r[cols[k]!] ?? null; });
      if (!Object.values(cells).some(v => blankish(v) === false)) continue; // an empty day
      rows.push({ day, date, cells });
    }
    out.push({
      sheet: sh.name, month: findMonth([...above, sh.name]), devoteeName: findName(above), chantAsMarks: marksHint,
      headerWeights: weights, durationHeader: cols.readMin != null ? header[cols.readMin] : '', found: (Object.keys(cols) as Col[]).map(k => COL_LABEL[k]), rows,
    });
  }
  return out;
}
/** true for an empty cell, false for a value, and for a dash (which means "not done") false too. */
function blankish(v: Raw | undefined): boolean { return v == null || text(v) === ''; }

// ---------- reading the values ----------
const DASH = /^[-–—_x✗✘]+$/i;
function num(v: Raw | undefined): number | null {
  if (v == null) return null;
  if (typeof v === 'number') return v;
  const s = text(v);
  if (!s || DASH.test(s)) return null;
  const m = /-?\d+(?:\.\d+)?/.exec(s);
  return m ? Number(m[0]) : null;
}
function yes(v: Raw | undefined): boolean {
  if (v == null) return false;
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v > 0;
  const s = text(v).toLowerCase();
  if (!s || DASH.test(s)) return false;
  return /^(y|yes|✓|✔|done|attended|present|p|1)$/.test(s) || (num(v) ?? 0) > 0;
}
const hm = (h: number, m: number) => String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
/**
 * A time as HH:MM (24 hour). Handwritten charts often leave out AM/PM: wake-up times are read as
 * morning, bedtimes from 5 to 11 as evening and 12 as midnight, and other times as written.
 */
export function parseTime(v: Raw | undefined, kind: 'wake' | 'bed' | 'last'): string {
  if (v == null) return '';
  if (v instanceof Date) return hm(v.getUTCHours(), v.getUTCMinutes());
  if (typeof v === 'number') {
    if (v > 0 && v < 1) { const m = Math.round(v * 1440); return hm(Math.floor(m / 60) % 24, m % 60); }
    v = String(v);
  }
  const s = text(v).toLowerCase().replace(/\s+/g, ' ');
  if (!s || DASH.test(s)) return '';
  if (/noon/.test(s) && !/\d/.test(s.replace(/12/, ''))) return '12:00';
  if (/midnight/.test(s)) return '00:00';
  const m = /(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?|noon)?/.exec(s);
  if (!m) return '';
  let h = Number(m[1]); const min = Number(m[2] || 0);
  if (h > 23 || min > 59) return '';
  const ap = m[3]?.[0];
  if (ap === 'a') h = h === 12 ? 0 : h;
  else if (ap === 'p') h = h === 12 ? 12 : h + 12;
  else if (ap === 'n') h = 12;
  else if (kind === 'bed' && h >= 5 && h <= 11) h += 12;
  else if (kind === 'bed' && h === 12) h = 0;
  return hm(h, min);
}
function minutes(v: Raw | undefined, header: string): number {
  const n = num(v);
  if (n == null) return 0;
  const s = typeof v === 'string' ? v.toLowerCase() : '';
  if (/h(ou)?rs?\b|\bh\b/.test(s) || (!/min/.test(s) && /hour|\bhrs?\b/i.test(header) && !/minute/i.test(header))) return Math.round(n * 60);
  return Math.round(n);
}
function actType(name: string): ActType {
  const s = name.toLowerCase();
  const reading = /\bsb\b|\bbg\b|book|read|lilamrita|gita|bhagavatam|charitamrita|nectar|krsna book|krishna book/.test(s);
  if (reading) return 'Reading';
  if (/class/.test(s)) return 'Class';
  if (/lecture|hearing|audio|kirtan|seminar/.test(s)) return 'Hearing';
  return 'Reading';
}

/**
 * Turn the rows of one sheet into days. `month` is YYYY-MM; `rule` gives the marks per round used
 * when the chanting columns hold marks and the header doesn't say.
 */
export function buildDays(p: ParsedSheet, month: string, rule: RuleVersion, chantAsMarks: boolean): ImportDay[] {
  const last = monthEnd(month + '-01');
  const per = [rule.w1, rule.w2, rule.w3, rule.w4];
  const out: ImportDay[] = [];
  for (const row of p.rows) {
    const date = row.date ?? (row.day ? `${month}-${String(row.day).padStart(2, '0')}` : null);
    if (!date || date > last) continue;
    const c = row.cells;
    const notes: string[] = [];
    const r = ([c.w1, c.w2, c.w3, c.w4] as (Raw | undefined)[]).map((v, i) => {
      const n = num(v);
      if (n == null || n <= 0) return 0;
      if (!chantAsMarks) return Math.round(n);
      const w = p.headerWeights[i] ?? per[i];
      if (!w) return Math.round(n); // no marks for this time slot: the number is a round count
      const rounds = n / w;
      if (!Number.isInteger(rounds)) notes.push(`${n} marks in a ×${w} slot read as ${Math.floor(rounds)} rounds`);
      return Math.floor(rounds);
    }) as ImportDay['r'];
    const name = text(c.readName ?? null);
    const min = minutes(c.readMin, p.durationHeader);
    const acts: Activity[] = min > 0 || name ? [{ id: `imp_${date}`, type: actType(name), name: name || 'Reading', min, notes: '' }] : [];
    if (name && !min) notes.push('Reading listed without a duration');
    out.push({
      date, r, acts, notes,
      wake: parseTime(c.wake, 'wake'), bed: parseTime(c.bed, 'bed'), lastRound: parseTime(c.last, 'last'),
      mangala: yes(c.mangala), sb: yes(c.sb), sheetTotal: num(c.total),
    });
  }
  return out;
}

/** The score the app will give the day (the server computes the same). */
export function scoreOf(d: ImportDay, rule: RuleVersion) { return computeScore(d, rule); }

/** Payload for the import_sadhana database function. */
export const toPayload = (d: ImportDay) => ({ date: d.date, wake: d.wake, mangala: d.mangala, sb: d.sb, bed: d.bed, lastRound: d.lastRound, r: d.r, acts: d.acts.map(a => ({ id: a.id, type: a.type, name: a.name, min: a.min, notes: a.notes })) });

/** How alike two names are (0 to 1), ignoring titles such as Dasa, Devi Dasi, Prabhu, Mataji. */
export function nameMatch(a: string, b: string): number {
  const STOP = new Set(['dd', 'dasi', 'das', 'dasa', 'devi', 'prabhu', 'pr', 'mataji', 'mtj', 'hg', 'sri', 'shri', 'smt', 'mr', 'mrs', 'ms', 'dr']);
  const toks = (s: string) => s.toLowerCase().replace(/[^a-z\s]/g, ' ').split(/\s+/).filter(t => t.length > 1 && !STOP.has(t));
  const A = toks(a), B = new Set(toks(b));
  if (!A.length || !B.size) return 0;
  return A.filter(t => B.has(t)).length / Math.max(A.length, B.size);
}

/** A blank sheet in the expected layout, for next month's charts. */
export async function templateWorkbook(month: string): Promise<Blob> {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SadhanaSetu';
  const [y, m] = month.split('-').map(Number);
  const title = `${MONTHS[m - 1][0].toUpperCase()}${MONTHS[m - 1].slice(1)} ${y}`;
  const ws = wb.addWorksheet(title);
  ws.addRow(['SADHANA CHART']).font = { bold: true, size: 14 };
  ws.addRow([`${title}  •  Devotee: `]);
  ws.addRow(['Chanting columns: write the marks (3 a round before 10 AM, 2 from 10 AM to 6 PM, 1 from 6 to 9 PM). One sheet per devotee.']);
  ws.addRow([]);
  const head = ws.addRow(['Day', 'Wake-up time', 'Mangala Arati (24 M)', 'SB class (8 M)', 'Before 10 AM (×3 M)', '10 AM–6 PM (×2 M)', '6–9 PM (×1 M)', 'Last round finished', 'Book reading / hearing name', 'Duration (minutes)', 'To bed', 'Total score (recorded)']);
  head.font = { bold: true };
  const days = Number(monthEnd(month + '-01').slice(8));
  for (let d = 1; d <= days; d++) ws.addRow([d]);
  ws.columns.forEach((c, i) => { c.width = i === 8 ? 28 : i === 0 ? 6 : 14; });
  const buf = await wb.xlsx.writeBuffer();
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
