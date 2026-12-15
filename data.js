// بيانات البداية — نفس الموظفين وأمثلة شهر 12 من شيت الإكسل.
// كل حاجة هنا قابلة للتغيير من جوه الموقع، أو بالاستيراد من ملف JSON.

export const seedData = {
  settings: {
    companyName: 'شركتي',
    month: '2026-12',
    daysInMonth: 30,
    hoursPerDay: 8,
    overtimeMultiplier: 1,
    weekend: [5],          // 5 = الجمعة
    lastComputedDay: 8,    // آخر يوم محسوب؛ الأيام اللي بعده بتتكتب «لسه» ومش غياب
    carryCap: 6            // أقصى أيام إجازة تتُرحّل من سنة لسنة
  },
  employees: [
    { id: 'e1', name: 'أحمد علي',   start: '09:00', end: '17:00', salary: 6000, graceMin: 0, annualDays: 21, casualDays: 7 },
    { id: 'e2', name: 'منى سعيد',   start: '08:30', end: '16:30', salary: 5500, graceMin: 0, annualDays: 21, casualDays: 7 },
    { id: 'e3', name: 'كريم فتحي',  start: '10:00', end: '18:00', salary: 7000, graceMin: 0, annualDays: 21, casualDays: 7 },
    { id: 'e4', name: 'محمد حسن',   start: '09:00', end: '17:00', salary: 5000, graceMin: 0, annualDays: 21, casualDays: 7 }
  ],
  punches: [
    { employeeId: 'e1', date: '2026-12-01', in: '09:02', out: '17:10', note: '' },
    { employeeId: 'e2', date: '2026-12-01', in: '08:25', out: '16:40', note: '' },
    { employeeId: 'e3', date: '2026-12-01', in: '10:15', out: '18:00', note: 'اتأخر بدون إذن' },

    { employeeId: 'e1', date: '2026-12-02', in: '09:00', out: '17:00', note: '' },
    { employeeId: 'e2', date: '2026-12-02', in: '08:45', out: '16:30', note: '' },
    { employeeId: 'e3', date: '2026-12-02', in: '10:00', out: '19:30', note: 'شغل إضافي' },
    { employeeId: 'e4', date: '2026-12-02', in: '09:05', out: '17:00', note: '' },

    { employeeId: 'e1', date: '2026-12-03', in: '09:20', out: '17:00', note: '' },
    { employeeId: 'e2', date: '2026-12-03', in: '08:30', out: '16:30', note: '' },
    { employeeId: 'e3', date: '2026-12-03', in: '10:00', out: '18:00', note: '' },
    { employeeId: 'e4', date: '2026-12-03', in: '08:58', out: '17:05', note: '' },

    { employeeId: 'e1', date: '2026-12-05', in: '09:10', out: '17:00', note: '' },
    { employeeId: 'e2', date: '2026-12-05', in: '08:40', out: '16:35', note: '' },
    { employeeId: 'e3', date: '2026-12-05', in: '10:05', out: '18:20', note: '' },
    { employeeId: 'e4', date: '2026-12-05', in: '09:00', out: '17:00', note: '' },

    { employeeId: 'e1', date: '2026-12-06', in: '09:00', out: '17:30', note: 'شغل إضافي' },
    { employeeId: 'e2', date: '2026-12-06', in: '08:30', out: '16:30', note: '' },
    { employeeId: 'e4', date: '2026-12-06', in: '09:30', out: '17:00', note: '' },

    { employeeId: 'e1', date: '2026-12-07', in: '08:55', out: '17:00', note: '' },
    { employeeId: 'e2', date: '2026-12-07', in: '08:30', out: '16:30', note: '' },
    { employeeId: 'e3', date: '2026-12-07', in: '10:00', out: '18:00', note: '' },
    { employeeId: 'e4', date: '2026-12-07', in: '09:00', out: '17:00', note: '' },

    { employeeId: 'e1', date: '2026-12-08', in: '09:00', out: '17:00', note: '' },
    { employeeId: 'e2', date: '2026-12-08', in: '08:30', out: '16:30', note: '' },
    { employeeId: 'e3', date: '2026-12-08', in: '10:00', out: '18:00', note: '' }
  ],
  // محمد مش في البصمة يوم 8/12، وله إجازة عارضة: الغياب بيتلغي ومفيش خصم.
  leaves: [
    { employeeId: 'e4', date: '2026-12-08', type: 'عارضة', note: 'ظرف عائلي' }
  ]
};
