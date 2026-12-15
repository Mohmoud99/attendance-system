import {
  LEAVE_TYPES, WEEKDAYS_AR, WEEKDAYS_SHORT, parseTime, fmtTime, fmtDuration,
  isoDate, daysInMonthOf, monthLabelAr, employeeMonth, allEmployeesMonth,
  findEmployeeByName, round2, dayInfo, leaveBalance, WEEK_ORDER, calendarOffset, weekdayOf,
  isInertLeave, absencePattern, carryForwardPlan
} from './attendance.js';
import { parseWorkbook, guessMapping, buildPunches } from './machine-import.js';
import { createStorage } from './storage.js';
import { seedData } from './data.js';

const store = createStorage();

let state = {
  data: null,
  view: 'home',
  empId: null,
  query: '',
  dayFilter: 'all',
  sheetPreview: null,
  sheetMonth: null,
  sheetDay: null,
  sheets: [],
  sheetCache: new Map(),
  authMsg: '',
  leaveForm: { employeeId: '', date: '', type: '', note: '', editingId: null },
  printEmp: null,
  carryReport: '',
  machine: { fileName: '', sheets: [], sheetIndex: 0, mapping: null, result: null, error: '', busy: false }
};

const app = document.getElementById('app');
const monthLabel = document.getElementById('monthLabel');

/* ---------------------------------------------------------------- helpers */

function money(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' ج.م';
}
function moneyFine(n) {
  const v = Number(n) || 0;
  return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 }) + ' ج.م';
}
function num(n) { return (Number(n) || 0).toLocaleString('en-US'); }
function pad2(n) { return String(n).padStart(2, '0'); }
function fmtDate(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value ?? '');
  return `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;
}
function fmtDateTime(value) {
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value ?? '');
  return `${fmtDate(d)} — ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function displayDate(iso) {
  const [y, m, d] = String(iso).split('-');
  return `${Number(d)}/${Number(m)}/${y}`;
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
function clone(v) { return JSON.parse(JSON.stringify(v)); }

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { t.hidden = true; }, 3200);
}

function persist() {
  if (!store.saveData(state.data)) toast('مش قادر أحفظ في المتصفح');
}

function normalizeData(d) {
  const base = clone(seedData);
  const src = d && typeof d === 'object' ? d : base;
  return {
    settings: {
      companyName: 'شركتي',
      carryCap: 6,
      ...base.settings,
      ...(src.settings || {})
    },
    employees: (Array.isArray(src.employees) && src.employees.length ? src.employees : base.employees).map((e, i) => ({
      id: e.id || 'e' + (i + 1),
      name: String(e.name || '').trim(),
      start: e.start || '09:00',
      end: e.end || '17:00',
      salary: Number(e.salary) || 0,
      graceMin: Number(e.graceMin) || 0,
      annualDays: e.annualDays === undefined ? 21 : Number(e.annualDays) || 0,
      casualDays: e.casualDays === undefined ? 7 : Number(e.casualDays) || 0,
      code: e.code === undefined || e.code === null || e.code === '' ? String(i + 1).padStart(3, '0') : String(e.code),
      restDay: e.restDay === undefined || e.restDay === null || e.restDay === '' ? '' : String(Number(e.restDay)),
      carriedAnnual: Number(e.carriedAnnual) || 0,
      carriedCasual: Number(e.carriedCasual) || 0
    })),
    punches: Array.isArray(src.punches) ? src.punches.map((p) => ({
      employeeId: p.employeeId, date: p.date, in: p.in ?? '', out: p.out ?? '', note: p.note || ''
    })) : [],
    leaves: Array.isArray(src.leaves) ? src.leaves.map((l) => ({
      employeeId: l.employeeId, date: l.date, type: l.type || 'عارضة', note: l.note || ''
    })) : []
  };
}

/* ---------------------------------------------------------------- الشيت اليومي */

function buildDailySheet(data, iso) {
  const s = data.settings;
  const rows = [];
  for (const emp of data.employees) {
    const punch = data.punches.find((p) => p.employeeId === emp.id && p.date === iso);
    const leave = data.leaves.find((l) => l.employeeId === emp.id && l.date === iso);
    const d = dayInfo(emp, iso, punch, leave, s);
    if (d.kind === 'rest' || d.kind === 'upcoming') continue;
    rows.push({
      name: emp.name,
      in: d.inM !== null ? fmtTime(d.inM) : '',
      out: d.outM !== null ? fmtTime(d.outM) : '',
      hours: d.hours,
      lateMin: d.lateMin,
      otMin: d.otMin,
      status: d.status,
      deduction: d.deduction,
      overtimePay: d.overtimePay,
      net: round2(d.overtimePay - d.deduction),
      note: d.note
    });
  }
  return {
    id: 'daily-' + iso,
    kind: 'daily',
    date: iso,
    name: 'شيت يوم ' + displayDate(iso),
    rows,
    signature: JSON.stringify(rows)
  };
}

// أي يوم اتقفل (لحد «آخر يوم محسوب») بياخد شيت لوحده، ولو بياناته اتغيرت بيتحدّث.
async function syncDailySheets() {
  const s = state.data.settings;
  const total = daysInMonthOf(s.month);
  const last = Math.min(Number(s.lastComputedDay) || total, total);
  const existing = new Map((await store.listSheets()).map((x) => [x.id, x]));
  let created = 0;
  let updated = 0;

  for (let day = 1; day <= last; day++) {
    const sheet = buildDailySheet(state.data, isoDate(s.month, day));
    if (!sheet.rows.length) continue;
    const found = existing.get(sheet.id);
    if (!found) { await store.saveSheet(sheet); created++; }
    else if (found.signature !== sheet.signature) { await store.saveSheet(sheet); updated++; }
  }
  return { created, updated };
}

async function refreshSheets() {
  state.sheets = await store.listSheets();
  state.sheetCache.clear();
}

function sheetToCsv(sheet) {
  if (sheet.kind === 'snapshot') {
    const rows = [['الموظف', 'الراتب', 'أيام حضور', 'أيام غياب', 'دقايق تأخير', 'دقايق إضافي', 'خصومات', 'إضافي', 'الصافي']];
    for (const m of allEmployeesMonth(sheet.data)) {
      rows.push([
        m.employee.name, m.employee.salary, m.presentDays, m.absentDays, m.lateMin, m.otMin,
        m.totalDeduction.toFixed(2), m.overtimePay.toFixed(2), m.net.toFixed(2)
      ]);
    }
    return toCsv(rows);
  }
  const rows = [['التاريخ', 'الموظف', 'الحضور', 'الانصراف', 'الساعات', 'تأخير (دقايق)', 'إضافي (دقايق)', 'الحالة', 'خصم اليوم', 'إضافي اليوم', 'الصافي اليومي', 'ملاحظات']];
  for (const r of sheet.rows) {
    rows.push([sheet.date, r.name, r.in, r.out, r.hours, r.lateMin, r.otMin, r.status,
      r.deduction.toFixed(2), r.overtimePay.toFixed(2), r.net.toFixed(2), r.note]);
  }
  return toCsv(rows);
}

