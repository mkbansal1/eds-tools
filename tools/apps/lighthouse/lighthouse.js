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
 * Lighthouse Scores: the Experience Workspace app, opened at
 * https://da.live/app/<org>/<repo>/tools/apps/lighthouse/lighthouse. It reads a list of page URLs
 * (Excel, CSV or pasted), runs Google PageSpeed Insights for each in the browser with the user's
 * own API key, shows the scores and builds an Excel report. No backend; nothing leaves the
 * browser except the calls to Google.
 */
import readCsv, { toCsv } from './scripts/csv.js';

// Google's PSI endpoint is a fixed public API, so it is a constant.
const PSI_ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
const CONCURRENCY = 2;
// Pacing and retry values mirror the pagespeed-lighthouse CLI defaults.
const MIN_SPACING_MS = 250;
const MAX_RETRIES = 4;
const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 60000;
const DOC_RETRIES = 2;
const RETRY_PASS_WAITS_MS = [30000, 60000];
const TRANSIENT_DOC_ERROR = /NOT_HTML|FAILED_DOCUMENT_REQUEST|ERRORED_DOCUMENT_REQUEST/;
const TIMEOUT_MS = 120000;

const SRC_ALIASES = ['source url', 'live url', 'source', 'live'];
const EDS_ALIASES = ['eds url', 'eds', 'aem url'];
const SINGLE_ALIASES = ['url', 'page url'];

const SCORE_KEYS = [
  ['performance', 'Performance'],
  ['accessibility', 'Accessibility'],
  ['best-practices', 'Best Practices'],
  ['seo', 'SEO'],
];
const EXTRA_AUDITS = ['interactive', 'max-potential-fid'];
const METRIC_KEYS = [
  ['largest-contentful-paint', 'LCP (ms)'],
  ['cumulative-layout-shift', 'CLS'],
  ['total-blocking-time', 'TBT (ms)'],
  ['first-contentful-paint', 'FCP (ms)'],
  ['speed-index', 'Speed Index (ms)'],
];

const sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

const resultKey = (strategy, url) => `${strategy}|${url}`;

// The key lives in the tab's session storage. Inside a frame the browser can block storage, so
// the tool then just keeps the key in the field.
const KEY_STORE = 'lh-key';
const session = {
  get() {
    try {
      return sessionStorage.getItem(KEY_STORE) || '';
    } catch (e) {
      return '';
    }
  },
  set(value) {
    try {
      sessionStorage.setItem(KEY_STORE, value);
    } catch (e) {
      // storage blocked: the key stays in the field only
    }
  },
  clear() {
    try {
      sessionStorage.removeItem(KEY_STORE);
    } catch (e) {
      // storage blocked: nothing was stored
    }
  },
};

const failure = (fields) => ({ status: 'failed', timestamp: new Date().toISOString(), ...fields });

function backoff(retriesDone) {
  const capped = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** retriesDone);
  return Math.floor(capped / 2 + (Math.random() * capped) / 2);
}

