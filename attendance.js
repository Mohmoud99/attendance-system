// حساب الحضور والغياب والإجازات والفلوس — نفس قواعد شيت الإكسل.
// الملف ده مافيهوش أي حاجة عن الشاشة: بياخد بيانات ويرجّع أرقام.

export const LEAVE_TYPES = [
  { name: 'عارضة', paid: true },
  { name: 'سنوية', paid: true },
  { name: 'مرضية', paid: true },
  { name: 'بدون أجر', paid: false }
];

export const WEEKDAYS_AR = ['الأحد', 'الاتنين', 'التلات', 'الأربع', 'الخميس', 'الجمعة', 'السبت'];

export const WEEKDAYS_SHORT = ['حد', 'اتنين', 'تلات', 'أربع', 'خميس', 'جمعة', 'سبت'];

// "09:05" أو "9.05" أو "9" → دقايق من أول اليوم. أي حاجة مش مفهومة ترجع null.
export function parseTime(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const s = String(value).trim();
  if (!s) return null;
  let m = s.match(/^(\d{1,2})[:.](\d{1,2})$/);
  if (m) {
    const h = Number(m[1]);
    const mm = Number(m[2]);
    if (h > 23 || mm > 59) return null;
    return h * 60 + mm;
  }
  m = s.match(/^(\d{1,2})$/);
  if (m) {
    const h = Number(m[1]);
    if (h > 23) return null;
    return h * 60;
  }
  return null;
}

export function fmtTime(mins) {
  if (mins === null || mins === undefined) return '—';
  const v = ((Math.round(mins) % 1440) + 1440) % 1440;
  const h = Math.floor(v / 60);
  const m = v % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function fmtDuration(mins) {
  if (!mins) return '—';
  const h = Math.floor(mins / 60);
  const m = Math.round(mins % 60);
  if (h && m) return `${h} س ${m} د`;
  if (h) return `${h} ساعة`;
  return `${m} دقيقة`;
}

export function round2(n) {
  return Math.round((Number(n) + Number.EPSILON) * 100) / 100;
}

export function isoDate(month, day) {
  return `${month}-${String(day).padStart(2, '0')}`;
}

// 0 = الأحد ... 6 = السبت. بنحسب بـ UTC عشان النتيجة ماتتغيرش حسب توقيت الجهاز.
export function weekdayOf(iso) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}

