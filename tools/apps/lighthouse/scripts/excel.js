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
// Builds the downloadable workbook; layout and colors mirror the pagespeed-lighthouse CLI report.
const C = {
  headerBg: 'FF1F3864',
  headerFg: 'FFFFFFFF',
  tileBg: 'FF2E5496',
  success: 'FF2E7D32',
  failed: 'FFB71C1C',
  good: 'FF63BE7B',
  avg: 'FFFFEB84',
  poor: 'FFF8696B',
  bar: 'FF4472C4',
  errBg: 'FFFFC7CE',
  errFg: 'FF9C0006',
  warnBg: 'FFFFEB9C',
  warnFg: 'FF9C6500',
  muted: 'FF666666',
  border: 'FFBFBFBF',
};

const SCORES = [
  ['performance', 'Performance'],
  ['accessibility', 'Accessibility'],
  ['best-practices', 'Best Practices'],
  ['seo', 'SEO'],
];
const LABEL = { desktop: 'Desktop', mobile: 'Mobile' };

const solid = (argb) => ({ type: 'pattern', pattern: 'solid', fgColor: { argb } });
const orNull = (v) => (v === undefined || v === '' ? null : v);

function colLetter(n) {
  let s = '';
  let x = n;
  while (x > 0) {
    s = String.fromCharCode(65 + ((x - 1) % 26)) + s;
    x = Math.floor((x - 1) / 26);
  }
  return s;
}

function statusOf(res) {
  if (!res) return 'Skipped';
  return res.status === 'ok' ? 'Success' : 'Failed';
}

function centerWrap(ws) {
  ws.eachRow((row) => {
    row.eachCell((cell) => {
      cell.alignment = {
        ...cell.alignment, horizontal: 'center', vertical: 'middle', wrapText: true,
      };
    });
  });
}

function styleHeader(ws, count, opts = {}) {
  const row = ws.getRow(1);
  row.height = opts.height || 22;
  row.eachCell((cell) => {
    cell.font = { bold: true, size: 11, color: { argb: C.headerFg } };
    cell.fill = solid(C.headerBg);
    cell.alignment = { horizontal: opts.align || 'left', vertical: 'middle', wrapText: true };
    const side = { style: 'thin', color: { argb: C.border } };
    cell.border = {
      top: side, bottom: side, left: side, right: side,
    };
  });
  if (opts.freeze !== false) {
    ws.views = [opts.xSplit
      ? { state: 'frozen', xSplit: opts.xSplit, ySplit: 1 }
      : { state: 'frozen', ySplit: 1 }];
  }
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: count } };
}

function scoreScale(ws, ref) {
  ws.addConditionalFormatting({
    ref,
    rules: [{
      type: 'colorScale',
      cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: 50 }, { type: 'num', value: 90 }],
      color: [{ argb: C.poor }, { argb: C.avg }, { argb: C.good }],
    }],
  });
}

function statusRules(ws, ref) {
  ws.addConditionalFormatting({
    ref,
    rules: [
      {
        type: 'containsText',
        operator: 'containsText',
        text: 'Failed',
        style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: C.errBg } }, font: { color: { argb: C.errFg } } },
      },
      {
        type: 'containsText',
        operator: 'containsText',
        text: 'Partial',
        style: { fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: C.warnBg } }, font: { color: { argb: C.warnFg } } },
      },
    ],
  });
}

function addTable(wb, name, columns, rows, opts = {}) {
  const ws = wb.addWorksheet(name);
  ws.columns = columns.map((c) => ({ header: c.header, width: c.width }));
  rows.forEach((r) => ws.addRow(columns.map((c) => orNull(c.get(r)))));
  columns.forEach((c, i) => {
    if (c.fmt) ws.getColumn(i + 1).numFmt = c.fmt;
  });
  styleHeader(ws, columns.length, opts);
  if (rows.length) {
    const last = rows.length + 1;
    columns.forEach((c, i) => {
      const L = colLetter(i + 1);
      if (c.scale) scoreScale(ws, `${L}2:${L}${last}`);
      if (c.status) statusRules(ws, `${L}2:${L}${last}`);
    });
  }
  if (opts.center) centerWrap(ws);
  return ws;
}

