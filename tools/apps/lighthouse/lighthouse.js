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
import { extractDetails, openDetails } from './scripts/details.js';
import {
  checkApiKey, checkEds, checkSource, EDS_FORMAT, NEEDS_COMMA,
} from './scripts/validate.js';

// Google's PSI endpoint is a fixed public API, so it is a constant.
const PSI_ENDPOINT = 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed';
// Each request is sent once (no automatic retries: Google's answers are slow, and a retry
// rarely helps); 2 at a time, at least 250 ms apart, 2 minutes at most.
const CONCURRENCY = 2;
const MIN_SPACING_MS = 250;
const TIMEOUT_MS = 120000;
// Adobe-hosted preview/live domains always send "X-Robots-Tag: noindex".
const AEM_HOST = /^https?:\/\/[^/]+\.(aem|hlx)\.(page|live)(\/|$)/i;
// Google got no normal web page back from the site.
const DOC_ERROR = /NOT_HTML|FAILED_DOCUMENT_REQUEST|ERRORED_DOCUMENT_REQUEST/;
// A live page compared with its EDS page gets only its scores, the run's facts and warnings, and
// the real-visitor data (Google's `fields` option): about 1 KB instead of up to 1 MB. Google
// still runs the full test, so it takes as long. Google can't trim inside `audits` (a map; a
// wildcard or an audit's name is refused), so live pages have no timings and no details, and an
// error page is caught only by the run warnings ("Status code: 404") or a runtime error.
const LIVE_FIELDS = [
  'lighthouseVersion', 'requestedUrl', 'finalUrl', 'finalDisplayedUrl', 'mainDocumentUrl',
  'fetchTime', 'runWarnings', 'runtimeError', 'categories/*/score',
].map((f) => `lighthouseResult/${f}`).concat('loadingExperience').join(',');
// Set when Google refuses the field list: the live pages that follow get the full answer.
let liveFieldsRefused = false;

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

// The results table's settings, kept in this tab.
const SETTINGS_STORE = 'lh-settings';
function loadSettings() {
  try {
    return JSON.parse(sessionStorage.getItem(SETTINGS_STORE)) || {};
  } catch (e) {
    return {};
  }
}
function storeSettings(value) {
  try {
    sessionStorage.setItem(SETTINGS_STORE, JSON.stringify(value));
  } catch (e) {
    // storage blocked: the settings last until the page is reloaded
  }
}

// The last run's results, kept in this tab so a reload shows them again. A page's details take
// about 25 KB; when the whole run doesn't fit in the tab's storage, the scores are kept without
// the details (the popup then says so).
const RESULTS_STORE = 'lh-results';
const resultsStore = {
  load() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(RESULTS_STORE));
      return saved?.v === 1 && saved.pairs?.length ? saved : null;
    } catch (e) {
      return null;
    }
  },
  // 'full', 'lite' (without the details) or 'none'
  save(data) {
    try {
      sessionStorage.setItem(RESULTS_STORE, JSON.stringify(data));
      return 'full';
    } catch (e) {
      // too big (or storage blocked): try without the details
    }
    const results = Object.fromEntries(Object.entries(data.results).map(([k, r]) => [
      k, r.details ? { ...r, details: null, detailsDropped: true } : r,
    ]));
    try {
      sessionStorage.setItem(RESULTS_STORE, JSON.stringify({ ...data, results }));
      return 'lite';
    } catch (e) {
      this.clear();
      return 'none';
    }
  },
  clear() {
    try {
      sessionStorage.removeItem(RESULTS_STORE);
    } catch (e) {
      // storage blocked: nothing was stored
    }
  },
};

// The list as it would be pasted: "live,EDS" or one address per line.
const listText = (pairs) => pairs
  .map((p) => (p.source && p.eds ? `${p.source},${p.eds}` : p.eds || p.source))
  .join('\n');

// "14:05", or "12 Dec, 14:05" on another day
function runTime(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString()
    ? time : `${d.toLocaleDateString([], { day: 'numeric', month: 'short' })}, ${time}`;
}

// one job per unique address and device, address by address
// `lite`: a live page compared with an EDS page (scores only, see LIVE_FIELDS). Live pages scored
// on their own, and every EDS page, get the full answer.
function jobsFor(pairs, strategies) {
  const eds = new Set(pairs.map((p) => p.eds).filter(Boolean));
  const lite = new Set(pairs.filter((p) => p.source && p.eds && !eds.has(p.source))
    .map((p) => p.source));
  return [...new Set(pairs.flatMap((p) => [p.source, p.eds]).filter(Boolean))]
    .flatMap((url) => strategies.map((strategy) => ({ url, strategy, lite: lite.has(url) })));
}

const failure = (fields) => ({ status: 'failed', timestamp: new Date().toISOString(), ...fields });

