// قارئ ملفات Excel (.xlsx) و CSV وملفات HTML اللي بعض الماكينات بتطلعها بامتداد .xls
// — مكتوب هنا جوه الموقع، من غير أي مكتبة خارجية.
//
// ليه مش مكتبة؟ عشان الصفحة تفضل مستقلة تماماً: مفيش سكربت من CDN بيشوف بيانات
// الموظفين والمرتبات، ومفيش ملف ميجا يتلزق في الريبو. اللي محتاجينه من صيغة xlsx
// بسيط: فك ضغط ZIP، وقراءة XML. المتصفح بيعمل التنين لوحده.
//
// ملف xlsx = ZIP فيه:
//   xl/workbook.xml        أسماء الشيتات
//   xl/sharedStrings.xml   النصوص المشتركة
//   xl/worksheets/sheet1.xml  الخلايا
// الخلية إما نص مشترك (t="s")، أو نص مباشر (t="inlineStr")، أو رقم (تاريخ/وقت/رقم).

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;

function u16(dv, off) { return dv.getUint16(off, true); }
function u32(dv, off) { return dv.getUint32(off, true); }

// قراءة دليل ZIP: مين الملفات وجوه، وفين بيانات كل ملف.
function readZipDirectory(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0 && i >= bytes.length - 66000; i--) {
    if (u32(dv, i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('الملف مش ZIP سليم (مش ملف Excel؟)');

  const count = u16(dv, eocd + 10);
  let ptr = u32(dv, eocd + 16);
  const entries = new Map();

  for (let n = 0; n < count; n++) {
    if (u32(dv, ptr) !== CD_SIG) break;
    const method = u16(dv, ptr + 10);
    const compSize = u32(dv, ptr + 20);
    const nameLen = u16(dv, ptr + 28);
    const extraLen = u16(dv, ptr + 30);
    const commentLen = u16(dv, ptr + 32);
    const localOffset = u32(dv, ptr + 42);
    const name = new TextDecoder('utf-8').decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen));
    entries.set(name, { method, compSize, localOffset });
    ptr += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('المتصفح ده قديم ومش قادر يفك ضغط ملفات Excel. حدّث المتصفح أو صدّر CSV من الماكينة.');
  }
  const ds = new DecompressionStream('deflate-raw');
  const stream = new Blob([bytes]).stream().pipeThrough(ds);
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function readEntry(bytes, dv, entry) {
  if (!entry) return null;
  const nameLen = u16(dv, entry.localOffset + 26);
  const extraLen = u16(dv, entry.localOffset + 28);
  const start = entry.localOffset + 30 + nameLen + extraLen;
  const raw = bytes.subarray(start, start + entry.compSize);
  if (entry.method === 0) return raw;
  if (entry.method === 8) return inflateRaw(raw);
  throw new Error('طريقة ضغط مش مدعومة في الملف');
}

function parseXml(bytes) {
  const text = new TextDecoder('utf-8').decode(bytes);
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.querySelector('parsererror')) throw new Error('ملف Excel فيه جزء تالف');
  return doc;
}

// A → 0، B → 1، AA → 26 …
function colIndex(ref) {
  let n = 0;
  for (const ch of String(ref || '').replace(/\d+/g, '')) {
    n = n * 26 + (ch.toUpperCase().charCodeAt(0) - 64);
  }
  return n - 1;
}

function textOf(node) {
  if (!node) return '';
  const ts = node.getElementsByTagName('t');
  if (!ts.length) return '';
  let out = '';
  for (const t of ts) out += t.textContent || '';
  return out;
}

