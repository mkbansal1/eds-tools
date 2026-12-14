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
 * OpTel Insights, JavaScript errors in detail: where an error was thrown (function, file,
 * line), what its message means, the likely cause and the fix, and which browsers see it.
 * Operational Telemetry records one stack frame ("fn@url:line:col") and the message; nothing more.
 */

// "fn@https://site/scripts/x.js:519:22" or "@https://…:1:8" or "global code@https://site/page:1:8"
export function parseLocation(source, pageUrl = '') {
  const m = String(source || '').trim().match(/^(?:(.*?)@)?(https?:\/\/\S+?):(\d+):(\d+)$/);
  if (!m) return null;
  const [, fn, url, line, col] = m;
  let path = url;
  let host = '';
  try {
    const u = new URL(url);
    path = u.pathname;
    host = u.host;
  } catch (e) { /* keep */ }
  let page = '';
  try { page = new URL(pageUrl).pathname; } catch (e) { /* none */ }
  // a script in the page's own HTML (an embed, a tag snippet, head.html), not a .js file
  const inline = !/\.m?js$/i.test(path) || (page && path === page);
  return {
    fn: fn && !/^(global code|anonymous)$/i.test(fn) ? fn : '',
    url,
    host,
    path,
    line: Number(line),
    col: Number(col),
    inline,
  };
}

export const describeLocation = (loc) => {
  if (!loc) return '';
  const where = loc.inline ? 'an inline script in the page HTML' : `${loc.path}, line ${loc.line}, column ${loc.col}`;
  return `${loc.fn ? `In ${loc.fn}, ` : 'In '}${where}`;
};

/* ---------- clustering: many error variants, one root cause ---------- */

