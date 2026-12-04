// Bulk onboarding: the Excel template, reading a filled-in workbook, checking rows, and the
// sheet of sign-in PINs given back after an import. No React here, so it can be tested alone.
import type { Workbook, Worksheet, CellValue } from 'exceljs';

export type OnboardRole = 'president' | 'senior' | 'leader' | 'devotee';
export interface OnboardRow {
  /** Row number in the Excel sheet, for messages. */
  row: number;
  name: string;
  mobile: string;
  /** Empty when the cell held something we don't recognise. */
  role: OnboardRole | '';
  roleText: string;
  reportsTo: string;
  email: string;
  isInitiated: boolean;
  initiatedName: string;
  deekshaGuru: string;
  pin: string;
  /** The PIN was made up by the app because the sheet had none. */
  pinGenerated?: boolean;
}
export interface NewTemple { name: string; city: string; backfillDays?: number; reminder?: string }
export interface RowIssue { row: number; message: string }
export interface ParsedWorkbook { temple: NewTemple | null; rows: OnboardRow[]; issues: RowIssue[] }

export const ROLE_NAMES: Record<OnboardRole, string> = { president: 'President', senior: 'Senior leader', leader: 'Leader', devotee: 'Devotee' };

// ---------- mobile numbers and PINs ----------
/** A 10-digit Indian mobile number (starting 6-9) from "+91 98480 12345", "098480 12345" etc., or '' if it isn't one. */
export function normMobile(s: unknown): string {
  let d = String(s ?? '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  else if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : '';
}
export const fmtMobile = (m: string) => (m.length === 10 ? `${m.slice(0, 5)} ${m.slice(5)}` : m);

const EASY = new Set(['123456', '234567', '345678', '456789', '987654', '876543', '765432', '654321', '012345', '543210']);
/** Why a PIN can't be used, or '' when it is fine. Same rules as the database. */
export function pinProblem(pin: string): string {
  if (!/^\d{6}$/.test(pin)) return 'The PIN must be exactly 6 digits.';
  if (/^(\d)\1{5}$/.test(pin) || EASY.has(pin)) return 'That PIN is too easy to guess. Please choose another.';
  return '';
}
/** A random 6-digit PIN that passes pinProblem(). */
export function generatePin(): string {
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    const p = String(buf[0] % 1000000).padStart(6, '0');
    if (!pinProblem(p)) return p;
  }
}

export function parseRole(s: string): OnboardRole | '' {
  const t = s.trim().toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!t) return '';
  if (/president/.test(t)) return 'president';
  if (/senior/.test(t)) return 'senior';
  if (/leader/.test(t)) return 'leader';
  if (/devotee|member/.test(t)) return 'devotee';
  return '';
}
const yes = (s: string) => /^(y|yes|true|1|initiated|haan|ha)$/i.test(s.trim());

// ---------- checking rows ----------
export interface Existing { mobile: string; name: string; templeId: string | null; email: string }
/**
 * The checks that need no database: required fields, mobile numbers, roles, duplicates, PINs,
 * who reports to whom (including circles). `existing` is the people already registered that the
 * viewer can see; rows whose mobile is among them in the same temple are skipped.
 */
