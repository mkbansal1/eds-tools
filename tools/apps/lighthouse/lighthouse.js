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
import readSheet from './scripts/read-sheet.js';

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
const MODE_LABEL = { pairs: 'Live vs EDS', eds: 'EDS-only', source: 'Live-only' };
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

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error(`Could not load ${src}`));
    document.head.append(s);
  });
}

async function loadLib(globalName, file) {
  if (!window[globalName]) {
    await loadScript(new URL(`./vendor/${file}`, import.meta.url).href);
  }
  return window[globalName];
}

function isHttpUrl(v) {
  try {
    const u = new URL(v);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch (e) {
    return false;
  }
}

async function parseFile(file) {
  const rows = await readSheet(file);
  const headers = (rows[0] || []).map((h) => String(h).trim().toLowerCase());
  const find = (aliases) => headers.findIndex((h) => aliases.includes(h));
  const s = find(SRC_ALIASES);
  const e = find(EDS_ALIASES);
  const single = find(SINGLE_ALIASES);
  const data = rows.slice(1);
  const clean = (v) => String(v || '').trim();

  if (s >= 0 && e >= 0) {
    const pairs = data
      .map((r) => ({ source: clean(r[s]), eds: clean(r[e]) }))
      .filter((p) => isHttpUrl(p.source) && isHttpUrl(p.eds));
    return { mode: 'pairs', pairs };
  }
  const idx = e >= 0 ? e : single;
  if (idx >= 0) {
    const pairs = data.map((r) => ({ eds: clean(r[idx]) })).filter((p) => isHttpUrl(p.eds));
    return { mode: 'eds', pairs };
  }
  if (s >= 0) {
    const pairs = data.map((r) => ({ source: clean(r[s]) })).filter((p) => isHttpUrl(p.source));
    return { mode: 'source', pairs };
  }
  throw new Error('No URL column found. Name a column "EDS URL", "Source URL" or "URL" (see the (i) next to Pages).');
}

// One URL per line is read as EDS; two per line as Source then EDS.
function parseText(text) {
  const lines = text.split(/\r?\n/)
    .map((l) => (l.match(/https?:\/\/[^\s,;"'<>]+/gi) || []).filter(isHttpUrl))
    .filter((m) => m.length);
  const sizes = new Set(lines.map((m) => m.length));
  if (sizes.size === 1 && sizes.has(1)) {
    return { mode: 'eds', pairs: lines.map(([eds]) => ({ eds })) };
  }
  if (sizes.size === 1 && sizes.has(2)) {
    return { mode: 'pairs', pairs: lines.map(([source, eds]) => ({ source, eds })) };
  }
  if (!lines.length) return { mode: 'eds', pairs: [] };
  throw new Error('Paste either one URL per line, or two per line (Source, then EDS).');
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
  const tile = el('div', `tile cmp ${scoreClass(stat.edsAvg)}`);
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
  [['Live', r.source], ['EDS', r.eds]].forEach(([text, href]) => {
    const a = el('a', '', text);
    a.href = href;
    a.target = '_blank';
    a.rel = 'noopener';
    links.append(a);
  });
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
    ['Live', 'EDS', 'Change'].forEach((c) => sub.append(th(c, 0, 0, 'subhead')));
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
  const ExcelJS = await loadLib('ExcelJS', 'exceljs.min.js');
  const getResult = (strategy, url) => state.results[resultKey(strategy, url)];
  const comparison = state.mode === 'pairs' ? buildComparison(state, getResult) : null;
  await downloadWorkbook(ExcelJS, state, getResult, comparison, seoNote(state, getResult));
}

// The run's requests with no successful result: failed, or never started (Cancel).
const unfinishedJobs = (state) => state.jobs
  .filter((j) => state.results[resultKey(j.strategy, j.url)]?.status !== 'ok');

function renderResults(container, state, onRetry) {
  container.textContent = '';
  const strategies = state.strategies.length ? state.strategies : ['mobile'];
  let active = strategies[0];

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
      const entries = p.source && p.eds
        ? [['Live', p.source], ['EDS', p.eds]]
        : [[primary, p.eds || p.source]];
      entries.forEach(([label, url]) => {
        const res = state.results[resultKey(active, url)];
        const tr = el('tr');
        const td = el('td');
        const a = el('a', '', url);
        a.href = url;
        a.target = '_blank';
        a.rel = 'noopener';
        td.append(el('strong', '', `${label} `), a);
        tr.append(td);
        SCORE_KEYS.forEach(([k]) => {
          const c = el('td');
          c.append(badge(res?.scores?.[k]));
          tr.append(c);
        });
        METRIC_KEYS.forEach(([k]) => tr.append(el('td', '', res?.metrics?.[k] ?? '')));
        tr.append(el('td', '', res?.status === 'failed' ? `Failed: ${res.error}` : (res?.status || 'skipped')));
        body.append(tr);
      });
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

  strategies.forEach((s) => {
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
    const retry = el('button', 'secondary small', `Retry ${unfinished} unfinished request${unfinished === 1 ? '' : 's'}`);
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

// An (i) button and the short help it opens below the row.
function infoToggle(id, label, items) {
  const btn = el('button', 'info-btn', 'i');
  btn.type = 'button';
  btn.setAttribute('aria-label', label);
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-controls', id);
  const panel = el('div', 'info-panel');
  panel.id = id;
  panel.hidden = true;
  const list = el('ul');
  items.forEach((item) => {
    const li = el('li');
    li.append(item);
    list.append(li);
  });
  panel.append(list);
  btn.addEventListener('click', () => {
    panel.hidden = !panel.hidden;
    btn.setAttribute('aria-expanded', String(!panel.hidden));
  });
  return [btn, panel];
}

function init(block) {
  block.textContent = '';
  const state = {
    mode: '', pairs: [], strategies: [], jobs: [], results: {},
  };
  let controller = null;

  const form = el('div', 'form');

  // Pages: the box to paste into, and Upload beside its label
  const pagesHead = el('div', 'field-head');
  const pasteLabel = el('label', '', 'Pages');
  pasteLabel.htmlFor = 'lh-paste';
  const [listBtn, listPanel] = infoToggle('lh-list-help', 'Which lists work?', [
    'Paste one page address per line, or two per line (live, then EDS) separated by a tab, comma or space. Single addresses are scored as EDS pages.',
    'Or upload an Excel (.xlsx) or CSV file. Row 1 must be a header row; only the first sheet is read.',
    'Columns: "Source URL" (or "Live URL") and "EDS URL" (or "AEM URL") to compare; one "EDS URL" or "URL" column for EDS pages; one "Source URL" column for live pages.',
    'Pages must be public: Google loads them itself.',
  ]);
  const upload = el('label', 'upload');
  const file = el('input', 'visually-hidden');
  file.type = 'file';
  file.accept = '.xlsx,.csv';
  file.id = 'lh-file';
  upload.append(file, el('span', '', 'Upload Excel or CSV'));
  const fileName = el('span', 'file-name');
  pagesHead.append(pasteLabel, listBtn, el('span', 'spacer'), fileName, upload);

  const paste = el('textarea');
  paste.id = 'lh-paste';
  paste.rows = 4;
  paste.placeholder = 'https://www.example.com/page  https://main--site--org.aem.live/page';
  paste.spellcheck = false;
  const info = el('p', 'info');
  info.setAttribute('aria-live', 'polite');

  // one row: the key, the strategies and Run
  const controls = el('div', 'controls');
  const keyField = el('div', 'key-field');
  const keyLabel = el('label', '', 'API key');
  keyLabel.htmlFor = 'lh-key';
  const key = el('input');
  key.type = 'password';
  key.id = 'lh-key';
  key.autocomplete = 'off';
  key.placeholder = 'Google PageSpeed Insights API key';
  key.value = session.get();
  const clearKey = el('button', 'quiet small', 'Clear');
  clearKey.type = 'button';
  clearKey.setAttribute('aria-label', 'Clear the API key');
  const keyLink = el('a', '', 'Get an API key');
  keyLink.href = 'https://developers.google.com/speed/docs/insights/v5/get-started';
  keyLink.target = '_blank';
  keyLink.rel = 'noopener';
  const [keyBtn, keyPanel] = infoToggle('lh-key-help', 'About the API key', [
    'Kept only in this browser tab and sent only to Google.',
    'Restrict it to the PageSpeed Insights API: like any key used in a browser, it can be seen in the browser\'s developer tools.',
    keyLink,
  ]);
  keyField.append(keyLabel, keyBtn, key, clearKey);

  const strat = el('fieldset');
  strat.append(el('legend', 'visually-hidden', 'Strategies'));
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

  const start = el('button', 'primary run', 'Run analysis');
  start.type = 'button';
  start.disabled = true;
  const cancel = el('button', 'secondary', 'Cancel');
  cancel.type = 'button';
  cancel.hidden = true;
  controls.append(keyField, strat, start, cancel);

  const progress = el('progress');
  progress.hidden = true;
  const status = el('p', 'status');
  status.setAttribute('aria-live', 'polite');
  const output = el('div', 'output');

  clearKey.addEventListener('click', () => {
    key.value = '';
    session.clear();
    status.textContent = 'Key removed from this tab.';
    key.focus();
  });

  form.append(pagesHead, listPanel, paste, info, controls, keyPanel, progress, status);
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
    status.textContent = controller.signal.aborted ? 'Cancelled. Showing partial results.' : 'Done.';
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
    info.textContent = parsed.pairs.length
      ? `${MODE_LABEL[parsed.mode]}: ${parsed.pairs.length} ${parsed.mode === 'pairs' ? 'page pair' : 'page'}${parsed.pairs.length === 1 ? '' : 's'}`
      : 'No valid page addresses found.';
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
