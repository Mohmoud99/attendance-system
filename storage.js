// طبقة التخزين — كل قراءة وكتابة في الموقع بتعدي من هنا.
//
// تنفيذين ورا نفس الدوال:
//   1. محلي في المتصفح (localStorage) — شغال دايماً، ومحتاجهوش يسجل دخول.
//   2. Firebase Firestore — للأرشيف، وبيشتغل بعد ما صاحب الحساب يعمل دخول.
//
// بيانات الموظفين والبصمات بتفضل في المتصفح زي ما هي (loadData/saveData).
// الشيتات بس هي اللي بتترفع على Firestore لما يكون فيه دخول.
//
// العقد:
//   loadData() / saveData(data)        → بيانات الموقع
//   listSheets()                       → [{ id, kind, name, date, savedAt, rows, signature }]
//   saveSheet(sheet)                   → يحفظ شيت ويرجّعه
//   getSheet(id)                       → الشيت كامل (rows / data)
//   removeSheet(id)                    → يمسح شيت
//   signIn(email, password) / signOut() / signedIn() / accountEmail()
//   migrateLocalSheets()               → يرفع شيتات المتصفح للسحابة بعد أول دخول

import { createFirestoreClient } from './firestore.js';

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

    loadData() { return readJSON(DATA_KEY, null); },
    saveData(data) { return writeJSON(DATA_KEY, data); },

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
      const item = { ...sheet, id: sheet.id || uid('sheet-'), savedAt: new Date().toISOString() };
      const at = list.findIndex((x) => x.id === item.id);
      if (at >= 0) list[at] = item; else list.push(item);
      writeJSON(SHEETS_KEY, list);
      return item;
    },

    getSheet(id) { return readJSON(SHEETS_KEY, []).find((x) => x.id === id) || null; },

    removeSheet(id) {
      writeJSON(SHEETS_KEY, readJSON(SHEETS_KEY, []).filter((x) => x.id !== id));
      return true;
    }
  };
}

// نقطة التبديل الوحيدة: المحلي دايماً موجود، والسحابة بتشتغل لما يكون فيه دخول.
export function createStorage() {
  const local = createLocalStorage();
  const cloud = createFirestoreClient();

  return {
    get kind() { return cloud.signedIn() ? 'firestore' : 'local'; },
    get label() {
      return cloud.signedIn()
        ? `Firebase (سحابة) — ${cloud.accountEmail()}`
        : 'تخزين محلي في المتصفح';
    },
    cloudAvailable: cloud.configured,
    signedIn: () => cloud.signedIn(),
    accountEmail: () => cloud.accountEmail(),
    signIn: (email, password) => cloud.signIn(email, password),
    signOut: () => { cloud.signOut(); return true; },

    loadData: () => local.loadData(),
    saveData: (data) => local.saveData(data),

    async listSheets() {
      return cloud.signedIn() ? cloud.listSheets() : local.listSheets();
    },
    async saveSheet(sheet) {
      const item = { ...sheet, id: sheet.id || uid('sheet-') };
      return cloud.signedIn() ? cloud.saveSheet(item) : local.saveSheet(item);
    },
    async getSheet(id) {
      return cloud.signedIn() ? cloud.getSheet(id) : local.getSheet(id);
    },
    async removeSheet(id) {
      return cloud.signedIn() ? cloud.removeSheet(id) : local.removeSheet(id);
    },

    // أول ما يعمل دخول، الشيتات اللي اتعملت وهو شغال محلي بتطلع للسحابة مرة واحدة.
    async migrateLocalSheets() {
      if (!cloud.signedIn()) return 0;
      const localList = local.listSheets();
      if (!localList.length) return 0;
      const cloudList = await cloud.listSheets();
      const have = new Set(cloudList.map((x) => x.id));
      let moved = 0;
      for (const meta of localList) {
        if (have.has(meta.id)) continue;
        const full = local.getSheet(meta.id);
        if (!full) continue;
        await cloud.saveSheet(full);
        moved++;
      }
      return moved;
    }
  };
}