export function checkRows(rows: OnboardRow[], ctx: { templeId: string | null; hasPresident: boolean; existing: Existing[] }): { errors: RowIssue[]; skipped: RowIssue[] } {
  const errors: RowIssue[] = [], skipped: RowIssue[] = [];
  const err = (row: number, message: string) => errors.push({ row, message });
  const known = new Map(ctx.existing.filter(e => normMobile(e.mobile)).map(e => [normMobile(e.mobile), e]));
  const count = (k: (r: OnboardRow) => string, v: string) => rows.filter(r => k(r) === v).length;
  const skip = new Set<number>();
  for (const r of rows) {
    const ex = r.mobile ? known.get(r.mobile) : undefined;
    if (!ex) continue;
    if (!ctx.templeId || ex.templeId !== ctx.templeId) err(r.row, `This mobile already belongs to ${ex.name} in another temple.`);
    else { skipped.push({ row: r.row, message: `Already registered as ${ex.name}; left as it is.` }); skip.add(r.row); }
  }
  const inSheet = new Set(rows.map(r => r.mobile).filter(Boolean));
  for (const r of rows) {
    if (skip.has(r.row)) continue;
    if (!r.name) err(r.row, 'Name is required.');
    if (!r.mobile) err(r.row, 'A valid 10-digit mobile number is required.');
    if (!r.role) err(r.row, 'Role must be President, Senior leader, Leader or Devotee.');
    if (r.mobile && count(x => x.mobile, r.mobile) > 1) err(r.row, 'This mobile number appears more than once in the sheet.');
    if (r.email) {
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(r.email)) err(r.row, 'The email address does not look right.');
      else if (count(x => x.email, r.email) > 1) err(r.row, 'This email appears more than once in the sheet.');
      else if (ctx.existing.some(e => e.email.toLowerCase() === r.email)) err(r.row, 'This email already belongs to another member.');
    }
    if (r.isInitiated && (!r.initiatedName || !r.deekshaGuru)) err(r.row, 'For an initiated devotee, give both the initiated name and the Guru Maharaj.');
    if (r.pin && pinProblem(r.pin)) err(r.row, pinProblem(r.pin));
    if (r.reportsTo === '!') err(r.row, 'The reporting leader\'s mobile is not a valid 10-digit number.');
    else if (r.reportsTo) {
      if (r.reportsTo === r.mobile) err(r.row, 'A person cannot report to themselves.');
      else if (!inSheet.has(r.reportsTo) && !(ctx.templeId && ctx.existing.some(e => normMobile(e.mobile) === r.reportsTo && e.templeId === ctx.templeId))) {
        err(r.row, `The reporting leader ${r.reportsTo} is not in this sheet or in the temple.`);
      }
      if (r.role === 'president') err(r.row, 'The temple president does not report to anyone; leave "Reports to" empty.');
    }
  }
  const presidents = rows.filter(r => r.role === 'president' && !skip.has(r.row));
  if (presidents.length > 1) err(0, 'Only one person can be the temple president.');
  if (ctx.hasPresident && presidents.length) err(0, 'This temple already has a president. Give the new row another role.');
  if (!ctx.hasPresident && !presidents.length) err(0, 'The sheet needs one person with the role President.');
  // Circles: follow "Reports to" upwards within the sheet.
  const up = new Map(rows.filter(r => r.mobile && r.reportsTo && r.reportsTo !== '!').map(r => [r.mobile, r.reportsTo]));
  for (const r of rows) {
    if (!r.mobile || !up.has(r.mobile)) continue;
    const seen = new Set([r.mobile]);
    for (let m = up.get(r.mobile); m; m = up.get(m)) {
      if (seen.has(m)) { if (m === r.mobile) err(r.row, 'The "Reports to" column goes round in a circle from here. Please check who reports to whom.'); break; }
      seen.add(m);
    }
  }
  if (!rows.length) err(0, 'There are no people to import.');
  return { errors, skipped };
}

// ---------- the template ----------
const PEOPLE_COLS = [
  { h: 'Full name (legal) *', w: 28, key: 'name' },
  { h: 'Mobile number *', w: 18, key: 'mobile' },
  { h: 'Role *', w: 16, key: 'role' },
  { h: "Reports to (leader's mobile)", w: 26, key: 'reportsTo' },
  { h: 'Email', w: 28, key: 'email' },
  { h: 'Initiated (Yes/No)', w: 18, key: 'initiated' },
  { h: 'Initiated name', w: 24, key: 'initiatedName' },
  { h: 'Guru Maharaj (Deeksha Guru)', w: 28, key: 'guru' },
  { h: 'Starting PIN (6 digits)', w: 22, key: 'pin' },
];
const TEMPLE_COLS = [
  { h: 'Temple name *', w: 32 }, { h: 'City', w: 20 }, { h: 'Previous-day entries allowed (0-7)', w: 32 }, { h: 'Default reminder time (HH:MM)', w: 30 },
];
const MAROON = 'FF6B1E2E';