function toCsv(rows) {
  const cell = (v) => {
    const s = String(v ?? '');
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  return '\uFEFF' + rows.map((r) => r.map(cell).join(',')).join('\r\n');
}

function downloadText(filename, text, mime = 'text/csv;charset=utf-8') {
  const blob = new Blob([text], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

/* ---------------------------------------------------------------- routing */

function parseHash() {
  const h = decodeURIComponent(location.hash.replace(/^#\/?/, ''));
  const [seg, ...rest] = h.split('/');
  const arg = rest.join('/');
  if (seg === 'emp' && arg) { state.view = 'employee'; state.empId = arg; return; }
  if (seg === 'q') { state.view = 'home'; state.query = arg; return; }
  if (seg === 'print' && arg) { state.view = 'print'; state.printEmp = arg; return; }
  const known = ['home', 'month', 'data', 'leaves', 'dash', 'sheets', 'settings'];
  if (known.includes(seg)) { state.view = seg; return; }
  state.view = 'home';
}

function setHash() {
  let h = '#/' + state.view;
  if (state.view === 'employee' && state.empId) h = '#/emp/' + state.empId;
  if (state.view === 'home' && state.query) h = '#/q/' + encodeURIComponent(state.query);
  if (state.view === 'print' && state.printEmp) h = '#/print/' + state.printEmp;
  if (location.hash !== h) history.replaceState(null, '', h);
}

/* ---------------------------------------------------------------- views */

function render() {
  const s = state.data.settings;
  monthLabel.textContent = `${monthLabelAr(s.month)} — ${state.data.employees.length} موظفين — ${store.label}`;
  document.querySelectorAll('#tabs button').forEach((b) => {
    const map = { employee: 'home' };
    b.classList.toggle('active', b.dataset.view === (map[state.view] || state.view));
  });
  const views = {
    home: renderHome, employee: renderEmployee, month: renderMonth,
    data: renderData, leaves: renderLeaves, dash: renderDashboard,
    sheets: renderSheets, settings: renderSettings, print: renderPrint
  };
  app.innerHTML = (views[state.view] || renderHome)();
  setHash();
  if (state.view === 'home') {
    const inp = document.getElementById('searchInput');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  }
}

function renderHome() {
  const q = state.query;
  const matches = q ? findEmployeeByName(state.data, q) : state.data.employees;
  const cards = matches.map((emp) => {
    const m = employeeMonth(emp, state.data);
    const leaveCount = Object.values(m.leaveDays || {}).reduce((a, b) => a + b, 0);
    return `
      <button class="emp-card" data-emp="${esc(emp.id)}">
        <span class="emp-avatar">${esc(emp.name.slice(0, 1))}</span>
        <span class="emp-main">
          <strong>${esc(emp.name)}</strong>
          <small>${esc(emp.start)} → ${esc(emp.end)} · راتب ${money(emp.salary)} · صافي ${money(m.net)}</small>
        </span>
        <span class="emp-tags">
          <span class="tag ok">${num(m.presentDays)} حضور</span>
          ${m.absentDays ? `<span class="tag bad">${num(m.absentDays)} غياب</span>` : ''}
          ${m.lateMin ? `<span class="tag warn">${fmtDuration(m.lateMin)} تأخير</span>` : ''}
          ${leaveCount ? `<span class="tag info">${num(leaveCount)} إجازة</span>` : ''}
          ${absencePattern(state.data, emp, state.data.settings.month).repeat ? '<span class="tag bad">غياب متكرر</span>' : ''}
        </span>
      </button>`;
  }).join('');

  return `
  <section class="hero">
    <h2>دوّر على اسم الموظف</h2>
    <p>اكتب جزء من الاسم، وتشوف أيامه وغيابه وخصوماته بالتاريخ في الشهر كله.</p>
    <div class="searchbox">
      <input id="searchInput" type="search" value="${esc(q)}" placeholder="مثال: أحمد، منى، كريم…" autocomplete="off">
    </div>
    ${q && !matches.length ? '<p class="empty">مفيش موظف بالاسم ده. جرّب جزء من الاسم بس.</p>' : ''}
  </section>
  <section class="list">${cards || '<p class="empty">ضيف موظفين من صفحة «البيانات».</p>'}</section>
  ${q ? '' : renderMonthTable()}`;
}

function renderMonthTable() {
  const sums = allEmployeesMonth(state.data);
  const s = state.data.settings;
  return `
  <section class="card">
    <div class="card-head">
      <h3>ملخص ${esc(monthLabelAr(s.month))}</h3>
      <small>آخر يوم محسوب: ${num(s.lastComputedDay)}</small>
    </div>
    <div class="table-wrap">
      <table class="grid">
        <thead><tr>
          <th>الموظف</th><th>حضور</th><th>غياب</th><th>إجازات</th>
          <th>تأخير</th><th>إضافي</th><th>خصومات</th><th>فلوس الإضافي</th><th>الصافي</th>
        </tr></thead>
        <tbody>
          ${sums.map((m) => `
            <tr data-emp="${esc(m.employee.id)}" class="clickable">
              <td class="name">${esc(m.employee.name)}</td>
              <td>${num(m.presentDays)}</td>
              <td>${m.absentDays ? `<span class="badge bad">${num(m.absentDays)}</span>` : '0'}</td>
              <td>${num(Object.values(m.leaveDays || {}).reduce((a, b) => a + b, 0))}</td>
              <td>${m.lateMin ? fmtDuration(m.lateMin) : '—'}</td>
              <td>${m.otMin ? fmtDuration(m.otMin) : '—'}</td>
              <td class="neg">${m.totalDeduction ? money(m.totalDeduction) : '—'}</td>
              <td class="pos">${m.overtimePay ? money(m.overtimePay) : '—'}</td>
              <td class="net">${money(m.net)}</td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderEmployee() {
  const emp = state.data.employees.find((e) => e.id === state.empId);
  if (!emp) { state.view = 'home'; return renderHome(); }
  const m = employeeMonth(emp, state.data);
  const s = state.data.settings;
  const dailyRate = round2(emp.salary / s.daysInMonth);
  const minuteRate = dailyRate / (s.hoursPerDay * 60);

  const filters = [['all', 'كل الأيام'], ['absent', 'الغياب'], ['late', 'التأخير'], ['leave', 'الإجازات'], ['money', 'الخصومات']];

  const rows = m.days.filter((d) => {
    if (state.dayFilter === 'absent') return d.kind === 'absent';
    if (state.dayFilter === 'late') return d.lateMin > 0;
    if (state.dayFilter === 'leave') return d.kind === 'leave';
    if (state.dayFilter === 'money') return d.deduction > 0 || d.overtimePay > 0;
    return true;
  }).map((d) => `
    <tr class="row-${d.kind}">
      <td class="date">${d.day}/${s.month.split('-')[1]}</td>
      <td>${esc(WEEKDAYS_SHORT[d.dow])}</td>
      <td>${d.inM !== null ? fmtTime(d.inM) : '—'}</td>
      <td>${d.outM !== null ? fmtTime(d.outM) : '—'}</td>
      <td>${d.hours ? d.hours.toFixed(2) : '—'}</td>
      <td>${d.lateMin ? `<span class="badge warn">${num(d.lateMin)} د</span>` : '—'}</td>
      <td>${d.otMin ? `<span class="badge ok">${num(d.otMin)} د</span>` : '—'}</td>
      <td><span class="status st-${d.kind}">${esc(d.status)}</span></td>
      <td class="neg">${d.deduction ? money(d.deduction) : '—'}</td>
      <td class="pos">${d.overtimePay ? money(d.overtimePay) : '—'}</td>
      <td class="note">${esc(d.note)}</td>
    </tr>`).join('');

  const leaveRows = Object.entries(m.leaveDays || {}).map(([type, count]) => `
    <tr><td>${esc(type)}</td><td>${num(count)}</td>
    <td>${LEAVE_TYPES.find((t) => t.name === type)?.paid === false ? 'بيتخصم' : 'بدون خصم'}</td></tr>`).join('');

  return `
  <button class="back" id="backHome">← رجوع للبحث</button>
  <section class="emp-head">
    <div>
      <h2>${esc(emp.name)}</h2>
      <p class="sub">${esc(emp.start)} → ${esc(emp.end)} · سماحية ${num(emp.graceMin)} دقيقة · راتب ${money(emp.salary)}</p>
    </div>
    <div class="rates">
      <span>قيمة اليوم <b>${money(dailyRate)}</b></span>
      <span>قيمة الدقيقة <b>${moneyFine(minuteRate)}</b></span>
      <button class="btn small primary" data-print-emp="${esc(emp.id)}">كشف المرتب</button>
    </div>
  </section>

  <section class="kpis">
    <div class="kpi"><span>أيام حضور</span><b>${num(m.presentDays)}</b></div>
    <div class="kpi bad"><span>أيام غياب</span><b>${num(m.absentDays)}</b></div>
    <div class="kpi"><span>إجازات</span><b>${num(Object.values(m.leaveDays || {}).reduce((a, b) => a + b, 0))}</b></div>
    <div class="kpi warn"><span>دقايق تأخير</span><b>${num(m.lateMin)}</b></div>
    <div class="kpi ok"><span>دقايق إضافي</span><b>${num(m.otMin)}</b></div>
    <div class="kpi bad"><span>إجمالي الخصم</span><b>${money(m.totalDeduction)}</b></div>
    <div class="kpi ok"><span>فلوس الإضافي</span><b>${money(m.overtimePay)}</b></div>
    <div class="kpi net"><span>الصافي</span><b>${money(m.net)}</b></div>
  </section>

  <section class="card">
    <div class="card-head">
      <h3>الأيام بالتاريخ — ${esc(monthLabelAr(s.month))}</h3>
      <div class="chips">
        ${filters.map(([k, label]) => `<button class="chip ${state.dayFilter === k ? 'on' : ''}" data-filter="${k}">${label}</button>`).join('')}
      </div>
    </div>
    <div class="table-wrap">
      <table class="grid days">
        <thead><tr>
          <th>التاريخ</th><th>اليوم</th><th>الحضور</th><th>الانصراف</th><th>الساعات</th>
          <th>تأخير</th><th>إضافي</th><th>الحالة</th><th>خصم اليوم</th><th>إضافي اليوم</th><th>ملاحظات</th>
        </tr></thead>
        <tbody>${rows || '<tr><td colspan="11" class="empty">مفيش أيام مطابقة للفلتر ده.</td></tr>'}</tbody>
      </table>
    </div>
  </section>

  ${renderEmployeeLeaves(emp)}

  <section class="calc-note">
    <h4>الحساب بالتفصيل</h4>
    <p>قيمة اليوم = الراتب ÷ ${num(s.daysInMonth)} = <b>${money(dailyRate)}</b></p>
    <p>قيمة الدقيقة = قيمة اليوم ÷ (${num(s.hoursPerDay)} ساعة × 60) = <b>${moneyFine(minuteRate)}</b></p>
    <p>خصم التأخير = دقايق التأخير × قيمة الدقيقة · خصم الغياب = قيمة اليوم · الإضافي = الدقايق × قيمة الدقيقة × ${num(s.overtimeMultiplier)}</p>
    <p>الصافي = الراتب − الخصومات + الإضافي = <b>${money(m.net)}</b></p>
  </section>`;
}

function renderMonth() {
  return renderMonthTable() + `
  <section class="card">
    <div class="card-head"><h3>كل البصمات المسجلة</h3><small>${num(state.data.punches.length)} بصمة</small></div>
    <div class="table-wrap">
      <table class="grid">
        <thead><tr><th>التاريخ</th><th>الموظف</th><th>الحضور</th><th>الانصراف</th><th>ملاحظات</th></tr></thead>
        <tbody>
          ${state.data.punches.slice().sort((a, b) => a.date.localeCompare(b.date)).map((p) => {
            const emp = state.data.employees.find((e) => e.id === p.employeeId);
            return `<tr><td>${esc(p.date)}</td><td>${esc(emp ? emp.name : '—')}</td><td>${esc(p.in)}</td><td>${esc(p.out)}</td><td class="note">${esc(p.note)}</td></tr>`;
          }).join('') || '<tr><td colspan="5" class="empty">مفيش بصمات.</td></tr>'}
        </tbody>
      </table>
    </div>
  </section>`;
}

function renderData() {
  const s = state.data.settings;
  const year = yearOf(s.month);
  const rows = state.data.employees.map((e) => ({
    e,
    m: employeeMonth(e, state.data),
    b: leaveBalance(e, state.data, year)
  }));

  const restOptions = (cur) => `<option value="" ${cur === '' ? 'selected' : ''}>زي الحساب</option>`
    + WEEKDAYS_AR.map((n, i) =>
      `<option value="${i}" ${String(cur) === String(i) ? 'selected' : ''}>${esc(n)}</option>`).join('');

  return `
  <section class="card">
    <div class="card-head"><h3>الموظفين ومواعيدهم</h3><small>${esc(monthLabelAr(s.month))} — التأخير والغياب محسوبين للشهر ده</small></div>
    <div class="table-wrap">
      <table class="grid edit">
        <thead><tr>
          <th>الكود</th><th>الاسم</th><th>الحضور</th><th>الانصراف</th>
          <th>تأخير</th><th>غياب</th><th>راتب</th>
          <th>إجازة أسبوعية</th><th>إجازة عارضة</th><th>مرضي</th><th></th>
        </tr></thead>
        <tbody>
          ${rows.map(({ e, m, b }) => `
            <tr data-row="${esc(e.id)}">
              <td><input class="w-code" data-emp="${esc(e.id)}" data-emp-field="code" value="${esc(e.code || '')}"></td>
              <td><input data-emp="${esc(e.id)}" data-emp-field="name" value="${esc(e.name)}"></td>
              <td><input data-emp="${esc(e.id)}" data-emp-field="start" value="${esc(e.start)}" placeholder="09:00"></td>
              <td><input data-emp="${esc(e.id)}" data-emp-field="end" value="${esc(e.end)}" placeholder="17:00"></td>
              <td class="num">${m.lateMin ? fmtDuration(m.lateMin) : '—'}</td>
              <td class="num">${m.absentDays ? num(m.absentDays) + ' يوم' : '—'}</td>
              <td><input data-emp="${esc(e.id)}" data-emp-field="salary" type="number" step="1" value="${esc(e.salary)}"></td>
              <td><select data-emp="${esc(e.id)}" data-emp-field="restDay">${restOptions(e.restDay)}</select></td>
              <td>
                <input class="w-num" data-emp="${esc(e.id)}" data-emp-field="casualDays" type="number" step="1" value="${esc(e.casualDays)}">
                <small class="cell-note">متبقي ${num(b.casual.remaining)}</small>
              </td>
              <td class="num">${num(b.sick)} يوم</td>
              <td><button class="link danger" data-del-emp="${esc(e.id)}">امسح</button></td>
            </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="row-actions">
      <button class="btn" id="addEmp">+ ضيف موظف</button>
      <button class="btn primary" id="saveEmps">حفظ التعديلات</button>
    </div>
    <p class="hint">التأخير والغياب و«متبقي عارضة» و«مرضي» أرقام محسوبة من البصمات والإجازات — بتتغير لوحدها. اللي بتكتبه بنفسك: الكود، الاسم، المواعيد، الراتب، يوم الإجازة الأسبوعية (بيتضاف على أيام راحة الحساب)، ورصيد العارضة.</p>
  </section>

  <section class="card">
    <div class="card-head"><h3>إعدادات تانية لكل موظف</h3><small>بتتحفظ بنفس زرار الحفظ اللي فوق</small></div>
    <div class="table-wrap">
      <table class="grid edit">
        <thead><tr><th>الكود</th><th>الاسم</th><th>سماحية (دقايق)</th><th>إجازة سنوي (أيام)</th></tr></thead>
        <tbody>
          ${rows.map(({ e }) => `<tr>
            <td class="code-cell">${esc(e.code || '—')}</td>
            <td class="name">${esc(e.name)}</td>
            <td><input class="w-num" data-emp="${esc(e.id)}" data-emp-field="graceMin" type="number" step="1" value="${esc(e.graceMin)}"></td>
            <td><input class="w-num" data-emp="${esc(e.id)}" data-emp-field="annualDays" type="number" step="1" value="${esc(e.annualDays)}"></td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>
    <div class="row-actions"><button class="btn primary" id="saveEmps2">حفظ التعديلات</button></div>
    <p class="hint">السماحية: الدقايق المسموحة قبل ما التأخير يتحسب. إجازة سنوي: رصيد السنة لكل موظف.</p>
  </section>

  <section class="card">
    <div class="card-head"><h3>لزق بصمات</h3><small>سطر لكل بصمة</small></div>
    <p class="hint">الترتيب: <b>التاريخ، الاسم، الحضور، الانصراف</b> — بفاصلة أو Tab. مثال:<br>
    <code>2026-12-09, أحمد علي, 09:02, 17:10</code></p>
    <textarea id="punchPaste" rows="5" placeholder="2026-12-09, أحمد علي, 09:02, 17:10"></textarea>
    <div class="row-actions">
      <button class="btn primary" id="importPunches">ضيف البصمات</button>
      <span id="pasteResult" class="hint"></span>
    </div>
  </section>

  <section class="card">
    <div class="card-head"><h3>ارفع ملف الماكينة</h3><small>Excel أو CSV</small></div>
    <p class="hint">اختار ملف التصدير من ماكينة البصمة زي ما هو. الموقع بياخد أول بصمة في اليوم حضور وآخر بصمة انصراف، واللي في النص بينساه، وبيقولك لو فيه اسم مش في قائمة الموظفين. الأعمدة بتتعرّف لوحدها وتقدر تغيّرها.</p>
    <div class="row-actions">
      <label class="btn primary file">اختار ملف<input type="file" id="machineFile" accept=".xlsx,.xls,.csv,.txt" hidden></label>
      ${state.machine.busy ? '<span class="hint">بيقرا الملف…</span>' : ''}
      ${state.machine.fileName && !state.machine.busy ? `<span class="hint">${esc(state.machine.fileName)}</span>` : ''}
    </div>
    ${renderMachinePanel()}
  </section>

  <section class="card">
    <div class="card-head"><h3>الملف والنسخ</h3></div>
    <div class="row-actions">
      <button class="btn" id="exportJson">تصدير JSON</button>
      <label class="btn file">استيراد JSON<input type="file" id="importJson" accept=".json,application/json" hidden></label>
      <button class="btn" id="archiveNow">احفظ نسخة كاملة</button>
      <button class="btn danger" id="resetSeed">رجوع لبيانات المثال</button>
    </div>
    <p class="hint">الاستيراد بيستبدل كل البيانات الحالية. النسخ المحفوظة بتظهر في «الشيتات».</p>
  </section>`;
}

function renderCloudCard() {
  if (!store.cloudAvailable) return '';
  if (store.signedIn()) {
    return `
    <section class="card cloud on">
      <div class="card-head">
        <h3>الأرشيف على Firebase</h3>
        <small>متصل باسم ${esc(store.accountEmail())}</small>
      </div>
      <p class="hint">الشيتات بتتحفظ على السحابة وتفضل معاك على أي جهاز. بيانات الموظفين والبصمات بتفضل على المتصفح.</p>
      <div class="row-actions"><button class="btn" id="fbSignOut">خروج من الحساب</button></div>
    </section>`;
  }
  return `
  <section class="card cloud">
    <div class="card-head">
      <h3>الأرشيف على Firebase</h3>
      <small>اختياري — من غيره الشيتات بتتحفظ على المتصفح بس</small>
    </div>
    <p class="hint">سجّل دخول بحساب الأرشيف اللي عملته في Firebase، والشيتات هتترفع وتفضل محفوظة. كل حاجة تانية بتشتغل من غير دخول.</p>
    <div class="form-grid">
      <label>الإيميل<input id="fbEmail" type="email" dir="ltr" autocomplete="username"></label>
      <label>الباسورد<input id="fbPass" type="password" dir="ltr" autocomplete="current-password"></label>
    </div>
    <div class="row-actions">
      <button class="btn primary" id="fbSignIn">دخول</button>
      ${state.authMsg ? `<span class="auth-error">${esc(state.authMsg)}</span>` : ''}
    </div>
  </section>`;
}


/* ---------------------------------------------------------------- ملف الماكينة */

function columnOptions(rows, headerRow, selected, allowCombined) {
  const width = Math.max(...rows.slice(headerRow, headerRow + 3).map((r) => (r || []).length), 0);
  let opts = '';
  for (let c = 0; c < width; c++) {
    const head = (rows[headerRow] || [])[c];
    const sample = (rows[headerRow + 1] || [])[c];
    const label = `عمود ${c + 1}${head ? ' — ' + String(head).slice(0, 16) : ''}${sample !== undefined && sample !== '' ? ' (' + String(sample).slice(0, 12) + ')' : ''}`;
    opts += `<option value="${c}" ${Number(selected) === c ? 'selected' : ''}>${esc(label)}</option>`;
  }
  if (allowCombined) {
    opts += `<option value="combined" ${selected === 'combined' ? 'selected' : ''}>التاريخ والوقت في نفس العمود</option>`;
  }
  return opts;
}

function renderMachinePanel() {
  const m = state.machine;
  if (m.error) return `<p class="auth-error">${esc(m.error)}</p>`;
  if (!m.sheets.length || !m.mapping) return '';

  const sheet = m.sheets[m.sheetIndex] || m.sheets[0];
  const rows = sheet.rows;
  const map = m.mapping;
  const width = Math.max(...rows.slice(0, 6).map((r) => (r || []).length), 0);

  return `
  <div class="machine">
    ${m.sheets.length > 1 ? `
      <label class="m-label">الشيت
        <select id="mSheet">${m.sheets.map((sh, i) => `<option value="${i}" ${i === m.sheetIndex ? 'selected' : ''}>${esc(sh.name)}</option>`).join('')}</select>
      </label>` : ''}
    <div class="form-grid">
      <label>عمود الاسم<select id="mName">${columnOptions(rows, map.headerRow, map.nameCol, false)}</select></label>
      <label>عمود التاريخ<select id="mDate">${columnOptions(rows, map.headerRow, map.dateCol, false)}</select></label>
      <label>عمود الوقت<select id="mTime">${columnOptions(rows, map.headerRow, map.timeCol, true)}</select></label>
      <label>أول سطر بيانات<input type="number" id="mStart" value="${map.dataStart + 1}" min="1"></label>
    </div>
    <div class="table-wrap preview">
      <table class="grid">
        <tbody>${rows.slice(0, 5).map((r, ri) => `<tr class="${ri === map.headerRow ? 'head-row' : ''}">${
          Array.from({ length: width }, (_, ci) => `<td>${esc(r && r[ci] !== undefined ? String(r[ci]).slice(0, 18) : '')}</td>`).join('')
        }</tr>`).join('')}</tbody>
      </table>
    </div>
    <div class="row-actions">
      <button class="btn" id="machinePreview">حوّل واعرض البصمات</button>
    </div>
    ${m.result ? renderMachineResult(m.result) : ''}
  </div>`;
}

function renderMachineResult(r) {
  return `
  <div class="machine-result">
    <p>اتقرأ <b>${num(r.rowsRead)}</b> بصمة، وطلعوا <b>${num(r.days)}</b> يوم لـ <b>${num(new Set(r.punches.map((p) => p.employeeId)).size)}</b> موظف${r.rowsSkipped ? ` · ${num(r.rowsSkipped)} سطر اتفات (تاريخ أو وقت مش مفهوم)` : ''}.</p>
    ${r.unmatched.length ? `<p class="auth-error">أسماء مش في قائمة الموظفين ومش هتتضاف (${num(r.unmatched.reduce((a, x) => a + x.count, 0))} بصمة): ${r.unmatched.map((x) => `${esc(x.name)} (${num(x.count)})`).join(' · ')}</p>` : '<p class="hint">كل الأسماء موجودة في قائمة الموظفين.</p>'}
    ${r.punches.length ? `<div class="table-wrap preview"><table class="grid">
      <thead><tr><th>التاريخ</th><th>الموظف</th><th>حضور</th><th>انصراف</th><th>ملاحظات</th></tr></thead>
      <tbody>${r.punches.slice(0, 8).map((p) => {
        const emp = state.data.employees.find((e) => e.id === p.employeeId);
        return `<tr><td>${esc(displayDate(p.date))}</td><td>${esc(emp ? emp.name : '')}</td><td>${esc(p.in)}</td><td>${esc(p.out || '—')}</td><td class="note">${esc(p.note)}</td></tr>`;
      }).join('')}</tbody>
    </table></div>` : ''}
    <div class="row-actions">
      <button class="btn primary" id="machineApply" ${r.punches.length ? '' : 'disabled'}>ضيف ${num(r.punches.length)} بصمة للبصمة</button>
      <button class="btn" id="machineCancel">إلغاء</button>
    </div>
  </div>`;
}

function shiftMonthKey(month, delta) {
  const [y, m] = String(month).split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

// تقويم الشيتات: اليوم اللي ليه شيت عليه نقطة، والضغط عليه بيفتح شيطه.
function renderSheetsCalendar(month, byDate, selected) {
  const total = daysInMonthOf(month);
  const s = state.data.settings;
  const heads = WEEK_ORDER.map((d) => `<span class="cal-head">${WEEKDAYS_SHORT[d]}</span>`).join('');
  const offset = calendarOffset(isoDate(month, 1));

  let cells = '';
  let withSheet = 0;
  for (let i = 0; i < offset; i++) cells += '<span class="cal-cell blank"></span>';
  for (let d = 1; d <= total; d++) {
    const iso = isoDate(month, d);
    const sheet = byDate.get(iso);
    if (sheet) withSheet++;
    const cls = ['cal-cell'];
    if ((s.weekend || []).includes(weekdayOf(iso))) cls.push('rest');
    cls.push(sheet ? 'has-sheet' : 'no-sheet');
    if (iso === selected) cls.push('sel');
    const tip = sheet
      ? `${displayDate(iso)} — ${num(sheet.rows)} سطر`
      : `${displayDate(iso)} — مفيش شيت`;
    cells += `<button class="${cls.join(' ')}" data-pick-sheet-day="${iso}" title="${esc(tip)}">${d}${sheet ? '<i>•</i>' : ''}</button>`;
  }

  return `
  <div class="cal compact">
    <div class="cal-month">
      <button class="cal-nav" data-sheet-month="${shiftMonthKey(month, -1)}" title="الشهر اللي فات"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <span class="cal-title">${esc(monthLabelAr(month))}</span>
      <button class="cal-nav" data-sheet-month="${shiftMonthKey(month, 1)}" title="الشهر اللي جاي"><svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>
      <small>${withSheet ? num(withSheet) + ' يوم فيه شيت' : 'مفيش شيتات في الشهر ده'}</small>
    </div>
    <div class="cal-heads">${heads}</div>
    <div class="cal-grid">${cells}</div>
    <p class="hint cal-legend">اضغط على اليوم اللي عايز تشوف شيطه. الأيام اللي عليها نقطة ليها شيت محفوظ، والباقي لسه ما اتقفلش.</p>
  </div>`;
}

function scrollToDaySheet() {
  const el = document.getElementById('daySheet');
  if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderSheets() {
  const daily = state.sheets.filter((x) => x.kind === 'daily');
  const snaps = state.sheets.filter((x) => x.kind !== 'daily');
  const preview = state.sheetPreview;
  const byDate = new Map(daily.filter((x) => x.date).map((x) => [x.date, x]));
  const month = state.sheetMonth || state.data.settings.month;
  const day = state.sheetDay;
  const dayPreview = preview && preview.kind === 'daily' && day && preview.date === day ? preview : null;

  const row = (a) => `
    <div class="archive-item">
      <div class="a-main">
        <strong>${esc(a.name)}</strong>
        <small>${esc(fmtDateTime(a.savedAt))} · ${a.rows ? num(a.rows) + ' سطر' : 'نسخة كاملة'}</small>
      </div>
      <div class="a-actions">
        <button class="btn small" data-open-sheet="${esc(a.id)}">افتح</button>
        <button class="btn small" data-download-sheet="${esc(a.id)}">تحميل CSV</button>
        <button class="link danger" data-del-sheet="${esc(a.id)}">امسح</button>
      </div>
    </div>`;

  return `
  ${renderCloudCard()}
  <section class="card">
    <div class="card-head">
      <h3>شيتات الأيام</h3>
      <small>${daily.length ? num(daily.length) + ' شيت' : 'مفيش شيتات لسه'} · ${esc(store.label)}</small>
    </div>
    <p class="hint">كل يوم بيتقفل، الموقع بيعمل شيت اليوم لوحده ويحفظه. اختار اليوم من التقويم يفتحلك شيطه على طول.</p>
    ${renderSheetsCalendar(month, byDate, day)}
    ${day ? '' : '<p class="hint">لسه مختارتش يوم. اضغط على أي يوم في التقويم فوق.</p>'}
  </section>

  ${day
    ? `<div id="daySheet">${dayPreview
      ? renderSheetPreview(dayPreview)
      : `<section class="card">
          <div class="card-head"><h3>شيت يوم ${esc(displayDate(day))}</h3><small>مفيش شيت</small></div>
          <p class="empty">اليوم ده لسه ما اتقفلش أو مفيش فيه بصمات. الأيام اللي عليها نقطة في التقويم هي اللي ليها شيت محفوظ.</p>
        </section>`}</div>`
    : ''}

  <section class="card">
    <div class="card-head">
      <h3>كل الشيتات</h3>
      <small>${daily.length ? num(daily.length) + ' شيت' : 'مفيش'}</small>
    </div>
    ${daily.length ? `<div class="archive-list">${daily.map(row).join('')}</div>`
      : '<p class="empty">لسه مفيش شيتات. أي يوم لحد «آخر يوم محسوب» بيتعمل شيت له لوحده.</p>'}
  </section>

  <section class="card">
    <div class="card-head"><h3>نسخ كاملة محفوظة</h3><small>${snaps.length ? num(snaps.length) : 'مفيش'}</small></div>
    ${snaps.length ? `<div class="archive-list">${snaps.map(row).join('')}</div>`
      : '<p class="empty">من صفحة «البيانات» اضغط «احفظ نسخة كاملة».</p>'}
  </section>

  ${preview && preview.kind !== 'daily' ? renderSheetPreview(preview) : ''}`;
}

function renderSheetPreview(sheet) {
  if (sheet.kind === 'snapshot') {
    const d = normalizeData(sheet.data);
    const sums = allEmployeesMonth(d);
    return `
    <section class="card highlight">
      <div class="card-head">
        <h3>${esc(sheet.name)}</h3>
        <small>${esc(monthLabelAr(d.settings.month))} — معاينة</small>
      </div>
      <div class="table-wrap">
        <table class="grid">
          <thead><tr><th>الموظف</th><th>حضور</th><th>غياب</th><th>تأخير</th><th>خصومات</th><th>الصافي</th></tr></thead>
          <tbody>${sums.map((m) => `<tr>
            <td class="name">${esc(m.employee.name)}</td>
            <td>${num(m.presentDays)}</td>
            <td>${num(m.absentDays)}</td>
            <td>${m.lateMin ? fmtDuration(m.lateMin) : '—'}</td>
            <td class="neg">${money(m.totalDeduction)}</td>
            <td class="net">${money(m.net)}</td>
          </tr>`).join('')}</tbody>
        </table>
      </div>
      <div class="row-actions">
        <button class="btn primary" data-restore-sheet="${esc(sheet.id)}">استخدم البيانات دي</button>
        <button class="btn" id="closeSheet">اقفل المعاينة</button>
      </div>
    </section>`;
  }

  return `
  <section class="card highlight">
    <div class="card-head">
      <h3>${esc(sheet.name)}</h3>
      <small>${num(sheet.rows.length)} موظف</small>
    </div>
    <div class="table-wrap">
      <table class="grid">
        <thead><tr>
          <th>الموظف</th><th>الحضور</th><th>الانصراف</th><th>الساعات</th>
          <th>تأخير</th><th>إضافي</th><th>الحالة</th><th>خصم اليوم</th><th>إضافي اليوم</th><th>الصافي</th>
        </tr></thead>
        <tbody>${sheet.rows.map((r) => `<tr>
          <td class="name">${esc(r.name)}</td>
          <td>${esc(r.in || '—')}</td>
          <td>${esc(r.out || '—')}</td>
          <td>${r.hours ? r.hours.toFixed(2) : '—'}</td>
          <td>${r.lateMin ? num(r.lateMin) + ' د' : '—'}</td>
          <td>${r.otMin ? num(r.otMin) + ' د' : '—'}</td>
          <td><span class="status st-${r.status === 'غياب' ? 'absent' : (r.in ? 'present' : 'leave')}">${esc(r.status)}</span></td>
          <td class="neg">${r.deduction ? money(r.deduction) : '—'}</td>
          <td class="pos">${r.overtimePay ? money(r.overtimePay) : '—'}</td>
          <td class="net">${money(r.net)}</td>
        </tr>`).join('')}</tbody>
      </table>
    </div>
    <div class="row-actions">
      <button class="btn" data-download-sheet="${esc(sheet.id)}">تحميل CSV</button>
      <button class="btn" id="closeSheet">اقفل المعاينة</button>
    </div>
  </section>`;
}

function renderSettings() {
  const s = state.data.settings;
  const weekendNames = WEEKDAYS_AR.map((n, i) =>
    `<label class="check"><input type="checkbox" data-weekend="${i}" ${s.weekend.includes(i) ? 'checked' : ''}> ${esc(n)}</label>`).join('');
  return `
  <section class="card">
    <div class="card-head"><h3>إعدادات الحساب</h3></div>
    <div class="form-grid">
      <label>الشهر<input type="month" id="setMonth" value="${esc(s.month)}"></label>
      <label>أيام الشهر (لقيمة اليوم)<input type="number" id="setDays" value="${esc(s.daysInMonth)}" min="1" max="31"></label>
      <label>ساعات العمل في اليوم<input type="number" id="setHours" value="${esc(s.hoursPerDay)}" min="1" max="24"></label>
      <label>معامل الإضافي<input type="number" id="setOt" value="${esc(s.overtimeMultiplier)}" step="0.25" min="0"></label>
      <label>آخر يوم محسوب<input type="number" id="setLast" value="${esc(s.lastComputedDay)}" min="1" max="31"></label>
      <label>اسم الشركة (في كشف المرتب)<input id="setCompany" value="${esc(s.companyName || '')}" placeholder="شركتي"></label>
      <label>أقصى أيام ترحيل<input type="number" id="setCarry" value="${esc(s.carryCap ?? 6)}" min="0" max="30"></label>
    </div>
    <p class="hint">آخر يوم محسوب: الأيام اللي بعده بتتكتب «لسه» ومش بتتحسب غياب. في آخر الشهر بدّلها لآخر يوم.</p>
    <div class="form-grid weekend">${weekendNames}</div>
    <div class="row-actions"><button class="btn primary" id="saveSettings">حفظ الإعدادات</button></div>
  </section>

  <section class="card">
    <div class="card-head"><h3>ترحيل رصيد الإجازات</h3><small>من ${yearOf(state.data.settings.month) - 1} إلى ${yearOf(state.data.settings.month)}</small></div>
    <p class="hint">بيحسب المتبقي لكل موظف من السنة اللي فاتت ويرحّل منه لحد ${num(s.carryCap ?? 6)} أيام — القاعدة المتعارف عليها إن الترحيل بطلب كتابي وبحد أقصى 6 أيام. لو مفيش بيانات للسنة اللي فاتت مش هيرحّل حاجة.</p>
    <div class="row-actions">
      <button class="btn" id="carryForward">احسب الترحيل</button>
      ${state.carryReport ? `<span class="hint">${esc(state.carryReport)}</span>` : ''}
    </div>
  </section>`;
}


/* ---------------------------------------------------------------- الإجازات */

function yearOf(month) { return Number(String(month).slice(0, 4)); }
function dayOfWeek(iso) { return weekdayOf(iso); }

// تقويم الشهر: أيام الأسبوع فوق، واليوم بيتختار بضغطة.
function renderLeaveCalendar(month, selected, employeeId) {
  const total = daysInMonthOf(month);
  const s = state.data.settings;
  const heads = WEEK_ORDER.map((d) => `<span class="cal-head">${WEEKDAYS_SHORT[d]}</span>`).join('');
  const offset = calendarOffset(isoDate(month, 1));

  let cells = '';
  for (let i = 0; i < offset; i++) cells += '<span class="cal-cell blank"></span>';
  for (let d = 1; d <= total; d++) {
    const iso = isoDate(month, d);
    const w = dayOfWeek(iso);
    const isRest = (s.weekend || []).includes(w);
    const leave = employeeId
      ? state.data.leaves.find((l) => l.employeeId === employeeId && l.date === iso)
      : state.data.leaves.find((l) => l.date === iso);
    const cls = ['cal-cell'];
    if (isRest) cls.push('rest');
    if (leave) cls.push('has-leave');
    if (iso === selected) cls.push('sel');
    const label = leave ? esc(leave.type) : esc(WEEKDAYS_AR[w]);
    cells += `<button class="${cls.join(' ')}" data-pick-day="${iso}" title="${esc(displayDate(iso))} — ${label}">${d}${leave ? '<i>•</i>' : ''}</button>`;
  }

  return `
  <div class="cal">
    <div class="cal-month">${esc(monthLabelAr(month))}</div>
    <div class="cal-heads">${heads}</div>
    <div class="cal-grid">${cells}</div>
    <p class="hint cal-legend">اضغط على اليوم اللي عايز تسجّل فيه الإجازة. الأيام الرمادية أيام راحة، والنقطة معناها فيه إجازة مسجلة.</p>
  </div>`;
}

function renderLeaves() {
  const s = state.data.settings;
  const f = state.leaveForm;
  const year = yearOf(s.month);
  const emp = f.employeeId ? state.data.employees.find((e) => e.id === f.employeeId) : null;
  const bal = emp ? leaveBalance(emp, state.data, year) : null;
  const ready = Boolean(f.employeeId && f.type);

  const empOptions = `<option value="" ${f.employeeId ? '' : 'selected'}>كل الموظفين</option>`
    + state.data.employees.map((e) =>
      `<option value="${esc(e.id)}" ${e.id === f.employeeId ? 'selected' : ''}>${esc(e.name)}</option>`).join('');
  const typeOptions = `<option value="" ${f.type ? '' : 'selected'}>كل الأنواع</option>`
    + LEAVE_TYPES.map((t) =>
      `<option value="${esc(t.name)}" ${t.name === f.type ? 'selected' : ''}>${esc(t.name)}${t.paid ? '' : ' — بيتخصم'}</option>`).join('');

  return `
  <section class="card">
    <div class="card-head">
      <h3>${f.editingId ? 'تعديل إجازة' : 'سجّل إجازة'}</h3>
      <small>اختار اليوم من التقويم — مش محتاج تكتب تاريخ</small>
    </div>
    <div class="form-grid">
      <label>الموظف<select id="leaveEmp">${empOptions}</select></label>
      <label>نوع الإجازة<select id="leaveType">${typeOptions}</select></label>
      <label>ملاحظة<input id="leaveNote" value="${esc(f.note)}" placeholder="اختياري"></label>
    </div>
    ${emp ? renderLeaveCalendar(s.month, f.date, emp.id) : '<p class="empty">ضيف موظف الأول من صفحة «البيانات».</p>'}
    <div class="row-actions">
      <button class="btn primary" id="saveLeave" ${f.date && ready ? '' : 'disabled'}>${f.editingId ? 'احفظ التعديل' : 'سجّل الإجازة'}</button>
      ${f.date
        ? `<span class="hint">اليوم المختار: <b>${esc(displayDate(f.date))} — ${esc(WEEKDAYS_AR[dayOfWeek(f.date)])}</b></span>`
        : '<span class="hint">اختار يوم من التقويم الأول.</span>'}
      ${f.editingId ? '<button class="btn" id="cancelLeave">إلغاء</button>' : ''}
    </div>
    ${ready ? '' : '<p class="hint">اختار الموظف ونوع الإجازة الأول عشان تسجّل. القايمة والأرصدة تحت بتتغير على حسب اختيارك.</p>'}
    ${bal ? `<p class="hint">رصيد ${esc(emp.name)} سنة ${bal.year}: سنوي ${num(bal.annual.used)} من ${num(bal.annual.entitled)} (متبقي ${num(bal.annual.remaining)}) · عارضة ${num(bal.casual.used)} من ${num(bal.casual.entitled)} (متبقي ${num(bal.casual.remaining)})</p>` : ''}
  </section>
  ${renderAllLeaves(year, { employeeId: f.employeeId, type: f.type })}
  ${renderBalances(year, { employeeId: f.employeeId, type: f.type })}`;
}

function renderAllLeaves(year, filter = {}) {
  const empSel = filter.employeeId ? state.data.employees.find((e) => e.id === filter.employeeId) : null;
  const typeSel = filter.type || '';
  const rows = state.data.leaves
    .filter((l) => Number(String(l.date).slice(0, 4)) === year)
    .filter((l) => (empSel ? l.employeeId === empSel.id : true))
    .filter((l) => (typeSel ? l.type === typeSel : true))
    .sort((a, b) => b.date.localeCompare(a.date));

  const scope = [empSel ? empSel.name : 'كل الموظفين', typeSel || 'كل الأنواع'].join(' · ');

  return `
  <section class="card">
    <div class="card-head">
      <h3>الإجازات المسجلة ${year}</h3>
      <small>${esc(scope)} — ${rows.length ? num(rows.length) + ' إجازة' : 'مفيش'}</small>
    </div>
    ${rows.length ? `<div class="table-wrap">
      <table class="grid">
        <thead><tr><th>التاريخ</th><th>اليوم</th><th>الموظف</th><th>النوع</th><th>الخصم</th><th>ملاحظات</th><th></th></tr></thead>
        <tbody>${rows.map((l) => {
          const emp = state.data.employees.find((e) => e.id === l.employeeId);
          const paid = LEAVE_TYPES.find((t) => t.name === l.type)?.paid !== false;
          const inert = isInertLeave(state.data, l);
          return `<tr>
            <td>${esc(displayDate(l.date))}</td>
            <td>${esc(WEEKDAYS_SHORT[dayOfWeek(l.date)])}</td>
            <td class="name">${esc(emp ? emp.name : '—')}</td>
            <td><span class="status st-leave">${esc(l.type)}</span></td>
            <td>${inert ? '<span class="hint">حضر اليوم — مش محسوبة</span>' : (paid ? 'بدون خصم' : '<span class="neg">بيتخصم</span>')}</td>
            <td class="note">${esc(l.note)}</td>
            <td>
              <button class="link" data-edit-leave="${esc(l.employeeId)}|${esc(l.date)}">عدّل</button>
              <button class="link danger" data-del-leave="${esc(l.employeeId)}|${esc(l.date)}">امسح</button>
            </td>
          </tr>`;
        }).join('')}</tbody>
      </table>
    </div>` : `<p class="empty">مفيش إجازات ${esc(scope)} في ${year}. جرّب تغيّر الموظف أو النوع، أو اختار يوم من التقويم فوق وسجّلها.</p>`}
  </section>`;
}

function renderBalances(year, filter = {}) {
  const empSel = filter.employeeId ? state.data.employees.find((e) => e.id === filter.employeeId) : null;
  const typeSel = filter.type || '';

  if (empSel) {
    const b = leaveBalance(empSel, state.data, year);
    const one = (pack, label) => `
      <div class="kpi ${pack.remaining <= 0 ? 'bad' : ''}">
        <span>${esc(label)} متبقي</span>
        <b>${num(pack.remaining)}</b>
        <small>مستحق ${num(pack.total)}${pack.carried ? ` (منهم ${num(pack.carried)} مرحّل)` : ''} · مستخدم ${num(pack.used)}</small>
      </div>`;
    const showAnnual = !typeSel || typeSel === 'سنوية';
    const showCasual = !typeSel || typeSel === 'عارضة';

    return `
    <section class="card highlight">
      <div class="card-head">
        <h3>رصيد ${esc(empSel.name)} — ${year}</h3>
        <small>${esc(typeSel || 'كل الأنواع')}</small>
      </div>
      <div class="kpis leave-kpis">
        ${showAnnual ? one(b.annual, 'سنوي') : ''}
        ${showCasual ? one(b.casual, 'عارضة') : ''}
        ${!typeSel || typeSel === 'مرضية' ? `<div class="kpi"><span>مرضية</span><b>${num(b.sick)}</b><small>أيام مسجلة</small></div>` : ''}
        ${!typeSel || typeSel === 'بدون أجر' ? `<div class="kpi"><span>بدون أجر</span><b>${num(b.unpaid)}</b><small>أيام مسجلة</small></div>` : ''}
      </div>
    </section>`;
  }

  const hi = (t) => (typeSel === t ? 'class="hl"' : '');
  return `
  <section class="card">
    <div class="card-head">
      <h3>أرصدة الإجازات ${year}</h3>
      <small>${typeSel ? `العمود المختار: ${esc(typeSel)}` : 'كل الموظفين'}</small>
    </div>
    <div class="table-wrap">
      <table class="grid">
        <thead><tr>
          <th>الموظف</th>
          <th ${hi('سنوية')}>سنوي مستحق</th><th ${hi('سنوية')}>سنوي مستخدم</th><th ${hi('سنوية')}>سنوي متبقي</th>
          <th ${hi('عارضة')}>عارضة مستحق</th><th ${hi('عارضة')}>عارضة مستخدم</th><th ${hi('عارضة')}>عارضة متبقي</th>
          <th ${hi('مرضية')}>مرضية</th><th ${hi('بدون أجر')}>بدون أجر</th>
        </tr></thead>
        <tbody>${state.data.employees.map((e) => {
          const b = leaveBalance(e, state.data, year);
          const neg = (n) => (n < 0 ? 'class="neg"' : '');
          return `<tr>
            <td class="name">${esc(e.name)}</td>
            <td ${hi('سنوية')}>${num(b.annual.total)}</td><td ${hi('سنوية')}>${num(b.annual.used)}</td>
            <td ${hi('سنوية')} ${neg(b.annual.remaining)}>${num(b.annual.remaining)}</td>
            <td ${hi('عارضة')}>${num(b.casual.total)}</td><td ${hi('عارضة')}>${num(b.casual.used)}</td>
            <td ${hi('عارضة')} ${neg(b.casual.remaining)}>${num(b.casual.remaining)}</td>
            <td ${hi('مرضية')}>${num(b.sick)}</td><td ${hi('بدون أجر')}>${num(b.unpaid)}</td>
          </tr>`;
        }).join('')}</tbody>
      </table>
    </div>
  </section>`;
}

// القسم اللي في صفحة الموظف: الرصيد + إجازاته + زرار «موعد الإجازة».
function renderEmployeeLeaves(emp) {
  const year = yearOf(state.data.settings.month);
  const b = leaveBalance(emp, state.data, year);
  const rows = state.data.leaves
    .filter((l) => l.employeeId === emp.id && Number(String(l.date).slice(0, 4)) === year)
    .sort((a, c) => c.date.localeCompare(a.date));

  return `
  <section class="card">
    <div class="card-head">
      <h3>الإجازات والرصيد — ${year}</h3>
      <button class="btn small primary" data-new-leave="${esc(emp.id)}">+ موعد الإجازة</button>
    </div>
    <div class="kpis leave-kpis">
      <div class="kpi"><span>سنوي متبقي</span><b>${num(b.annual.remaining)}</b></div>
      <div class="kpi"><span>سنوي مستخدم</span><b>${num(b.annual.used)} من ${num(b.annual.entitled)}</b></div>
      <div class="kpi"><span>عارضة متبقي</span><b>${num(b.casual.remaining)}</b></div>
      <div class="kpi"><span>عارضة مستخدم</span><b>${num(b.casual.used)} من ${num(b.casual.entitled)}</b></div>
      <div class="kpi"><span>مرضية</span><b>${num(b.sick)}</b></div>
      <div class="kpi"><span>بدون أجر</span><b>${num(b.unpaid)}</b></div>
    </div>
    ${rows.length ? `<div class="table-wrap">
      <table class="grid">
        <thead><tr><th>التاريخ</th><th>اليوم</th><th>النوع</th><th>الخصم</th><th>ملاحظات</th><th></th></tr></thead>
        <tbody>${rows.map((l) => {
          const paid = LEAVE_TYPES.find((t) => t.name === l.type)?.paid !== false;
          const inert = isInertLeave(state.data, l);
          return `<tr>
            <td>${esc(displayDate(l.date))}</td>
            <td>${esc(WEEKDAYS_SHORT[dayOfWeek(l.date)])}</td>
            <td><span class="status st-leave">${esc(l.type)}</span></td>
            <td>${inert ? '<span class="hint">حضر اليوم — مش محسوبة</span>' : (paid ? 'بدون خصم' : '<span class="neg">بيتخصم</span>')}</td>
            <td class="note">${esc(l.note)}</td>
            <td>
              <button class="link" data-edit-leave="${esc(l.employeeId)}|${esc(l.date)}">عدّل</button>
              <button class="link danger" data-del-leave="${esc(l.employeeId)}|${esc(l.date)}">امسح</button>
            </td>
          </tr>`;
        }).join('')}</tbody>
      </table>
    </div>` : '<p class="hint">مفيش إجازات مسجلة للموظف ده السنة دي. اضغط «+ موعد الإجازة» واختار اليوم من التقويم.</p>'}
  </section>`;
}


/* ---------------------------------------------------------------- لوحة الأرقام */

function bar(value, max, cls = '') {
  const pct = max > 0 ? Math.round((value / max) * 100) : 0;
  return `<span class="bar ${cls}"><i style="width:${pct}%"></i></span>`;
}

function renderDashboard() {
  const s = state.data.settings;
  const sums = allEmployeesMonth(state.data);
  const totalNet = sums.reduce((a, m) => a + m.net, 0);
  const totalDed = sums.reduce((a, m) => a + m.totalDeduction, 0);
  const totalOt = sums.reduce((a, m) => a + m.otMin, 0);
  const totalLate = sums.reduce((a, m) => a + m.lateMin, 0);
  const totalAbsent = sums.reduce((a, m) => a + m.absentDays, 0);
  const totalOtMoney = sums.reduce((a, m) => a + m.overtimePay, 0);

  const lateTop = [...sums].sort((a, b) => b.lateMin - a.lateMin).filter((m) => m.lateMin > 0).slice(0, 5);
  const absentTop = [...sums].sort((a, b) => b.absentDays - a.absentDays).filter((m) => m.absentDays > 0).slice(0, 5);
  const otTop = [...sums].sort((a, b) => b.otMin - a.otMin).filter((m) => m.otMin > 0).slice(0, 5);
  const flags = sums
    .map((m) => ({ m, pat: absencePattern(state.data, m.employee, s.month) }))
    .filter((x) => x.pat.repeat)
    .sort((a, b) => b.pat.total - a.pat.total);

  const maxLate = lateTop.length ? lateTop[0].lateMin : 0;
  const maxAbsent = absentTop.length ? absentTop[0].absentDays : 0;
  const maxOt = otTop.length ? otTop[0].otMin : 0;

  return `
  <section class="kpis">
    <div class="kpi"><span>موظفين</span><b>${num(sums.length)}</b></div>
    <div class="kpi warn"><span>إجمالي التأخير</span><b>${fmtDuration(totalLate)}</b></div>
    <div class="kpi ok"><span>إجمالي الإضافي</span><b>${fmtDuration(totalOt)}</b></div>
    <div class="kpi bad"><span>إجمالي الغياب</span><b>${num(totalAbsent)} يوم</b></div>
    <div class="kpi bad"><span>إجمالي الخصومات</span><b>${money(totalDed)}</b></div>
    <div class="kpi ok"><span>فلوس الإضافي</span><b>${money(totalOtMoney)}</b></div>
    <div class="kpi net"><span>إجمالي الصافي</span><b>${money(totalNet)}</b></div>
  </section>

  <section class="card">
    <div class="card-head"><h3>أعلى تأخير — ${esc(monthLabelAr(s.month))}</h3><small>بالدقايق</small></div>
    ${lateTop.length ? `<div class="rank">${lateTop.map((m) => `
      <div class="rank-row">
        <span class="rank-name">${esc(m.employee.name)}</span>
        ${bar(m.lateMin, maxLate, 'warn')}
        <b>${num(m.lateMin)} د</b>
      </div>`).join('')}</div>` : '<p class="empty">مفيش تأخير الشهر ده.</p>'}
  </section>

  <section class="card">
    <div class="card-head"><h3>أكتر غياب</h3><small>أيام</small></div>
    ${absentTop.length ? `<div class="rank">${absentTop.map((m) => `
      <div class="rank-row">
        <span class="rank-name">${esc(m.employee.name)}</span>
        ${bar(m.absentDays, maxAbsent, 'bad')}
        <b>${num(m.absentDays)} يوم</b>
      </div>`).join('')}</div>` : '<p class="empty">مفيش غياب الشهر ده.</p>'}
  </section>

  <section class="card">
    <div class="card-head"><h3>أكتر إضافي</h3><small>بالدقايق</small></div>
    ${otTop.length ? `<div class="rank">${otTop.map((m) => `
      <div class="rank-row">
        <span class="rank-name">${esc(m.employee.name)}</span>
        ${bar(m.otMin, maxOt, 'ok')}
        <b>${fmtDuration(m.otMin)}</b>
      </div>`).join('')}</div>` : '<p class="empty">مفيش إضافي الشهر ده.</p>'}
  </section>

  <section class="card">
    <div class="card-head"><h3>غياب متكرر</h3><small>محتاج متابعة</small></div>
    ${flags.length ? `<div class="table-wrap"><table class="grid">
      <thead><tr><th>الموظف</th><th>أيام الغياب</th><th>أكتر يوم</th><th>التواريخ</th></tr></thead>
      <tbody>${flags.map(({ m, pat }) => `<tr>
        <td class="name">${esc(m.employee.name)}</td>
        <td><span class="badge bad">${num(pat.total)}</span></td>
        <td>${esc(pat.worstName)} <small>(${num(pat.worstCount)})</small></td>
        <td class="note">${pat.dates.map(displayDate).join(' · ')}</td>
      </tr>`).join('')}</tbody>
    </table></div>` : '<p class="empty">مفيش نمط غياب متكرر الشهر ده.</p>'}
  </section>`;
}

/* ---------------------------------------------------------------- كشف المرتب */

function employeeCsv(emp, m) {
  const rows = [['التاريخ', 'اليوم', 'الحضور', 'الانصراف', 'الساعات', 'تأخير (د)', 'إضافي (د)', 'الحالة', 'خصم اليوم', 'إضافي اليوم', 'ملاحظات']];
  for (const d of m.days) {
    if (d.kind === 'upcoming') continue;
    rows.push([d.date, d.dayName, d.inM !== null ? fmtTime(d.inM) : '', d.outM !== null ? fmtTime(d.outM) : '',
      d.hours || '', d.lateMin || '', d.otMin || '', d.status, d.deduction.toFixed(2), d.overtimePay.toFixed(2), d.note]);
  }
  rows.push([]);
  rows.push(['الصافي', m.net.toFixed(2), 'خصومات', m.totalDeduction.toFixed(2), 'إضافي', m.overtimePay.toFixed(2)]);
  return toCsv(rows);
}

function renderPrint() {
  const emp = state.data.employees.find((e) => e.id === state.printEmp);
  if (!emp) { state.view = 'home'; return renderHome(); }
  const s = state.data.settings;
  const m = employeeMonth(emp, state.data);
  const b = leaveBalance(emp, state.data, yearOf(s.month));

  return `
  <div class="print-bar">
    <button class="btn" id="printBack">← رجوع</button>
    <button class="btn primary" id="printNow">طباعة / حفظ PDF</button>
    <button class="btn" data-emp-csv="${esc(emp.id)}">تحميل CSV</button>
  </div>

  <section class="payslip">
    <header class="ps-head">
      <div>
        <h2>${esc(s.companyName || 'شركتي')}</h2>
        <p class="sub">كشف مرتب وحضور — ${esc(monthLabelAr(s.month))}</p>
      </div>
      <div class="ps-emp">
        <strong>${esc(emp.name)}</strong>
        <small>${esc(emp.start)} → ${esc(emp.end)} · سماحية ${num(emp.graceMin)} دقيقة</small>
      </div>
    </header>

    <table class="grid ps-table">
      <thead><tr>
        <th>التاريخ</th><th>اليوم</th><th>حضور</th><th>انصراف</th><th>ساعات</th>
        <th>تأخير</th><th>إضافي</th><th>الحالة</th><th>خصم</th><th>إضافي (فلوس)</th>
      </tr></thead>
      <tbody>
        ${m.days.filter((d) => d.kind !== 'upcoming').map((d) => `<tr class="row-${d.kind}">
          <td>${d.day}/${s.month.split('-')[1]}</td>
          <td>${esc(WEEKDAYS_SHORT[d.dow])}</td>
          <td>${d.inM !== null ? fmtTime(d.inM) : '—'}</td>
          <td>${d.outM !== null ? fmtTime(d.outM) : '—'}</td>
          <td>${d.hours ? d.hours.toFixed(2) : '—'}</td>
          <td>${d.lateMin || '—'}</td>
          <td>${d.otMin || '—'}</td>
          <td>${esc(d.status)}</td>
          <td>${d.deduction ? money(d.deduction) : '—'}</td>
          <td>${d.overtimePay ? money(d.overtimePay) : '—'}</td>
        </tr>`).join('')}
      </tbody>
    </table>

    <div class="ps-summary">
      <div class="ps-box">
        <h4>الحضور والإجازات</h4>
        <p>أيام حضور: <b>${num(m.presentDays)}</b></p>
        <p>أيام غياب: <b>${num(m.absentDays)}</b></p>
        <p>إجازات: <b>${num(Object.values(m.leaveDays || {}).reduce((a, x) => a + x, 0))}</b>${Object.keys(m.leaveDays || {}).length ? ` (${Object.entries(m.leaveDays).map(([k, v]) => `${esc(k)} ${v}`).join(' · ')})` : ''}</p>
        <p>رصيد الإجازات: سنوي ${num(b.annual.remaining)} · عارضة ${num(b.casual.remaining)}</p>
      </div>
      <div class="ps-box">
        <h4>المرتب</h4>
        <p>الراتب الأساسي: <b>${money(emp.salary)}</b></p>
        <p>خصم الغياب: ${money(m.absenceDeduction)}</p>
        <p>خصم التأخير: ${money(m.lateDeduction)}</p>
        ${m.unpaidLeaveDeduction ? `<p>خصم إجازة بدون أجر: ${money(m.unpaidLeaveDeduction)}</p>` : ''}
        <p>إضافي: ${money(m.overtimePay)}</p>
        <p class="ps-net">الصافي: <b>${money(m.net)}</b></p>
      </div>
    </div>

    <footer class="ps-foot">
      <div>توقيع الموظف: ..........................</div>
      <div>توقيع الإدارة: ..........................</div>
    </footer>
  </section>`;
}

/* ---------------------------------------------------------------- events */

document.getElementById('tabs').addEventListener('click', (ev) => {
  const btn = ev.target.closest('button[data-view]');
  if (!btn) return;
  state.view = btn.dataset.view;
  state.query = '';
  state.sheetPreview = null;
  state.authMsg = '';
  render();
});

window.addEventListener('hashchange', () => { parseHash(); render(); });

app.addEventListener('input', (ev) => {
  if (ev.target.id === 'searchInput') {
    state.query = ev.target.value;
    const pos = ev.target.selectionStart;
    render();
    const again = document.getElementById('searchInput');
    if (again) { again.focus(); again.setSelectionRange(pos, pos); }
  }
});

async function afterSheetsChanged() {
  try {
    const r = await syncDailySheets();
    await refreshSheets();
    return r;
  } catch (err) {
    state.authMsg = err.message;
    await refreshSheets().catch(() => {});
    return { created: 0, updated: 0 };
  }
}

app.addEventListener('click', async (ev) => {
  const empBtn = ev.target.closest('[data-emp]');
  if (empBtn) {
    state.empId = empBtn.dataset.emp;
    state.view = 'employee';
    state.dayFilter = 'all';
    render();
    return;
  }
  if (ev.target.id === 'backHome') { state.view = 'home'; state.query = ''; render(); return; }

  const chip = ev.target.closest('[data-filter]');
  if (chip) { state.dayFilter = chip.dataset.filter; render(); return; }

  /* -------- كشف المرتب */
  const printBtn = ev.target.closest('[data-print-emp]');
  if (printBtn) {
    state.printEmp = printBtn.dataset.printEmp;
    state.view = 'print';
    render();
    return;
  }
  if (ev.target.id === 'printBack') {
    state.view = state.printEmp ? 'employee' : 'home';
    state.empId = state.printEmp;
    render();
    return;
  }
  if (ev.target.id === 'printNow') { window.print(); return; }
  const empCsvBtn = ev.target.closest('[data-emp-csv]');
  if (empCsvBtn) {
    const emp = state.data.employees.find((e) => e.id === empCsvBtn.dataset.empCsv);
    if (emp) downloadText(`kashf-${emp.name}-${state.data.settings.month}.csv`, employeeCsv(emp, employeeMonth(emp, state.data)));
    return;
  }

  if (ev.target.id === 'carryForward') {
    const s2 = state.data.settings;
    const year = yearOf(s2.month);
    const plan = carryForwardPlan(state.data, year, s2.carryCap ?? 6);
    let moved = 0;
    for (const row of plan) {
      row.employee.carriedAnnual = row.annual;
      row.employee.carriedCasual = row.casual;
      if (row.annual || row.casual) moved++;
    }
    persist();
    const anyPrev = plan.some((r) => r.hasPrevData);
    state.carryReport = anyPrev
      ? `اترحّل لـ ${moved} موظف من ${year - 1}: ${plan.filter((r) => r.annual || r.casual).map((r) => `${r.employee.name} ${r.annual}/${r.casual}`).join(' · ') || 'مفيش أيام متبقية'}`
      : `مفيش بيانات مسجلة لسنة ${year - 1}، فمافيش حاجة اترحلت.`;
    render();
    return;
  }

  /* -------- الإجازات */
  const pick = ev.target.closest('[data-pick-day]');
  if (pick) { state.leaveForm.date = pick.dataset.pickDay; render(); return; }

  const newLeave = ev.target.closest('[data-new-leave]');
  if (newLeave) {
    state.leaveForm = { employeeId: newLeave.dataset.newLeave, date: '', type: 'عارضة', note: '', editingId: null };
    state.view = 'leaves';
    render();
    return;
  }

  const editLeave = ev.target.closest('[data-edit-leave]');
  if (editLeave) {
    const [employeeId, date] = editLeave.dataset.editLeave.split('|');
    const found = state.data.leaves.find((x) => x.employeeId === employeeId && x.date === date);
    if (found) {
      state.leaveForm = { employeeId, date, type: found.type, note: found.note || '', editingId: `${employeeId}|${date}` };
      state.view = 'leaves';
      render();
    }
    return;
  }

  const delLeave = ev.target.closest('[data-del-leave]');
  if (delLeave) {
    const [employeeId, date] = delLeave.dataset.delLeave.split('|');
    state.data.leaves = state.data.leaves.filter((x) => !(x.employeeId === employeeId && x.date === date));
    persist();
    await afterSheetsChanged();
    render();
    toast('الإجازة اتمسحت');
    return;
  }

  /* -------- ملف الماكينة */
  if (ev.target.id === 'machinePreview') {
    const m = state.machine;
    const rows = (m.sheets[m.sheetIndex] || m.sheets[0]).rows;
    state.machine.result = buildPunches(rows, m.mapping, state.data.employees,
      (name) => findEmployeeByName(state.data, name)[0] || null);
    render();
    return;
  }

  if (ev.target.id === 'machineApply') {
    const res = state.machine.result;
    if (!res) return;
    for (const p of res.punches) {
      const at = state.data.punches.findIndex((x) => x.employeeId === p.employeeId && x.date === p.date);
      if (at >= 0) state.data.punches[at] = p; else state.data.punches.push(p);
    }
    persist();
    const r = await afterSheetsChanged();
    const added = res.punches.length;
    state.machine = { fileName: '', sheets: [], sheetIndex: 0, mapping: null, result: null, error: '', busy: false };
    render();
    toast(`اتضاف ${added} يوم للبصمة${r.updated ? ' — وشيتات الأيام اتحدّثت' : ''}`);
    return;
  }

  if (ev.target.id === 'machineCancel') {
    state.machine = { fileName: '', sheets: [], sheetIndex: 0, mapping: null, result: null, error: '', busy: false };
    render();
    return;
  }

  if (ev.target.id === 'cancelLeave') {
    state.leaveForm = { ...state.leaveForm, editingId: null, date: '', note: '' };
    render();
    return;
  }

  if (ev.target.id === 'saveLeave') { await saveLeave(); return; }

  /* -------- Firebase login */
  if (ev.target.id === 'fbSignIn') {
    const email = document.getElementById('fbEmail').value.trim();
    const pass = document.getElementById('fbPass').value;
    if (!email || !pass) { state.authMsg = 'اكتب الإيميل والباسورد.'; render(); return; }
    state.authMsg = 'بيدخل…';
    render();
    try {
      await store.signIn(email, pass);
      const moved = await store.migrateLocalSheets();
      const r = await syncDailySheets();
      await refreshSheets();
      state.authMsg = '';
      render();
      const bits = ['اتصلنا بـ Firebase'];
      if (moved) bits.push(`رفعنا ${moved} شيت من المتصفح`);
      if (r.created) bits.push(`${r.created} شيت جديد`);
      toast(bits.join(' — '));
    } catch (err) {
      state.authMsg = err.message;
      render();
    }
    return;
  }

  if (ev.target.id === 'fbSignOut') {
    store.signOut();
    state.sheetPreview = null;
    state.authMsg = '';
    await refreshSheets().catch(() => {});
    render();
    toast('خرجت من حساب Firebase');
    return;
  }

  /* -------- employees */
  const del = ev.target.closest('[data-del-emp]');
  if (del) {
    const id = del.dataset.delEmp;
    state.data.employees = state.data.employees.filter((e) => e.id !== id);
    state.data.punches = state.data.punches.filter((p) => p.employeeId !== id);
    state.data.leaves = state.data.leaves.filter((l) => l.employeeId !== id);
    persist();
    await afterSheetsChanged();
    render();
    toast('الموظف اتمسح');
    return;
  }

  if (ev.target.id === 'addEmp') {
    const used = state.data.employees.map((e) => Number(e.code)).filter((n) => Number.isFinite(n));
    const nextCode = String((used.length ? Math.max(...used) : state.data.employees.length) + 1).padStart(3, '0');
    state.data.employees.push({
      id: 'e' + Date.now().toString(36), code: nextCode, name: 'موظف جديد', start: '09:00', end: '17:00',
      salary: 5000, graceMin: 0, annualDays: 21, casualDays: 7, restDay: ''
    });
    persist(); render(); return;
  }

  if (ev.target.id === 'saveEmps' || ev.target.id === 'saveEmps2') {
    const numeric = ['salary', 'graceMin', 'annualDays', 'casualDays'];
    app.querySelectorAll('[data-emp-field]').forEach((inp) => {
      const emp = state.data.employees.find((e) => e.id === inp.dataset.emp);
      if (!emp) return;
      const f = inp.dataset.empField;
      emp[f] = numeric.includes(f) ? Number(inp.value) || 0 : String(inp.value).trim();
    });
    persist();
    await afterSheetsChanged();
    render();
    toast('اتحفظ');
    return;
  }

  if (ev.target.id === 'importPunches') {
    const res = importPunchText(document.getElementById('punchPaste').value);
    document.getElementById('pasteResult').textContent = res.message;
    if (res.added) {
      persist();
      const r = await afterSheetsChanged();
      render();
      toast(res.message + (r.updated ? ' — وشيت اليوم اتحدّث' : ''));
    }
    return;
  }

  if (ev.target.id === 'exportJson') {
    downloadText(`attendance-${state.data.settings.month}.json`, JSON.stringify(state.data, null, 2), 'application/json');
    return;
  }

  if (ev.target.id === 'archiveNow') {
    try {
      await store.saveSheet({
        kind: 'snapshot',
        name: `نسخة ${monthLabelAr(state.data.settings.month)} — ${fmtDate(new Date())}`,
        date: state.data.settings.month + '-01',
        data: clone(state.data)
      });
      await refreshSheets();
      state.sheetPreview = null;
      state.view = 'sheets';
      render();
      toast('اتحفظت نسخة كاملة');
    } catch (err) {
      toast(err.message);
    }
    return;
  }

  if (ev.target.id === 'resetSeed') {
    state.data = clone(seedData);
    persist();
    await afterSheetsChanged();
    render();
    toast('رجعت لبيانات المثال');
    return;
  }

  /* -------- sheets */
  const pickSheetDay = ev.target.closest('[data-pick-sheet-day]');
  if (pickSheetDay) {
    const iso = pickSheetDay.dataset.pickSheetDay;
    state.sheetDay = iso;
    state.sheetMonth = iso.slice(0, 7);
    state.sheetPreview = null;
    const meta = state.sheets.find((x) => x.kind === 'daily' && x.date === iso);
    if (meta) {
      try {
        let sheet = state.sheetCache.get(meta.id);
        if (!sheet) { sheet = await store.getSheet(meta.id); if (sheet) state.sheetCache.set(meta.id, sheet); }
        state.sheetPreview = sheet || null;
        if (!sheet) toast('الشيت مش موجود');
      } catch (err) { toast(err.message); }
    }
    render();
    scrollToDaySheet();
    return;
  }

  const sheetMonthBtn = ev.target.closest('[data-sheet-month]');
  if (sheetMonthBtn) {
    state.sheetMonth = sheetMonthBtn.dataset.sheetMonth;
    if (state.sheetDay && state.sheetDay.slice(0, 7) !== state.sheetMonth) {
      state.sheetDay = null;
      state.sheetPreview = null;
    }
    render();
    return;
  }

  const openS = ev.target.closest('[data-open-sheet]');
  if (openS) {
    const id = openS.dataset.openSheet;
    try {
      let sheet = state.sheetCache.get(id);
      if (!sheet) { sheet = await store.getSheet(id); if (sheet) state.sheetCache.set(id, sheet); }
      state.sheetPreview = sheet || null;
      if (sheet && sheet.kind === 'daily' && sheet.date) {
        state.sheetDay = sheet.date;
        state.sheetMonth = sheet.date.slice(0, 7);
      }
      if (!sheet) toast('الشيت مش موجود');
      render();
      if (sheet && sheet.kind === 'daily') scrollToDaySheet();
    } catch (err) { toast(err.message); }
    return;
  }

  const dl = ev.target.closest('[data-download-sheet]');
  if (dl) {
    const id = dl.dataset.downloadSheet;
    try {
      let sheet = state.sheetCache.get(id);
      if (!sheet) { sheet = await store.getSheet(id); if (sheet) state.sheetCache.set(id, sheet); }
      if (sheet) downloadText(`${sheet.id}.csv`, sheetToCsv(sheet));
    } catch (err) { toast(err.message); }
    return;
  }

  const delS = ev.target.closest('[data-del-sheet]');
  if (delS) {
    try {
      await store.removeSheet(delS.dataset.delSheet);
      state.sheetPreview = null;
      await refreshSheets();
      render();
      toast('الشيت اتمسح');
    } catch (err) { toast(err.message); }
    return;
  }

  const restore = ev.target.closest('[data-restore-sheet]');
  if (restore) {
    try {
      let sheet = state.sheetCache.get(restore.dataset.restoreSheet);
      if (!sheet) sheet = await store.getSheet(restore.dataset.restoreSheet);
      if (sheet && sheet.data) {
        state.data = normalizeData(sheet.data);
        persist();
        state.sheetPreview = null;
        state.view = 'home';
        render();
        toast('البيانات اتحمّلت');
      }
    } catch (err) { toast(err.message); }
    return;
  }

  if (ev.target.id === 'closeSheet') {
    state.sheetPreview = null;
    state.sheetDay = null;
    render();
    return;
  }

  if (ev.target.id === 'saveSettings') {
    const s = state.data.settings;
    const month = document.getElementById('setMonth').value;
    if (/^\d{4}-\d{2}$/.test(month)) s.month = month;
    s.daysInMonth = Number(document.getElementById('setDays').value) || 30;
    s.hoursPerDay = Number(document.getElementById('setHours').value) || 8;
    s.overtimeMultiplier = Number(document.getElementById('setOt').value) || 1;
    s.lastComputedDay = Number(document.getElementById('setLast').value) || daysInMonthOf(s.month);
    s.weekend = [...app.querySelectorAll('[data-weekend]')].filter((c) => c.checked).map((c) => Number(c.dataset.weekend));
    const comp = document.getElementById('setCompany');
    if (comp) s.companyName = comp.value.trim();
    const carry = document.getElementById('setCarry');
    if (carry) s.carryCap = Number(carry.value) || 0;
    persist();
    const r = await afterSheetsChanged();
    render();
    toast(`الإعدادات اتحفظت${r.created ? ` — ${r.created} شيت يوم جديد` : ''}`);
    return;
  }
});

app.addEventListener('change', (ev) => {
  if (ev.target.id === 'importJson') {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        if (!parsed || !Array.isArray(parsed.employees)) throw new Error('الملف مش فيه قايمة موظفين');
        state.data = normalizeData(parsed);
        persist();
        await afterSheetsChanged();
        state.view = 'home';
        render();
        toast('البيانات اتحمّلت من الملف');
      } catch (err) {
        toast('الملف مش مفهوم: ' + err.message);
      }
    };
    reader.readAsText(file);
  }
});

async function saveLeave() {
  const f = state.leaveForm;
  const empSel = document.getElementById('leaveEmp');
  const typeSel = document.getElementById('leaveType');
  const noteEl = document.getElementById('leaveNote');
  const employeeId = empSel ? empSel.value : f.employeeId;
  const type = typeSel ? typeSel.value : f.type;
  const note = noteEl ? noteEl.value.trim() : '';
  if (!employeeId) { toast('اختار الموظف الأول.'); return; }
  if (!type) { toast('اختار نوع الإجازة.'); return; }
  if (!f.date) { toast('اختار يوم من التقويم.'); return; }

  if (f.editingId) {
    const [oldEmp, oldDate] = f.editingId.split('|');
    state.data.leaves = state.data.leaves.filter((x) => !(x.employeeId === oldEmp && x.date === oldDate));
  }
  state.data.leaves = state.data.leaves.filter((x) => !(x.employeeId === employeeId && x.date === f.date));
  state.data.leaves.push({ employeeId, date: f.date, type, note });

  persist();
  const r = await afterSheetsChanged();
  const emp = state.data.employees.find((e) => e.id === employeeId);
  state.leaveForm = { employeeId, date: '', type, note: '', editingId: null };
  render();
  toast(`اتسجلت إجازة ${type} لـ ${emp ? emp.name : ''} يوم ${displayDate(f.date)}${r.updated ? ' — وشيت اليوم اتحدّث' : ''}`);
}

app.addEventListener('change', async (ev) => {
  if (ev.target.id === 'machineFile') {
    const file = ev.target.files && ev.target.files[0];
    if (!file) return;
    state.machine = { fileName: file.name, sheets: [], sheetIndex: 0, mapping: null, result: null, error: '', busy: true };
    render();
    try {
      const buf = await file.arrayBuffer();
      const sheets = await parseWorkbook(buf, file.name);
      if (!sheets.length) throw new Error('الملف فاضي أو مفيش فيه بيانات');
      state.machine = {
        fileName: file.name, sheets, sheetIndex: 0,
        mapping: guessMapping(sheets[0].rows), result: null, error: '', busy: false
      };
    } catch (err) {
      state.machine = { fileName: file.name, sheets: [], sheetIndex: 0, mapping: null, result: null, error: err.message, busy: false };
    }
    render();
    return;
  }

  if (ev.target.id === 'mSheet') {
    const i = Number(ev.target.value);
    state.machine.sheetIndex = i;
    state.machine.mapping = guessMapping(state.machine.sheets[i].rows);
    state.machine.result = null;
    render();
    return;
  }
  if (ev.target.id === 'mName' || ev.target.id === 'mDate' || ev.target.id === 'mTime') {
    const key = ev.target.id === 'mName' ? 'nameCol' : (ev.target.id === 'mDate' ? 'dateCol' : 'timeCol');
    state.machine.mapping[key] = ev.target.value === 'combined' ? 'combined' : Number(ev.target.value);
    state.machine.result = null;
    render();
    return;
  }
  if (ev.target.id === 'mStart') {
    state.machine.mapping.dataStart = Math.max(0, (Number(ev.target.value) || 1) - 1);
    state.machine.result = null;
    render();
    return;
  }

  if (ev.target.id === 'leaveEmp') {
    state.leaveForm.employeeId = ev.target.value;
    state.leaveForm.date = '';
    render();
    return;
  }
  if (ev.target.id === 'leaveType') {
    state.leaveForm.type = ev.target.value;
    render();
  }
});

/* ---------------------------------------------------------------- paste */

function importPunchText(text) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return { added: 0, message: 'مفيش سطور.' };
  const byName = new Map(state.data.employees.map((e) => [e.name.trim(), e]));
  const added = [];
  const problems = [];

  lines.forEach((line, idx) => {
    const parts = line.split(/\t|,|;/).map((p) => p.trim());
    if (parts.length < 2) { problems.push(`سطر ${idx + 1}: ناقص`); return; }
    const [dateRaw, nameRaw, inRaw, outRaw] = parts;
    const date = normalizeDate(dateRaw);
    if (!date) { problems.push(`سطر ${idx + 1}: التاريخ «${dateRaw}» مش مفهوم`); return; }
    const emp = byName.get(nameRaw) || findEmployeeByName(state.data, nameRaw)[0];
    if (!emp) { problems.push(`سطر ${idx + 1}: «${nameRaw}» مش في قايمة الموظفين`); return; }
    const inT = inRaw ? parseTime(inRaw) : null;
    const outT = outRaw ? parseTime(outRaw) : null;
    if (inRaw && inT === null) { problems.push(`سطر ${idx + 1}: وقت الحضور «${inRaw}» مش مفهوم`); return; }
    if (outRaw && outT === null) { problems.push(`سطر ${idx + 1}: وقت الانصراف «${outRaw}» مش مفهوم`); return; }
    const rec = { employeeId: emp.id, date, in: inT !== null ? fmtTime(inT) : '', out: outT !== null ? fmtTime(outT) : '', note: '' };
    const at = state.data.punches.findIndex((p) => p.employeeId === emp.id && p.date === date);
    if (at >= 0) state.data.punches[at] = rec; else state.data.punches.push(rec);
    added.push(emp.name);
  });

  let message = added.length ? `اتضاف ${added.length} بصمة` : 'مافيش حاجة اتضافت';
  if (problems.length) message += ` — ${problems.length} سطر فيه مشكلة: ${problems.slice(0, 3).join(' · ')}`;
  return { added: added.length, message };
}

function normalizeDate(raw) {
  const s = String(raw || '').trim();
  let m = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (m) return `${m[1]}-${pad2(m[2])}-${pad2(m[3])}`;
  m = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (m) return `${m[3]}-${pad2(m[2])}-${pad2(m[1])}`;
  return null;
}

/* ---------------------------------------------------------------- boot */

async function boot() {
  const saved = store.loadData();
  state.data = normalizeData(saved);
  if (!saved) persist();
  parseHash();
  render();
  try {
    await syncDailySheets();
    await refreshSheets();
  } catch (err) {
    state.authMsg = err.message;
  }
  render();
}

boot();
