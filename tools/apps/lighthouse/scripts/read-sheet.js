/*
 * Copyright 2026 Adobe Systems Incorporated
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */
/*
 * Reads the first sheet of an uploaded .xlsx file, or a .csv file, as rows of text cells, with
 * no library: an .xlsx file is a zip of XML files, unzipped with the browser's
 * DecompressionStream and read with DOMParser. Old .xls files (Excel 97-2003) aren't supported.
 */

/* ---------- CSV ---------- */

// The delimiter of the first line: comma, semicolon (Excel in many locales) or tab.
function delimiterOf(text) {
  const line = text.split(/\r?\n/, 1)[0];
  const counts = [',', ';', '\t'].map((d) => [d, line.split(d).length - 1]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ',';
}

// RFC 4180: quoted fields may hold the delimiter, line breaks and doubled quotes.
export function parseCsv(input) {
  const text = input.replace(/^\uFEFF/, '');
  const d = delimiterOf(text);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') {
        quoted = false;
      } else {
        cell += c;
      }
    } else if (c === '"' && cell === '') {
      quoted = true;
    } else if (c === d) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += c;
    }
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

/* ---------- the zip in an .xlsx ---------- */

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;

// The zip's entries by name: where each one's data is, and how it is compressed.
function zipEntries(buf) {
  const view = new DataView(buf);
  let end = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i -= 1) {
    if (view.getUint32(i, true) === EOCD) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('not a zip');
  const count = view.getUint16(end + 10, true);
  let p = view.getUint32(end + 16, true);
  const names = new TextDecoder();
  const entries = {};
  for (let n = 0; n < count; n += 1) {
    if (view.getUint32(p, true) !== CENTRAL) throw new Error('bad zip directory');
    const method = view.getUint16(p + 10, true);
    const size = view.getUint32(p + 20, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = names.decode(new Uint8Array(buf, p + 46, nameLen));
    entries[name] = { method, size, local };
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function unzipText(buf, entry) {
  const view = new DataView(buf);
  if (view.getUint32(entry.local, true) !== LOCAL) throw new Error('bad zip entry');
  const start = entry.local + 30 + view.getUint16(entry.local + 26, true)
    + view.getUint16(entry.local + 28, true);
  const data = new Uint8Array(buf, start, entry.size);
  if (entry.method === 0) return new TextDecoder().decode(data);
  if (entry.method !== 8) throw new Error('unsupported compression');
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Response(stream).text();
}

/* ---------- the workbook's XML ---------- */

const xml = (text) => new DOMParser().parseFromString(text, 'application/xml');
const all = (node, name) => [...node.getElementsByTagNameNS('*', name)];

// A cell's text: <t> elements, leaving out phonetic hints (<rPh>).
const textOf = (node) => all(node, 't')
  .filter((t) => t.parentNode.localName !== 'rPh')
  .map((t) => t.textContent)
  .join('');

// "C12" -> 2 (0-based column)
function columnOf(ref) {
  const letters = (ref.match(/^[A-Z]+/i) || ['A'])[0].toUpperCase();
  return [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
}

// The path of the workbook's first sheet, from workbook.xml and its relationships.
function firstSheetPath(workbook, rels) {
  const sheet = all(workbook, 'sheet')[0];
  if (!sheet) throw new Error('no sheet');
  const id = [...sheet.attributes].find((a) => a.localName === 'id')?.value;
  const rel = all(rels, 'Relationship').find((r) => r.getAttribute('Id') === id);
  const target = rel?.getAttribute('Target') || 'worksheets/sheet1.xml';
  return target.startsWith('/') ? target.slice(1) : `xl/${target}`;
}

export async function parseXlsx(buf) {
  const entries = zipEntries(buf);
  const read = async (name) => (entries[name] ? xml(await unzipText(buf, entries[name])) : null);
  const workbook = await read('xl/workbook.xml');
  if (!workbook) throw new Error('no workbook');
  const rels = await read('xl/_rels/workbook.xml.rels');
  const sheet = await read(firstSheetPath(workbook, rels || xml('<r/>')));
  if (!sheet) throw new Error('no sheet');
  const shared = await read('xl/sharedStrings.xml');
  const strings = shared ? all(shared, 'si').map(textOf) : [];

  const rows = all(sheet, 'row').map((r) => {
    const cells = [];
    all(r, 'c').forEach((c, i) => {
      const ref = c.getAttribute('r');
      const col = ref ? columnOf(ref) : i;
      const type = c.getAttribute('t');
      const v = all(c, 'v')[0]?.textContent ?? '';
      let value;
      if (type === 's') value = strings[Number(v)] ?? '';
      else if (type === 'inlineStr') value = textOf(c);
      else value = v;
      cells[col] = value;
    });
    return Array.from(cells, (v) => v ?? '');
  });
  return rows.filter((r) => r.some((v) => String(v).trim() !== ''));
}

/**
 * The first sheet of a file as rows of cells (row 1 first).
 * @param {File} file - a .xlsx or .csv file
 * @returns {Promise<string[][]>}
 */
export default async function readSheet(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith('.xls')) {
    throw new Error('Old .xls files aren\'t supported. In Excel, save the file as .xlsx or CSV and upload that.');
  }
  if (name.endsWith('.csv') || file.type === 'text/csv') return parseCsv(await file.text());
  try {
    return await parseXlsx(await file.arrayBuffer());
  } catch (e) {
    throw new Error('This file could not be read. Upload an Excel .xlsx or a CSV file.');
  }
}