function styleHead(ws: Worksheet, widths: number[]) {
  const head = ws.getRow(1);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: MAROON } }; c.alignment = { vertical: 'middle', wrapText: true }; });
  head.height = 30;
  widths.forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.views = [{ state: 'frozen', ySplit: 1 }];
}

/** The Excel template, as bytes. `withTemple` adds the Temple sheet used when onboarding a new temple. */
export async function templateWorkbook(withTemple: boolean): Promise<ArrayBuffer> {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SadhanaSetu';
  const help = wb.addWorksheet('Instructions');
  help.getColumn(1).width = 110;
  const lines: [string, boolean?][] = [
    ['SadhanaSetu: onboarding template', true],
    [''],
    ['How to fill this in', true],
    [withTemple ? '1. On the "Temple" sheet, fill in row 2 with the temple\'s details. Only the temple name is required.' : '1. This template adds people to an existing temple.'],
    ['2. On the "Devotees" sheet, add one row per person, starting at row 2. Do not change the headings in row 1.'],
    ['3. Required for everyone: Full name, Mobile number and Role. Everything else is optional.'],
    ['4. Mobile number: a 10-digit Indian number. +91 or a leading 0 is fine, and spaces are ignored.'],
    ['5. Role: President, Senior leader, Leader or Devotee. A new temple needs exactly one President.'],
    ['6. Reports to: the mobile number of the person\'s leader (someone on this sheet or already in the temple).'],
    ['   Leave it empty to report directly to the temple president. Leave it empty for the President.'],
    ['7. Initiated: Yes or No. For Yes, also fill in the initiated name and the Guru Maharaj (Deeksha Guru).'],
    ['8. Starting PIN: 6 digits for signing in, such as 482913. Leave it empty and the app will create one.'],
    ['   Everyone chooses their own PIN the first time they sign in. Avoid easy PINs like 123456 or 111111.'],
    ['9. Upload the file on the "Bulk onboarding" page. You will see every row checked before anything is saved.'],
    ['   People whose mobile number is already registered are skipped, so you can upload the same file again.'],
    [''],
    ['Example rows (fictional, for illustration only; do not copy into the Devotees sheet)', true],
  ];
  lines.forEach(([t, b]) => { const r = help.addRow([t]); if (b) r.font = { bold: true, size: 13, color: { argb: MAROON } }; });
  const ex = [
    ['Example President', '98480 00001', 'President', '', 'president@example.org', 'No', '', '', ''],
    ['Example Leader', '98480 00002', 'Leader', '98480 00001', '', 'Yes', 'Example Dasa', 'Example Guru Maharaj', '482913'],
    ['Example Devotee', '+91 98480 00003', 'Devotee', '98480 00002', '', 'No', '', '', ''],
  ];
  help.addRow(PEOPLE_COLS.map(c => c.h)).font = { bold: true };
  ex.forEach(r => help.addRow(r));

  if (withTemple) {
    const tws = wb.addWorksheet('Temple');
    tws.addRow(TEMPLE_COLS.map(c => c.h));
    styleHead(tws, TEMPLE_COLS.map(c => c.w));
    tws.getColumn(4).numFmt = '@';
    tws.getCell('C2').dataValidation = { type: 'whole', operator: 'between', allowBlank: true, formulae: [0, 7], showErrorMessage: true, error: 'A number from 0 to 7' };
  }
  const ws = wb.addWorksheet('Devotees');
  ws.addRow(PEOPLE_COLS.map(c => c.h));
  styleHead(ws, PEOPLE_COLS.map(c => c.w));
  // Keep numbers as text so Excel doesn't drop leading zeros or show 9.85E+09.
  [2, 4, 9].forEach(c => { ws.getColumn(c).numFmt = '@'; });
  for (let r = 2; r <= 1000; r++) {
    ws.getCell(r, 3).dataValidation = { type: 'list', allowBlank: true, formulae: ['"President,Senior leader,Leader,Devotee"'] };
    ws.getCell(r, 6).dataValidation = { type: 'list', allowBlank: true, formulae: ['"Yes,No"'] };
  }
  wb.views = [{ x: 0, y: 0, width: 20000, height: 12000, firstSheet: 0, activeTab: withTemple ? 1 : 1, visibility: 'visible' }];
  return wb.xlsx.writeBuffer() as Promise<ArrayBuffer>;
}

