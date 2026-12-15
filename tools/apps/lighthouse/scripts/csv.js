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
 * Comma-separated values: reading an uploaded .csv file and writing the sample file. Commas only
 * (RFC 4180): a field may be quoted to hold a comma, a line break or a doubled quote.
 */

/**
 * Splits CSV text into rows of cells; blank lines are dropped. Each row keeps the line of the file
 * it starts on (row.line, from 1), for messages about it.
 * @param {string} input
 * @returns {string[][]}
 */
export function parseCsv(input) {
  const text = input.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let line = 1;
  let rowLine = 1;
  const endRow = () => {
    row.push(cell);
    row.line = rowLine;
    rows.push(row);
    row = [];
    cell = '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') {
        quoted = false;
      } else {
        if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line += 1;
        cell += c;
      }
    } else if (c === '"' && cell === '') {
      quoted = true;
    } else if (c === ',') {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i += 1;
      endRow();
      line += 1;
      rowLine = line;
    } else {
      cell += c;
    }
  }
  if (cell !== '' || row.length) endRow();
  return rows.filter((r) => r.some((v) => v.trim() !== ''));
}

/**
 * Rows as CSV text, quoting the cells that need it.
 * @param {string[][]} rows
 * @returns {string}
 */
export function toCsv(rows) {
  const quote = (v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return `${rows.map((r) => r.map((v) => quote(String(v))).join(',')).join('\r\n')}\r\n`;
}

/**
 * The rows of an uploaded CSV file.
 * @param {File} file
 * @returns {Promise<string[][]>}
 */
export default async function readCsv(file) {
  if (!/\.csv$/i.test(file.name)) {
    throw new Error('Upload a CSV file (.csv). In Excel, choose File > Save As > CSV (Comma delimited).');
  }
  return parseCsv(await file.text());
}