// ---- Results / Detailed sheets ------------------------------------------------

const score = (k) => (r) => r.res?.scores?.[k];
const metric = (k) => (r) => r.res?.metrics?.[k];
const display = (k) => (r) => r.res?.displays?.[k];
const field = (k) => (r) => r.res?.field?.[k];

function resultColumns() {
  return [
    { header: 'URL', width: 60, get: (r) => r.url },
    {
      header: 'Status', width: 12, status: true, get: (r) => statusOf(r.res),
    },
    {
      header: 'Performance', width: 13, fmt: '0', scale: true, get: score('performance'),
    },
    {
      header: 'Accessibility', width: 13, fmt: '0', scale: true, get: score('accessibility'),
    },
    {
      header: 'Best Practices', width: 14, fmt: '0', scale: true, get: score('best-practices'),
    },
    {
      header: 'SEO', width: 9, fmt: '0', scale: true, get: score('seo'),
    },
    {
      header: 'LCP (ms)', width: 11, fmt: '#,##0', get: metric('largest-contentful-paint'),
    },
    {
      header: 'FCP (ms)', width: 11, fmt: '#,##0', get: metric('first-contentful-paint'),
    },
    {
      header: 'CLS', width: 9, fmt: '0.000', get: metric('cumulative-layout-shift'),
    },
    {
      header: 'TBT (ms)', width: 11, fmt: '#,##0', get: metric('total-blocking-time'),
    },
    {
      header: 'Speed Index (ms)', width: 15, fmt: '#,##0', get: metric('speed-index'),
    },
    {
      header: 'TTI (ms)', width: 11, fmt: '#,##0', get: metric('interactive'),
    },
    { header: 'Retry Count', width: 11, get: (r) => r.res?.retries ?? 0 },
    { header: 'HTTP Status', width: 11, get: (r) => r.res?.httpStatus },
    { header: 'Error Type', width: 20, get: (r) => r.res?.errorType },
    { header: 'Error Reason', width: 40, get: (r) => r.res?.error },
    { header: 'Timestamp', width: 22, get: (r) => r.res?.timestamp },
  ];
}

function detailColumns() {
  return [
    { header: 'URL', width: 55, get: (r) => r.url },
    { header: 'Strategy', width: 10, get: (r) => r.strategy },
    {
      header: 'Status', width: 10, status: true, get: (r) => statusOf(r.res),
    },
    { header: 'Lighthouse Version', width: 16, get: (r) => r.res?.lighthouseVersion },
    { header: 'Final URL', width: 55, get: (r) => r.res?.finalUrl },
    { header: 'Fetch Time', width: 22, get: (r) => r.res?.fetchTime },
    {
      header: 'FCP (ms)', width: 11, fmt: '#,##0', get: metric('first-contentful-paint'),
    },
    { header: 'FCP (display)', width: 13, get: display('first-contentful-paint') },
    {
      header: 'LCP (ms)', width: 11, fmt: '#,##0', get: metric('largest-contentful-paint'),
    },
    { header: 'LCP (display)', width: 13, get: display('largest-contentful-paint') },
    {
      header: 'CLS', width: 10, fmt: '0.000', get: metric('cumulative-layout-shift'),
    },
    {
      header: 'TBT (ms)', width: 11, fmt: '#,##0', get: metric('total-blocking-time'),
    },
    {
      header: 'Speed Index (ms)', width: 15, fmt: '#,##0', get: metric('speed-index'),
    },
    {
      header: 'TTI (ms)', width: 11, fmt: '#,##0', get: metric('interactive'),
    },
    {
      header: 'Max Potential FID (ms)', width: 18, fmt: '#,##0', get: metric('max-potential-fid'),
    },
    { header: 'Field: Overall', width: 14, get: field('overall') },
    { header: 'Field LCP (ms/cat)', width: 18, get: field('lcp') },
    { header: 'Field FCP (ms/cat)', width: 18, get: field('fcp') },
    { header: 'Field CLS (/cat)', width: 16, get: field('cls') },
    { header: 'Field INP (ms/cat)', width: 18, get: field('inp') },
    { header: 'Field TTFB (ms/cat)', width: 18, get: field('ttfb') },
  ];
}

