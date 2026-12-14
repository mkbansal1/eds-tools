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
 * OpTel Insights, redirects and errors: the redirect hops visitors go through before a page
 * (and the time they cost), and the JavaScript errors pages throw, told apart from browser and
 * third-party noise.
 */
import {
  isBot, weightOf, events, pageOf, cleanUrl, hostOf, dayOf, sum, percentile, confidenceOfSamples,
  ranked, viewsByPage, viewKey,
} from './optel.js';
import {
  parseLocation, describeLocation, explain, browserOf, clusterKey,
} from './errors.js';

/* ---------- redirects ---------- */

// the redirect checkpoint's target is "<hops>~<milliseconds>" (older: "<hops>:<ms>")
// browsers give up after about 20 hops: a larger number isn't a hop count, so it's read as a
// single redirect of unknown length
export const parseRedirect = (t) => {
  const m = String(t || '').match(/^(\d+)[~:](\d+)/);
  if (!m) return null;
  const hops = Number(m[1]);
  return { hops: hops >= 1 && hops <= 20 ? hops : 1, ms: Number(m[2]) };
};

const SEARCH = /(^|\.)(google|bing|duckduckgo|yahoo|baidu|yandex|ecosia)\./;

export function analyzeRedirects(bundles, host = '') {
  const humans = bundles.filter((b) => !isBot(b));
  const pageViews = viewsByPage(humans);
  const byPage = new Map();
  humans.forEach((b) => {
    const r = events(b, 'redirect').map((e) => parseRedirect(e.target)).find(Boolean);
    if (!r) return;
    const page = pageOf(b.url);
    const entry = byPage.get(page) || {
      page, views: 0, samples: 0, hops: [], times: [], from: {}, paid: 0, ids: [],
    };
    const w = weightOf(b);
    entry.views += w;
    entry.samples += 1;
    entry.ids.push(viewKey(b));
    entry.hops.push({ value: r.hops, weight: w });
    entry.times.push({ value: r.ms, weight: w });
    const enter = events(b, 'enter')[0] || events(b, 'navigate')[0];
    const src = cleanUrl(enter && enter.source);
    const srcHost = hostOf(src);
    let kind = 'direct';
    if (srcHost && (srcHost === host || srcHost.replace(/^www\./, '') === host.replace(/^www\./, ''))) kind = 'this site';
    else if (SEARCH.test(srcHost)) kind = 'search';
    else if (srcHost) kind = srcHost.replace(/^www\./, '');
    entry.from[kind] = (entry.from[kind] || 0) + w;
    if (events(b, 'paid').length || events(b, 'utm').length) entry.paid += w;
    byPage.set(page, entry);
  });
  return [...byPage.values()].map((e) => ({
    page: e.page,
    views: e.views,
    samples: e.samples,
    share: pageViews[e.page] ? e.views / pageViews[e.page] : 0,
    hops: Math.max(...e.hops.map((h) => h.value)),
    avgHops: sum(e.hops, (h) => h.value * h.weight) / sum(e.hops, (h) => h.weight),
    p75ms: percentile(e.times),
    from: ranked(e.from, 'source'),
    paid: e.paid,
    ids: e.ids,
    confidence: confidenceOfSamples(e.samples),
  })).sort((a, b) => b.views * b.p75ms - a.views * a.p75ms);
}

// the redirects worth listing: seen in at least two samples (one, about 100 views, is too thin to
// act on). The Redirects tab lists exactly these, and each is a finding in Top opportunities
export const listedRedirects = (redirects) => redirects.filter((r) => r.samples >= 2);

export function redirectOpportunities(redirects) {
  return listedRedirects(redirects).map((r) => {
    const main = r.from[0] ? r.from[0].source : 'direct';
    const quick = r.hops < 2 && r.p75ms < 100;
    let fix = 'Find the old address visitors use and point links at the final URL.';
    if (quick) fix = 'A single quick hop: little cost to visitors. Update links to the final address when convenient.';
    else if (r.hops >= 2) fix = 'Visitors go through a chain of redirects: point the first one straight at the final page (redirects sheet, CDN rules), and check http → https and apex → www are one hop.';
    else if (r.paid) fix = 'Part of this traffic comes from campaigns: update the ad and campaign URLs to the final address.';
    else if (main === 'this site') fix = 'Links on this site use an old address: change them to the final URL.';
    else if (main === 'search') fix = 'Search engines still list an old address: make sure the sitemap and canonical links use the final URL; the redirect then fades out of search results.';
    return {
      module: 'redirects',
      kind: 'redirect',
      id: `redirect:${r.page}`,
      ids: r.ids,
      page: r.page,
      affected: r.views,
      weight: quick ? 0.02 : 0.15 * Math.min(4, Math.max(1, r.p75ms / 300)) * Math.max(1, r.hops),
      title: `Visitors reach ${r.page} through ${r.hops >= 2 ? `up to ${r.hops} redirects` : 'a redirect'}, costing ${Math.round(r.p75ms)} ms at p75`,
      detail: `${Math.round(r.share * 100)}% of its views (~${Math.round(r.views).toLocaleString('en')}) were redirected first. Mostly from: ${r.from.slice(0, 3).map((f) => f.source).join(', ')}.`,
      evidence: [`${r.samples} samples (${r.confidence} confidence); Operational Telemetry data records the final page, not the old address`],
      fix,
      confidence: r.confidence,
    };
  });
}