// Spaces request starts.
function createGate() {
  let next = 0;
  return {
    async wait() {
      const now = Date.now();
      const at = Math.max(next, now);
      next = at + MIN_SPACING_MS;
      if (at > now) await sleep(at - now);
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

// One line or row of the list: its page (or pair), or the reason it is skipped.
const pairOf = (source, eds) => {
  const reason = checkSource(source) || checkEds(eds);
  return reason ? { reason } : { pair: { source, eds } };
};
const edsOf = (eds) => {
  const reason = checkEds(eds);
  return reason ? { reason } : { pair: { eds } };
};
const sourceOf = (source) => {
  const reason = checkSource(source);
  return reason ? { reason } : { pair: { source } };
};

// The list's pages, and the lines skipped ({ line, text, reason }).
function collect(mode, lines) {
  return {
    mode,
    pairs: lines.filter((l) => l.pair).map((l) => l.pair),
    issues: lines.filter((l) => l.reason).map(({ line, text, reason }) => ({ line, text, reason })),
  };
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
  const single = e >= 0 ? e : find(SINGLE_ALIASES);
  const clean = (v) => String(v || '').trim();
  let mode;
  let read;
  if (s >= 0 && e >= 0) {
    mode = 'pairs';
    read = (r) => pairOf(clean(r[s]), clean(r[e]));
  } else if (single >= 0) {
    mode = 'eds';
    read = (r) => edsOf(clean(r[single]));
  } else if (s >= 0) {
    mode = 'source';
    read = (r) => sourceOf(clean(r[s]));
  } else {
    throw new Error('No address column found. The first row must name the columns "Source URL" and/or "EDS URL", as in the sample file.');
  }
  return collect(mode, rows.slice(1).map((r) => ({ line: r.line, text: r.join(','), ...read(r) })));
}

// Pasted text: one EDS address per line, or a live and an EDS address on the same line,
// separated by a comma, a tab (cells copied from a spreadsheet) or spaces between two full
// addresses. The layout most lines use counts; lines in the other layout are skipped.
// A first line without an address (a copied header row) is ignored.
const BETWEEN_ADDRESSES = /(https?:\/\/[^\s,]*)\s+(?=https?:\/\/)/gi;
function cellsOf(line) {
  return line.replace(BETWEEN_ADDRESSES, '$1,').split(/[,\t]/).map((c) => c.trim());
}
function parseText(text) {
  const lines = text.split(/\r?\n/)
    .map((l, i) => ({ line: i + 1, text: l.trim() }))
    .filter((l) => l.text)
    .filter((l, i) => i > 0 || /https?:\/\//i.test(l.text))
    .map((l) => ({ ...l, cells: cellsOf(l.text) }));
  const count = (n) => lines.filter((l) => l.cells.length === n).length;
  const mode = count(2) > count(1) ? 'pairs' : 'eds';
  return collect(mode, lines.map(({ line, text: t, cells }) => {
    let checked;
    if (cells.length > 2) {
      checked = { reason: 'Too many addresses: put one address, or a live and an EDS address, on each line.' };
    } else if (mode === 'pairs' && cells.length === 1) {
      checked = { reason: checkEds(cells[0]) === NEEDS_COMMA ? NEEDS_COMMA : 'Only one address: add the EDS address after a comma (live first, then EDS).' };
    } else if (mode === 'eds' && cells.length === 2) {
      checked = { reason: 'Two addresses, but the other lines have one: put each address on its own line.' };
    } else {
      checked = mode === 'pairs' ? pairOf(cells[0], cells[1]) : edsOf(cells[0]);
    }
    return { line, text: t, ...checked };
  }));
}

const fieldCell = (m) => (m ? `${m.percentile} / ${m.category}` : '');

// HTTP status texts for the page errors we explain.
const STATUS_TEXT = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  410: 'Gone',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};
const statusLabel = (code) => `${code}${STATUS_TEXT[code] ? ` ${STATUS_TEXT[code]}` : ''}`;

// The HTTP status of the page Lighthouse loaded: its main document in the network requests (the
// one at the final address, after redirects), or the "(Status code: 404)" of a run warning.
function pageStatus(lh) {
  const items = lh.audits?.['network-requests']?.details?.items || [];
  const docs = items.filter((i) => i.resourceType === 'Document');
  const finals = [lh.finalDisplayedUrl, lh.finalUrl, lh.mainDocumentUrl].filter(Boolean);
  const main = docs.find((i) => finals.includes(i.url)) || docs[docs.length - 1];
  if (typeof main?.statusCode === 'number' && main.statusCode > 0) return main.statusCode;
  const warning = (lh.runWarnings || []).join(' ').match(/Status code: (\d{3})/i);
  return warning ? Number(warning[1]) : null;
}

// Lighthouse scores whatever page comes back, also a "not found" page: a page that returned an
// error status (or that Lighthouse couldn't load) is a failure, not a result.
function pageProblem(lh) {
  const runtime = lh.runtimeError;
  const failedLoad = runtime?.code && runtime.code !== 'NO_ERROR';
  const runtimeStatus = Number((runtime?.message || '').match(/Status code: (\d{3})/i)?.[1]) || null;
  if (failedLoad && !runtimeStatus) {
    return { errorType: runtime.code, error: runtime.message || runtime.code };
  }
  const status = runtimeStatus || pageStatus(lh);
  const statusAudit = lh.audits?.['http-status-code'];
  if ((status && status >= 400) || statusAudit?.score === 0) {
    const label = status ? `HTTP ${statusLabel(status)}` : 'an error status';
    return {
      errorType: status ? `PAGE_HTTP_${status}` : 'PAGE_HTTP_ERROR',
      error: `The page returned ${label}, so Lighthouse scored the error page instead of the real page.`,
      pageStatus: status,
    };
  }
  if (failedLoad) return { errorType: runtime.code, error: runtime.message || runtime.code };
  return null;
}

// On aem.page / aem.live the noindex header fails the is-crawlable check by design, which caps
// SEO (often at 61). The SEO score the page would get without that check (Lighthouse's weighted
// mean of the other SEO audits) rates its colour; the score shown stays Lighthouse's.
function seoWithoutNoindex(lh) {
  const url = lh.finalDisplayedUrl || lh.finalUrl || lh.requestedUrl || '';
  const refs = lh.categories?.seo?.auditRefs;
  if (!AEM_HOST.test(url) || !refs || lh.audits?.['is-crawlable']?.score !== 0) return null;
  let sum = 0;
  let weights = 0;
  refs.forEach((r) => {
    const a = lh.audits?.[r.id];
    if (r.id === 'is-crawlable' || !r.weight || typeof a?.score !== 'number') return;
    sum += a.score * r.weight;
    weights += r.weight;
  });
  return weights ? Math.round((sum / weights) * 100) : null;
}

function parseResult(json, lite = false) {
  const problem = pageProblem(json.lighthouseResult || {});
  if (problem) {
    return failure({
      ...problem,
      finalUrl: json.lighthouseResult?.finalDisplayedUrl || json.lighthouseResult?.finalUrl || '',
    });
  }
  const lh = json.lighthouseResult;
  // a scores-only live page has no audits (see LIVE_FIELDS)
  const audits = lh.audits || {};
  const le = json.loadingExperience;
  const fm = le?.metrics || {};
  const out = {
    status: 'ok',
    scores: {},
    metrics: {},
    displays: {},
    // a scores-only live page has none (a pair's details show only its scores)
    details: lite ? null : extractDetails(json),
    seoRating: seoWithoutNoindex(json.lighthouseResult || {}),
    httpStatus: 200,
    timestamp: new Date().toISOString(),
    lighthouseVersion: lh.lighthouseVersion || '',
    finalUrl: lh.finalDisplayedUrl || lh.finalUrl || '',
    fetchTime: lh.fetchTime || '',
    blockedFromIndexing: audits['is-crawlable']?.score === 0,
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
    const sc = lh.categories?.[k]?.score;
    out.scores[k] = typeof sc === 'number' ? Math.round(sc * 100) : null;
  });
  [...METRIC_KEYS.map(([k]) => k), ...EXTRA_AUDITS].forEach((k) => {
    const audit = audits[k];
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

// Errors that affect every page: the run stops and shows one message.
const FATAL = {
  key: ['The API key isn\'t valid', 'Check the key in Settings, or create a new one.'],
  referrer: ['The API key doesn\'t allow this website', 'The key has a website restriction that doesn\'t include this page. Add this site to the key\'s allowed websites in Google Cloud, or use another key.'],
  disabled: ['The PageSpeed Insights API isn\'t enabled', 'Enable the PageSpeed Insights API for the key\'s Google Cloud project, then run again.'],
  blocked: ['The API key can\'t call PageSpeed Insights', 'The key\'s API restrictions don\'t include the PageSpeed Insights API. Add it in Google Cloud, or use another key.'],
  quota: ['Google\'s request limit was reached', 'The key\'s PageSpeed Insights quota is used up, or too many requests were sent. Wait and run again, or use another key.'],
  denied: ['Google refused the requests', 'Check the API key and its restrictions in Google Cloud, then run again.'],
};

function fatalKind(httpStatus, reasons, msg) {
  const t = `${reasons.join(' ')} ${msg}`;
  if (/API_KEY_INVALID|keyInvalid|API key not valid/i.test(t)) return 'key';
  if (/REFERRER|referer/i.test(t)) return 'referrer';
  if (/SERVICE_DISABLED|accessNotConfigured|has not been used|is disabled/i.test(t)) return 'disabled';
  if (/API_KEY_SERVICE_BLOCKED|are blocked/i.test(t)) return 'blocked';
  if (httpStatus === 429 || /RATE_LIMIT|rateLimitExceeded|dailyLimitExceeded|quota/i.test(t)) return 'quota';
  if (httpStatus === 401 || httpStatus === 403) return 'denied';
  return '';
}

async function callPsi(url, strategy, key, signal, gate, wantLite = false) {
  await gate.wait();
  if (signal.aborted) return failure({ error: 'Cancelled', errorType: 'CANCELLED' });
  const lite = wantLite && !liveFieldsRefused;
  const params = new URLSearchParams({ url, strategy, key });
  SCORE_KEYS.forEach(([k]) => params.append('category', k));
  if (lite) params.set('fields', LIVE_FIELDS);
  const ctrl = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ctrl.abort();
  }, TIMEOUT_MS);
  const onAbort = () => ctrl.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    const resp = await fetch(`${PSI_ENDPOINT}?${params}`, { signal: ctrl.signal });
    if (resp.ok) return parseResult(await resp.json(), lite);
    let msg = `HTTP ${resp.status}`;
    let type = `HTTP_${resp.status}`;
    let reasons = [];
    try {
      const err = (await resp.json()).error;
      msg = err.message;
      type = err.errors?.[0]?.reason || err.status || type;
      reasons = [
        err.status,
        ...(err.errors || []).map((x) => x.reason),
        ...(err.details || []).map((x) => x.reason),
      ].filter(Boolean);
    } catch (e) {
      // keep the HTTP status message
    }
    // A 400 that isn't about the page (Lighthouse's errors say "Lighthouse returned error") or the
    // key is Google refusing the field list (often just "Request contains an invalid argument."):
    // ask again for the full answer (not a retry of the page)
    const pageError = /Lighthouse returned error/i.test(msg) || DOC_ERROR.test(msg);
    if (lite && resp.status === 400 && !pageError && !fatalKind(resp.status, reasons, msg)) {
      liveFieldsRefused = true;
      return callPsi(url, strategy, key, signal, gate);
    }
    return failure({
      error: msg,
      errorType: type,
      httpStatus: resp.status,
      fatal: DOC_ERROR.test(msg) ? '' : fatalKind(resp.status, reasons, msg),
    });
  } catch (e) {
    if (timedOut) {
      return failure({ error: 'Google took longer than 2 minutes to answer.', errorType: 'TIMEOUT' });
    }
    if (signal.aborted) return failure({ error: 'Cancelled', errorType: 'CANCELLED' });
    return failure({ error: `The request to Google failed (${e.message}).`, errorType: 'NETWORK' });
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

// Runs the jobs, writing each result into `results` as it arrives (onResult is called after
// each); stops them all on the first fatal error (see FATAL). Cancelled requests are left out.
async function runAll(jobs, key, controller, results, onResult) {
  const { signal } = controller;
  const gate = createGate();
  const queue = [...jobs];
  let fatal = null;
  const worker = async () => {
    const job = queue.shift();
    if (!job || signal.aborted) return;
    const rec = await callPsi(job.url, job.strategy, key, signal, gate, job.lite);
    if (rec.errorType !== 'CANCELLED') {
      results[resultKey(job.strategy, job.url)] = rec;
      if (rec.fatal && !fatal) {
        fatal = rec;
        controller.abort();
      }
      onResult();
    }
    await worker();
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
  return { fatal };
}

// A run stopped by a fatal error: one message instead of the results.
function renderRunError(container, fatal) {
  container.textContent = '';
  const [title, advice] = FATAL[fatal.fatal];
  const box = el('div', 'run-error');
  box.setAttribute('role', 'alert');
  box.append(el('h3', '', title), el('p', '', advice));
  if (fatal.error) box.append(el('p', 'run-error-detail', `Google's message: ${fatal.error}`));
  container.append(box);
}

function badge(value, rating = value) {
  const b = el('span', `lhx-badge ${scoreClass(rating)}`, value ?? 'n/a');
  if (rating !== value && typeof rating === 'number') {
    b.title = `${rating} without the aem.live noindex check (expected on aem.page / aem.live; not on the production address)`;
  }
  return b;
}

const RATED_TIP = 'Compared without the aem.live noindex check, which is expected on aem.page / aem.live and doesn\'t apply to the production address';

// A score's rating: SEO on aem.page / aem.live is rated without the noindex check.
const ratingOf = (rec, key) => (key === 'seo' && typeof rec?.seoRating === 'number'
  ? rec.seoRating : rec?.scores?.[key]);

// A failed page in a few words, for its row.
const SHORT_STATUS = {
  401: 'Sign-in required', 403: 'Access blocked', 404: 'Page not found', 410: 'Page removed',
};
function shortReason(rec) {
  if (!rec) return 'Not run';
  const code = rec.pageStatus;
  if (code) return `${code} · ${SHORT_STATUS[code] || (code >= 500 ? 'Server error' : 'Error')}`;
  // an error page whose status code isn't known (a scores-only live page)
  if (rec.errorType === 'PAGE_HTTP_ERROR') return 'Error page';
  if (rec.errorType === 'TIMEOUT') return 'Timed out';
  if (rec.errorType === 'NETWORK') return 'Network error';
  if (DOC_ERROR.test(`${rec.errorType} ${rec.error}`)) return 'No web page received';
  return 'Couldn\'t be scored';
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

const ROW_CLASS = { Failed: 'row-failed', Partial: 'row-partial' };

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
      const ratings = SCORE_KEYS.map(([k]) => ({ live: ratingOf(live, k), eds: ratingOf(eds, k) }));
      return {
        row: i + 1,
        source: p.source,
        eds: p.eds,
        status: pairStatus(live, eds),
        liveResult: live,
        edsResult: eds,
        ratings,
        // the change shown on screen: SEO compared without the aem.live noindex check
        changes: ratings.map((r) => compareValues('score', r.live, r.eds)),
        // Lighthouse's own scores, as in the Excel report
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
      const liveRating = avg1(rows.map((r) => r.ratings[i].live));
      const edsRating = avg1(rows.map((r) => r.ratings[i].eds));
      const counts = { better: 0, worse: 0, same: 0 };
      rows.forEach((r) => {
        if (counts[r.changes[i].verdict] !== undefined) counts[r.changes[i].verdict] += 1;
      });
      const change = (a, b) => (a && b !== null ? round(((b - a) / a) * 100, 1) : null);
      return {
        label,
        liveAvg,
        edsAvg,
        edsRating,
        counts,
        // Lighthouse's own scores (the Excel report), and as compared on screen
        improvement: change(liveAvg, edsAvg),
        ratedImprovement: change(liveRating, edsRating),
        rated: liveRating !== liveAvg || edsRating !== edsAvg,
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
  const tile = el('div', `tile ${scoreClass(stat.edsRating ?? stat.edsAvg)}`);
  const nums = el('span', 'tile-pair');
  nums.append(
    el('span', '', stat.liveAvg ?? 'n/a'),
    el('span', 'arrow', ' \u2192 '),
    el('span', '', stat.edsAvg ?? 'n/a'),
  );
  const imp = stat.ratedImprovement;
  const verdict = imp === null ? 'na' : (imp > 0 && 'better') || (imp < 0 && 'worse') || 'same';
  const { better, worse, same } = stat.counts;
  const chip = el('span', `chip ${verdict}`, imp === null ? 'n/a' : signed(imp, '%'));
  tile.append(
    el('span', 'tile-label', `${stat.label} (Live \u2192 EDS)`),
    nums,
    chip,
    el('span', 'tile-sub', `${better} better \u00b7 ${worse} worse \u00b7 ${same} same`),
  );
  if (stat.rated) {
    chip.title = RATED_TIP;
    tile.append(el('span', 'tile-sub', 'Compared without the aem.live noindex check'));
  }
  return tile;
}

const hostOf = (url) => {
  try {
    return new URL(url).host;
  } catch (e) {
    return '';
  }
};

const pathOf = (url) => {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch (e) {
    return url;
  }
};

// The page name as a button that opens the row's details (or, for a failed row, its error).
function pageName(text, opener, focusKey, cls = '') {
  const b = el('button', `row-open ${cls}`.trim(), text);
  b.type = 'button';
  b.dataset.focusKey = focusKey;
  b.setAttribute('aria-haspopup', 'dialog');
  b.addEventListener('click', opener);
  return b;
}

// A click anywhere on a row (but on its links and buttons) does what its page name does.
function rowClick(tr, opener) {
  tr.classList.add('clickable');
  tr.addEventListener('click', (e) => {
    if (e.target.closest('a, button')) return;
    opener();
  });
}

function pageCell(r, opener) {
  const td = el('td', 'page-cell');
  const label = pageName(pathOf(r.eds), opener, `open-${r.row}`);
  label.title = `Live: ${r.source}\nEDS: ${r.eds}`;
  td.append(label);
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

// A pair's score: the EDS score large; under it the live score and the change. A page that
// couldn't be scored shows a dash.
function scoreCell(c, rating, d) {
  const td = el('td', 'score-cell');
  const eds = typeof c.eds === 'number'
    ? badge(c.eds, rating.eds) : el('span', 'lhx-badge none', '–');
  eds.classList.add('big');
  const vs = el('span', 'score-vs');
  vs.append(el('span', 'vs-live', `Live ${typeof c.live === 'number' ? c.live : '–'}`));
  if (d.diff !== null) {
    const chip = el('span', `chip ${d.verdict}`, signed(d.diff));
    chip.title = d.live !== c.live || d.eds !== c.eds
      ? RATED_TIP : `EDS ${d.verdict === 'same' ? 'about the same as' : `${d.verdict} than`} Live`;
    vs.append(chip);
  }
  td.append(eds, vs);
  return td;
}

// A pair's failed page(s), in words, for its row.
const pairReason = (r) => [['Live', r.liveResult], ['EDS', r.edsResult]]
  .filter(([, rec]) => rec?.status !== 'ok')
  .map(([who, rec]) => `${who}: ${shortReason(rec)}`)
  .join(' · ');

// Sorting the results table: by a column, worst first, then best first, then the list's order.
// Scores and the page name sort up for "worst first" (A to Z for the name); timings sort down.
const SORT_CYCLE = { '': 'worst', worst: 'best', best: '' };
const isTiming = (key) => METRIC_KEYS.some(([k]) => k === key);
const sortAscending = (sort) => (sort.order === 'worst') !== isTiming(sort.key);

// The rows in the sort's order; a row without the value (not scored) goes last either way.
function sortRows(items, sort) {
  if (!sort?.key || !sort.order) return items;
  const up = sortAscending(sort) ? 1 : -1;
  return [...items].sort((a, b) => {
    const x = a.value(sort.key);
    const y = b.value(sort.key);
    const missing = (v) => v === null || v === undefined || v === '';
    if (missing(x) || missing(y)) return Number(missing(x)) - Number(missing(y));
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * up;
  });
}

// A header cell that sorts the table (opts.sort: { key, order }; opts.onSort(key)).
function sortHeader(th, key, opts) {
  if (!opts.onSort) return th;
  const on = opts.sort?.key === key && opts.sort.order;
  const page = key === 'page';
  const words = (order) => {
    if (page) return order === 'worst' ? 'A to Z' : 'Z to A';
    return `${order} first`;
  };
  const b = el('button', 'sort-btn');
  b.type = 'button';
  b.dataset.focusKey = `sort-${key}`;
  b.append(...th.childNodes);
  const arrow = el('span', `sort-arrow${on ? ' on' : ''}`);
  arrow.setAttribute('aria-hidden', 'true');
  if (on) arrow.textContent = sortAscending(opts.sort) ? '\u25b2' : '\u25bc';
  else arrow.textContent = '\u2195';
  b.append(arrow);
  if (on) b.append(el('span', 'visually-hidden', `, sorted ${words(opts.sort.order)}`));
  const next = SORT_CYCLE[on ? opts.sort.order : ''];
  b.title = next ? `Sort ${words(next)}` : 'Back to the list\'s order';
  b.addEventListener('click', () => opts.onSort(key));
  if (on) th.setAttribute('aria-sort', sortAscending(opts.sort) ? 'ascending' : 'descending');
  th.classList.add('sortable');
  th.append(b);
  return th;
}

// opts: { opener(r), onError(r), vitals, sort, onSort(key) }
function drawPairs(tableWrap, rows, opts) {
  const th = (text, rowSpan, colSpan, cls = '') => {
    const e = el('th', cls, text);
    if (rowSpan) e.rowSpan = rowSpan;
    if (colSpan) e.colSpan = colSpan;
    return e;
  };
  // one column per score: the EDS score, with the live score and the change under it
  const top = el('tr');
  top.append(sortHeader(th('Page', 0, 0, 'page-head'), 'page', opts));
  SCORE_KEYS.forEach(([key, name]) => {
    const h = th('', 0, 0, 'score-head');
    h.append(el('span', 'score-head-name', name), el('span', 'score-head-sub', 'EDS · vs Live'));
    top.append(sortHeader(h, key, opts));
  });
  if (opts.vitals) {
    METRIC_KEYS.forEach(([key, name]) => top.append(sortHeader(th(name), key, opts)));
  }
  const thead = el('thead');
  thead.append(top);
  const cells = SCORE_KEYS.length + (opts.vitals ? METRIC_KEYS.length : 0);

  const body = el('tbody');
  rows.forEach((r) => {
    const tr = el('tr', ROW_CLASS[r.status] || '');
    // a pair with a scored page opens its details; a fully failed one, its error
    const opener = r.status === 'Failed' ? () => opts.onError(r) : opts.opener(r);
    const page = pageCell(r, opener);
    if (r.status === 'Partial') page.append(el('span', 'row-reason', pairReason(r)));
    tr.append(page);
    rowClick(tr, opener);
    if (r.status === 'Failed') {
      const reason = el('td', 'reason-cell', `${pairReason(r)} — select the row for details`);
      reason.colSpan = cells;
      tr.append(reason);
    } else {
      r.scores.forEach((c, i) => tr.append(scoreCell(c, r.ratings[i], r.changes[i])));
      if (opts.vitals) r.vitals.forEach((c, i) => tr.append(vitalCell(c, METRIC_KEYS[i][0])));
    }
    body.append(tr);
  });
  const table = el('table', 'cmp-table');
  table.append(thead, body);
  tableWrap.append(table);
}

function seoNote(state, getResult, onScreen = false) {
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
  // on screen, colours and changes leave the check out; the Excel report has Lighthouse's scores
  let after;
  if (onScreen) after = ' Their SEO colours and changes here leave this check out: point at a score to see it without the check.';
  else if (state.mode === 'pairs') after = ' The live pages aren\'t affected, so in this comparison the EDS SEO scores are lower than they will be on the production address.';
  else after = '';
  return `Why is SEO lower? ${n} page${n === 1 ? ' is' : 's are'} on aem.page / aem.live, which ask Google not to list them, so Lighthouse lowers SEO, often to between 60 and 70. That's expected, not a fault, and doesn't happen on the production address.${after}`;
}

async function downloadExcel(state) {
  const { default: downloadWorkbook } = await import('./scripts/excel.js');
  const ExcelJS = await loadExcelJS();
  const getResult = (strategy, url) => state.results[resultKey(strategy, url)];
  const comparison = state.mode === 'pairs' ? buildComparison(state, getResult) : null;
  await downloadWorkbook(ExcelJS, state, getResult, comparison, seoNote(state, getResult));
}

// Dialogs: a header (icon, title, summary), a body and a footer with Close and an action.
// Opened with showModal(): Esc, Close or a click outside closes it, and focus returns.
const supportsClosedBy = 'closedBy' in HTMLDialogElement.prototype;
const ICONS = {
  pages: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="M7 5h9M7 10h9M7 15h9"/><circle cx="3.5" cy="5" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="10" r="1" fill="currentColor" stroke="none"/><circle cx="3.5" cy="15" r="1" fill="currentColor" stroke="none"/></svg>',
  key: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="6.5" cy="13.5" r="3.5"/><path d="M9 11l7.5-7.5M14 6l2 2M12 8l1.5 1.5"/></svg>',
  settings: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="2.6"/><path d="M10 2.5v2M10 15.5v2M2.5 10h2M15.5 10h2M4.7 4.7l1.4 1.4M13.9 13.9l1.4 1.4M4.7 15.3l1.4-1.4M13.9 6.1l1.4-1.4"/></svg>',
  alert: '<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3 2.5 16.5h15z"/><path d="M10 8.5v3.5M10 14.5v.01"/></svg>',
};

function makeDialog(id, tone = '') {
  const dialog = el('dialog', `lhx-dialog ${tone}`.trim());
  dialog.id = id;
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', `${id}-title`);
  dialog.setAttribute('aria-describedby', `${id}-summary`);

  const head = el('div', 'lhx-dialog-head');
  const iconEl = el('span', 'lhx-dialog-icon');
  const heading = el('div', 'lhx-dialog-heading');
  const h = el('h2');
  h.id = `${id}-title`;
  const sum = el('p');
  sum.id = `${id}-summary`;
  heading.append(h, sum);
  const x = el('button', 'lhx-dialog-x', '×');
  x.type = 'button';
  x.setAttribute('aria-label', 'Close');
  x.addEventListener('click', () => dialog.close());
  head.append(iconEl, heading, x);

  const content = el('div', 'lhx-dialog-body');
  const foot = el('div', 'lhx-dialog-foot');
  const close = el('button', 'lhx-btn', 'Close');
  close.type = 'button';
  close.addEventListener('click', () => dialog.close());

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

  const fill = ({
    title, summary, icon, body, action,
  }) => {
    iconEl.innerHTML = ICONS[icon];
    h.textContent = title;
    sum.textContent = summary;
    content.replaceChildren(...body);
    foot.replaceChildren(close, ...(action ? [action] : []));
  };
  return { dialog, fill };
}

// An (i) button that opens a help popup.
function helpDialog(id, content) {
  const { dialog, fill } = makeDialog(id);
  fill(content);
  const btn = el('button', 'info-btn', 'i');
  btn.type = 'button';
  btn.setAttribute('aria-label', content.title);
  btn.setAttribute('aria-haspopup', 'dialog');
  btn.addEventListener('click', () => dialog.showModal());
  return btn;
}

// Building blocks for the dialogs
const para = (...parts) => {
  const e = el('p');
  e.append(...parts);
  return e;
};
const section = (title, ...nodes) => {
  const e = el('section', 'lhx-section');
  e.append(el('h3', '', title), ...nodes);
  return e;
};
const callout = (title, items) => {
  const e = el('div', 'lhx-callout');
  const ul = el('ul');
  items.forEach((t) => ul.append(el('li', '', t)));
  e.append(el('h3', '', title), ul);
  return e;
};
// Label / value pairs.
const facts = (rows) => {
  const dl = el('dl', 'lhx-facts');
  rows.forEach(([label, value]) => {
    const dd = el('dd');
    dd.append(value);
    dl.append(el('dt', '', label), dd);
  });
  return dl;
};

/* ---------- a failed row: what went wrong, in a popup ---------- */

const DEVICE = { mobile: 'Mobile', desktop: 'Desktop' };

function errorAdvice(rec) {
  const t = `${rec.errorType} ${rec.error}`;
  const page = rec.pageStatus;
  if (page === 404 || page === 410) return 'The page isn\'t published at this address. Check the address (for an EDS page, that it is published on aem.live), then run it again.';
  if (page === 401 || page === 403) return 'The page needs a sign-in or blocks Google. Only publicly accessible pages can be scored.';
  if (page >= 500) return 'The site returned a server error for the page. Open it to check it, then run it again later.';
  if (page >= 400 || rec.errorType === 'PAGE_HTTP_ERROR') return 'The page returned an error instead of its content. Open the address to check it, then run it again.';
  if (DOC_ERROR.test(t)) return 'Google\'s request for the page didn\'t get a normal web page back (for example a redirect loop, an error page or a slow server). Open the address in a private window to check it, then run it again.';
  if (rec.errorType === 'TIMEOUT') return 'Google took more than 2 minutes to score the page. Run it again later.';
  if (rec.errorType === 'NETWORK') return 'The request to Google didn\'t go through. Check your connection, then run again.';
  if (rec.httpStatus >= 500) return 'PageSpeed Insights had a temporary problem. Run the page again later.';
  if (rec.httpStatus === 400) return 'Google couldn\'t load or score the address. Check that it is correct and publicly accessible.';
  return 'Run the page again later. If it keeps failing, open the address in a browser to check it.';
}

let rowErrorDialog = null;

// "PageSpeed Insights returned an error on Mobile for the EDS page." or, when the pages
// themselves answered with an error status, "The EDS page returned an error status on Mobile."
function summaryOf(entries, strategy) {
  const which = entries.length > 1
    ? 'both pages'
    : `the ${entries[0].label.replace(/^(Live|Page)/, (w) => w.toLowerCase())}`;
  const fromPage = entries.every((e) => /^PAGE_HTTP_/.test(e.rec.errorType || ''));
  if (fromPage) {
    const subject = which.charAt(0).toUpperCase() + which.slice(1);
    return `${subject} returned an error status on ${DEVICE[strategy]}, so there are no scores.`;
  }
  return `PageSpeed Insights returned an error on ${DEVICE[strategy]} for ${which}.`;
}

// What is known about a page that failed.
const errorFacts = (url, rec, strategy) => facts([
  ['Address', link(url, url)],
  ['Device', DEVICE[strategy]],
  ['Error', rec.errorType || 'Unknown'],
  ...(rec.pageStatus ? [['Page status', statusLabel(rec.pageStatus)]] : []),
  ...(rec.httpStatus && !rec.pageStatus ? [['Google\'s HTTP status', String(rec.httpStatus)]] : []),
  rec.pageStatus
    ? ['What happened', rec.error]
    : ['Google\'s message', el('code', '', rec.error || 'No message')],
]);

// entries: [{ label, url, rec }], the pages of a row that failed
function showRowError(entries, strategy) {
  rowErrorDialog = rowErrorDialog || makeDialog('lh-row-error', 'error');
  const both = entries.length > 1;
  const body = entries.map(({ label, url, rec }) => section(
    label,
    errorFacts(url, rec, strategy),
  ));
  body.push(callout('What to do', [...new Set(entries.map((e) => errorAdvice(e.rec)))]));
  const open = link('Open the page', entries[0].url);
  open.className = 'lhx-btn primary';
  open.append(el('span', 'visually-hidden', ' (opens in a new tab)'));
  rowErrorDialog.fill({
    title: both ? 'These pages couldn\'t be scored' : 'This page couldn\'t be scored',
    summary: summaryOf(entries, strategy),
    icon: 'alert',
    body,
    action: open,
  });
  rowErrorDialog.dialog.showModal();
}

/* ---------- the results: rows as they finish, the tiles when the run ends ---------- */

const DEVICE_ICON = {
  mobile: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="4" y="1.5" width="8" height="13" rx="1.5"/><path d="M7 12.5h2" stroke-linecap="round"/></svg>',
  desktop: '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><rect x="1.5" y="2.5" width="13" height="8.5" rx="1.2"/><path d="M5.5 14h5M8 11v3" stroke-linecap="round"/></svg>',
};

// how PageSpeed Insights tests each device
const DEVICE_CONTEXT = {
  mobile: 'A mid-range phone on a slow 4G connection',
  desktop: 'A desktop screen on a fast, wired connection',
};

function deviceLabel(s, tag = 'span', cls = 'device') {
  const e = el(tag, cls);
  const icon = el('span', 'device-icon');
  icon.innerHTML = DEVICE_ICON[s];
  e.append(icon, DEVICE[s]);
  return e;
}

function listTiles(tiles, state, active) {
  const primary = state.mode === 'source' ? 'Live' : 'EDS';
  const ok = state.pairs
    .map((p) => state.results[resultKey(active, p.eds || p.source)])
    .filter((r) => r?.status === 'ok');
  const mean = (vals) => (vals.length
    ? Math.round(vals.reduce((a, b) => a + b, 0) / vals.length) : null);
  SCORE_KEYS.forEach(([k, n]) => {
    const avg = mean(ok.map((r) => r.scores[k]).filter((v) => typeof v === 'number'));
    const rating = mean(ok.map((r) => ratingOf(r, k)).filter((v) => typeof v === 'number'));
    const tile = el('div', `tile ${scoreClass(rating)}`);
    const value = el('span', 'tile-value', avg ?? 'n/a');
    if (rating !== avg && rating !== null) {
      value.title = `${rating} without the aem.live noindex check (expected on aem.page / aem.live; not on the production address)`;
    }
    tile.append(value, el('span', 'tile-label', `Avg ${primary} ${n}`));
    tiles.append(tile);
  });
}

// opts: { opener(row), onError(row), vitals, sort, onSort(key) }
function drawList(tableWrap, state, active, rows, opts) {
  const table = el('table');
  const thead = el('thead');
  const head = el('tr');
  const metrics = opts.vitals ? METRIC_KEYS : [];
  [['page', 'Page'], ...SCORE_KEYS, ...metrics]
    .forEach(([key, name]) => head.append(sortHeader(el('th', '', name), key, opts)));
  thead.append(head);
  const body = el('tbody');
  rows.forEach((row) => {
    const url = row.p.eds || row.p.source;
    const res = state.results[resultKey(active, url)];
    const failed = res.status === 'failed';
    const tr = el('tr', failed ? 'row-failed' : '');
    const td = el('td', 'page-cell');
    // a scored page opens its details; a failed one, its error
    const opener = failed ? () => opts.onError(row) : () => opts.opener(row);
    // the path, then the host in small type; the address itself is linked in the details
    const name = pageName(pathOf(url), opener, `open-${row.i}`);
    name.title = url;
    td.append(name, el('span', 'page-host', hostOf(url)));
    tr.append(td);
    rowClick(tr, opener);
    if (failed) {
      // the reason in place of the scores; the row opens the details of the error
      const reason = el('td', 'reason-cell', `${shortReason(res)} — select the row for details`);
      reason.colSpan = SCORE_KEYS.length + metrics.length;
      tr.append(reason);
    } else {
      SCORE_KEYS.forEach(([k]) => {
        const c = el('td');
        c.append(badge(res.scores?.[k], ratingOf(res, k)));
        tr.append(c);
      });
      metrics.forEach(([k]) => tr.append(el('td', '', res.metrics?.[k] ?? '')));
    }
    body.append(tr);
  });
  table.append(thead, body);
  tableWrap.append(table);
}

// The devices a row was scored on, for its details popup (which switches between them):
// pagesFor(device) gives the row's pages on that device; a device still running is left out.
const detailDevices = (state, pagesFor) => state.strategies
  .map((s) => ({
    key: s, label: DEVICE[s], icon: DEVICE_ICON[s], pages: pagesFor(s),
  }))
  .filter((d) => d.pages.every((pg) => pg.rec));

// In a pair's details, the live page next to the EDS page: per score its value and the change
// (as in the table: SEO without the aem.live noindex check), or why it couldn't be scored.
const liveVs = (live, eds, url) => ({
  url,
  rec: live,
  scores: live?.status === 'ok' ? live.scores : null,
  reason: !live ? 'Not scored yet' : (live.status !== 'ok' && shortReason(live)) || '',
  changes: SCORE_KEYS.map(([k]) => {
    const c = compareValues('score', ratingOf(live, k), ratingOf(eds, k));
    const rated = c.live !== live?.scores?.[k] || c.eds !== eds?.scores?.[k];
    return { ...c, title: rated ? RATED_TIP : '' };
  }),
});

// In the details, a page that failed: the same facts and advice as the error popup.
const failedDetails = ({ url, rec }, device) => [
  errorFacts(url, rec, device),
  callout('What to do', [errorAdvice(rec)]),
];

// "1 min 32 s", "40 s"
function duration(ms) {
  const sec = Math.max(1, Math.round(ms / 1000));
  return sec < 60 ? `${sec} s` : `${Math.floor(sec / 60)} min ${sec % 60} s`;
}

// What's left of a run: from the time so far, or (before 2 results) about 13 s per request,
// two at a time.
function timeLeft(done, total, ms) {
  const left = done >= 2
    ? (ms / done) * (total - done)
    : Math.ceil((total - done) / CONCURRENCY) * 13000;
  if (left < 60000) return 'less than a minute left';
  return `about ${Math.round(left / 60000)} min left`;
}

// phase: 'running' (rows so far, one loader for the summary), 'done' or 'cancelled'
function renderResults(container, state, phase) {
  // keep the table's sideways scroll and the focused control across updates
  const prevScroll = container.querySelector('.table-wrap')?.scrollLeft || 0;
  const focusKey = container.contains(document.activeElement)
    ? document.activeElement.dataset.focusKey : '';
  const caret = focusKey === 'search' ? document.activeElement.selectionStart : null;
  container.textContent = '';
  const running = phase === 'running';
  const active = state.active || state.strategies[0];
  const get = (s, u) => state.results[resultKey(s, u)];
  const pairs = state.mode === 'pairs';
  const vitals = Boolean(state.settings?.vitals);

  // the device: a switch when both were run; the results below are headed with the device
  let devices = null;
  if (state.strategies.length > 1) {
    devices = el('div', 'devices');
    devices.setAttribute('role', 'group');
    devices.setAttribute('aria-label', 'Device');
    state.strategies.forEach((s) => {
      const btn = deviceLabel(s, 'button', 'device-tab');
      btn.type = 'button';
      btn.dataset.focusKey = `tab-${s}`;
      btn.dataset.device = s;
      btn.setAttribute('aria-pressed', String(s === active));
      btn.addEventListener('click', () => {
        if (state.active === s || (!state.active && s === active)) return;
        state.active = s;
        state.switched = true;
        renderResults(container, state, phase);
        state.onViewChange?.();
      });
      devices.append(btn);
    });
  }
  const heading = el('div', 'results-head');
  heading.append(el('h2', 'results-title', 'Results'));
  if (devices) heading.append(devices);

  const actions = el('div', 'actions');
  const dlError = el('p', 'error');
  dlError.setAttribute('role', 'alert');
  dlError.hidden = true;
  const dl = el('button', 'primary small', 'Download Excel');
  dl.type = 'button';
  dl.dataset.focusKey = 'download';
  dl.disabled = running;
  if (running) dl.title = 'Available when the run ends';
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
  const toolbar = el('div', 'toolbar');
  toolbar.append(heading, actions);
  container.append(toolbar, dlError);

  // everything below is for one device: headed with it, in its colour; it fades in on a switch
  const view = el('section', `device-view ${active}${state.switched ? ' switched' : ''}`);
  state.switched = false;
  view.setAttribute('aria-labelledby', 'lh-device-heading');
  const deviceHead = deviceLabel(active, 'h3', 'device-heading');
  deviceHead.id = 'lh-device-heading';
  deviceHead.lastChild.textContent = `${DEVICE[active]} results`;
  deviceHead.append(el('span', 'device-context', DEVICE_CONTEXT[active]));
  view.append(deviceHead);
  container.append(view);

  // the rows of this device that are finished (Cancel leaves some without a result),
  // in the list's order
  const comparison = pairs ? buildComparison(state, get) : null;
  const done = state.pairs
    .map((p, i) => ({ p, i }))
    .filter(({ p }) => (pairs
      ? Boolean(get(active, p.source) && get(active, p.eds))
      : Boolean(get(active, p.eds || p.source))));
  const unit = pairs ? 'page pairs' : 'pages';

  if (running) {
    // a quiet placeholder for the summary (the run bar above shows the progress);
    // the tiles appear when the run ends
    const loader = el('div', 'summary-loader');
    loader.append(
      el('span', 'loader-icon'),
      el('strong', 'loader-title', 'The averages appear when the run ends'),
      el('span', '', 'Each row shows below as soon as its pages are scored.'),
    );
    view.append(loader);
  } else {
    const tiles = el('div', 'tiles');
    if (pairs) comparison.strategies[active].stats.forEach((st) => tiles.append(pairTile(st)));
    else listTiles(tiles, state, active);
    view.append(tiles);
  }

  // what the filters and the sort need to know about each finished row
  const items = done.map((d) => {
    if (pairs) {
      const r = comparison.strategies[active].rows[d.i];
      const idx = (key, list) => list.findIndex(([k]) => k === key);
      return {
        d,
        r,
        failed: r.status !== 'Success',
        // a score under 90 on the EDS page (SEO without the aem.live noindex check)
        below: r.ratings.some((x) => typeof x.eds === 'number' && x.eds < 90),
        worse: r.changes.some((c) => c.verdict === 'worse'),
        text: `${r.source} ${r.eds}`.toLowerCase(),
        value: (key) => {
          if (key === 'page') return pathOf(r.eds);
          if (r.status === 'Failed') return null;
          const si = idx(key, SCORE_KEYS);
          return si >= 0 ? r.scores[si].eds : r.vitals[idx(key, METRIC_KEYS)]?.eds;
        },
      };
    }
    const url = d.p.eds || d.p.source;
    const res = get(active, url);
    const failed = res.status === 'failed';
    return {
      d,
      failed,
      below: !failed && SCORE_KEYS.some(([k]) => {
        const v = ratingOf(res, k);
        return typeof v === 'number' && v < 90;
      }),
      worse: false,
      text: url.toLowerCase(),
      value: (key) => {
        if (key === 'page') return pathOf(url);
        if (failed) return null;
        return res.scores?.[key] ?? res.metrics?.[key];
      },
    };
  });
  state.view = state.view || {
    filter: 'all', query: '', sort: { key: '', order: '' },
  };
  const vw = state.view;
  const FILTERS = [
    ['all', 'All', () => true, ''],
    ['below', 'Below 90', (it) => it.below, 'Pages with a score under 90 (SEO without the aem.live noindex check)'],
    ...(pairs ? [['worse', 'EDS worse than Live', (it) => it.worse, 'Pairs where an EDS score is lower than the live one (beyond 2 points)']] : []),
    ['failed', pairs ? 'Not fully scored' : 'Couldn\'t be scored', (it) => it.failed, ''],
  ];
  if (!FILTERS.some(([id]) => id === vw.filter)) vw.filter = 'all';
  const failedRows = items.filter((it) => it.failed).length;

  let note = '';
  if (phase === 'cancelled') {
    note = state.interrupted
      ? `The page was reloaded during the run: ${done.length} of ${state.pairs.length} ${unit} finished.`
      : `Cancelled: ${done.length} of ${state.pairs.length} ${unit} finished.`;
  }
  if (!running && failedRows) note += `${note ? ' ' : ''}${failedRows} row${failedRows === 1 ? '' : 's'} couldn't be fully scored: select a row for the reason.`;
  if (note) {
    const noteLine = el('p', 'run-note', note);
    if (!running && failedRows && vw.filter !== 'failed') {
      // a shortcut to the "couldn't be scored" filter
      const only = el('button', 'inline-link', 'Show them');
      only.type = 'button';
      only.addEventListener('click', () => {
        vw.filter = 'failed';
        renderResults(container, state, phase);
        container.querySelector('[data-filter="failed"]')?.focus();
        state.onViewChange?.();
      });
      noteLine.append(' ', only);
    }
    view.append(noteLine);
  }
  if (!running) {
    const seo = seoNote(state, get, true);
    if (seo) view.append(el('p', 'seo-note', seo));
  }
  if (pairs && done.length) {
    view.append(el('p', 'legend', `Each score shows the EDS page's score, with the live page's score and the change (EDS minus Live) under it. Green: EDS is better. Red: EDS is worse. Grey: within noise (2 points${vitals ? ' for scores, 5% for timings' : ''}).${vitals ? ' Timings show Live → EDS.' : ''}`));
  }

  const tableWrap = el('div', 'table-wrap');
  const changed = () => state.onViewChange?.();
  const sortOpts = {
    sort: vw.sort,
    onSort: (key) => {
      const order = SORT_CYCLE[vw.sort.key === key ? vw.sort.order : ''];
      // changed in place: the header cells read the same object
      Object.assign(vw.sort, { key: order ? key : '', order });
      // eslint-disable-next-line no-use-before-define
      drawTable();
      tableWrap.querySelector(`[data-focus-key="sort-${key}"]`)?.focus();
      changed();
    },
  };

  // Filters above the table: chips with their counts, and a box to filter by address
  const filterBar = el('div', 'filter-bar');
  const chips = el('div', 'filter-chips');
  chips.setAttribute('role', 'group');
  chips.setAttribute('aria-label', 'Show');
  const count = el('span', 'filter-count');
  const search = el('input', 'filter-search');
  search.type = 'search';
  search.placeholder = 'Filter by address';
  search.setAttribute('aria-label', 'Filter by address');
  search.dataset.focusKey = 'search';
  search.value = vw.query;
  search.autocomplete = 'off';
  search.spellcheck = false;

  const drawTable = () => {
    tableWrap.textContent = '';
    const test = FILTERS.find(([id]) => id === vw.filter)[2];
    const q = vw.query.trim().toLowerCase();
    const shown = sortRows(items.filter((it) => test(it) && (!q || it.text.includes(q))), vw.sort);
    count.textContent = shown.length === items.length ? '' : `${shown.length} of ${items.length} ${unit}`;
    if (!done.length) {
      tableWrap.append(el('p', 'waiting', running
        ? 'The first results appear here in about 15 seconds.'
        : 'No results.'));
      return;
    }
    if (!shown.length) {
      const none = el('p', 'waiting');
      const all = el('button', 'inline-link', 'Show all');
      all.type = 'button';
      all.dataset.focusKey = 'show-all';
      all.addEventListener('click', () => {
        vw.filter = 'all';
        vw.query = '';
        search.value = '';
        // eslint-disable-next-line no-use-before-define
        pressChips();
        drawTable();
        chips.querySelector('[data-filter="all"]')?.focus();
        changed();
      });
      none.append(`No ${unit} match. `, all);
      tableWrap.append(none);
      return;
    }
    if (pairs) {
      // eslint-disable-next-line no-use-before-define
      drawPairsTable(shown.map((it) => it.r));
    } else {
      // eslint-disable-next-line no-use-before-define
      drawListTable(shown.map((it) => it.d));
    }
  };
  const pressChips = () => chips.querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.filter === vw.filter));
  });
  FILTERS.forEach(([id, label, test, tip]) => {
    const b = el('button', 'filter-chip');
    b.type = 'button';
    b.dataset.filter = id;
    b.dataset.focusKey = `filter-${id}`;
    if (tip) b.title = tip;
    b.append(label, el('span', 'filter-num', String(items.filter(test).length)));
    b.addEventListener('click', () => {
      vw.filter = id;
      pressChips();
      drawTable();
      changed();
    });
    chips.append(b);
  });
  pressChips();
  search.addEventListener('input', () => {
    vw.query = search.value;
    drawTable();
    changed();
  });
  filterBar.append(chips, count, search);
  if (done.length) view.append(filterBar);

  const drawPairsTable = (rows) => {
    drawPairs(tableWrap, rows, {
      ...sortOpts,
      vitals,
      opener: (r) => () => openDetails({
        title: pathOf(r.eds),
        device: active,
        // one page, the EDS page, with the live page's scores and the change under each score
        devices: detailDevices(state, (s) => [{
          label: 'EDS page',
          url: r.eds,
          rec: get(s, r.eds),
          live: liveVs(get(s, r.source), get(s, r.eds), r.source),
        }]),
        failed: failedDetails,
      }),
      onError: (r) => showRowError(
        [['Live page', r.source, r.liveResult], ['EDS page', r.eds, r.edsResult]]
          .filter(([, , rec]) => rec.status !== 'ok')
          .map(([label, url, rec]) => ({ label, url, rec })),
        active,
      ),
    });
  };
  const label = state.mode === 'source' ? 'Live page' : 'EDS page';
  const drawListTable = (rows) => {
    drawList(tableWrap, state, active, rows, {
      ...sortOpts,
      vitals,
      opener: ({ p }) => {
        const url = p.eds || p.source;
        openDetails({
          title: pathOf(url),
          device: active,
          devices: detailDevices(state, (s) => [{ label, url, rec: get(s, url) }]),
          failed: failedDetails,
        });
      },
      onError: ({ p }) => {
        const url = p.eds || p.source;
        showRowError([{ label: 'Page', url, rec: get(active, url) }], active);
      },
    });
  };
  drawTable();
  view.append(tableWrap);
  tableWrap.scrollLeft = prevScroll;
  if (focusKey) {
    const target = container.querySelector(`[data-focus-key="${focusKey}"]`);
    target?.focus();
    // typing in the filter box while rows arrive: keep the caret where it was
    if (target === search && caret !== null) search.setSelectionRange(caret, caret);
  }
}

// More building blocks for the help popups
const code = (text) => el('code', '', text);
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

// The line under the Pages box: what is ready.
function readyText(parsed) {
  const n = parsed.pairs.length;
  const s = n === 1 ? '' : 's';
  if (!n) return 'No valid pages to score yet.';
  if (parsed.mode === 'pairs') return `${n} page pair${s} ready to compare`;
  if (parsed.mode === 'source') return `${n} live page${s} ready to score`;
  return `${n} page${s} ready to score`;
}

// The lines skipped, with their reason (the first few, then a count).
const MAX_ISSUES = 5;
// fromFile: the lines are the uploaded file's rows (the box shows only the valid ones)
function renderIssues(box, issues, fromFile = false) {
  box.textContent = '';
  box.hidden = !issues.length;
  if (!issues.length) return;
  const n = issues.length;
  const what = fromFile ? 'row' : 'line';
  box.append(el('p', 'issues-title', `${n} ${what}${n === 1 ? '' : 's'}${fromFile ? ' of the file' : ''} skipped`));
  const ul = el('ul');
  issues.slice(0, MAX_ISSUES).forEach(({ line, text, reason }) => {
    const li = el('li');
    li.append(el('strong', '', `${fromFile ? 'Row' : 'Line'} ${line}: `), reason, el('code', '', text.length > 90 ? `${text.slice(0, 89)}…` : text));
    ul.append(li);
  });
  if (n > MAX_ISSUES) ul.append(el('li', 'more', `and ${n - MAX_ISSUES} more`));
  box.append(ul);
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
        para('Enter one address per line. To compare, put the live address first and the EDS address second, separated by a comma. Cells copied from a spreadsheet (two columns) work too.'),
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
        `EDS addresses must use the aem.live address: ${EDS_FORMAT}.`,
        'Use full addresses that start with https://. Invalid lines are skipped with a note saying why, and a page listed twice is scored once.',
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
  // The box grows with the list (CSS field-sizing); where that isn't supported, set its height
  // (after typing, and when the tool fills it).
  const fitBox = () => {
    if (CSS.supports('field-sizing', 'content')) return;
    paste.style.height = 'auto';
    paste.style.height = `${paste.scrollHeight + 2}px`;
  };
  paste.addEventListener('input', fitBox);
  const info = el('p', 'info');
  info.setAttribute('aria-live', 'polite');
  const issues = el('div', 'issues');
  issues.hidden = true;
  pages.append(pagesHead, paste, info, issues);

  // The API key: the setup step asks for it first; Settings changes or removes it. Kept only in
  // this tab (sessionStorage).
  let apiKey = checkApiKey(session.get()) ? '' : session.get();
  const keyHelp = makeDialog('lh-key-help');
  const keyLink = link('Get an API key', KEY_URL);
  keyLink.className = 'lhx-btn primary';
  keyLink.append(el('span', 'visually-hidden', ' (opens in a new tab)'));
  keyHelp.fill({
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
        para('A key has 39 characters and starts with AIza. The free quota is 25,000 requests per day per project.'),
      ),
      callout('Keep it secure', [
        'The key is kept only in this browser tab for the current session, and is sent only to Google.',
        'Requests are made from your browser, so the key is visible in its developer tools. Restrict it to the PageSpeed Insights API and, where possible, to the website that hosts this tool.',
        'Change or remove it at any time in Settings.',
      ]),
    ],
    action: keyLink,
  });
  const keyHelpButton = () => {
    const b = el('button', 'info-btn', 'i');
    b.type = 'button';
    b.setAttribute('aria-label', 'About the API key');
    b.setAttribute('aria-haspopup', 'dialog');
    b.addEventListener('click', () => keyHelp.dialog.showModal());
    return b;
  };

  // A key field: the key shown as dots, × to clear it (unless `clearable` is false), what's
  // wrong with it under it, and `foot` nodes on a line below (text left, actions right).
  const keyField = (id, { clearable = true, foot = [] } = {}) => {
    const wrap = el('div', 'key-field');
    const head = el('div', 'field-head');
    const label = el('label', '', 'Google PageSpeed Insights API key');
    label.htmlFor = id;
    head.append(label, keyHelpButton());
    const box = el('div', 'key-input');
    const input = el('input');
    // A text field shown as dots where the browser can mask one: with no password field on the
    // page, password managers don't attach to the form (their menus take over Enter and the
    // arrow keys in the Pages box). Elsewhere it stays a password field.
    input.type = CSS.supports('-webkit-text-security', 'disc') ? 'text' : 'password';
    input.className = 'masked';
    input.id = id;
    input.spellcheck = false;
    input.setAttribute('autocapitalize', 'off');
    input.placeholder = 'Paste your API key';
    ignoreAutofill(input);
    // as in a password field, the key can be pasted in but not copied out
    ['copy', 'cut'].forEach((ev) => input.addEventListener(ev, (e) => e.preventDefault()));
    const clear = el('button', 'key-clear', '×');
    clear.type = 'button';
    clear.title = 'Clear the API key';
    clear.setAttribute('aria-label', 'Clear the API key');
    const msg = el('p', 'field-msg');
    msg.id = `${id}-msg`;
    msg.setAttribute('aria-live', 'polite');
    input.setAttribute('aria-describedby', msg.id);
    const value = () => input.value.trim();
    const sync = (always = false) => {
      clear.hidden = !clearable || !input.value;
      const problem = value() || always ? checkApiKey(value()) : '';
      msg.textContent = problem;
      input.setAttribute('aria-invalid', String(Boolean(problem)));
      return problem;
    };
    input.addEventListener('input', () => sync());
    clear.addEventListener('click', () => {
      input.value = '';
      sync();
      input.focus();
    });
    if (clearable) box.append(input, clear);
    else box.append(input);
    box.classList.toggle('no-clear', !clearable);
    wrap.append(head, box, msg);
    if (foot.length) {
      const row = el('div', 'field-foot');
      row.append(...foot);
      wrap.append(row);
    }
    sync();
    return {
      wrap, input, value, sync,
    };
  };

  // Step 1: set up the key
  const setup = el('section', 'setup');
  setup.setAttribute('aria-labelledby', 'lh-setup-title');
  const setupTitle = el('h2', '', 'Set up your API key');
  setupTitle.id = 'lh-setup-title';
  const setupKey = keyField('lh-key');
  const saveKey = el('button', 'primary', 'Save and continue');
  saveKey.type = 'button';
  const getKey = link('Get an API key', KEY_URL);
  getKey.className = 'sample-link';
  const setupActions = el('div', 'setup-actions');
  setupActions.append(saveKey, getKey);
  setup.append(
    el('p', 'step', 'Step 1 of 2'),
    setupTitle,
    para('Lighthouse Scores runs Google PageSpeed Insights with your own free API key. The key is kept only in this browser tab and sent only to Google.'),
    setupKey.wrap,
    setupActions,
  );

  // Step 2, under the Pages box: the devices, then Run
  const settings = el('div', 'settings');
  const devicesHead = el('div', 'field-head');
  devicesHead.append(el('span', 'field-label', 'Devices'));

  const strat = el('fieldset', 'device-boxes');
  strat.append(el('legend', 'visually-hidden', 'Devices'));
  const boxes = ['mobile', 'desktop'].map((s) => {
    const l = el('label', 'check');
    const c = el('input');
    c.type = 'checkbox';
    c.value = s;
    c.checked = s === 'mobile';
    l.append(c, ` ${s === 'mobile' ? 'Mobile' : 'Desktop'}`);
    strat.append(l);
    return c;
  });

  const start = el('button', 'primary', 'Run analysis');
  start.type = 'button';
  start.disabled = true;
  const runHint = el('p', 'run-hint');
  settings.append(devicesHead, strat);
  // the devices on the left, Run analysis (and what it waits for) on the right
  const runLine = el('div', 'run-line');
  runLine.append(runHint, start);
  const formFoot = el('div', 'form-foot');
  formFoot.append(settings, runLine);
  form.append(pages, formFoot);

  // During and after a run the form folds into one bar: what is being scored, how far it is,
  // Cancel; then what was scored and Edit pages, which opens the form again.
  const runBar = el('section', 'run-bar');
  runBar.hidden = true;
  runBar.setAttribute('aria-label', 'Run');
  const barIcon = el('span', 'run-bar-icon');
  barIcon.setAttribute('aria-hidden', 'true');
  const barTitle = el('strong', 'run-bar-title');
  const barSub = el('span', 'run-bar-sub');
  barSub.setAttribute('role', 'status');
  const barText = el('div', 'run-bar-text');
  barText.append(barTitle, barSub);
  const cancel = el('button', '', 'Cancel');
  cancel.type = 'button';
  const editPages = el('button', 'edit-btn', 'Edit pages');
  editPages.type = 'button';
  const barActions = el('div', 'run-bar-actions');
  barActions.append(cancel, editPages);
  const progress = el('progress', 'run-bar-progress');
  runBar.append(barIcon, barText, barActions, progress);

  const status = el('p', 'status');
  status.setAttribute('aria-live', 'polite');
  const output = el('div', 'output');

  const main = el('div', 'main');
  main.append(runBar, form, status, output);
  block.append(setup, main);

  // Settings: the API key, and the results table's columns
  state.settings = loadSettings();
  let phase = null;
  const settingsDialog = makeDialog('lh-settings');
  const removeKey = el('button', 'link-btn', 'Remove key');
  removeKey.type = 'button';
  const settingsKey = keyField('lh-settings-key', {
    clearable: false,
    foot: [el('span', 'field-note', 'Kept only in this browser tab, and sent only to Google.'), removeKey],
  });
  const vitalsBox = el('input');
  vitalsBox.type = 'checkbox';
  vitalsBox.className = 'lhx-check-box';
  vitalsBox.id = 'lh-settings-vitals';
  const vitalsLabel = el('label', 'lhx-check');
  vitalsLabel.htmlFor = vitalsBox.id;
  vitalsLabel.append(vitalsBox, el('span', '', 'Show the Core Web Vitals (LCP, CLS, TBT, FCP, Speed Index) as columns in the results table'));
  const saveSettings = el('button', 'lhx-btn primary', 'Save');
  saveSettings.type = 'button';
  settingsDialog.fill({
    title: 'Settings',
    summary: 'Your API key, and what the results table shows.',
    icon: 'settings',
    body: [
      section('API key', settingsKey.wrap),
      section(
        'Results table',
        vitalsLabel,
        el('p', 'lhx-check-note', 'Off: the table shows only the four scores. Either way, select a page in the results to see all its timings in its details.'),
      ),
    ],
    action: saveSettings,
  });
  const settingsBtn = el('button', 'settings-btn');
  settingsBtn.type = 'button';
  settingsBtn.setAttribute('aria-haspopup', 'dialog');
  const gear = el('span', 'device-icon');
  gear.innerHTML = ICONS.settings;
  settingsBtn.append(gear, 'Settings');
  document.querySelector('.app-head')?.append(settingsBtn);

  const showStep = () => {
    const ready = Boolean(apiKey);
    setup.hidden = ready;
    main.hidden = !ready;
    settingsBtn.hidden = !ready;
  };
  const openSettings = () => {
    settingsKey.input.value = apiKey;
    settingsKey.sync();
    vitalsBox.checked = Boolean(state.settings.vitals);
    settingsDialog.dialog.showModal();
  };
  settingsBtn.addEventListener('click', openSettings);
  saveSettings.addEventListener('click', () => {
    if (settingsKey.sync(true)) {
      settingsKey.input.focus();
      return;
    }
    apiKey = settingsKey.value();
    session.set(apiKey);
    state.settings = { ...state.settings, vitals: vitalsBox.checked };
    storeSettings(state.settings);
    settingsDialog.dialog.close();
    status.textContent = 'Settings saved.';
    if (phase && state.jobs.length) renderResults(output, state, phase);
  });
  removeKey.addEventListener('click', () => {
    controller?.abort();
    apiKey = '';
    session.clear();
    settingsDialog.dialog.close();
    setupKey.input.value = '';
    setupKey.sync();
    showStep();
    setupKey.input.focus();
  });

  // The list in the form; it becomes the run's list (state) only when a run starts, so editing
  // the form during or after a run never mixes two lists.
  const input = { mode: '', pairs: [], fileName: '' };
  let running = false;
  // what Run analysis waits for ('' when it can run)
  const blocker = () => {
    if (!input.pairs.length) return 'Add at least one valid page.';
    if (!apiKey) return 'Set up your API key first.';
    if (!boxes.some((b) => b.checked)) return 'Select Mobile, Desktop or both.';
    return '';
  };
  const canStart = () => !running && !blocker();
  const updateRun = () => {
    start.disabled = !canStart();
    runHint.textContent = running ? '' : blocker();
  };
  boxes.forEach((b) => b.addEventListener('change', updateRun));

  const saveSetup = () => {
    if (setupKey.sync(true)) {
      setupKey.input.focus();
      return;
    }
    apiKey = setupKey.value();
    session.set(apiKey);
    showStep();
    updateRun();
    paste.focus();
  };
  saveKey.addEventListener('click', saveSetup);
  setupKey.input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveSetup();
  });

  // The form, or the run bar in its place.
  const showForm = (open) => {
    form.hidden = !open;
    runBar.hidden = open;
  };
  editPages.addEventListener('click', () => {
    showForm(true);
    paste.focus();
  });
  // "7 pages on Mobile & Desktop", "5 page pairs on Mobile"
  const runSubject = () => {
    const n = state.pairs.length;
    let what = `${n} page${n === 1 ? '' : 's'}`;
    if (state.mode === 'pairs') what = `${n} page pair${n === 1 ? '' : 's'}`;
    if (state.mode === 'source') what = `${n} live page${n === 1 ? '' : 's'}`;
    return `${what} on ${state.strategies.map((d) => DEVICE[d]).join(' & ')}`;
  };
  // restored: { at, interrupted } for a run shown again after a reload
  const drawBar = (stage, done, total, ms, restored = null) => {
    runBar.dataset.stage = stage;
    cancel.hidden = stage !== 'running';
    editPages.hidden = stage === 'running';
    progress.hidden = stage !== 'running';
    progress.max = total;
    progress.value = done;
    const verb = state.mode === 'pairs' ? 'Comparing' : 'Analyzing';
    if (stage === 'running') {
      barTitle.textContent = `${verb} ${runSubject()}…`;
      barSub.textContent = `${done} of ${total} scores done · ${timeLeft(done, total, ms)}`;
    } else if (restored?.interrupted) {
      barTitle.textContent = `Interrupted: ${runSubject()}`;
      barSub.textContent = `${done} of ${total} scores done before the page was reloaded`;
    } else if (stage === 'cancelled') {
      barTitle.textContent = `Cancelled: ${runSubject()}`;
      barSub.textContent = `${done} of ${total} scores done in ${duration(ms)}`;
    } else {
      barTitle.textContent = `${state.mode === 'pairs' ? 'Compared' : 'Scored'} ${runSubject()}`;
      barSub.textContent = `${total} ${total === 1 ? 'score' : 'scores'} in ${duration(ms)}`;
    }
    // after a reload: when it ran
    const when = restored?.at ? runTime(restored.at) : '';
    if (when && stage !== 'running') barSub.textContent += ` · run at ${when}`;
  };

  // Keeps the run in the tab (see resultsStore): soon after each change, at once when it ends,
  // and when the page is left.
  let run = { at: '', ms: 0 };
  let saveTimer = 0;
  const saveNow = () => {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (!state.pairs.length || !phase) return;
    resultsStore.save({
      v: 1,
      mode: state.mode,
      pairs: state.pairs,
      fileName: state.fileName,
      strategies: state.strategies,
      results: state.results,
      active: state.active,
      view: state.view,
      phase: state.interrupted ? 'running' : phase,
      at: run.at,
      ms: run.ms,
    });
  };
  const saveSoon = () => {
    if (!saveTimer) saveTimer = setTimeout(saveNow, 1000);
  };
  state.onViewChange = saveSoon;
  window.addEventListener('pagehide', () => {
    if (saveTimer) saveNow();
  });

  // Runs the list: each row shows as soon as its pages are done; the tiles when the run ends.
  const execute = async (runKey) => {
    const { jobs } = state;
    running = true;
    controller = new AbortController();
    updateRun();
    const started = Date.now();
    run = { at: new Date(started).toISOString(), ms: 0 };
    state.interrupted = false;
    drawBar('running', 0, jobs.length, 0);
    showForm(false);
    // Run analysis is now hidden: keep the keyboard focus on the bar
    cancel.focus({ preventScroll: true });
    status.textContent = '';
    state.results = {};
    phase = 'running';
    renderResults(output, state, phase);
    // a new run replaces the kept one
    saveNow();

    const { fatal } = await runAll(jobs, runKey, controller, state.results, () => {
      run.ms = Date.now() - started;
      drawBar('running', Object.keys(state.results).length, jobs.length, run.ms);
      renderResults(output, state, phase);
      saveSoon();
    });
    run.ms = Date.now() - started;

    running = false;
    updateRun();
    // Cancel is about to be hidden: move the focus with it
    const hadFocus = document.activeElement === cancel || document.activeElement === document.body;
    if (fatal) {
      // back to the form, to fix the key or the list
      phase = null;
      progress.hidden = true;
      showForm(true);
      clearTimeout(saveTimer);
      saveTimer = 0;
      resultsStore.clear();
      renderRunError(output, fatal);
      if (hadFocus) start.focus({ preventScroll: true });
      return;
    }
    phase = controller.signal.aborted ? 'cancelled' : 'done';
    drawBar(phase, Object.keys(state.results).length, jobs.length, run.ms);
    if (hadFocus) editPages.focus({ preventScroll: true });
    renderResults(output, state, phase);
    saveNow();
  };

  const show = (parsed, name, fromFile = false) => {
    input.fileName = name;
    input.mode = parsed.mode;
    input.pairs = parsed.pairs;
    info.textContent = readyText(parsed);
    info.dataset.tone = parsed.pairs.length ? 'ready' : 'error';
    renderIssues(issues, parsed.issues, fromFile);
    updateRun();
  };
  // the name of the file the box's list came from (for the Excel report), while it's there
  let listFrom = '';
  // an input that can't be read at all (no address column, not a CSV file)
  const showError = (message) => {
    info.textContent = message;
    info.dataset.tone = 'error';
    renderIssues(issues, []);
    updateRun();
  };
  const clearInput = () => {
    input.pairs = [];
    info.textContent = '';
    renderIssues(issues, []);
    updateRun();
  };

  file.addEventListener('change', async () => {
    clearInput();
    fileName.textContent = file.files[0]?.name || '';
    if (!file.files[0]) return;
    paste.value = '';
    listFrom = '';
    fitBox();
    try {
      const parsed = await parseFile(file.files[0]);
      show(parsed, file.files[0].name, true);
      // the file's valid rows in the box, as "live,EDS" or one address per line, to read and
      // edit; a list of live pages only can't be written there (a single address is an EDS page)
      if (parsed.mode !== 'source') {
        paste.value = listText(parsed.pairs);
        listFrom = file.files[0].name;
        fitBox();
      }
    } catch (e) {
      showError(e.message);
    }
  });

  paste.addEventListener('input', () => {
    file.value = '';
    clearInput();
    if (!paste.value.trim()) {
      listFrom = '';
      fileName.textContent = '';
      return;
    }
    // edited after an upload: still that file's list (its name stays, for the report)
    if (!listFrom) fileName.textContent = '';
    show(parseText(paste.value), listFrom || 'pasted-urls');
  });
  // Cells copied from Excel, Google Sheets or Numbers arrive with a tab between the columns: put
  // a comma there instead, so the box shows the "live,EDS" layout it describes.
  paste.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text/plain') || '';
    if (!text.includes('\t')) return;
    e.preventDefault();
    // empty cells are dropped (columns left blank between them, or after), but an empty first
    // cell is kept: a row without its live address says so
    const rows = text.replace(/\r\n?/g, '\n').split('\n').map((row) => {
      const cells = row.split('\t').map((c) => c.trim());
      const kept = cells.filter(Boolean);
      return (cells[0] === '' && kept.length ? ['', ...kept] : kept).join(',');
    });
    while (rows.length && !rows[rows.length - 1]) rows.pop();
    paste.setRangeText(rows.join('\n'), paste.selectionStart, paste.selectionEnd, 'end');
    paste.dispatchEvent(new Event('input', { bubbles: true }));
  });

  start.addEventListener('click', async () => {
    if (!canStart()) return;
    const strategies = boxes.filter((b) => b.checked).map((b) => b.value);

    Object.assign(state, {
      mode: input.mode,
      pairs: input.pairs,
      fileName: input.fileName,
      strategies,
      jobs: jobsFor(input.pairs, strategies),
      results: {},
      active: strategies[0],
      // a new list: show all of it, in the sort order chosen before
      view: state.view && { ...state.view, filter: 'all', query: '' },
    });
    await execute(apiKey);
  });

  cancel.addEventListener('click', () => controller?.abort());

  // After a reload: the last run of this tab, as it was (a run the reload stopped shows what had
  // finished), with its list and devices in the form for Edit pages.
  const saved = resultsStore.load();
  if (saved) {
    Object.assign(state, {
      mode: saved.mode,
      pairs: saved.pairs,
      fileName: saved.fileName || 'pasted-urls',
      strategies: saved.strategies,
      jobs: jobsFor(saved.pairs, saved.strategies),
      results: saved.results || {},
      active: saved.active || saved.strategies[0],
      view: saved.view,
      interrupted: saved.phase === 'running',
    });
    run = { at: saved.at, ms: saved.ms };
    phase = saved.phase === 'done' ? 'done' : 'cancelled';
    boxes.forEach((b) => { b.checked = state.strategies.includes(b.value); });
    if (state.mode !== 'source') {
      paste.value = listText(state.pairs);
      if (state.fileName !== 'pasted-urls') listFrom = state.fileName;
      fitBox();
      show(parseText(paste.value), state.fileName);
    }
    drawBar(phase, Object.keys(state.results).length, state.jobs.length, run.ms, {
      at: run.at, interrupted: state.interrupted,
    });
    showForm(false);
    renderResults(output, state, phase);
  }
  showStep();
  updateRun();
}

// Inside Experience Workspace (a frame) its own bar is above the app: a smaller top margin.
document.documentElement.classList.toggle('in-frame', window.self !== window.top);
init(document.getElementById('lhx'));
