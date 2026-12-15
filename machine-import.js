// استيراد ملف ماكينة البصمة (Excel أو CSV).
//
// القراءة كلها جوه الموقع (xlsx-lite.js): مفيش مكتبة خارجية ولا CDN،
// فمفيش سكربت تالت بيشوف بيانات الموظفين.
//
// قاعدة القراءة: أول بصمة في اليوم حضور، وآخر بصمة انصراف، واللي في النص بيتنسى.
// والاسم اللي مش في قائمة الموظفين بيتعرض بالأحمر، مش بيتشال في السكوت.

import { readWorkbook } from './xlsx-lite.js';

// قراءة الملف: Excel (.xlsx) أو CSV أو جدول HTML بامتداد .xls.
// كله بيحصل جوه المتصفح من غير أي مكتبة خارجية — التفاصيل في xlsx-lite.js.
export async function parseWorkbook(buffer, fileName) {
  return readWorkbook(buffer, fileName);
}

function pad2(n) { return String(n).padStart(2, '0'); }

// تاريخ من خلية: Date، أو رقم إكسل (serial)، أو نص.
export function cellToIsoDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`;
  }
  if (typeof value === 'number' && value > 1) {
    // رقم إكسل: 25569 = الفرق بين 1899-12-30 و 1970-01-01
    const days = Math.floor(value);
    const d = new Date((days - 25569) * 86400 * 1000);
    if (!Number.isNaN(d.getTime())) {
      return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
    }
  }
  const s = String(value || '').trim();
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (m) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (m) return `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`;
  return null;
}

// دقايق من أول اليوم: Date، أو كسر من اليوم، أو نص "hh:mm".
export function cellToMinutes(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.getHours() * 60 + value.getMinutes();
  }
  if (typeof value === 'number' && value >= 0) {
    const frac = value % 1;
    return Math.round(frac * 1440) % 1440;
  }
  const s = String(value || '').trim();
  let m = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
  if (m) {
    const h = Number(m[1]);
    const mi = Number(m[2]);
    if (h < 24 && mi < 60) return h * 60 + mi;
  }
  return null;
}

// لو التاريخ والوقت في نفس الخلية.
export function cellToIsoDateTime(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return {
      date: `${value.getFullYear()}-${pad2(value.getMonth() + 1)}-${pad2(value.getDate())}`,
      minutes: value.getHours() * 60 + value.getMinutes()
    };
  }
  if (typeof value === 'number' && value > 1) {
    const days = Math.floor(value);
    const d = new Date((days - 25569) * 86400 * 1000);
    if (!Number.isNaN(d.getTime())) {
      return {
        date: `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`,
        minutes: Math.round((value - days) * 1440) % 1440
      };
    }
  }
  const s = String(value || '').trim();
  const m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})[ T](\d{1,2}):(\d{2})/);
  if (m) return { date: `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`, minutes: Number(m[4]) * 60 + Number(m[5]) };
  const m2 = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})/);
  if (m2) return { date: `${m2[1]}-${m2[2]}-${m2[3]}`, minutes: Number(m2[4]) * 60 + Number(m2[5]) };
  return null;
}

const NAME_WORDS = ['اسم', 'الاسم', 'موظف', 'الموظف', 'name', 'employee', 'user'];
const DATE_WORDS = ['تاريخ', 'التاريخ', 'يوم', 'date'];
const TIME_WORDS = ['وقت', 'الوقت', 'ساعة', 'الساعة', 'time', 'clock', 'punch'];

function headerScore(cell) {
  return String(cell || '').toLowerCase().trim();
}

// بيحاول يعرف مكان الأعمدة لوحده من العناوين، والمستخدم يقدر يغيّرها.
export function guessMapping(rows) {
  const scan = Math.min(rows.length, 12);
  let headerRow = 0;
  let best = -1;
  for (let i = 0; i < scan; i++) {
    const cells = (rows[i] || []).map(headerScore);
    let score = 0;
    for (const c of cells) {
      if (!c) continue;
      if (NAME_WORDS.some((w) => c.includes(w))) score += 2;
      if (DATE_WORDS.some((w) => c.includes(w))) score += 2;
      if (TIME_WORDS.some((w) => c.includes(w))) score += 2;
    }
    if (score > best) { best = score; headerRow = i; }
  }

  const header = (rows[headerRow] || []).map(headerScore);
  const find = (words) => header.findIndex((c) => c && words.some((w) => c.includes(w)));

  let nameCol = find(NAME_WORDS);
  let dateCol = find(DATE_WORDS);
  let timeCol = find(TIME_WORDS);

  // لو مفيش عناوين مفهومة، نجرب نوع القيم في أول كام سطر.
  if (nameCol < 0 || dateCol < 0 || timeCol < 0) {
    const width = Math.max(...rows.slice(0, scan).map((r) => (r || []).length), 0);
    for (let c = 0; c < width; c++) {
      const samples = rows.slice(headerRow + 1, headerRow + 8).map((r) => (r || [])[c]);
      const isText = samples.filter((v) => typeof v === 'string' && v.trim() && cellToIsoDate(v) === null).length;
      const isDate = samples.filter((v) => v instanceof Date || (typeof v === 'string' && /^\d{1,4}[-/]\d{1,2}[-/]\d{1,4}$/.test(v.trim()))).length;
      const isTime = samples.filter((v) => (v instanceof Date) || (typeof v === 'string' && /^\d{1,2}:\d{2}/.test(v.trim()))).length;
      if (nameCol < 0 && isText >= 2 && isDate === 0 && isTime === 0) nameCol = c;
      if (dateCol < 0 && isDate >= 2) dateCol = c;
      if (timeCol < 0 && isTime >= 2 && c !== dateCol) timeCol = c;
    }
  }

  return {
    headerRow,
    dataStart: headerRow + 1,
    nameCol: nameCol < 0 ? 0 : nameCol,
    dateCol: dateCol < 0 ? 1 : dateCol,
    timeCol: timeCol < 0 ? 2 : timeCol
  };
}

// بيحوّل صفوف الملف لبصمات: أول بصمة حضور وآخر بصمة انصراف لكل موظف في اليوم.
export function buildPunches(rows, mapping, employees, matchEmployee) {
  const byName = new Map(employees.map((e) => [String(e.name).trim(), e]));
  const groups = new Map();
  const unmatched = new Map();
  let rowsRead = 0;
  let rowsSkipped = 0;

  for (let i = mapping.dataStart; i < rows.length; i++) {
    const row = rows[i] || [];
    const rawName = row[mapping.nameCol];
    const name = String(rawName == null ? '' : rawName).trim();
    if (!name) { rowsSkipped++; continue; }

    let date = null;
    let minutes = null;

    if (mapping.timeCol === 'combined') {
      const both = cellToIsoDateTime(row[mapping.dateCol]);
      if (both) { date = both.date; minutes = both.minutes; }
    } else {
      date = cellToIsoDate(row[mapping.dateCol]);
      minutes = cellToMinutes(row[mapping.timeCol]);
      // لو التاريخ خلية كاملة (تاريخ + وقت) والوقت مش موجود، ناخده من نفس الخلية
      if (date && minutes === null) {
        const both = cellToIsoDateTime(row[mapping.dateCol]);
        if (both && both.date === date) minutes = both.minutes;
      }
    }

    if (!date || minutes === null) { rowsSkipped++; continue; }
    rowsRead++;

    const emp = byName.get(name) || (matchEmployee ? matchEmployee(name) : null);
    if (!emp) {
      unmatched.set(name, (unmatched.get(name) || 0) + 1);
      continue;
    }

    const key = emp.id + '|' + date;
    if (!groups.has(key)) groups.set(key, { employeeId: emp.id, name: emp.name, date, punches: [] });
    groups.get(key).punches.push(minutes);
  }

  const punches = [];
  for (const g of groups.values()) {
    const sorted = g.punches.slice().sort((a, b) => a - b);
    punches.push({
      employeeId: g.employeeId,
      date: g.date,
      in: fmt(sorted[0]),
      out: sorted.length > 1 ? fmt(sorted[sorted.length - 1]) : '',
      note: sorted.length > 2 ? `${sorted.length} بصمات في اليوم` : ''
    });
  }

  return {
    punches: punches.sort((a, b) => a.date.localeCompare(b.date)),
    unmatched: [...unmatched.entries()].map(([name, count]) => ({ name, count })),
    rowsRead,
    rowsSkipped,
    days: punches.length
  };
}

function fmt(mins) {
  const v = ((Math.round(mins) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(v / 60))}:${pad2(v % 60)}`;
}