// ---------- reading a workbook ----------
function cellText(v: CellValue): string {
  if (v == null) return '';
  if (typeof v === 'number') return Number.isInteger(v) ? String(v) : String(v);
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (v instanceof Date) return v.toISOString().slice(11, 16); // a time typed into a cell
  if (typeof v === 'object') {
    const o = v as unknown as Record<string, unknown>;
    if (Array.isArray(o.richText)) return (o.richText as { text: string }[]).map(t => t.text).join('');
    if ('text' in o) return cellText(o.text as CellValue);
    if ('result' in o) return cellText(o.result as CellValue);
    if ('error' in o) return '';
  }
  return String(v);
}
type Field = 'name' | 'mobile' | 'role' | 'reportsTo' | 'email' | 'initiated' | 'initiatedName' | 'guru' | 'pin';
/** Which field a heading is, so columns can be in any order and headings slightly reworded. */
export function headerField(h: string): Field | null {
  const t = h.toLowerCase().replace(/\*/g, '').trim();
  if (!t) return null;
  if (/report|leader'?s mobile|reporting/.test(t)) return 'reportsTo';
  if (/guru|deeksha|diksha/.test(t)) return 'guru';
  if (/initiated name|spiritual name/.test(t)) return 'initiatedName';
  if (/^initiat|is initiated/.test(t)) return 'initiated';
  if (/\bpin\b/.test(t)) return 'pin';
  if (/e-?mail/.test(t)) return 'email';
  if (/mobile|phone|contact/.test(t)) return 'mobile';
  if (/^role|designation/.test(t)) return 'role';
  if (/name/.test(t)) return 'name';
  return null;
}
function sheetRows(ws: Worksheet): { n: number; cells: string[] }[] {
  const out: { n: number; cells: string[] }[] = [];
  ws.eachRow({ includeEmpty: false }, (row, n) => {
    const cells: string[] = [];
    row.eachCell({ includeEmpty: true }, (c, col) => { cells[col - 1] = cellText(c.value).trim(); });
    if (cells.some(Boolean)) out.push({ n, cells: Array.from(cells, x => x ?? '') });
  });
  return out;
}

/** Read the Devotees (and, if present, Temple) sheet of a filled-in template. */
export async function parseWorkbook(data: ArrayBuffer): Promise<ParsedWorkbook> {
  const { default: ExcelJS } = await import('exceljs');
  const wb: Workbook = new ExcelJS.Workbook();
  try { await wb.xlsx.load(data); } catch { throw new Error('This file could not be read. Please upload the filled-in template as an Excel (.xlsx) file.'); }
  return parseSheets(wb);
}
export function parseSheets(wb: Workbook): ParsedWorkbook {
  const issues: RowIssue[] = [];
  let temple: NewTemple | null = null;
  const tws = wb.worksheets.find(w => /temple/i.test(w.name));
  if (tws) {
    const rows = sheetRows(tws);
    const head = rows.find(r => r.n === 1)?.cells || [];
    const val = rows.find(r => r.n === 2)?.cells || [];
    const get = (re: RegExp) => { const i = head.findIndex(h => re.test(h.toLowerCase())); return i >= 0 ? (val[i] || '') : ''; };
    const name = get(/temple name|^name/);
    if (name || val.some(Boolean)) {
      const back = get(/previous|backfill/);
      const rem = get(/reminder/);
      temple = { name, city: get(/city/) };
      if (back) { const b = Number(back); if (Number.isInteger(b) && b >= 0 && b <= 7) temple.backfillDays = b; else issues.push({ row: 0, message: 'Temple sheet: "Previous-day entries allowed" must be a number from 0 to 7.' }); }
      if (rem) { const m = rem.match(/^(\d{1,2})[:.](\d{2})/); if (m && Number(m[1]) < 24 && Number(m[2]) < 60) temple.reminder = `${m[1].padStart(2, '0')}:${m[2]}`; else issues.push({ row: 0, message: 'Temple sheet: the reminder time should look like 20:30.' }); }
    }
  }
  // The people sheet: named Devotees/People/Members, else the first sheet with a mobile column.
  const candidates = [...wb.worksheets.filter(w => /devotee|people|member/i.test(w.name)), ...wb.worksheets.filter(w => !/instruction|temple/i.test(w.name))];
  let ws: Worksheet | undefined, head: { n: number; cells: string[] } | undefined;
  for (const w of candidates) {
    const rows = sheetRows(w).slice(0, 5);
    const h = rows.find(r => r.cells.map(headerField).includes('mobile') && r.cells.map(headerField).includes('name'));
    if (h) { ws = w; head = h; break; }
  }
  if (!ws || !head) {
    return { temple, rows: [], issues: [...issues, { row: 0, message: 'No sheet with "Full name" and "Mobile number" headings was found. Please use the template.' }] };
  }
  const fields = head.cells.map(headerField);
  const col = (f: Field) => fields.indexOf(f);
  for (const f of ['name', 'mobile', 'role'] as Field[]) if (col(f) < 0) issues.push({ row: 0, message: `The "${{ name: 'Full name', mobile: 'Mobile number', role: 'Role' }[f as 'name']}" column is missing.` });
  const rows: OnboardRow[] = [];
  for (const r of sheetRows(ws)) {
    if (r.n <= head.n) continue;
    const g = (f: Field) => (col(f) >= 0 ? r.cells[col(f)] || '' : '');
    const rawReports = g('reportsTo');
    let pin = g('pin').replace(/\s/g, '');
    if (/^\d{1,5}$/.test(pin)) pin = pin.padStart(6, '0'); // Excel dropped leading zeros
    const initText = g('initiated');
    const iname = g('initiatedName'), guru = g('guru');
    rows.push({
      row: r.n, name: g('name').replace(/\s+/g, ' '), mobile: normMobile(g('mobile')), role: parseRole(g('role')), roleText: g('role'),
      reportsTo: rawReports ? (normMobile(rawReports) || '!') : '', email: g('email').toLowerCase(),
      // "Initiated" may be left empty when the initiated name is filled in.
      isInitiated: initText ? yes(initText) : !!(iname || guru), initiatedName: iname, deekshaGuru: guru, pin,
    });
  }
  return { temple, rows, issues };
}

/** Give everyone without a PIN a new random one. */
export function fillPins(rows: OnboardRow[]): OnboardRow[] {
  return rows.map(r => (r.pin ? r : { ...r, pin: generatePin(), pinGenerated: true }));
}

/** The sheet of sign-in details handed out after an import. */
export async function pinSheet(templeName: string, rows: OnboardRow[], signInUrl: string): Promise<ArrayBuffer> {
  const { default: ExcelJS } = await import('exceljs');
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SadhanaSetu';
  const ws = wb.addWorksheet('Sign-in PINs');
  ws.addRow([`${templeName}: SadhanaSetu sign-in details`]).font = { bold: true, size: 14, color: { argb: MAROON } };
  ws.addRow([`Sign in at ${signInUrl} with your mobile number and this PIN. You will be asked to choose your own PIN the first time.`]);
  ws.addRow(['Keep this sheet private: anyone with a PIN can open that person\'s Sadhana records until they change it.']).font = { italic: true };
  ws.addRow([]);
  const head = ws.addRow(['Name', 'Mobile', 'Role', 'Starting PIN']);
  head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
  head.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: MAROON } }; });
  rows.forEach(r => ws.addRow([r.name, fmtMobile(r.mobile), r.role ? ROLE_NAMES[r.role] : r.roleText, r.pin]));
  [30, 16, 16, 14].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  ws.getColumn(4).numFmt = '@';
  return wb.xlsx.writeBuffer() as Promise<ArrayBuffer>;
}

export function saveBytes(filename: string, data: ArrayBuffer) {
  const url = URL.createObjectURL(new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
