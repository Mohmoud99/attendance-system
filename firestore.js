// عميل Firestore صغير بالـ REST — من غير أي مكتبة خارجية.
// ليه REST مش الـ SDK؟ عشان الموقع يفضل ملفات ثابتة من غير تحميل من CDN،
// واللي محتاجينه 4 عمليات بس: قايمة، قراءة، كتابة، مسح.
//
// كل شيت بيتخزن كـ document واحد في collection اسمه sheets:
//   { kind, name, date, savedAt, rows, signature, payload }
// payload فيه الشيت كامل كـ JSON نص، والباقي للفهرسة والمقارنة بس.
// الشيت اليومي حجمه كيلوبايتات، وحد Firestore للـ document هو 1 ميجا.

import { firebaseConfig } from './firebase-config.js';

const SESSION_KEY = 'attendance.fb.session.v1';
const COLLECTION = 'sheets';

export function createFirestoreClient(config = firebaseConfig) {
  const projectId = config.projectId;
  const apiKey = config.apiKey;
  const configured = Boolean(projectId && apiKey);
  const authBase = 'https://identitytoolkit.googleapis.com/v1/accounts:';
  const tokenUrl = `https://securetoken.googleapis.com/v1/token?key=${apiKey}`;
  const docBase = `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents`;

  let session = loadSession();
  let refreshing = null;

  function loadSession() {
    try { return JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); } catch { return null; }
  }
  function setSession(next) {
    session = next;
    try {
      if (next) localStorage.setItem(SESSION_KEY, JSON.stringify(next));
      else localStorage.removeItem(SESSION_KEY);
    } catch { /* التخزين مقفول */ }
  }

  function signedIn() { return Boolean(session && session.refreshToken); }
  function accountEmail() { return session ? session.email || '' : ''; }

  function authMessage(data) {
    const code = (data && data.error && data.error.message) || '';
    const lower = String(code).toLowerCase();
    if (lower.includes('permission denied') || lower.includes('referer')) {
      return 'الدومين اللي فاتح منه الموقع مش مسموح في قيود مفتاح Firebase. ضيفه في Google Cloud ← APIs & Services ← Credentials ← قيود المفتاح، أو افتح الموقع من mohmoud99.github.io.';
    }
    if (code.includes('INVALID_LOGIN_CREDENTIALS') || code.includes('INVALID_PASSWORD') || code.includes('EMAIL_NOT_FOUND')) {
      return 'الإيميل أو الباسورد مش مظبوط.';
    }
    if (code.includes('CONFIGURATION_NOT_FOUND')) {
      return 'الدخول بالإيميل مش متظبط على المشروع. افتح Firebase ← Authentication ← Get started، وبعدها Sign-in method ← Email/Password ← Enable.';
    }
    if (code.includes('OPERATION_NOT_ALLOWED')) {
      return 'الدخول بالإيميل والباسورد مش مفعّل في Firebase. فعّله من Authentication ← Sign-in method ← Email/Password.';
    }
    if (code.includes('TOO_MANY_ATTEMPTS_TRY_LATER')) {
      return 'محاولات كتير. استنى شوية وجرب تاني.';
    }
    if (code.includes('API_KEY_INVALID')) return 'مفتاح المشروع غلط.';
    return code ? `Firebase رفض الدخول: ${code}` : 'مش قادر أدخل على Firebase.';
  }

  function fsMessage(status, data) {
    const raw = (data && data.error && (data.error.status || data.error.message)) || '';
    if (status === 404) {
      return 'قاعدة بيانات Firestore مش موجودة على المشروع ده لسه. اعملها من Firebase Console: Firestore Database ← Create database.';
    }
    if (status === 403 || String(raw).includes('PERMISSION_DENIED')) {
      return 'قواعد الأمان (Rules) رافضة العملية. راجع الـ Rules إنها بتسمح للإيميل بتاعك.';
    }
    if (status === 401 || String(raw).includes('UNAUTHENTICATED')) {
      return 'الجلسة انتهت. اعمل دخول تاني.';
    }
    return raw ? `Firestore: ${raw}` : 'مش قادر أوصل لـ Firestore.';
  }

  async function signIn(email, password) {
    const res = await fetch(`${authBase}signInWithPassword?key=${apiKey}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password, returnSecureToken: true })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(authMessage(data));
    setSession({
      refreshToken: data.refreshToken,
      idToken: data.idToken,
      expiresAt: Date.now() + (Number(data.expiresIn || 3600) - 60) * 1000,
      email: data.email,
      uid: data.localId
    });
    return { email: data.email, uid: data.localId };
  }

  function signOut() { setSession(null); }

  async function idToken() {
    if (!session) throw new Error('مش مسجل دخول.');
    if (session.idToken && session.expiresAt > Date.now()) return session.idToken;
    if (refreshing) return refreshing;
    refreshing = (async () => {
      const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: session.refreshToken });
      const res = await fetch(tokenUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setSession(null);
        throw new Error('انتهت الجلسة. اعمل دخول تاني.');
      }
      setSession({
        ...session,
        idToken: data.id_token,
        refreshToken: data.refresh_token || session.refreshToken,
        expiresAt: Date.now() + (Number(data.expires_in || 3600) - 60) * 1000
      });
      return session.idToken;
    })();
    try { return await refreshing; } finally { refreshing = null; }
  }

  async function fsFetch(path, opts = {}) {
    const token = await idToken();
    const res = await fetch(docBase + path, {
      ...opts,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) }
    });
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(fsMessage(res.status, data));
    return data;
  }

  function val(field) {
    if (!field) return '';
    if (field.stringValue !== undefined) return field.stringValue;
    if (field.integerValue !== undefined) return field.integerValue;
    if (field.booleanValue !== undefined) return field.booleanValue;
    return '';
  }

  function toDocument(sheet) {
    return {
      fields: {
        kind: { stringValue: String(sheet.kind || '') },
        name: { stringValue: String(sheet.name || '') },
        date: { stringValue: String(sheet.date || '') },
        savedAt: { stringValue: new Date().toISOString() },
        rows: { integerValue: String(Array.isArray(sheet.rows) ? sheet.rows.length : 0) },
        signature: { stringValue: String(sheet.signature || '') },
        payload: { stringValue: JSON.stringify(sheet) }
      }
    };
  }

  return {
    configured,
    signedIn,
    accountEmail,
    signIn,
    signOut,

    async listSheets() {
      const data = await fsFetch(
        `/${COLLECTION}?pageSize=300` +
        '&mask.fieldPaths=kind&mask.fieldPaths=name&mask.fieldPaths=date' +
        '&mask.fieldPaths=savedAt&mask.fieldPaths=rows&mask.fieldPaths=signature'
      );
      const docs = data.documents || [];
      return docs.map((d) => ({
        id: d.name.split('/').pop(),
        kind: val(d.fields.kind),
        name: val(d.fields.name),
        date: val(d.fields.date),
        savedAt: val(d.fields.savedAt),
        rows: Number(val(d.fields.rows) || 0),
        signature: val(d.fields.signature)
      })).sort((a, b) => String(b.date).localeCompare(String(a.date)));
    },

    async saveSheet(sheet) {
      const item = { ...sheet, savedAt: new Date().toISOString() };
      await fsFetch(`/${COLLECTION}/${encodeURIComponent(item.id)}`, {
        method: 'PATCH',
        body: JSON.stringify(toDocument(item))
      });
      return item;
    },

    async getSheet(id) {
      const data = await fsFetch(`/${COLLECTION}/${encodeURIComponent(id)}`);
      const payload = val(data.fields && data.fields.payload);
      if (!payload) return null;
      try { return JSON.parse(payload); } catch { return null; }
    },

    async removeSheet(id) {
      await fsFetch(`/${COLLECTION}/${encodeURIComponent(id)}`, { method: 'DELETE' });
      return true;
    }
  };
}