// ---- Dashboard --------------------------------------------------------------------

const avgOf = (values) => {
  const nums = values.filter((v) => typeof v === 'number');
  return nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) / nums.length) : null;
};

function setTile(ws, col, label, value, bg = C.tileBg) {
  const lc = ws.getCell(`${col}4`);
  lc.value = label;
  lc.font = { bold: true, size: 10, color: { argb: C.headerFg } };
  lc.fill = solid(bg);
  lc.alignment = { horizontal: 'center', vertical: 'middle' };
  const vc = ws.getCell(`${col}5`);
  vc.value = value;
  vc.font = { bold: true, size: 22, color: { argb: C.headerFg } };
  vc.fill = solid(bg);
  vc.alignment = { horizontal: 'center', vertical: 'middle' };
}

function sectionTitle(ws, cell, text) {
  const c = ws.getCell(cell);
  c.value = text;
  c.font = { bold: true, size: 13, color: { argb: C.headerBg } };
}

function tableHead(ws, row, startCol, labels) {
  labels.forEach((h, i) => {
    const c = ws.getCell(row, startCol + i);
    c.value = h;
    c.font = { bold: true, color: { argb: C.headerFg } };
    c.fill = solid(C.headerBg);
  });
}

function dataBar(ws, ref, max) {
  ws.addConditionalFormatting({
    ref,
    rules: [{
      type: 'dataBar',
      cfvo: [{ type: 'num', value: 0 }, { type: 'num', value: max }],
      color: { argb: C.bar },
      gradient: true,
    }],
  });
}