async function readXlsxWorkbook(buffer) {
  const bytes = new Uint8Array(buffer);
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const dir = readZipDirectory(bytes);

  const wbBytes = await readEntry(bytes, dv, dir.get('xl/workbook.xml'));
  if (!wbBytes) throw new Error('الملف مش ملف Excel صالح (مفيش xl/workbook.xml)');

  const wbDoc = parseXml(wbBytes);
  const relsBytes = await readEntry(bytes, dv, dir.get('xl/_rels/workbook.xml.rels'));
  const rels = new Map();
  if (relsBytes) {
    for (const rel of parseXml(relsBytes).getElementsByTagName('Relationship')) {
      const target = rel.getAttribute('Target') || '';
      rels.set(rel.getAttribute('Id'), target.replace(/^\/?xl\//, ''));
    }
  }

  const date1904 = /date1904="(1|true)"/.test(new TextDecoder().decode(wbBytes));

  const shared = [];
  const ssBytes = await readEntry(bytes, dv, dir.get('xl/sharedStrings.xml'));
  if (ssBytes) {
    for (const si of parseXml(ssBytes).getElementsByTagName('si')) shared.push(textOf(si));
  }

  const sheetMeta = [...wbDoc.getElementsByTagName('sheet')].map((el) => {
    const rid = el.getAttribute('r:id') || el.getAttribute('id') || '';
    const target = rels.get(rid) || `worksheets/sheet1.xml`;
    return { name: el.getAttribute('name') || 'ورقة', path: 'xl/' + target.replace(/^xl\//, '') };
  });

  const sheets = [];
  for (const meta of sheetMeta) {
    const sheetBytes = await readEntry(bytes, dv, dir.get(meta.path));
    if (!sheetBytes) continue;
    const doc = parseXml(sheetBytes);
    const rows = [];

    for (const rowEl of doc.getElementsByTagName('row')) {
      const rowIdx = Number(rowEl.getAttribute('r')) - 1;
      const cells = [];
      for (const c of rowEl.getElementsByTagName('c')) {
        const idx = colIndex(c.getAttribute('r'));
        const type = c.getAttribute('t');
        let value = '';
        if (type === 's') {
          const v = c.getElementsByTagName('v')[0];
          value = v ? shared[Number(v.textContent)] ?? '' : '';
        } else if (type === 'inlineStr') {
          value = textOf(c.getElementsByTagName('is')[0]);
        } else if (type === 'str' || type === 'e') {
          const v = c.getElementsByTagName('v')[0];
          value = v ? v.textContent : '';
        } else {
          const v = c.getElementsByTagName('v')[0];
          if (v) {
            const num = Number(v.textContent);
            value = Number.isFinite(num) ? (date1904 && num > 1 ? num + 1462 : num) : v.textContent;
          }
        }
        cells[idx >= 0 ? idx : cells.length] = value;
      }
      rows[rowIdx >= 0 ? rowIdx : rows.length] = cells;
    }

    const clean = [];
    for (let i = 0; i < rows.length; i++) clean.push(rows[i] || []);
    sheets.push({ name: meta.name, rows: clean });
  }

  return sheets.filter((s) => s.rows.length);
}

// بعض الماكينات بتطلّع جدول HTML بامتداد .xls — بنقراه كجدول.
function readHtmlTable(text) {
  const doc = new DOMParser().parseFromString(text, 'text/html');
  const table = doc.querySelector('table');
  if (!table) throw new Error('الملف HTML بس مفيش فيه جدول');
  const rows = [];
  for (const tr of table.querySelectorAll('tr')) {
    const cells = [];
    for (const td of tr.querySelectorAll('th,td')) cells.push((td.textContent || '').trim());
    rows.push(cells);
  }
  return [{ name: 'جدول', rows }];
}

// الواجهة الوحيدة: بتاخد ArrayBuffer والاسم، وترجّع [{ name, rows }]
export async function readWorkbook(buffer, fileName = '') {
  const bytes = new Uint8Array(buffer);
  const lower = String(fileName).toLowerCase();

  // ZIP = xlsx
  if (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    return readXlsxWorkbook(buffer);
  }
  // OLE = xls قديم
  if (bytes.length > 8 && bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0) {
    throw new Error('ده ملف Excel قديم (.xls). افتحه في إكسل واعمله «Save As» بصيغة .xlsx أو CSV، وبعدها ارفعه هنا.');
  }

  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes).replace(/^\uFEFF/, '');
  const head = text.trimStart().slice(0, 200).toLowerCase();

  // HTML متخفي بامتداد xls
  if (head.startsWith('<') && (head.includes('<table') || head.includes('<html'))) {
    return readHtmlTable(text);
  }

  // CSV / نص مفصول بفاصلة أو Tab
  if (lower.endsWith('.csv') || lower.endsWith('.txt') || text.includes(',')) {
    return parseDelimited(text);
  }

  throw new Error('مش عارف أقرا الملف ده. ارفعه .xlsx أو .csv.');
}

export function parseDelimited(text) {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/)[0] || '';
  const delim = firstLine.includes('\t') ? '\t' : (firstLine.includes(';') ? ';' : ',');

  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') { cell += '"'; i++; } else inQuotes = false;
      } else cell += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delim) {
      row.push(cell); cell = '';
    } else if (ch === '\n') {
      row.push(cell); rows.push(row); row = []; cell = '';
    } else if (ch !== '\r') {
      cell += ch;
    }
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }

  return [{ name: 'CSV', rows: rows.filter((r) => r.some((c) => String(c).trim() !== '')) }];
}