const unquote = (s) => String(s || '').replace(/^['"`]|['"`]$/g, '');
// the property read last in an expression: "a.querySelector('.x').classList" → "classList"
const lastProp = (expr) => {
  let e = unquote(expr).replace(/'[^']*'|"[^"]*"/g, '');
  for (let i = 0; i < 5 && /\([^()]*\)/.test(e); i += 1) e = e.replace(/\([^()]*\)/g, '');
  return e.split('.').pop() || '?';
};

/**
 * One wording for what browsers say differently, e.g. Safari's "Can't find variable: alloy",
 * Chrome's "alloy is not defined"; Chrome's "Cannot read properties of null (reading 'x')",
 * Safari's "null is not an object (evaluating 'a.x')", Firefox's "a is null".
 * Returns { key, label, global }:
 * `global` names a missing global (a library not loaded), the strongest root-cause signal.
 */
export function normalizeMessage(message) {
  const raw = String(message || '').trim();
  const msg = raw.replace(/^uncaught\s+/i, '').replace(/^(\w*error|error):\s*/i, '');
  let m = msg.match(/^can't find variable: ([\w$]+)/i) || msg.match(/^([\w$]+) is not defined/i);
  if (m) return { key: `missing:${m[1]}`, label: `${m[1]} is not defined`, global: m[1] };
  m = msg.match(/^cannot (?:read|set) propert(?:y|ies) of (null|undefined)(?: \(reading '([^']+)'\))?/i);
  if (m) {
    const of = m[1].toLowerCase();
    return { key: `read:${m[2] || '?'}:${of}`, label: `reading ${m[2] ? `'${m[2]}'` : 'a property'} of ${of}` };
  }
  m = msg.match(/^(null|undefined) is not an object \(evaluating '(.+)'\)/i);
  if (m) {
    const of = m[1].toLowerCase();
    return { key: `read:${lastProp(m[2])}:${of}`, label: `reading '${lastProp(m[2])}' of ${of}` };
  }
  m = msg.match(/^can't access property "?([\w$]+)"?,? .* is (null|undefined)/i);
  if (m) return { key: `read:${m[1]}:${m[2].toLowerCase()}`, label: `reading '${m[1]}' of ${m[2].toLowerCase()}` };
  // Firefox's short form: "x is undefined", "this.config is null"
  m = msg.match(/^([\w$.]+) is (null|undefined)$/i);
  if (m) return { key: `read:?:${m[2].toLowerCase()}`, label: `'${m[1]}' is ${m[2].toLowerCase()}` };
  m = msg.match(/^cannot destructure property '([^']+)'.*(null|undefined)/i);
  if (m) return { key: `destructure:${m[1]}`, label: `destructuring '${m[1]}' of nothing` };
  m = msg.match(/^(?:right side of assignment cannot be destructured|.*destructur)/i);
  if (m) return { key: 'destructure:?', label: 'destructuring nothing' };
  m = msg.match(/^([\w$.]+) is not a function/i);
  if (m) return { key: `notfn:${lastProp(m[1])}`, label: `'${lastProp(m[1])}' is not a function` };
  if (/failed to construct 'url'|invalid url|url constructor|is not a valid url/i.test(msg)) return { key: 'url', label: 'an invalid URL for new URL()' };
  if (/unexpected token|not valid json|json\.parse|unexpected end of (json|input)|the string did not match the expected pattern/i.test(msg)) return { key: 'json', label: 'unreadable JSON or code' };
  m = msg.match(/requested module '([^']+)' does not provide an export named '([^']+)'/i);
  if (m) return { key: `export:${m[1].split('/').pop()}:${m[2]}`, label: `${m[1].split('/').pop()} has no export '${m[2]}'` };
  // anything else: the message without numbers, addresses and quoted values
  const generic = msg.toLowerCase()
    .replace(/https?:\/\/\S+/g, 'URL')
    .replace(/'[^']*'|"[^"]*"/g, '…')
    .replace(/\d+/g, 'N')
    .slice(0, 120);
  return { key: `msg:${generic}`, label: msg.slice(0, 120) || 'an error without a message' };
}

// the cluster an error variant belongs to: a missing global is one problem wherever it shows; other
// problems are one per file (or per inline script) and normalized message
export function clusterKey(message, loc) {
  const n = normalizeMessage(message);
  if (n.global) return { ...n, cluster: n.key };
  let where = 'unknown';
  if (loc) where = loc.inline ? 'inline' : `${loc.host}${loc.path}`;
  return { ...n, cluster: `${where}|${n.key}` };
}

// globals that third-party libraries define, to name the library behind a ReferenceError
const LIBRARIES = {
  exponea: 'Bloomreach (Exponea)',
  gtag: 'Google tag (gtag.js)',
  datalayer: 'Google Tag Manager',
  ga: 'Google Analytics',
  fbq: 'Meta Pixel',
  _satellite: 'Adobe Launch (Tags)',
  alloy: 'Adobe Web SDK',
  adobe: 'an Adobe library',
  s: 'Adobe Analytics (AppMeasurement)',
  optanon: 'OneTrust',
  onetrust: 'OneTrust',
  hj: 'Hotjar',
  clarity: 'Microsoft Clarity',
  ttq: 'TikTok Pixel',
  _linkedin_partner_id: 'LinkedIn Insight',
  lintrk: 'LinkedIn Insight',
  twq: 'X (Twitter) Pixel',
  pintrk: 'Pinterest Tag',
  klaviyo: 'Klaviyo',
  intercom: 'Intercom',
  drift: 'Drift',
  zE: 'Zendesk',
  grecaptcha: 'Google reCAPTCHA',
  google: 'a Google library',
  jquery: 'jQuery',
  $: 'jQuery',
};

// what a message means, its likely cause and the fix
export function explain(message, loc) {
  const msg = String(message || '');
  const inline = loc && loc.inline;
  const n = normalizeMessage(msg);
  const [kind, a, b] = n.key.split(':');
  if (kind === 'missing') {
    const name = a;
    const lib = LIBRARIES[name] || LIBRARIES[name.toLowerCase()];
    return {
      type: 'ReferenceError',
      what: `Code uses \`${name}\`, which doesn't exist when it runs.`,
      cause: lib
        ? `\`${name}\` comes from ${lib}: the code runs before that script has loaded, or the script didn't load (ad blockers and privacy settings often stop it, and it may be held back until consent).`
        : `\`${name}\` is defined by another script that hasn't loaded yet, failed to load, or was renamed.`,
      fix: `Check it exists before using it (\`if (window.${name}) …\`), or run this code after ${lib || 'that script'} has loaded (in its load callback, or from delayed.js after it). ${inline ? 'Part of it is an inline script in the page HTML (an embed or tag snippet): fix that where it\'s authored.' : ''}`.trim(),
    };
  }
  if (kind === 'read') {
    const prop = a === '?' ? '' : a;
    return {
      type: 'TypeError',
      what: `Code reads ${prop ? `\`.${prop}\` of` : 'a property of'} something that is ${b}.`,
      cause: prop && /setAttribute|classList|appendChild|append|querySelector|textContent|innerHTML|addEventListener|style|getAttribute|remove|dataset|children|parentElement/.test(prop)
        ? 'An element the code expects isn\'t on the page: a querySelector found nothing (the block\'s content differs on these pages, or the markup changed).'
        : 'A value the code expects is missing: an empty field, a failed fetch, or data in another shape.',
      fix: `Check it exists before using it (e.g. \`x?.${prop || 'prop'}\`, or return early when it's missing), and see what is different on the pages listed.`,
    };
  }
  if (kind === 'destructure') {
    return {
      type: 'TypeError',
      what: `Code takes ${a && a !== '?' ? `\`${a}\`` : 'a value'} out of something that is null or undefined.`,
      cause: 'A fetch or a function returned nothing (a failed request, an empty response, or another data shape).',
      fix: `Give it a default (\`const { ${a && a !== '?' ? a : 'x'} } = value || {};\`) and handle the empty case, e.g. show nothing instead of failing.`,
    };
  }
  if (kind === 'url') {
    return {
      type: 'TypeError',
      what: '`new URL()` got something that isn\'t a full address.',
      cause: 'An empty, relative (/path) or malformed value, e.g. a link field left empty or an address built from missing data.',
      fix: 'Pass a base (`new URL(value, window.location.href)`), or check the value first and skip it when it\'s empty.',
    };
  }
  if (kind === 'notfn') {
    return {
      type: 'TypeError',
      what: `Code calls \`${a}\`, which isn't a function.`,
      cause: 'The library isn\'t loaded yet or is another version, or a value has another shape (e.g. not an array for .sort / .map).',
      fix: `Check \`typeof x.${a} === 'function'\` (or that the value is the right type) before calling it, and the load order of the scripts.`,
    };
  }
  if (kind === 'json') {
    return {
      type: 'SyntaxError',
      what: 'Text that should be JSON (or code) couldn\'t be read.',
      cause: 'Usually a fetch for JSON got an HTML page instead (a 404 or error page: "Unexpected token \'<\'"), or a script uses syntax an older browser doesn\'t know.',
      fix: 'Check `response.ok` and the content type before `response.json()`, and test the failing pages in the browsers listed.',
    };
  }
  if (kind === 'export') {
    return {
      type: 'SyntaxError',
      what: `A script imports \`${b}\` from ${a}, which doesn't provide it.`,
      cause: 'The export was renamed or removed, or the browser has an old copy of one of the files (one updated, the other cached).',
      fix: `Update the import or add the export back in ${a}; deploy both files together, and keep the old export for a release if pages may have the old code cached.`,
    };
  }
  if (/quota|localstorage|sessionstorage|securityerror|the operation is insecure/i.test(msg)) {
    return {
      type: 'SecurityError',
      what: 'The browser refused access to storage.',
      cause: 'Private browsing, storage turned off, or a full quota.',
      fix: 'Wrap storage access in try / catch and work without it.',
    };
  }
  if (/maximum call stack/i.test(msg)) {
    return {
      type: 'RangeError',
      what: 'A function calls itself without end.',
      cause: 'Recursion without a stop, often an event handler that triggers its own event.',
      fix: 'Find the loop from the function named and add a stop condition.',
    };
  }
  if (!msg) {
    return {
      type: 'Unhandled rejection',
      what: 'A promise failed and nothing caught it; no message was recorded.',
      cause: 'Usually a fetch() or other async call that failed (network, 404, bad JSON) without error handling.',
      fix: 'Add `.catch()` / try-catch around async work on these pages (e.g. a block loading JSON or a fragment).',
    };
  }
  return {
    type: (msg.match(/^(\w+Error)/i) || [])[1] || 'Error',
    what: 'An error in the code, as described by the message.',
    cause: 'See the message and the location: it fails on the pages and browsers listed.',
    fix: 'Reproduce it on one of the pages in a listed browser, fix it, and check the count drops after the next release.',
  };
}

// "mobile:ios:webkit" → "iPhone / iPad (Safari)"
export function browserOf(userAgent) {
  const [device, os, engine] = String(userAgent || '').split(':');
  if (os === 'ios') return 'iPhone / iPad (Safari)';
  if (os === 'android') return engine === 'gecko' ? 'Android (Firefox)' : 'Android (Chrome)';
  if (os === 'mac') return engine === 'webkit' ? 'Mac (Safari)' : `Mac (${engine === 'gecko' ? 'Firefox' : 'Chrome / Edge'})`;
  if (os === 'windows') return `Windows (${engine === 'gecko' ? 'Firefox' : 'Chrome / Edge'})`;
  if (os === 'linux') return `Linux (${engine === 'gecko' ? 'Firefox' : 'Chrome'})`;
  if (os === 'chromeos') return 'Chromebook';
  return device || 'Other';
}