function buildDashboard(wb, state, items, urls, seoNote) {
  const ws = wb.addWorksheet('Dashboard', { views: [{ showGridLines: false }] });
  ws.columns = [58, 16, 16, 16, 16, 16, 16, 16].map((width) => ({ width }));

  ws.mergeCells('A1:H1');
  const title = ws.getCell('A1');
  title.value = 'PageSpeed Insights \u2014 Lighthouse Report';
  title.font = { bold: true, size: 18, color: { argb: C.headerBg } };
  title.alignment = { vertical: 'middle' };
  ws.getRow(1).height = 30;

  ws.mergeCells('A2:H2');
  const sub = ws.getCell('A2');
  sub.value = `Input: ${state.fileName || ''}    Generated: ${new Date().toISOString()}`;
  sub.font = { italic: true, size: 10, color: { argb: C.muted } };

  const done = items.filter((i) => i.res?.status === 'ok');
  const failedCount = items.length - done.length;
  const perfOf = (s) => done.filter((i) => i.strategy === s).map((i) => i.res.scores.performance);
  const perfAvg = (s) => avgOf(perfOf(s));
  const retries = items.reduce((a, i) => a + (i.res?.retries || 0), 0);

  setTile(ws, 'A', 'Total URLs', urls.length);
  setTile(ws, 'B', 'Analyses', items.length);
  setTile(ws, 'C', 'Successful', done.length, C.success);
  setTile(ws, 'D', 'Failed', failedCount, failedCount > 0 ? C.failed : C.tileBg);
  setTile(ws, 'E', 'Total Retries', retries);
  setTile(ws, 'F', 'Desktop Perf', perfAvg('desktop') ?? 'n/a');
  setTile(ws, 'G', 'Mobile Perf', perfAvg('mobile') ?? 'n/a');
  setTile(ws, 'H', 'Success %', items.length ? Math.round((done.length / items.length) * 100) : 0);
  ws.getRow(4).height = 18;
  ws.getRow(5).height = 30;

  const byStrategy = (s) => done.filter((i) => i.strategy === s);

  sectionTitle(ws, 'A7', 'Desktop vs Mobile \u2014 Average Scores');
  tableHead(ws, 8, 1, ['Category', 'Desktop', 'Mobile']);
  SCORES.slice(0, 4).forEach(([k, label], i) => {
    ws.getCell(9 + i, 1).value = label;
    ws.getCell(9 + i, 2).value = avgOf(byStrategy('desktop').map((x) => x.res.scores[k]));
    ws.getCell(9 + i, 3).value = avgOf(byStrategy('mobile').map((x) => x.res.scores[k]));
  });
  dataBar(ws, 'B9:B12', 100);
  dataBar(ws, 'C9:C12', 100);

  if (seoNote) {
    ws.mergeCells('A13:F13');
    const note = ws.getCell('A13');
    note.value = seoNote;
    note.font = { italic: true, size: 10, color: { argb: C.muted } };
    note.alignment = { wrapText: true, vertical: 'top', horizontal: 'left' };
    ws.getRow(13).height = 54;
  }

  sectionTitle(ws, 'A14', 'Performance Score Distribution');
  tableHead(ws, 15, 1, ['Band', 'Desktop', 'Mobile']);
  const band = (s, test) => byStrategy(s).filter((i) => test(i.res.scores.performance)).length;
  const bands = [
    ['Good (90-100)', (v) => typeof v === 'number' && v >= 90],
    ['Average (50-89)', (v) => typeof v === 'number' && v >= 50 && v < 90],
    ['Poor (0-49)', (v) => typeof v === 'number' && v < 50],
    ['N/A', (v) => typeof v !== 'number'],
  ];
  bands.forEach(([label, test], i) => {
    ws.getCell(16 + i, 1).value = label;
    ['desktop', 'mobile'].forEach((s, j) => {
      const extra = label === 'N/A'
        ? items.filter((x) => x.strategy === s && x.res?.status !== 'ok').length : 0;
      ws.getCell(16 + i, 2 + j).value = band(s, test) + extra;
    });
  });
  const max = Math.max(urls.length, 1);
  dataBar(ws, 'B16:B19', max);
  dataBar(ws, 'C16:C19', max);

  sectionTitle(ws, 'A21', 'Failure Breakdown');
  tableHead(ws, 22, 1, ['Error Type', 'Count']);
  const errors = {};
  items.filter((i) => i.res?.status !== 'ok').forEach((i) => {
    const t = i.res?.errorType || 'SKIPPED';
    errors[t] = (errors[t] || 0) + 1;
  });
  const errRows = Object.entries(errors);
  if (!errRows.length) ws.getCell('A23').value = 'None \u{1F389}';
  errRows.forEach(([t, n], i) => {
    ws.getCell(23 + i, 1).value = t;
    ws.getCell(23 + i, 2).value = n;
  });

  const perf = (u, s) => done.find((i) => i.url === u && i.strategy === s)?.res.scores.performance;
  const lcp = (u, s) => done.find((i) => i.url === u && i.strategy === s)
    ?.res.metrics['largest-contentful-paint'];
  const ranked = urls
    .map((u) => ({
      url: u,
      d: perf(u, 'desktop'),
      m: perf(u, 'mobile'),
      key: avgOf([perf(u, 'desktop'), perf(u, 'mobile')]),
      lcp: (lcp(u, 'desktop') || 0) + (lcp(u, 'mobile') || 0),
    }))
    .filter((r) => r.key !== null)
    // Strict order (score, then LCP, then URL) so the two lists never share a page.
    .sort((a, b) => b.key - a.key || a.lcp - b.lcp || a.url.localeCompare(b.url));
  const top = ranked.slice(0, Math.min(10, Math.ceil(ranked.length / 2)));
  const low = ranked.slice(top.length).slice(-10).reverse();

  sectionTitle(ws, 'A25', 'Top Performers (by Performance)');
  sectionTitle(ws, 'A38', 'Lowest Performers (by Performance)');
  [[top, 26], [low, 39]].forEach(([list, headRow]) => {
    tableHead(ws, headRow, 1, ['URL', 'Desktop', 'Mobile']);
    list.forEach((r, i) => {
      ws.getCell(headRow + 1 + i, 1).value = r.url;
      ws.getCell(headRow + 1 + i, 2).value = r.d ?? null;
      ws.getCell(headRow + 1 + i, 3).value = r.m ?? null;
    });
    if (list.length) {
      scoreScale(ws, `B${headRow + 1}:B${headRow + list.length}`);
      scoreScale(ws, `C${headRow + 1}:C${headRow + list.length}`);
    }
  });
}