export function daysInMonthOf(month) {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function monthLabelAr(month) {
  const names = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو',
    'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
  const [y, m] = month.split('-').map(Number);
  return `${names[m - 1]} ${y}`;
}

// الموظف: { id, name, start, end, salary, graceMin }
// البصمة: { employeeId, date, in, out, note }
// الإجازة: { employeeId, date, type, note }
export function rates(emp, s) {
  const dailyRate = emp.salary / s.daysInMonth;
  const minuteRate = dailyRate / (s.hoursPerDay * 60);
  return { dailyRate: round2(dailyRate), minuteRate };
}

export function dayInfo(emp, iso, punch, leave, s) {
  const dow = weekdayOf(iso);
  const dayNum = Number(iso.slice(8, 10));
  const isRest = (s.weekend || []).includes(dow);
  const { dailyRate, minuteRate } = rates(emp, s);
  const base = {
    date: iso,
    day: dayNum,
    dow,
    dayName: WEEKDAYS_AR[dow],
    punch: punch || null,
    leave: leave || null,
    inM: null,
    outM: null,
    hours: 0,
    lateMin: 0,
    otMin: 0,
    deduction: 0,
    overtimePay: 0,
    note: (punch && punch.note) || (leave && leave.note) || ''
  };

  if (punch && parseTime(punch.in) !== null) {
    const inM = parseTime(punch.in);
    const outRaw = parseTime(punch.out);
    const startM = parseTime(emp.start) ?? 0;
    const endM = parseTime(emp.end) ?? startM + s.hoursPerDay * 60;
    const grace = Number(emp.graceMin) || 0;

    const lateMin = Math.max(0, Math.round(inM - (startM + grace)));
    let hours = 0;
    let otMin = 0;
    let outM = null;

    if (outRaw !== null) {
      let outAdj = outRaw;
      let endAdj = endM;
      if (outAdj <= inM) outAdj += 1440; // انصراف بعد نص الليل
      if (endAdj <= startM) endAdj += 1440;
      outM = outAdj;
      hours = (outAdj - inM) / 60;
      otMin = Math.max(0, Math.round(outAdj - endAdj));
    }

    return {
      ...base,
      kind: isRest ? 'present-rest' : 'present',
      status: isRest ? 'حضور في يوم راحة' : 'حاضر',
      inM,
      outM,
      hours: round2(hours),
      lateMin,
      otMin,
      deduction: round2(lateMin * minuteRate),
      overtimePay: round2(otMin * minuteRate * s.overtimeMultiplier)
    };
  }

  if (leave && leave.type) {
    const t = LEAVE_TYPES.find((x) => x.name === leave.type);
    const paid = t ? t.paid : true;
    return {
      ...base,
      kind: 'leave',
      status: leave.type,
      deduction: paid ? 0 : round2(dailyRate),
      unpaid: !paid
    };
  }

  if (isRest) {
    return { ...base, kind: 'rest', status: 'راحة' };
  }

  if (dayNum <= (s.lastComputedDay ?? daysInMonthOf(s.month))) {
    return { ...base, kind: 'absent', status: 'غياب', deduction: round2(dailyRate) };
  }

  return { ...base, kind: 'upcoming', status: 'لسه' };
}

export function employeeMonth(emp, data) {
  const s = data.settings;
  const total = daysInMonthOf(s.month);
  const days = [];
  for (let d = 1; d <= total; d++) {
    const iso = isoDate(s.month, d);
    const punch = data.punches.find((p) => p.employeeId === emp.id && p.date === iso);
    const leave = data.leaves.find((l) => l.employeeId === emp.id && l.date === iso);
    days.push(dayInfo(emp, iso, punch, leave, s));
  }

  const sum = {
    employee: emp,
    days,
    presentDays: 0,
    restPresentDays: 0,
    absentDays: 0,
    leaveDays: {},
    lateMin: 0,
    otMin: 0,
    lateDeduction: 0,
    absenceDeduction: 0,
    unpaidLeaveDeduction: 0,
    overtimePay: 0,
    totalDeduction: 0,
    net: 0
  };

  for (const d of days) {
    if (d.kind === 'present') sum.presentDays++;
    if (d.kind === 'present-rest') { sum.restPresentDays++; sum.presentDays++; }
    if (d.kind === 'absent') { sum.absentDays++; sum.absenceDeduction += d.deduction; }
    if (d.kind === 'leave') {
      sum.leaveDays[d.status] = (sum.leaveDays[d.status] || 0) + 1;
      if (d.unpaid) sum.unpaidLeaveDeduction += d.deduction;
    }
    sum.lateMin += d.lateMin;
    sum.otMin += d.otMin;
    sum.lateDeduction += d.kind === 'present' || d.kind === 'present-rest' ? d.deduction : 0;
    sum.overtimePay += d.overtimePay;
  }

  sum.lateDeduction = round2(sum.lateDeduction);
  sum.absenceDeduction = round2(sum.absenceDeduction);
  sum.unpaidLeaveDeduction = round2(sum.unpaidLeaveDeduction);
  sum.overtimePay = round2(sum.overtimePay);
  sum.totalDeduction = round2(sum.lateDeduction + sum.absenceDeduction + sum.unpaidLeaveDeduction);
  sum.net = round2(emp.salary - sum.totalDeduction + sum.overtimePay);
  return sum;
}

export function allEmployeesMonth(data) {
  return data.employees.map((e) => employeeMonth(e, data));
}

export function findEmployeeByName(data, query) {
  const norm = (v) => String(v || '')
    .replace(/[أإآ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي')
    .replace(/[\u064B-\u0652]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
  const q = norm(query);
  if (!q) return [];
  return data.employees.filter((e) => norm(e.name).includes(q));
}

// رصيد الإجازات في سنة معيّنة: المستحق من بيانات الموظف، والمستخدم من الإجازات المسجلة.
// «بدون أجر» و«مرضية» بيتحسبوا لوحدهم لأنهم مش من الرصيد السنوي/العارض.
// لو الموظف بصم في اليوم ده، الإجازة مش بتتحسب: الحضور بيغلب،
// وإلا كان اليوم هيتحسب إجازة في الرصيد ومش بيتخصم في المرتب — تناقض.
export function hasPunchOn(data, employeeId, date) {
  return data.punches.some((p) => p.employeeId === employeeId && p.date === date && parseTime(p.in) !== null);
}

export function isInertLeave(data, leave) {
  return hasPunchOn(data, leave.employeeId, leave.date);
}

export function leaveBalance(emp, data, year) {
  const counts = {};
  for (const l of data.leaves) {
    if (l.employeeId !== emp.id) continue;
    if (Number(String(l.date).slice(0, 4)) !== Number(year)) continue;
    if (isInertLeave(data, l)) continue;
    counts[l.type] = (counts[l.type] || 0) + 1;
  }
  const pack = (entitled, used) => ({
    entitled: Number(entitled) || 0,
    used,
    remaining: (Number(entitled) || 0) - used
  });
  return {
    year: Number(year),
    annual: pack(emp.annualDays, counts['سنوية'] || 0),
    casual: pack(emp.casualDays, counts['عارضة'] || 0),
    sick: counts['مرضية'] || 0,
    unpaid: counts['بدون أجر'] || 0
  };
}

// ترتيب أيام الأسبوع في التقويم: السبت أول الأسبوع.
export const WEEK_ORDER = [6, 0, 1, 2, 3, 4, 5];

export function calendarOffset(isoFirstDay) {
  return (weekdayOf(isoFirstDay) + 1) % 7;
}
