// طبقة التخزين — كل قراءة وكتابة في الموقع بتعدي من هنا، عشان تتغير في مكان واحد.
//
// تنفيذ واحد شغال دلوقتي: LocalStorage (في المتصفح على نفس الجهاز).
// التنفيذ التاني المطلوب: Cloudflare (R2) — بيتكتب بنفس الدوال بالظبط،
// وبيتغيّر سطر createStorage اللي في آخر الملف. مافيش أي حاجة تانية في الموقع
// بتعرف حاجة عن التخزين.
//
// العقد اللي أي تنفيذ لازم يوفره:
//   kind, label                        → اسم التخزين اللي بيتعرض في الواجهة
//   loadData() / saveData(data)        → بيانات الموقع الحالية
//   listSheets()                       → [{ id, kind, name, date, savedAt, rows, signature }]
//   saveSheet(sheet)                   → يحفظ شيت (يومي أو نسخة كاملة) ويرجّع العنصر
//   getSheet(id)                       → الشيت كامل (rows + data)
//   removeSheet(id)                    → يمسح شيت
//
// شيت اليوم (kind = 'daily'): { id: 'daily-2026-12-08', date, rows: [...], signature }
// النسخة الكاملة (kind = 'snapshot'): { id: 'snap-...', date, data: {...} }
//
// نسخة Cloudflare: listSheets/saveSheet/getSheet/removeSheet هتكون على R2
// (bucket واحد، مفتاح لكل شيت)، والأرشيف هيبقى مشترك بين كل الأجهزة.

const DATA_KEY = 'attendance.data.v1';
const SHEETS_KEY = 'attendance.sheets.v1';

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (err) {
    console.warn('قراءة التخزين فشلت:', err);
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch (err) {
    console.warn('الكتابة في التخزين فشلت:', err);
    return false;
  }
}

function uid(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

export function createLocalStorage() {
  return {
    kind: 'local',
    label: 'تخزين محلي في المتصفح',

    loadData() {
      return readJSON(DATA_KEY, null);
    },

    saveData(data) {
      return writeJSON(DATA_KEY, data);
    },

    listSheets() {
      return readJSON(SHEETS_KEY, [])
        .map(({ id, kind, name, date, savedAt, rows, signature }) => ({
          id, kind, name, date, savedAt,
          rows: Array.isArray(rows) ? rows.length : 0,
          signature
        }))
        .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    },

    saveSheet(sheet) {
      const list = readJSON(SHEETS_KEY, []);
      const item = {
        ...sheet,
        id: sheet.id || uid('sheet-'),
        savedAt: new Date().toISOString()
      };
      const at = list.findIndex((x) => x.id === item.id);
      if (at >= 0) list[at] = item; else list.push(item);
      writeJSON(SHEETS_KEY, list);
      return item;
    },

    getSheet(id) {
      return readJSON(SHEETS_KEY, []).find((x) => x.id === id) || null;
    },

    removeSheet(id) {
      writeJSON(SHEETS_KEY, readJSON(SHEETS_KEY, []).filter((x) => x.id !== id));
      return true;
    }
  };
}

// نقطة التبديل الوحيدة: هنا هيتغيّر لـ createCloudflareStorage() بعد ما الحساب يتربط.
export function createStorage() {
  return createLocalStorage();
}