// ---- Live vs EDS comparison (pairs mode only) ------------------------------------------

const STRATEGY_ORDER = ['desktop', 'mobile'];
const PERCENT_FMT = '0.0"%"';

function pairsColumns() {
  const cols = [
    { header: 'Row', width: 8, get: (r) => r.row },
    { header: 'Source URL (Live)', width: 50, get: (r) => r.source },
    { header: 'EDS URL', width: 50, get: (r) => r.eds },
    {
      header: 'Status', width: 12, status: true, get: (r) => r.status,
    },
  ];
  SCORES.forEach(([, label], i) => {
    cols.push({
      header: `${label} \u2014 Live`, width: 13, fmt: '0', scale: true, get: (r) => r.scores[i].live,
    });
    cols.push({
      header: `${label} \u2014 EDS`, width: 13, fmt: '0', scale: true, get: (r) => r.scores[i].eds,
    });
  });
  return cols;
}

function addMovers(ws, startRow, title, list, emptyMessage) {
  sectionTitle(ws, `A${startRow}`, title);
  tableHead(ws, startRow + 1, 1, ['Source URL', 'EDS URL', 'Desktop', 'Mobile']);
  let r = startRow + 2;
  if (!list.length) {
    const c = ws.getCell(`A${r}`);
    c.value = emptyMessage;
    c.font = { italic: true, color: { argb: C.muted } };
    return r + 2;
  }
  list.forEach((g) => {
    ws.getCell(`A${r}`).value = g.source;
    ws.getCell(`B${r}`).value = g.eds;
    [g.desktopPct, g.mobilePct].forEach((v, i) => {
      const cell = ws.getCell(r, 3 + i);
      cell.value = v ?? null;
      cell.numFmt = PERCENT_FMT;
    });
    r += 1;
  });
  return r + 1;
}