/* ---------- errors ---------- */

// errors that come from the browser or the network, not the site's code
const NOISE = [
  [/importing a module script failed|failed to fetch dynamically imported module/i, 'A script didn\'t download (often the visitor left or lost the connection, especially on Safari). Worth fixing only if it\'s frequent on one page or started after a release.'],
  [/resizeobserver loop/i, 'A harmless browser warning about layout observers.'],
  [/^script error\.?$/i, 'An error in a script from another site: browsers hide its details.'],
  [/load failed|networkerror|failed to fetch/i, 'A request failed on the visitor\'s network.'],
];

const textOf = (v) => {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string') return v;
  try { return JSON.stringify(v); } catch (e) { return String(v); }
};

/**
 * JavaScript errors in two levels: variants (one message at one location) grouped into clusters
 * (one likely root cause: the same missing global anywhere, or the same normalized message in the
 * same file or inline script, whatever the browser's wording). Each cluster counts the page views
 * that had any of its variants once.
 */
export function analyzeErrors(bundles, host = '') {
  const humans = bundles.filter((b) => !isBot(b));
  const pageViews = viewsByPage(humans);
  const total = sum(humans, weightOf);
  const variants = new Map();
  humans.forEach((b) => {
    const seen = new Set();
    events(b, 'error').forEach((e) => {
      const source = textOf(e.source);
      const target = textOf(e.target);
      const message = /^\{/.test(target) ? '' : target;
      const loc = parseLocation(source, b.url);
      // the same error in an inline script is the same problem on every page that has it;
      // in a file, the line may move between releases
      let key = `${source.toLowerCase().replace(/:\d+(:\d+)?/g, '')}|${message.toLowerCase()}`;
      if (loc) key = `${loc.inline ? 'inline' : `${loc.host}${loc.path}`}|${loc.fn}|${message.toLowerCase()}`;
      if (seen.has(key)) return; // one count per page view
      seen.add(key);
      const v = variants.get(key) || {
        source,
        message,
        loc,
        ids: new Set(),
        weights: new Map(),
        pages: {},
        days: {},
        browsers: {},
        times: [],
      };
      // when it happened, in ms after the page started: a clue when nothing else is recorded
      if (Number.isFinite(Number(e.timeDelta))) v.times.push(Number(e.timeDelta));
      const w = weightOf(b);
      v.ids.add(viewKey(b));
      v.weights.set(viewKey(b), w);
      if (loc && (!v.loc || dayOf(b) >= (v.locDay || ''))) {
        v.loc = loc;
        v.locDay = dayOf(b);
        v.source = source;
      }
      const page = pageOf(b.url);
      v.pages[page] = (v.pages[page] || 0) + w;
      v.days[dayOf(b)] = (v.days[dayOf(b)] || 0) + w;
      const browser = browserOf(b.userAgent);
      v.browsers[browser] = (v.browsers[browser] || 0) + w;
      variants.set(key, v);
    });
  });

  // the kind of one variant: the site's code, a third party, an extension or browser noise
  const kindOf = (v) => {
    const all = `${v.source} ${v.message}`;
    const urls = all.match(/https?:\/\/[^\s"'):]+/g) || [];
    const foreign = urls.map(hostOf).filter((h) => h && h !== host && h.replace(/^www\./, '') !== host.replace(/^www\./, ''));
    if (/extension:\/\//i.test(all)) return { kind: 'extension', hint: 'Thrown by a browser extension a visitor installed, not by the site.' };
    if (foreign.length && urls.every((u) => foreign.includes(hostOf(u)))) {
      return { kind: 'third-party', hint: `Thrown by a script from ${[...new Set(foreign)].join(', ')}, not the site's own code. If it breaks the page, report it or load that script later (delayed.js).` };
    }
    const noise = NOISE.find(([re]) => re.test(v.message) || re.test(v.source));
    if (noise) return { kind: 'noise', hint: noise[1] };
    return { kind: 'site', hint: '' };
  };

  const clusters = new Map();
  variants.forEach((v) => {
    const c = clusterKey(v.message, v.loc);
    const { kind, hint } = kindOf(v);
    const group = clusters.get(c.cluster) || {
      key: c.cluster,
      label: c.label,
      global: c.global,
      variants: [],
      ids: new Set(),
      weights: new Map(),
    };
    group.variants.push({ ...v, kind, kindHint: hint });
    v.ids.forEach((id) => { group.ids.add(id); group.weights.set(id, v.weights.get(id)); });
    clusters.set(c.cluster, group);
  });

  const add = (into, from) => Object.entries(from)
    .forEach(([k, n]) => { into[k] = (into[k] || 0) + n; });

  // clues for an error the browser recorded no file or line for (unhandled rejections): when it
  // happens, the files that failed in the same visits, and the blocks those visits had far more
  // often than other visits to the same pages
  const byKey = new Map(humans.map((b) => [viewKey(b), b]));
  const blockOfView = (b) => new Set(events(b, 'viewblock')
    .map((e) => String(e.source || '').trim().split(/\s+/).find((t) => t.startsWith('.')) || '')
    .map((cls) => cls.slice(1).split('.')[0])
    .filter(Boolean));
  function cluesOf(ids, times) {
    const views = [...ids].map((k) => byKey.get(k)).filter(Boolean);
    if (views.length < 3) return null;
    const sorted = times.filter((x) => x >= 0).sort((a, b) => a - b);
    const median = sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
    let phase = '';
    if (median !== null) {
      if (median < 1500) phase = 'while the page loads: scripts.js or the first section\'s blocks';
      else if (median < 3000) phase = 'as the page finishes loading: lazy blocks, fragments, the header or footer';
      else phase = 'after the page has loaded: delayed.js, a third-party script, or code run on a click or scroll';
    }
    // files and blocks: in these visits against other visits to the same pages (a file that fails
    // everywhere is no clue)
    const pages = new Set(views.map((b) => pageOf(b.url)));
    const others = humans.filter((b) => pages.has(pageOf(b.url)) && !ids.has(viewKey(b)));
    const filesOf = (b) => new Set(events(b, 'missingresource')
      .map((e) => `${cleanUrl(e.source)} ${Number(e.target) || 0}`));
    const countFiles = (list) => {
      const n = {};
      list.forEach((b) => filesOf(b).forEach((k) => { n[k] = (n[k] || 0) + 1; }));
      return n;
    };
    const files = countFiles(views);
    const otherFiles = countFiles(others);
    const failed = Object.entries(files)
      .map(([k, n]) => ({
        url: k.replace(/ \d+$/, ''),
        status: Number(k.split(' ').pop()),
        share: n / views.length,
        others: others.length >= 10 ? (otherFiles[k] || 0) / others.length : null,
      }))
      .filter((f) => f.share >= 0.1 && (f.others === null || f.share - f.others >= 0.2))
      .sort((a, b) => b.share - a.share)
      .slice(0, 5);
    const share = (list) => {
      const n = {};
      list.forEach((b) => blockOfView(b).forEach((k) => { n[k] = (n[k] || 0) + 1; }));
      return (k) => (list.length ? (n[k] || 0) / list.length : 0);
    };
    const inErr = share(views);
    const inOther = share(others);
    const names = new Set(views.flatMap((b) => [...blockOfView(b)]));
    const blocks = [...names]
      .map((k) => ({ block: k, share: inErr(k), others: others.length >= 10 ? inOther(k) : null }))
      .filter((x) => x.share >= 0.5 && (x.others === null || x.share - x.others >= 0.2))
      .sort((a, b) => (b.share - (b.others || 0)) - (a.share - (a.others || 0)))
      .slice(0, 4);
    return {
      timing: median === null ? null : {
        median,
        p25: sorted[Math.floor(sorted.length / 4)],
        p75: sorted[Math.floor((sorted.length * 3) / 4)],
        phase,
      },
      failed,
      blocks,
    };
  }
  const KIND_RANK = {
    site: 0, 'third-party': 1, noise: 2, extension: 3,
  };
  return [...clusters.values()].map((g) => {
    // the variant seen most leads; the cluster is the site's own if any variant is
    const vs = g.variants
      .map((v) => ({
        ...v, views: sum([...v.ids], (id) => v.weights.get(id)), samples: v.ids.size,
      }))
      .sort((a, b) => b.views - a.views);
    const lead = vs[0];
    const kind = vs.map((v) => v.kind).sort((a, b) => KIND_RANK[a] - KIND_RANK[b])[0];
    const pages = {};
    const days = {};
    const browsers = {};
    vs.forEach((v) => { add(pages, v.pages); add(days, v.days); add(browsers, v.browsers); });
    const views = sum([...g.ids], (id) => g.weights.get(id));
    const explanation = explain(lead.message, lead.loc);
    let hint = explanation.fix;
    if (g.global) {
      hint = `${explanation.fix} ${vs.length > 1 ? `Seen in ${vs.length} places: guard every use, or load the library before the code that needs it.` : ''}`.trim();
    } else if (kind !== 'site') {
      hint = (vs.find((v) => v.kind === kind) || lead).kindHint;
    }
    const dayList = Object.keys(days).sort();
    // no file or line in any variant: the clues instead
    const located = vs.some((v) => v.loc);
    const clues = located ? null : cluesOf(g.ids, vs.flatMap((v) => v.times));
    return {
      clues,
      source: lead.source,
      message: lead.message,
      label: g.label,
      global: g.global || null,
      views,
      samples: g.ids.size,
      share: total ? views / total : 0,
      pages: ranked(pages, 'page').map((p) => ({ ...p, share: pageViews[p.page] ? Math.min(1, p.views / pageViews[p.page]) : 0 })),
      first: dayList[0] || null,
      last: dayList[dayList.length - 1] || null,
      days: dayList.length,
      kind,
      hint,
      location: lead.loc,
      where: describeLocation(lead.loc),
      explanation,
      browsers: ranked(browsers, 'browser').map((x) => ({ ...x, share: views ? Math.min(1, x.views / views) : 0 })),
      daily: dayList.map((day) => ({ day, views: days[day] })),
      variants: vs.map((v) => ({
        message: v.message || v.source || '(no message)',
        where: describeLocation(v.loc),
        kind: v.kind,
        views: v.views,
        samples: v.samples,
        pages: Object.keys(v.pages).length,
        browsers: ranked(v.browsers, 'browser').slice(0, 2).map((x) => x.browser),
      })),
      ids: [...g.ids],
      confidence: confidenceOfSamples(g.ids.size),
    };
  }).sort((a, b) => b.views - a.views);
}

const ERROR_TYPE = {
  site: ['JavaScript error', 'the site\'s code'],
  'third-party': ['Third-party script error', 'a script from another site'],
  noise: ['Browser or network error', 'the browser or the network, not the site\'s code'],
};

// every error worth knowing about: the site's own (ranked high), third-party scripts and browser or
// network noise (ranked low, so they show only when asked for). Extension errors are left out:
// they never come from the site
export function errorOpportunities(errors) {
  const enough = (e) => (e.kind === 'site' ? e.samples >= 2 : e.samples >= 3);
  return errors.filter((e) => ERROR_TYPE[e.kind] && enough(e)).map((e) => {
    // "undefined error" is what browsers record when an error has no message; a cluster of several
    // wordings is named by what they share
    const single = e.message || (e.source && !/^undefined error$/i.test(e.source) ? e.source : '') || 'an error without a message';
    // a cluster in a file says which file, so clusters from different files can be told apart
    const file = e.location && !e.location.inline && !e.global ? ` in ${e.location.path.split('/').pop()}` : '';
    const label = `${e.variants.length > 1 ? `${e.label} (${e.variants.length} variants)` : single}${file}`;
    const top = e.pages[0];
    const [name, from] = ERROR_TYPE[e.kind];
    const weights = { site: 0.8, 'third-party': 0.2, noise: 0.05 };
    return {
      module: 'errors',
      kind: 'error',
      id: `error:${e.label}|${e.source}`,
      ids: e.ids,
      page: top ? top.page : '',
      affected: e.views,
      weight: weights[e.kind],
      errorKind: e.kind,
      title: `${name} on ${e.pages.length === 1 ? top.page : `${e.pages.length} pages`}: ${label.length > 90 ? `${label.slice(0, 90)}…` : label}`,
      detail: `${e.kind === 'site' ? `${e.explanation.what} ` : ''}~${Math.round(e.views).toLocaleString('en')} views (${(e.share * 100).toFixed(1)}% of all), seen on ${e.days} ${e.days === 1 ? 'day' : 'days'} (${e.first === e.last ? e.first : `${e.first} to ${e.last}`}). From ${from}.`,
      error: e,
      evidence: [
        e.message && e.message !== label ? `Message: ${e.message}` : '',
        e.where ? `Where: ${e.where}` : '',
        e.browsers.length ? `Browsers: ${e.browsers.slice(0, 3).map((x) => `${x.browser} ${Math.round(x.share * 100)}%`).join(', ')}` : '',
        e.pages.length > 3 ? `On ${e.pages.length} pages; most affected:` : '',
        ...e.pages.slice(0, 3).map((p) => `${p.page}: ${Math.round(p.share * 100)}% of its views`),
        `${e.samples} samples (${e.confidence} confidence)`,
      ].filter(Boolean),
      fix: e.hint,
      confidence: e.confidence,
    };
  });
}
