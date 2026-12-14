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
 * OpTel Insights, 404s and broken files, from Operational Telemetry only: the addresses visitors
 * hit that don't exist (the 404 page's `404` checkpoint), where those visitors came from and the
 * pages of the site that link there; and the files pages ask for that fail (`missingresource`).
 * Nothing else is read: no query index, sitemap or redirects sheet (they may not exist, may be
 * out of reach of the browser, and a matched destination is a guess). Finding the page a missing
 * address should lead to is left to Coworker, which can read the site's pages. Plain JavaScript,
 * no dependencies: runs in the browser, on the page or in the Web Worker.
 */

// requests from scanners and bots looking for weaknesses: never redirect these
export const PROBE = /(^|\/)(wp-|wordpress|xmlrpc|phpmyadmin|cgi-bin|\.env|\.git|\.aws|\.ds_store|vendor\/|admin\.php|config\.(php|json|yml)|server-status|actuator|owa\/|autodiscover|\.well-known\/(?!security\.txt))|\.(php\d?|sql|bak|old|ini|log|sh|asp)$/i;

export const pathOf = (url, base = 'https://x.invalid') => {
  try {
    return new URL(url, base).pathname;
  } catch (e) {
    return String(url || '').split(/[?#]/)[0];
  }
};

const bare = (h) => String(h || '').replace(/^www\./, '');

// where a visitor came from: this site (then the page links to the missing address), a search
// engine, another site, or nowhere known (direct)
function kindOf(source, host) {
  let from = '';
  try { from = new URL(source).host; } catch (e) { /* direct */ }
  if (!from) return { host: '', kind: 'direct' };
  if ((host && bare(from) === bare(host)) || /--.+--.+\.(aem|hlx)\.(page|live)$/.test(from)) return { host: from, kind: 'internal' };
  if (/(^|\.)(google|bing|duckduckgo|yahoo|baidu|yandex|ecosia)\./.test(from)) return { host: from, kind: 'search' };
  return { host: from, kind: 'other-site' };
}

/**
 * The 404s visitors hit: one entry per address, with its estimated views (the sum of the bundles'
 * sampling weights), the days it was seen, where visitors came from (with the kind of source) and
 * the pages of this site that link to it.
 * @param {Array|object} bundles Operational Telemetry bundles, or { rumBundles } as in a sample
 * file
 * @param {string} host the site's production host, to tell links on the site from other sites
 */
export function find404s(bundles, host = '') {
  const all = bundles.rumBundles || bundles;
  const byPath = new Map();
  all.forEach((b) => {
    const hit = (b.events || []).find((e) => e.checkpoint === '404');
    if (!hit) return;
    const path = pathOf(b.url);
    const entry = byPath.get(path) || {
      url: b.url,
      path,
      views: 0,
      days: new Set(),
      referrers: {},
      first: b.time,
      last: b.time,
      ids: [],
    };
    const weight = Number(b.weight) || 1;
    entry.views += weight;
    entry.ids.push(`${b.id}|${b.time || b.timeSlot || ''}`);
    entry.days.add(String(b.timeSlot || b.time || '').slice(0, 10));
    const src = (hit.source || '').replace(/#$/, '');
    entry.referrers[src] = (entry.referrers[src] || 0) + weight;
    if (b.time < entry.first) entry.first = b.time;
    if (b.time > entry.last) entry.last = b.time;
    byPath.set(path, entry);
  });
  return [...byPath.values()].map((e) => {
    const referrers = Object.entries(e.referrers)
      .sort((a, b) => b[1] - a[1])
      .map(([source, views]) => ({ source, views, ...kindOf(source, host) }));
    return {
      ...e,
      days: e.days.size,
      referrers,
      // the pages of this site that link to the missing address
      brokenLinks: [...new Set(referrers.filter((x) => x.kind === 'internal').map((x) => pathOf(x.source)))],
      from: 'optel',
    };
  });
}

// a prompt for Coworker (or any assistant) to find the page a missing address should lead to;
// `n` is a missing address (find404s) or its finding (page, affected)
export function missingPrompt(host, n) {
  const path = n.path || n.page;
  const views = n.views ?? n.affected ?? 0;
  const refs = (n.referrers || []).slice(0, 5).map((x) => `${x.source || '(direct or unknown)'} (${x.kind}, ~${Math.round(x.views).toLocaleString('en')} views)`);
  return [
    `On ${host}, visitors hit ${path}, which doesn't exist (~${Math.round(views).toLocaleString('en')} views in the period).`,
    refs.length ? `Where they came from:\n- ${refs.join('\n- ')}` : '',
    'Look through this site\'s pages for the one a visitor of that address most likely wanted, and give the redirects sheet row (Source, Destination) with one sentence why. If no page fits, say "leave as 404" (never default to the home page).',
    n.brokenLinks && n.brokenLinks.length ? `Also: ${n.brokenLinks.join(', ')} link to the missing address; draft the link fix for those pages.` : '',
    'Draft only: do not change or publish the redirects sheet or any page.',
  ].filter(Boolean).join('\n');
}

// trackers and ad scripts that ad blockers and privacy settings block: not a site bug
const BLOCKED_BY_VISITORS = /(googletagmanager|google-analytics|doubleclick|googlesyndication|googleadservices|facebook\.net|connect\.facebook|hotjar|clarity\.ms|segment\.(io|com)|adobedtm|omtrdc|demdex|tiktok|linkedin\.com\/px|snap\.licdn|bing\.com\/bat|criteo|taboola|outbrain)/i;

// what kind of file a URL is, for the Broken files filters
export const FILE_TYPES = {
  images: 'Images and icons',
  styles: 'Stylesheets',
  scripts: 'Scripts',
  fonts: 'Fonts',
  fragments: 'Fragments and pages',
  data: 'Data (JSON)',
  media: 'Video and audio',
  documents: 'Documents',
  other: 'Other',
};

export function fileTypeOf(url) {
  let host = '';
  let path = String(url || '');
  try {
    const u = new URL(url);
    host = u.host;
    path = u.pathname;
  } catch (e) { /* a path */ }
  const p = path.toLowerCase();
  if (/(^|\.)fonts\.(googleapis|gstatic)\.com$|typekit|use\.fontawesome/.test(host) || /\.(woff2?|ttf|otf|eot)$/.test(p)) return 'fonts';
  if (/\.(png|jpe?g|gif|webp|avif|svg|ico|bmp|tiff?)$/.test(p) || /\/media_|\/icons?\/|favicon/.test(p)) return 'images';
  if (/\.css$/.test(p)) return 'styles';
  if (/\.m?js$/.test(p) || /\/(gtag|gtm|analytics)(\/js)?$|\/js$/.test(p) || BLOCKED_BY_VISITORS.test(url)) return 'scripts';
  if (/\.json$/.test(p)) return 'data';
  if (/\.(html?|plain\.html)$/.test(p) || /\/(nav|footer|fragments?\/)/.test(p)) return 'fragments';
  if (/\.(mp4|webm|mov|mp3|m4a|ogg)$/.test(p)) return 'media';
  if (/\.(pdf|docx?|xlsx?|pptx?|zip)$/.test(p)) return 'documents';
  return 'other';
}

// what an HTTP status means, in plain words, for the Broken files status filter and table
export const STATUS = {
  0: ['No answer', 'The browser got no answer: an ad blocker or privacy setting stopped it, the network failed, or the browser refused it (e.g. an http:// file on an https:// page).'],
  400: ['Bad request', 'The server couldn\'t understand the request: usually a malformed address, often built by code.'],
  401: ['Sign-in needed', 'The file needs sign-in, so public visitors can\'t load it.'],
  403: ['Forbidden', 'The server refuses to give the file: it\'s protected, the service blocks this site, region or visitor (bot rules, hotlink protection), or an ad blocker stepped in.'],
  404: ['Not found', 'Nothing exists at this address: the file was moved, renamed, never published, or the address is wrong.'],
  405: ['Method not allowed', 'The server doesn\'t accept this kind of request at this address.'],
  408: ['Timed out', 'The server waited too long for the request and gave up.'],
  410: ['Gone', 'The file was removed on purpose and won\'t come back.'],
  429: ['Too many requests', 'The server limits how often one visitor or network may ask, and this visitor went over the limit. Temporary, and caused by the visitor\'s traffic, not by the page.'],
  451: ['Unavailable for legal reasons', 'The file is blocked in the visitor\'s country for legal reasons.'],
  500: ['Server error', 'The server failed while answering.'],
  502: ['Bad gateway', 'A server behind the CDN gave an invalid answer.'],
  503: ['Unavailable', 'The server is down or overloaded for now.'],
  504: ['Gateway timeout', 'A server behind the CDN didn\'t answer in time.'],
};

export function statusInfo(code) {
  const n = Number(code) || 0;
  if (STATUS[n]) return { code: n, name: STATUS[n][0], meaning: STATUS[n][1] };
  if (n >= 500) return { code: n, name: 'Server error', meaning: 'The server failed while answering.' };
  if (n >= 400) return { code: n, name: 'Client error', meaning: 'The server refused or couldn\'t find what was asked for.' };
  return { code: n, name: 'Unusual answer', meaning: 'The file answered with a status the page couldn\'t use.' };
}

// how much a broken file matters, by its status and whose it is: a missing file of the site's
// own is a bug to fix; a visitor's rate limit or a third party's outage isn't
const SEVERITY = {
  own: {
    missing: 1, forbidden: 0.9, server: 0.8, limited: 0.2, none: 0.3, other: 0.6,
  },
  'third-party': {
    missing: 0.6, forbidden: 0.3, server: 0.2, limited: 0.1, none: 0.1, other: 0.3,
  },
  blocked: {
    missing: 0.05, forbidden: 0.05, server: 0.05, limited: 0.05, none: 0.05, other: 0.05,
  },
};

const statusGroup = (code) => {
  const n = Number(code) || 0;
  if ([404, 410, 400].includes(n)) return 'missing';
  if ([401, 403, 451].includes(n)) return 'forbidden';
  if (n === 429) return 'limited';
  if (n >= 500 || n === 408) return 'server';
  if (!n) return 'none';
  return 'other';
};

// what to do about one broken file: by its status, whose it is and what it is
function adviceFor(kind, code, path, fileHost) {
  const group = statusGroup(code);
  if (kind === 'blocked') return 'A tracker that visitors\' ad blockers or privacy settings stop: not a site bug. Make sure the page works without it.';
  if (group === 'limited') {
    return kind === 'own'
      ? 'The site\'s CDN or server limits requests and this visitor went over the limit (often bots or a shared office network). Usually nothing to fix on the page; if real visitors hit it, check the CDN\'s rate-limit rules.'
      : `${fileHost} limits requests and this visitor went over it. Temporary and caused by the visitor's traffic: nothing to fix on the page. If it's frequent, load the file less often (once per page, cached) or ask the provider about the limits.`;
  }
  if (kind === 'own') {
    if (group === 'missing' && /\/(null|undefined|NaN)(\.|$|\/)/.test(path)) return 'The address contains "null" or "undefined": code builds it from a missing value (e.g. an empty image or link field). Find where it\'s built and skip empty values.';
    if (group === 'missing' && /favicon/.test(path)) return 'Add the favicon to the code repository and link it in head.html.';
    if (group === 'missing' && /\.plain\.html$/.test(path)) return 'A fragment (nav, footer or another) is missing: publish it, or fix the path that loads it.';
    if (group === 'missing') return Number(code) === 400 ? 'Code builds a malformed address: find where it\'s made and fix it.' : 'Publish the file, fix the link to it, or add a redirect to where it moved.';
    if (group === 'forbidden') return 'The site refuses its own file: check it\'s published and not protected (closed user group, sign-in), and that the CDN doesn\'t block it (bot, hotlink or region rules).';
    if (group === 'server') return 'The site\'s server or CDN failed for this file: check the CDN and origin logs for this address; a fragment or API may fail under load.';
    if (group === 'none') return 'No answer: the browser blocked it (e.g. an http:// file on an https:// page) or the network failed. Use an https:// address on the site itself.';
    return 'Check the address answers 200 for visitors.';
  }
  if (group === 'missing') return `${fileHost} doesn't have this file (any more): update the address from the provider's documentation, or remove the reference.`;
  if (group === 'forbidden') return `${fileHost} refuses this site or some visitors: check the service's allowed domains, keys or region settings for this site. Make sure the page works without it.`;
  if (group === 'server') return `${fileHost} had an outage or is overloaded: nothing to fix on the site. Make sure the page works without it, or load it later (delayed.js).`;
  if (group === 'none') return 'No answer: often an ad blocker or privacy setting, or a network failure. Make sure the page works without it.';
  return `${fileHost} answered ${code}: check the address and the service's status.`;
}

/**
 * Files pages asked for that didn't load: images, scripts, styles, fonts, fragments. One row per
 * file and status, with the pages that asked for it and the views affected, classified (the site's
 * own files, third parties, trackers blocked by visitors), with advice by status and a priority.
 */
export function brokenResources(bundles, host = '') {
  const all = bundles.rumBundles || bundles;
  const own = (h) => !h || h === host || h.replace(/^www\./, '') === host.replace(/^www\./, '');
  const total = all.filter((b) => !String(b.userAgent || '').startsWith('bot'))
    .reduce((t, b) => t + (Number(b.weight) || 1), 0);
  const byFile = new Map();
  // visitors only, as in every other module: a file that fails only for bots isn't a finding
  all.filter((b) => !String(b.userAgent || '').startsWith('bot')).forEach((b) => {
    const weight = Number(b.weight) || 1;
    (b.events || []).filter((e) => e.checkpoint === 'missingresource').forEach((e) => {
      const url = String(e.source || '').replace(/#$/, '');
      if (!url) return;
      const status = Number(e.target) || 0;
      const key = `${url} ${status}`;
      const entry = byFile.get(key) || {
        url, status, views: 0, samples: 0, pages: {}, days: new Set(), ids: [],
      };
      entry.views += weight;
      entry.ids.push(`${b.id}|${b.time || b.timeSlot || ''}`);
      entry.samples += 1;
      const page = pathOf(b.url);
      entry.pages[page] = (entry.pages[page] || 0) + weight;
      entry.days.add(String(b.timeSlot || b.time || '').slice(0, 10));
      byFile.set(key, entry);
    });
  });
  const RANK = { high: 0, medium: 1, low: 2 };
  return [...byFile.values()].map((e) => {
    let fileHost = '';
    try { fileHost = new URL(e.url).host; } catch (err) { /* relative */ }
    let kind = 'third-party';
    if (own(fileHost)) kind = 'own';
    else if (BLOCKED_BY_VISITORS.test(e.url)) kind = 'blocked';
    const severity = SEVERITY[kind][statusGroup(e.status)];
    // the share of all views affected, weighted by how much the status matters
    const share = total ? (e.views * severity) / total : 0;
    // the same thresholds as the Top opportunities: 5 % of all views or more is High, 1 % Medium
    let priority = 'low';
    if (share >= 0.05) priority = 'high';
    else if (share >= 0.01) priority = 'medium';
    return {
      ...e,
      days: e.days.size,
      host: fileHost,
      kind,
      type: fileTypeOf(e.url),
      severity,
      priority,
      statusName: statusInfo(e.status).name,
      hint: adviceFor(kind, e.status, pathOf(e.url), fileHost),
      pages: Object.entries(e.pages)
        .sort((a, b) => b[1] - a[1])
        .map(([page, views]) => ({ page, views })),
    };
  }).sort((a, b) => (RANK[a.priority] - RANK[b.priority])
    || (b.views * b.severity - a.views * a.severity));
}