function buildPairsDashboard(wb, state, cmp, seoNote) {
  const ws = wb.addWorksheet('Dashboard', { views: [{ showGridLines: false }] });
  ws.columns = [45, 45, 22, 22, 20].map((width) => ({ width }));

  ws.mergeCells('A1:E1');
  const title = ws.getCell('A1');
  title.value = 'PageSpeed Insights \u2014 Live vs EDS Comparison';
  title.font = { bold: true, size: 18, color: { argb: C.headerBg } };
  ws.getRow(1).height = 30;

  ws.mergeCells('A2:E2');
  const sub = ws.getCell('A2');
  sub.value = `Input: ${state.fileName || ''}    Generated: ${new Date().toISOString()}`;
  sub.font = { italic: true, size: 10, color: { argb: C.muted } };

  const ps = cmp.pairStatus;
  setTile(ws, 'A', 'Total Pairs', ps.total);
  setTile(ws, 'B', 'Fully Successful', ps.success, C.success);
  setTile(ws, 'C', 'Partial', ps.partial, ps.partial > 0 ? C.warnFg : C.tileBg);
  setTile(ws, 'D', 'Failed', ps.failed, ps.failed > 0 ? C.failed : C.tileBg);
  setTile(ws, 'E', 'Total Comparisons', ps.comparisons);
  ws.getRow(4).height = 18;
  ws.getRow(5).height = 30;

  let r = 7;
  STRATEGY_ORDER.filter((s) => cmp.strategies[s]).forEach((s) => {
    sectionTitle(ws, `A${r}`, `${LABEL[s]} \u2014 Live vs EDS Average Scores`);
    tableHead(ws, r + 1, 1, ['Metric', 'Live Avg', 'EDS Avg', 'Improvement %']);
    cmp.strategies[s].stats.forEach((st, i) => {
      const row = r + 2 + i;
      ws.getCell(row, 1).value = st.label;
      ws.getCell(row, 2).value = st.liveAvg;
      ws.getCell(row, 3).value = st.edsAvg;
      const pct = ws.getCell(row, 4);
      pct.value = st.improvement;
      pct.numFmt = PERCENT_FMT;
    });
    dataBar(ws, `B${r + 2}:B${r + 5}`, 100);
    dataBar(ws, `C${r + 2}:C${r + 5}`, 100);
    r += 7;
  });
  r = addMovers(ws, r, 'Top 10 Performance Gains in EDS', cmp.movers.gains, 'No performance gains found.');
  addMovers(ws, r, 'Top 10 Performance Declines in EDS', cmp.movers.declines, 'No performance declines found.');
  centerWrap(ws);
  if (seoNote) {
    ws.mergeCells(`A${r}:E${r}`);
    const note = ws.getCell(`A${r}`);
    note.value = seoNote;
    note.font = { italic: true, size: 10, color: { argb: C.muted } };
    note.alignment = { wrapText: true, vertical: 'top', horizontal: 'left' };
    ws.getRow(r).height = 54;
  }
}

function buildPairsWorkbook(wb, state, cmp, seoNote) {
  buildPairsDashboard(wb, state, cmp, seoNote);
  const sheet = {
    align: 'center', height: 26, center: true, freeze: false,
  };
  STRATEGY_ORDER.filter((s) => cmp.strategies[s]).forEach((s) => {
    addTable(wb, `${LABEL[s]} Comparison`, pairsColumns(), cmp.strategies[s].rows, sheet);
  });
}

// ---- Entry point ---------------------------------------------------------------------------

function download(buffer, name) {
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function buildListWorkbook(wb, state, getResult, seoNote) {
  const urls = [...new Set(state.pairs.flatMap((p) => [p.source, p.eds]).filter(Boolean))];
  const items = state.strategies.flatMap((strategy) => urls.map((url) => (
    { url, strategy, res: getResult(strategy, url) })));

  buildDashboard(wb, state, items, urls, seoNote);
  state.strategies.forEach((s) => {
    addTable(wb, `${LABEL[s]} Results`, resultColumns(), items.filter((i) => i.strategy === s));
  });
  state.strategies.forEach((s) => {
    const rows = items.filter((i) => i.strategy === s);
    addTable(wb, `${LABEL[s]} Detailed Metrics`, detailColumns(), rows);
  });
}

/**
 * @param {object} ExcelJS - the ExcelJS global
 * @param {object} state - { mode, pairs, strategies, fileName }
 * @param {Function} getResult - (strategy, url) => result record
 * @param {object} [comparison] - Live vs EDS comparison data, used when mode is 'pairs'
 * @param {string} [seoNote] - explanation added to the Dashboard when pages are noindexed
 */
export default async function downloadWorkbook(ExcelJS, state, getResult, comparison, seoNote) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'pagespeed-lighthouse';
  wb.created = new Date();

  if (state.mode === 'pairs' && comparison) buildPairsWorkbook(wb, state, comparison, seoNote);
  else buildListWorkbook(wb, state, getResult, seoNote);

  const base = (state.fileName || 'lighthouse').replace(/\.[^.]+$/, '');
  download(await wb.xlsx.writeBuffer(), `${base}_lighthouse_results.xlsx`);
}