// Spaces request starts and lets one throttled request pause all workers.
function createGate() {
  let next = 0;
  return {
    async wait() {
      const now = Date.now();
      const at = Math.max(next, now);
      next = at + MIN_SPACING_MS;
      if (at > now) await sleep(at - now);
    },
    pause(ms) {
      next = Math.max(next, Date.now() + ms);
    },
  };
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function scoreClass(s) {
  if (s === null || s === undefined || s === '') return 'na';
  if (s >= 90) return 'good';
  return s >= 50 ? 'average' : 'poor';
}

// A link that opens in a new tab.
function link(text, href) {
  const a = el('a', '', text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

// ExcelJS is a classic script (it sets window.ExcelJS), loaded on the first Download Excel.
async function loadExcelJS() {
  if (!window.ExcelJS) {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = new URL('./vendor/exceljs.min.js', import.meta.url).href;
      script.onload = resolve;
      script.onerror = () => {
        script.remove();
        reject(new Error('the Excel library could not be loaded'));
      };
      document.head.append(script);
    });
  }
  return window.ExcelJS;
}

// A full http(s) address. Whitespace is refused: the URL parser would otherwise encode a space
// or drop a tab, and two addresses separated by one would become one wrong address.
function isHttpUrl(v) {
  if (/\s/.test(v)) return false;
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

// The sample to download: both columns, so it can be cut down to one.
const SAMPLE_ROWS = [
  ['Source URL', 'EDS URL'],
  ['https://www.example.com/', 'https://main--mysite--myorg.aem.live/'],
  ['https://www.example.com/products', 'https://main--mysite--myorg.aem.live/products'],
  ['https://www.example.com/about', 'https://main--mysite--myorg.aem.live/about'],
];

async function parseFile(file) {
  const rows = await readCsv(file);
  const headers = (rows[0] || []).map((h) => String(h).trim().toLowerCase());
  const find = (aliases) => headers.findIndex((h) => aliases.includes(h));
  const s = find(SRC_ALIASES);
  const e = find(EDS_ALIASES);
  const single = find(SINGLE_ALIASES);
  const data = rows.slice(1);
  const clean = (v) => String(v || '').trim();

  const result = (mode, pairs) => ({ mode, pairs, skipped: data.length - pairs.length });

  if (s >= 0 && e >= 0) {
    const pairs = data
      .map((r) => ({ source: clean(r[s]), eds: clean(r[e]) }))
      .filter((p) => isHttpUrl(p.source) && isHttpUrl(p.eds));
    return result('pairs', pairs);
  }
  const idx = e >= 0 ? e : single;
  if (idx >= 0) {
    return result('eds', data.map((r) => ({ eds: clean(r[idx]) })).filter((p) => isHttpUrl(p.eds)));
  }
  if (s >= 0) {
    const pairs = data.map((r) => ({ source: clean(r[s]) })).filter((p) => isHttpUrl(p.source));
    return result('source', pairs);
  }
  throw new Error('No address column found. The first row must name the columns "Source URL" and/or "EDS URL", as in the sample file.');
}

// Pasted text: one address per line (EDS pages), or a live and an EDS address on the same line,
// separated by a comma. A first line without an address (a copied header row) is ignored.
function parseText(text) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const body = lines.filter((l, i) => i > 0 || /https?:\/\//i.test(l));
  const rows = body.map((l) => l.split(',').map((c) => c.trim()));
  const sizes = new Set(rows.map((r) => r.length));
  if (sizes.size > 1 || [...sizes].some((n) => n > 2)) {
    throw new Error('Use the same layout on every line: one address, or a live and an EDS address separated by a comma.');
  }
  const valid = rows.filter((r) => r.every(isHttpUrl));
  const skipped = rows.length - valid.length;
  // two addresses on a line without a comma between them
  const noComma = rows.some((r) => r.some((c) => /https?:\/\/\S*\s+https?:\/\//i.test(c)));
  const hint = noComma ? 'separate the two addresses with a comma' : '';
  if (sizes.has(2)) {
    return {
      mode: 'pairs', pairs: valid.map(([source, eds]) => ({ source, eds })), skipped, hint,
    };
  }
  return {
    mode: 'eds', pairs: valid.map(([eds]) => ({ eds })), skipped, hint,
  };
}

const fieldCell = (m) => (m ? `${m.percentile} / ${m.category}` : '');

function parseResult(json, retries) {
  const lh = json.lighthouseResult;
  const le = json.loadingExperience;
  const fm = le?.metrics || {};
  const out = {
    status: 'ok',
    scores: {},
    metrics: {},
    displays: {},
    retries,
    httpStatus: 200,
    timestamp: new Date().toISOString(),
    lighthouseVersion: lh.lighthouseVersion || '',
    finalUrl: lh.finalDisplayedUrl || lh.finalUrl || '',
    fetchTime: lh.fetchTime || '',
    blockedFromIndexing: lh.audits['is-crawlable']?.score === 0,
    field: {
      overall: le?.overall_category || 'N/A',
      lcp: fieldCell(fm.LARGEST_CONTENTFUL_PAINT_MS),
      fcp: fieldCell(fm.FIRST_CONTENTFUL_PAINT_MS),
      cls: fieldCell(fm.CUMULATIVE_LAYOUT_SHIFT_SCORE),
      inp: fieldCell(fm.INTERACTION_TO_NEXT_PAINT),
      ttfb: fieldCell(fm.EXPERIMENTAL_TIME_TO_FIRST_BYTE),
    },
  };
  SCORE_KEYS.forEach(([k]) => {
    const sc = lh.categories[k]?.score;
    out.scores[k] = typeof sc === 'number' ? Math.round(sc * 100) : null;
  });
  [...METRIC_KEYS.map(([k]) => k), ...EXTRA_AUDITS].forEach((k) => {
    const audit = lh.audits[k];
    const v = audit?.numericValue;
    if (typeof v !== 'number') {
      out.metrics[k] = null;
    } else {
      out.metrics[k] = k === 'cumulative-layout-shift' ? Math.round(v * 1000) / 1000 : Math.round(v);
    }
    out.displays[k] = audit?.displayValue || '';
  });
  return out;
}

async function callPsi(url, strategy, key, signal, gate, attempt = 0) {
  await gate.wait();
  const params = new URLSearchParams({ url, strategy, key });
  SCORE_KEYS.forEach(([k]) => params.append('category', k));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  signal.addEventListener('abort', () => ctrl.abort(), { once: true });
  try {
    const resp = await fetch(`${PSI_ENDPOINT}?${params}`, { signal: ctrl.signal });
    if (resp.ok) return parseResult(await resp.json(), attempt);
    let msg = `HTTP ${resp.status}`;
    let type = `HTTP_${resp.status}`;
    try {
      const err = (await resp.json()).error;
      msg = err.message;
      type = err.errors?.[0]?.reason || err.status || type;
    } catch (e) {
      // keep the HTTP status message
    }
    // aem.live can briefly answer Google with a non-HTML page; PSI reports it as HTTP 400.
    const transientDoc = resp.status === 400 && TRANSIENT_DOC_ERROR.test(msg);
    const retryable = resp.status === 429 || resp.status >= 500 || transientDoc;
    const limit = transientDoc ? DOC_RETRIES : MAX_RETRIES;
    if (retryable && attempt < limit && !signal.aborted) {
      const delay = transientDoc ? (attempt + 1) * 5000 : backoff(attempt);
      if (resp.status === 429) gate.pause(delay);
      await sleep(delay);
      return callPsi(url, strategy, key, signal, gate, attempt + 1);
    }
    return failure({
      error: msg, errorType: type, httpStatus: resp.status, retries: attempt,
    });
  } catch (e) {
    if (signal.aborted) return failure({ error: 'Cancelled', errorType: 'CANCELLED', retries: attempt });
    if (attempt < MAX_RETRIES) {
      await sleep(backoff(attempt));
      return callPsi(url, strategy, key, signal, gate, attempt + 1);
    }
    return failure({ error: e.message, errorType: 'NETWORK', retries: attempt });
  } finally {
    clearTimeout(timer);
  }
}

async function runAll(jobs, key, signal, onProgress) {
  const results = {};
  const gate = createGate();
  let done = 0;
  const runPass = async (list, isSecondPass) => {
    const queue = [...list];
    const worker = async () => {
      const job = queue.shift();
      if (!job || signal.aborted) return;
      const rec = await callPsi(job.url, job.strategy, key, signal, gate);
      results[resultKey(job.strategy, job.url)] = rec;
      if (!isSecondPass) {
        done += 1;
        onProgress(done, jobs.length, '');
      }
      await worker();
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  };

  await runPass(jobs, false);

  // The site can fail a burst of Google fetches that succeed again shortly after.
  const pending = () => jobs.filter((j) => {
    const rec = results[resultKey(j.strategy, j.url)];
    return rec?.status === 'failed' && TRANSIENT_DOC_ERROR.test(rec.error || '');
  });
  const passes = RETRY_PASS_WAITS_MS.map((ms, i) => ({ ms, n: i + 1 }));
  await passes.reduce(async (prev, { ms, n }) => {
    await prev;
    const failed = pending();
    if (!failed.length || signal.aborted) return;
    const count = failed.length;
    const wait = ms / 1000;
    onProgress(done, jobs.length, `Waiting ${wait}s, then retrying ${count} failed (pass ${n})`);
    await sleep(ms);
    if (signal.aborted) return;
    onProgress(done, jobs.length, `Retrying ${count} failed request(s) (pass ${n})`);
    await runPass(failed, true);
  }, Promise.resolve());
  return results;
}

function badge(value) {
  return el('span', `lhx-badge ${scoreClass(value)}`, value ?? 'n/a');
}

const SCORE_DEADBAND = 2;
const TIMING_DEADBAND_PCT = 5;

const round = (n, decimals = 0) => {
  const f = 10 ** decimals;
  return Math.round(n * f) / f;
};

const avg1 = (values) => {
  const nums = values.filter((v) => typeof v === 'number');
  return nums.length ? round(nums.reduce((a, b) => a + b, 0) / nums.length, 1) : null;
};

const signed = (n, suffix = '') => `${n > 0 ? '+' : ''}${n}${suffix}`;

// Same rules as the pagespeed-lighthouse CLI: a positive diff always means EDS is better.
function compareValues(group, live, eds, decimals = 0) {
  if (typeof live !== 'number' || typeof eds !== 'number') {
    return {
      live: live ?? null, eds: eds ?? null, diff: null, pct: null, verdict: 'na',
    };
  }
  const raw = group === 'score' ? eds - live : live - eds;
  const pct = live !== 0 ? (raw / Math.abs(live)) * 100 : null;
  const dir = raw > 0 ? 'better' : 'worse';
  let verdict;
  if (group === 'score') verdict = Math.abs(raw) <= SCORE_DEADBAND ? 'same' : dir;
  else if (pct === null) verdict = raw === 0 ? 'same' : dir;
  else verdict = Math.abs(pct) <= TIMING_DEADBAND_PCT ? 'same' : dir;
  return {
    live, eds, diff: round(raw, decimals), pct: pct === null ? null : round(pct, 1), verdict,
  };
}

function pairStatus(live, eds) {
  const ok = [live, eds].filter((r) => r?.status === 'ok').length;
  if (ok === 2) return 'Success';
  return ok === 0 ? 'Failed' : 'Partial';
}

// Per-strategy rows and averages, plus overall pair status and the biggest movers.
function buildComparison(state, getResult) {
  const strategies = {};
  state.strategies.forEach((s) => {
    const rows = state.pairs.map((p, i) => {
      const live = getResult(s, p.source);
      const eds = getResult(s, p.eds);
      return {
        row: i + 1,
        source: p.source,
        eds: p.eds,
        status: pairStatus(live, eds),
        errors: [
          live?.status === 'ok' ? '' : `Live: ${live?.error || 'no result'}`,
          eds?.status === 'ok' ? '' : `EDS: ${eds?.error || 'no result'}`,
        ].filter(Boolean),
        scores: SCORE_KEYS.map(([k]) => compareValues(
          'score',
          live?.scores?.[k],
          eds?.scores?.[k],
        )),
        vitals: METRIC_KEYS.map(([k]) => compareValues(
          'timing',
          live?.metrics?.[k],
          eds?.metrics?.[k],
          k === 'cumulative-layout-shift' ? 3 : 0,
        )),
      };
    });
    const stats = SCORE_KEYS.map(([, label], i) => {
      const liveAvg = avg1(rows.map((r) => r.scores[i].live));
      const edsAvg = avg1(rows.map((r) => r.scores[i].eds));
      const counts = { better: 0, worse: 0, same: 0 };
      rows.forEach((r) => {
        if (counts[r.scores[i].verdict] !== undefined) counts[r.scores[i].verdict] += 1;
      });
      const hasBoth = liveAvg && edsAvg !== null;
      return {
        label,
        liveAvg,
        edsAvg,
        counts,
        improvement: hasBoth ? round(((edsAvg - liveAvg) / liveAvg) * 100, 1) : null,
      };
    });
    strategies[s] = { rows, stats };
  });

  const used = Object.keys(strategies);
  const status = { success: 0, partial: 0, failed: 0 };
  state.pairs.forEach((p, i) => {
    const all = used.map((s) => strategies[s].rows[i].status);
    if (all.every((x) => x === 'Success')) status.success += 1;
    else if (all.every((x) => x === 'Failed')) status.failed += 1;
    else status.partial += 1;
  });
  const ranked = state.pairs.map((p, i) => {
    const desktopPct = strategies.desktop?.rows[i].scores[0].pct ?? null;
    const mobilePct = strategies.mobile?.rows[i].scores[0].pct ?? null;
    return {
      source: p.source, eds: p.eds, desktopPct, mobilePct, primary: desktopPct ?? mobilePct,
    };
  }).filter((g) => typeof g.primary === 'number');
  const byPrimary = (sign) => ranked
    .filter((g) => g.primary * sign > 0)
    .sort((a, b) => (b.primary - a.primary) * sign)
    .slice(0, 10);
  return {
    strategies,
    pairStatus: {
      ...status, total: state.pairs.length, comparisons: state.pairs.length * used.length,
    },
    movers: { gains: byPrimary(1), declines: byPrimary(-1) },
  };
}

function pairTile(stat) {
  const tile = el('div', `tile ${scoreClass(stat.edsAvg)}`);
  const nums = el('span', 'tile-pair');
  nums.append(
    el('span', '', stat.liveAvg ?? 'n/a'),
    el('span', 'arrow', ' \u2192 '),
    el('span', '', stat.edsAvg ?? 'n/a'),
  );
  const imp = stat.improvement;
  const verdict = imp === null ? 'na' : (imp > 0 && 'better') || (imp < 0 && 'worse') || 'same';
  const { better, worse, same } = stat.counts;
  tile.append(
    el('span', 'tile-label', `${stat.label} (Live \u2192 EDS)`),
    nums,
    el('span', `chip ${verdict}`, imp === null ? 'n/a' : signed(imp, '%')),
    el('span', 'tile-sub', `${better} better \u00b7 ${worse} worse \u00b7 ${same} same`),
  );
  return tile;
}

function pageCell(r) {
  const td = el('td', 'page-cell');
  let path = r.eds;
  try {
    const u = new URL(r.eds);
    path = `${u.pathname}${u.search}`;
  } catch (e) {
    // show the full text when it is not a parseable URL
  }
  const label = el('strong', '', path);
  label.title = `Live: ${r.source}\nEDS: ${r.eds}`;
  const links = el('span', 'page-links');
  links.append(link('Live', r.source), link('EDS', r.eds));
  td.append(label, links);
  return td;
}

function vitalCell(c, key) {
  const digits = key === 'cumulative-layout-shift' ? 3 : 0;
  const fmt = (v) => (typeof v === 'number'
    ? v.toLocaleString('en-US', { maximumFractionDigits: digits }) : 'n/a');
  const td = el('td', `vital ${c.verdict}`);
  td.append(el('span', 'live', fmt(c.live)), el('span', 'arrow', ' \u2192 '), el('strong', '', fmt(c.eds)));
  if (c.pct !== null) td.title = `${signed(c.pct, '%')} vs Live (positive means EDS is better)`;
  return td;
}

function statusCell(r) {
  const td = el('td', `status-cell ${r.status.toLowerCase()}`, r.status);
  r.errors.forEach((msg) => td.append(el('div', 'err', msg)));
  return td;
}

function drawPairs(tiles, legend, tableWrap, comparison, active) {
  const { rows, stats } = comparison.strategies[active];
  stats.forEach((st) => tiles.append(pairTile(st)));
  legend.textContent = 'Change = EDS minus Live. Green: EDS is better. Red: EDS is worse. '
    + 'Grey: within noise (2 points for scores, 5% for timings). Timings show Live \u2192 EDS.';

  const th = (text, rowSpan, colSpan, cls = '') => {
    const e = el('th', cls, text);
    if (rowSpan) e.rowSpan = rowSpan;
    if (colSpan) e.colSpan = colSpan;
    return e;
  };
  const top = el('tr');
  const sub = el('tr');
  top.append(th('Page', 2));
  SCORE_KEYS.forEach(([, name]) => {
    top.append(th(name, 0, 3, 'group'));
    ['Live', 'EDS', 'Change'].forEach((c) => sub.append(th(c)));
  });
  METRIC_KEYS.forEach(([, name]) => top.append(th(name, 2)));
  top.append(th('Status', 2));
  const thead = el('thead');
  thead.append(top, sub);

  const body = el('tbody');
  rows.forEach((r) => {
    const tr = el('tr');
    tr.append(pageCell(r));
    r.scores.forEach((c) => {
      const live = el('td');
      live.append(badge(c.live));
      const eds = el('td');
      eds.append(badge(c.eds));
      const change = el('td');
      change.append(el('span', `chip ${c.verdict}`, c.diff === null ? 'n/a' : signed(c.diff)));
      tr.append(live, eds, change);
    });
    r.vitals.forEach((c, i) => tr.append(vitalCell(c, METRIC_KEYS[i][0])));
    tr.append(statusCell(r));
    body.append(tr);
  });
  const table = el('table', 'cmp-table');
  table.append(thead, body);
  tableWrap.append(table);
}

// Adobe-hosted preview/live domains always send "X-Robots-Tag: noindex".
const AEM_HOST = /^https?:\/\/[^/]+\.(aem|hlx)\.(page|live)(\/|$)/i;

function seoNote(state, getResult) {
  const urls = new Set();
  state.pairs.forEach((p) => [p.source, p.eds].filter(Boolean).forEach((u) => {
    const flagged = state.strategies.some((s) => {
      const r = getResult(s, u);
      return r?.status === 'ok' && r.blockedFromIndexing;
    });
    if (flagged && AEM_HOST.test(u)) urls.add(u);
  }));
  if (!urls.size) return '';
  const n = urls.size;
  const fair = state.mode === 'pairs'
    ? ' For a fair Live vs EDS comparison, test the EDS pages on their production address.'
    : '';
  return `Why is SEO lower? ${n} page${n === 1 ? ' is' : 's are'} on aem.page / aem.live, which ask Google not to list them, so Lighthouse lowers SEO (to about 69). That's expected, not a fault, and doesn't happen on the production address.${fair}`;
}

async function downloadExcel(state) {
  const { default: downloadWorkbook } = await import('./scripts/excel.js');
  const ExcelJS = await loadExcelJS();
  const getResult = (strategy, url) => state.results[resultKey(strategy, url)];
  const comparison = state.mode === 'pairs' ? buildComparison(state, getResult) : null;
  await downloadWorkbook(ExcelJS, state, getResult, comparison, seoNote(state, getResult));
}

// The run's requests with no successful result: failed, or never started (Cancel).
const unfinishedJobs = (state) => state.jobs
  .filter((j) => state.results[resultKey(j.strategy, j.url)]?.status !== 'ok');

function renderResults(container, state, onRetry) {
  container.textContent = '';
  let active = state.strategies[0];

  const tabs = el('div', 'tabs');
  const tiles = el('div', 'tiles');
  const legend = el('p', 'legend');
  const tableWrap = el('div', 'table-wrap');

  const drawList = () => {
    tiles.textContent = '';
    legend.textContent = '';
    tableWrap.textContent = '';
    const primary = state.mode === 'source' ? 'Live' : 'EDS';
    const edsRes = state.pairs
      .map((p) => state.results[resultKey(active, p.eds || p.source)])
      .filter((r) => r?.status === 'ok');
    SCORE_KEYS.forEach(([k, n]) => {
      const vals = edsRes.map((r) => r.scores[k]).filter((v) => typeof v === 'number');
      const avg = vals.length ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null;
      const tile = el('div', `tile ${scoreClass(avg)}`);
      tile.append(el('span', 'tile-value', avg ?? 'n/a'), el('span', 'tile-label', `Avg ${primary} ${n}`));
      tiles.append(tile);
    });

    const table = el('table');
    const thead = el('thead');
    const head = el('tr');
    ['Page', ...SCORE_KEYS.map(([, n]) => n), ...METRIC_KEYS.map(([, n]) => n), 'Status']
      .forEach((c) => head.append(el('th', '', c)));
    thead.append(head);
    const body = el('tbody');
    state.pairs.forEach((p) => {
      const url = p.eds || p.source;
      const res = state.results[resultKey(active, url)];
      const tr = el('tr');
      const td = el('td');
      td.append(link(url, url));
      tr.append(td);
      SCORE_KEYS.forEach(([k]) => {
        const c = el('td');
        c.append(badge(res?.scores?.[k]));
        tr.append(c);
      });
      METRIC_KEYS.forEach(([k]) => tr.append(el('td', '', res?.metrics?.[k] ?? '')));
      let status = 'Not run';
      if (res?.status === 'ok') status = 'Scored';
      else if (res?.status === 'failed') status = `Failed: ${res.error}`;
      tr.append(el('td', `status-cell ${res?.status || 'skipped'}`, status));
      body.append(tr);
    });
    table.append(thead, body);
    tableWrap.append(table);
  };

  const comparison = state.mode === 'pairs'
    ? buildComparison(state, (s, u) => state.results[resultKey(s, u)])
    : null;
  const draw = () => {
    if (!comparison) {
      drawList();
      return;
    }
    tiles.textContent = '';
    tableWrap.textContent = '';
    drawPairs(tiles, legend, tableWrap, comparison, active);
  };

  state.strategies.forEach((s) => {
    const btn = el('button', 'tab small', s === 'mobile' ? 'Mobile' : 'Desktop');
    btn.type = 'button';
    btn.setAttribute('aria-pressed', s === active);
    btn.addEventListener('click', () => {
      active = s;
      tabs.querySelectorAll('.tab').forEach((t) => t.setAttribute('aria-pressed', t === btn));
      draw();
    });
    tabs.append(btn);
  });

  const actions = el('div', 'actions');
  const dlError = el('p', 'error');
  dlError.setAttribute('role', 'alert');
  dlError.hidden = true;
  const dl = el('button', 'primary small', 'Download Excel');
  dl.type = 'button';
  dl.addEventListener('click', async () => {
    dl.disabled = true;
    dl.textContent = 'Preparing Excel…';
    dlError.hidden = true;
    try {
      await downloadExcel(state);
    } catch (e) {
      dlError.textContent = `The Excel report could not be created (${e.message}). Check your connection and try again.`;
      dlError.hidden = false;
    } finally {
      dl.disabled = false;
      dl.textContent = 'Download Excel';
    }
  });
  actions.append(dl);

  // Failed requests, and those a Cancel stopped before they started, can be run again.
  const unfinished = unfinishedJobs(state).length;
  if (unfinished) {
    const retry = el('button', 'small', `Retry ${unfinished} unfinished request${unfinished === 1 ? '' : 's'}`);
    retry.type = 'button';
    retry.title = 'Runs again the requests that failed or were skipped, and keeps the others';
    retry.addEventListener('click', onRetry);
    actions.append(retry);
  }

  const toolbar = el('div', 'toolbar');
  toolbar.append(tabs, actions);
  const note = seoNote(state, (s, u) => state.results[resultKey(s, u)]);
  container.append(toolbar, dlError, tiles);
  if (note) container.append(el('p', 'seo-note', note));
  container.append(legend, tableWrap);
  draw();
}

// Help popups: an (i) button opens a modal dialog with a header (icon, title, summary), the
// help, and a footer with the main action and Close. Esc, Close or a click outside closes it;
// focus then returns to the button.
const supportsClosedBy = 'closedBy' in HTMLDialogElement.prototype;
const ICONS = {
  pages: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M7 5h9M7 10h9M7 15h9"/><circle cx="3.5" cy="5" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="15" r="1" fill="currentColor" stroke="none"/></svg>',
  key: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6.5" cy="13.5" r="3.5"/><path d="M9 11l7.5-7.5M14 6l2 2M12 8l1.5 1.5"/></svg>',
};

function helpDialog(id, {
  title, summary, icon, body, action,
}) {
  const dialog = el('dialog', 'lhx-dialog');
  dialog.id = id;
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', `${id}-title`);
  dialog.setAttribute('aria-describedby', `${id}-summary`);

  const head = el('div', 'lhx-dialog-head');
  const iconEl = el('span', 'lhx-dialog-icon');
  iconEl.innerHTML = ICONS[icon];
  const heading = el('div', 'lhx-dialog-heading');
  const h = el('h2', '', title);
  h.id = `${id}-title`;
  const sum = el('p', '', summary);
  sum.id = `${id}-summary`;
  heading.append(h, sum);
  const x = el('button', 'lhx-dialog-x', '×');
  x.type = 'button';
  x.setAttribute('aria-label', 'Close');
  x.addEventListener('click', () => dialog.close());
  head.append(iconEl, heading, x);

  const content = el('div', 'lhx-dialog-body');
  content.append(...body);

  const foot = el('div', 'lhx-dialog-foot');
  const close = el('button', 'lhx-btn', 'Close');
  close.type = 'button';
  close.addEventListener('click', () => dialog.close());
  foot.append(close, action);

  dialog.append(head, content, foot);
  // Safari doesn't support closedby yet: close on a click on the backdrop.
  if (!supportsClosedBy) {
    dialog.addEventListener('click', (ev) => {
      if (ev.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      const inside = r.top <= ev.clientY && ev.clientY <= r.bottom
        && r.left <= ev.clientX && ev.clientX <= r.right;
      if (!inside) dialog.close();
    });
  }
  document.body.append(dialog);

  const btn = el('button', 'info-btn', 'i');
  btn.type = 'button';
  btn.setAttribute('aria-label', title);
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.addEventListener('click', () => dialog.showModal());
  return btn;
}

// Building blocks for the help
const para = (...parts) => {
  const e = el('p');
  e.append(...parts);
  return e;
};
const code = (text) => el('code', '', text);
const section = (title, ...nodes) => {
  const e = el('section', 'lhx-section');
  e.append(el('h3', '', title), ...nodes);
  return e;
};
// An example: a label, then one address (or pair) per line, never wrapped.
const example = (label, lines) => {
  const e = el('figure', 'lhx-example');
  e.append(el('figcaption', '', label));
  const pre = el('pre');
  pre.append(el('code', '', lines.join('\n')));
  e.append(pre);
  return e;
};
// The CSV columns and what each choice does.
const columnsTable = (rows) => {
  const table = el('table', 'lhx-columns');
  const head = el('tr');
  head.append(el('th', 'lhx-col-head', 'Columns'), el('th', 'lhx-col-head', 'Result'));
  const thead = el('thead');
  thead.append(head);
  const tbody = el('tbody');
  rows.forEach(([cols, result]) => {
    const tr = el('tr');
    const td = el('td', 'lhx-col-cell');
    cols.forEach((c, i) => td.append(...(i ? [' + ', code(c)] : [code(c)])));
    tr.append(td, el('td', 'lhx-col-cell', result));
    tbody.append(tr);
  });
  table.append(thead, tbody);
  return table;
};
const callout = (title, items) => {
  const e = el('div', 'lhx-callout');
  const ul = el('ul');
  items.forEach((t) => ul.append(el('li', '', t)));
  e.append(el('h3', '', title), ul);
  return e;
};
const steps = (items) => {
  const ol = el('ol', 'lhx-steps');
  items.forEach((t) => ol.append(el('li', '', t)));
  return ol;
};

// The sample CSV, made in the browser from SAMPLE_ROWS (no file in the repository).
function sampleLink(text, cls = 'sample-link') {
  const a = el('a', cls, text);
  a.href = URL.createObjectURL(new Blob([toCsv(SAMPLE_ROWS)], { type: 'text/csv' }));
  a.download = 'lighthouse-scores-sample.csv';
  return a;
}

// The line under the Pages box: what is ready, and what was skipped.
function readyText(parsed) {
  const n = parsed.pairs.length;
  const s = n === 1 ? '' : 's';
  let found = 'No valid page addresses yet';
  if (n && parsed.mode === 'pairs') found = `${n} page pair${s} ready to compare`;
  else if (n && parsed.mode === 'source') found = `${n} live page${s} ready to score`;
  else if (n) found = `${n} page${s} ready to score`;
  const k = parsed.skipped;
  const skipped = k
    ? ` · ${k} line${k === 1 ? '' : 's'} skipped: ${parsed.hint || 'not a valid address'}`
    : '';
  return `${found}${skipped}`;
}

const KEY_URL = 'https://developers.google.com/speed/docs/insights/v5/get-started';

// Markers password managers and autofill respect (1Password, LastPass, Bitwarden, Dashlane):
// these fields hold page addresses and an API key, not sign-in details.
function ignoreAutofill(field) {
  field.setAttribute('autocomplete', 'off');
  field.setAttribute('data-1p-ignore', '');
  field.setAttribute('data-lpignore', 'true');
  field.setAttribute('data-bwignore', '');
  field.setAttribute('data-form-type', 'other');
}

function init(block) {
  block.textContent = '';
  const state = {
    mode: '', pairs: [], strategies: [], jobs: [], results: {},
  };
  let controller = null;

  const form = el('div', 'form');

  // Left: Pages, with the sample and Upload on the right of its label
  const pages = el('div', 'pages');
  const pagesHead = el('div', 'field-head');
  const pasteLabel = el('label', '', 'Pages');
  pasteLabel.htmlFor = 'lh-paste';
  const pagesHelp = helpDialog('lh-pages-help', {
    title: 'Adding pages',
    summary: 'Paste addresses or upload a CSV file. Each line is a page to score, or a live and an EDS page to compare.',
    icon: 'pages',
    body: [
      section(
        'Paste addresses',
        para('Enter one address per line. To compare, put the live address first and the EDS address second, separated by a comma.'),
        example('Score pages', [
          'https://main--mysite--myorg.aem.live/',
          'https://main--mysite--myorg.aem.live/about',
        ]),
        example('Compare live and EDS pages', [
          'https://www.example.com/,https://main--mysite--myorg.aem.live/',
          'https://www.example.com/about,https://main--mysite--myorg.aem.live/about',
        ]),
      ),
      section(
        'Upload a CSV file',
        para('Use a comma-separated .csv file. Its first row names the columns:'),
        columnsTable([
          [['Source URL', 'EDS URL'], 'Compares each live page with its EDS version'],
          [['EDS URL'], 'Scores the EDS pages'],
          [['Source URL'], 'Scores the live pages'],
        ]),
        para('Start from the sample file and replace the example addresses. In Excel, save the file as CSV (Comma delimited).'),
      ),
      callout('Before you run', [
        'Use full addresses that start with https://. Invalid lines are skipped, and a page listed twice is scored once.',
        'Pages must be publicly accessible: PageSpeed Insights loads them from Google\'s servers, so pages behind a sign-in can\'t be scored.',
        'Allow about 13 seconds per page and device. Two pages are scored at a time.',
      ]),
    ],
    action: sampleLink('Download sample CSV', 'lhx-btn primary'),
  });
  const upload = el('label', 'upload');
  const file = el('input', 'visually-hidden');
  file.type = 'file';
  file.accept = '.csv,text/csv';
  file.id = 'lh-file';
  upload.append(file, el('span', '', 'Upload CSV'));
  const fileName = el('span', 'file-name');
  pagesHead.append(
    pasteLabel,
    pagesHelp,
    el('span', 'spacer'),
    fileName,
    sampleLink('Download sample'),
    upload,
  );

  const paste = el('textarea');
  paste.id = 'lh-paste';
  paste.rows = 4;
  paste.placeholder = [
    'https://main--mysite--myorg.aem.live/',
    'https://main--mysite--myorg.aem.live/about',
    'To compare: https://www.example.com/about,https://main--mysite--myorg.aem.live/about',
  ].join('\n');
  paste.spellcheck = false;
  // addresses, not prose: keep writing assistants (e.g. Grammarly) out of the box
  ['data-gramm', 'data-gramm_editor', 'data-enable-grammarly'].forEach((a) => paste.setAttribute(a, 'false'));
  ignoreAutofill(paste);
  // The box grows with the list (CSS field-sizing); where that isn't supported, set its height.
  if (!CSS.supports('field-sizing', 'content')) {
    paste.addEventListener('input', () => {
      paste.style.height = 'auto';
      paste.style.height = `${paste.scrollHeight + 2}px`;
    });
  }
  const info = el('p', 'info');
  info.setAttribute('aria-live', 'polite');
  pages.append(pagesHead, paste, info);

  // Right: the key, the devices and Run
  const settings = el('div', 'settings');
  const keyHead = el('div', 'field-head');
  const keyLabel = el('label', '', 'API key');
  keyLabel.htmlFor = 'lh-key';
  const keyLink = link('Get an API key', KEY_URL);
  keyLink.className = 'lhx-btn primary';
  keyLink.append(el('span', 'visually-hidden', ' (opens in a new tab)'));
  const keyHelp = helpDialog('lh-key-help', {
    title: 'Google PageSpeed Insights API key',
    summary: 'Scores come from Google PageSpeed Insights, using your own free API key.',
    icon: 'key',
    body: [
      section(
        'Get a key',
        steps([
          'Open Google\'s PageSpeed Insights "Get started" page and select Get a Key.',
          'Choose or create a Google Cloud project. The PageSpeed Insights API is enabled for it.',
          'Copy the key and paste it into the API key field.',
        ]),
        para('The free quota is 25,000 requests per day per project.'),
      ),
      callout('Keep it secure', [
        'The key is kept only in this browser tab for the current session, and is sent only to Google.',
        'Requests are made from your browser, so the key is visible in its developer tools. Restrict it to the PageSpeed Insights API and, where possible, to the website that hosts this tool.',
        'Select × in the key field to remove the key from this tab.',
      ]),
    ],
    action: keyLink,
  });
  keyHead.append(keyLabel, keyHelp);

  const keyInput = el('div', 'key-input');
  const key = el('input');
  // A text field shown as dots where the browser can mask one: with no password field on the
  // page, password managers don't attach to the form (their menus take over Enter and the arrow
  // keys in the Pages box). Elsewhere it stays a password field.
  key.type = CSS.supports('-webkit-text-security', 'disc') ? 'text' : 'password';
  key.className = 'masked';
  key.id = 'lh-key';
  key.autocomplete = 'off';
  key.spellcheck = false;
  key.setAttribute('autocapitalize', 'off');
  ignoreAutofill(key);
  // as in a password field, the key can be pasted in but not copied out
  ['copy', 'cut'].forEach((ev) => key.addEventListener(ev, (e) => e.preventDefault()));
  key.placeholder = 'Paste your API key';
  key.value = session.get();
  const clearKey = el('button', 'key-clear', '×');
  clearKey.type = 'button';
  clearKey.title = 'Clear the API key';
  clearKey.setAttribute('aria-label', 'Clear the API key');
  const syncClear = () => {
    clearKey.hidden = !key.value;
  };
  syncClear();
  keyInput.append(key, clearKey);

  const strat = el('fieldset');
  strat.append(el('legend', 'visually-hidden', 'Devices'));
  const boxes = ['mobile', 'desktop'].map((s) => {
    const l = el('label', 'check');
    const c = el('input');
    c.type = 'checkbox';
    c.value = s;
    c.checked = true;
    l.append(c, ` ${s === 'mobile' ? 'Mobile' : 'Desktop'}`);
    strat.append(l);
    return c;
  });

  const start = el('button', 'primary', 'Run analysis');
  start.type = 'button';
  start.disabled = true;
  const cancel = el('button', '', 'Cancel');
  cancel.type = 'button';
  cancel.hidden = true;
  const runRow = el('div', 'run-row');
  runRow.append(start, cancel);
  settings.append(keyHead, keyInput, strat, runRow);

  const progress = el('progress');
  progress.hidden = true;
  const status = el('p', 'status');
  status.setAttribute('aria-live', 'polite');
  const output = el('div', 'output');

  key.addEventListener('input', syncClear);
  clearKey.addEventListener('click', () => {
    key.value = '';
    session.clear();
    syncClear();
    status.textContent = 'Key removed from this tab.';
    key.focus();
  });

  form.append(pages, settings, progress, status);
  block.append(form, output);

  // The list in the form; it becomes the run's list (state) only when a run starts, so editing
  // the form during or after a run never mixes two lists.
  const input = { mode: '', pairs: [], fileName: '' };
  let running = false;
  const canStart = () => !running && input.pairs.length > 0;

  const execute = async (jobs, apiKey, previous) => {
    running = true;
    controller = new AbortController();
    start.disabled = true;
    cancel.hidden = false;
    progress.hidden = false;
    progress.max = jobs.length;
    progress.value = 0;
    status.textContent = `Starting ${jobs.length} request${jobs.length === 1 ? '' : 's'}…`;
    output.textContent = '';

    const fresh = await runAll(jobs, apiKey, controller.signal, (d, t, note) => {
      progress.value = d;
      status.textContent = note || `Completed ${d} of ${t} requests`;
    });
    state.results = { ...previous, ...fresh };

    running = false;
    cancel.hidden = true;
    progress.hidden = true;
    start.disabled = !canStart();
    status.textContent = controller.signal.aborted ? 'Cancelled. Showing partial results.' : '';
    const retryUnfinished = () => {
      const retryKey = key.value.trim();
      if (!retryKey) {
        status.textContent = 'Enter an API key to retry.';
        key.focus();
        return;
      }
      if (running) return;
      session.set(retryKey);
      execute(unfinishedJobs(state), retryKey, state.results);
    };
    renderResults(output, state, retryUnfinished);
  };

  const show = (parsed, name) => {
    input.fileName = name;
    input.mode = parsed.mode;
    input.pairs = parsed.pairs;
    info.textContent = readyText(parsed);
    info.dataset.tone = parsed.pairs.length ? 'ready' : 'warn';
    start.disabled = !canStart();
  };

  file.addEventListener('change', async () => {
    input.pairs = [];
    start.disabled = true;
    info.textContent = '';
    fileName.textContent = file.files[0]?.name || '';
    if (!file.files[0]) return;
    paste.value = '';
    try {
      show(await parseFile(file.files[0]), file.files[0].name);
    } catch (e) {
      info.textContent = e.message;
      info.dataset.tone = 'warn';
    }
  });

  paste.addEventListener('input', () => {
    file.value = '';
    fileName.textContent = '';
    input.pairs = [];
    start.disabled = true;
    info.textContent = '';
    if (!paste.value.trim()) return;
    try {
      show(parseText(paste.value), 'pasted-urls');
    } catch (e) {
      info.textContent = e.message;
      info.dataset.tone = 'warn';
    }
  });

  start.addEventListener('click', async () => {
    if (!canStart()) return;
    const apiKey = key.value.trim();
    if (!apiKey) {
      status.textContent = 'Enter an API key.';
      key.focus();
      return;
    }
    const strategies = boxes.filter((b) => b.checked).map((b) => b.value);
    if (!strategies.length) {
      status.textContent = 'Select at least one strategy.';
      return;
    }
    session.set(apiKey);

    const urls = [...new Set(input.pairs.flatMap((p) => [p.source, p.eds]).filter(Boolean))];
    Object.assign(state, {
      mode: input.mode,
      pairs: input.pairs,
      fileName: input.fileName,
      strategies,
      jobs: urls.flatMap((url) => strategies.map((strategy) => ({ url, strategy }))),
      results: {},
    });
    await execute(state.jobs, apiKey, {});
  });

  cancel.addEventListener('click', () => controller?.abort());
}

// Inside Experience Workspace (a frame) its own bar is above the app: a smaller top margin.
document.documentElement.classList.toggle('in-frame', window.self !== window.top);
init(document.getElementById('lhx'));
