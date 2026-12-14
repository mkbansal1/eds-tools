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
 * OpTel Insights, an insight in detail: what the popup shows for any insight, laid out like
 * the JavaScript error's popup: where, views, when it was seen; what it means, the likely cause,
 * how to fix it; the browsers and the views per day; then the table that fits its type (pages and
 * their readings, files, redirects, the findings behind a group) and the pages.
 */
import { METRICS, format, rate } from './speed.js';
import { statusInfo } from './not-found.js';
import { listedRedirects } from './reliability.js';

const KIND = {
  lcp: 'Slow loading', cls: 'Layout shift', inp: 'Slow interaction', ttfb: 'Slow server',
};
const TYPE = {
  '404s': 'Missing page',
  files: 'Broken file',
  redirects: 'Redirects',
  noise: 'Browser or network errors',
  ttfb: 'Slow server',
};
// a speed table's columns, per metric: the value for 3 in 4 visitors, the share that's good
const SPEED_COL = {
  lcp: ['Loading', 'Fast visits'],
  cls: ['Layout shift', 'Stable visits'],
  inp: ['Response to taps', 'Fast responses'],
};
// what the problem does to a page, and the table's title, per metric
const SPEED_DOES = { lcp: 'slows them', cls: 'makes them jump', inp: 'slows their response to taps' };
const SPEED_TITLE = { cls: 'Pages this fix steadies' };
// where visitors of a missing address came from, in words
const FROM_KIND = {
  internal: 'this site', search: 'search', 'other-site': 'another site', direct: 'direct',
};
const pathOf = (u) => String(u || '').replace(/^https?:\/\/[^/]+/, '') || '/';
const pct = (x) => `${Math.round(x * 100)}%`;
const dayOfKey = (key) => (String(key).split('|')[1] || '').slice(0, 10);
// the share of a page's views, capped at all of them
const shareOf = (views, total) => (total ? Math.min(1, views / total) : null);

// the days of the period, oldest first
function daysOf(from, to) {
  const out = [];
  if (!from || !to) return out;
  for (let d = new Date(`${from}T12:00:00Z`); d <= new Date(`${to}T12:00:00Z`); d = new Date(d.getTime() + 86400000)) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

// the likely cause of a speed problem, from its element and the server response
function speedCause(kind, element, ttfb) {
  const el = element ? `\`${element}\`` : 'the main element';
  if (kind === 'lcp') {
    if (ttfb && ttfb > METRICS.ttfb.good) return `Most of the wait is before the page arrives: the server answers in ${format('ttfb', ttfb)} at p75, so everything starts late.`;
    if (/img|picture|image|video/i.test(element)) return `The largest element is an image (${el}): it is loaded late (lazy, in a late block or a fragment) or is too large.`;
    if (/h1|h2|p\b|text|title|default-content/i.test(element)) return `The largest element is text (${el}): it waits for the web font before it paints.`;
    return `The largest element (${el}) appears late: it is built by a block or a script after the page loads.`;
  }
  if (kind === 'cls') return `${el} moves after the page shows: its space isn't reserved (an image without a size, content added above it, a late font or banner).`;
  if (kind === 'inp') return `Taps and clicks on ${el} run long JavaScript before the page can respond.`;
  return 'The CDN serves the page slowly: the HTML isn\'t cached, or requests go to the origin.';
}

/**
 * The popup of an insight: { eyebrow, where, means, cause, fix, facts, browsers, daily, tables,
 * pages, redirect, note }. `redirect`: a missing address's suggested row for the redirects sheet.
 */
export default function insightDetail(report, x) {
  const opps = x.members.map((i) => report.opportunities[i]);
  const first = opps[0];
  const vw = report.viewWeights || {};
  const vb = report.viewBrowsers || {};
  const pv = report.pageViews || {};

  // browsers and days, from the page views it touches
  const byBrowser = {};
  const byDay = {};
  let total = 0;
  x.ids.forEach((id) => {
    const w = vw[id] || 0;
    const browser = vb[id] || 'Other';
    byBrowser[browser] = (byBrowser[browser] || 0) + w;
    const day = dayOfKey(id);
    if (day) byDay[day] = (byDay[day] || 0) + w;
    total += w;
  });
  const browsers = Object.entries(byBrowser).sort((a, b) => b[1] - a[1])
    .map(([browser, v]) => ({ browser, share: total ? v / total : 0 }));
  const daily = daysOf(report.profile.from, report.profile.to)
    .map((day) => ({ day, views: byDay[day] || 0 }));
  const seenDays = daily.filter((d) => d.views).map((d) => d.day);

  const d = {
    eyebrow: `${(x.type === 'speed' ? KIND[first.kind] : TYPE[x.type]) || 'Clicks and reach'} · ${x.priority.charAt(0).toUpperCase()}${x.priority.slice(1)} priority`,
    where: x.block && x.type !== 'speed' ? `the ${x.block} block (blocks/${x.block}/)` : '',
    means: x.why,
    cause: '',
    fix: x.fix || '',
    seen: seenDays.length ? {
      first: seenDays[0], last: seenDays[seenDays.length - 1], days: seenDays.length,
    } : null,
    browsers,
    daily,
    tables: [],
    pages: x.pages.map((p) => ({
      page: p.page,
      views: p.views,
      share: p.share !== undefined ? p.share : shareOf(p.views, pv[p.page]),
    })),
  };

  if (x.type === 'speed') {
    const rows = opps.map((o) => {
      const p = report.speed.pages.find((y) => y.page === o.page);
      const m = p && p.metrics[o.kind];
      return m ? {
        page: o.page, m, ttfb: p.metrics.ttfb ? p.metrics.ttfb.p75 : null,
      } : null;
    }).filter(Boolean);
    const top = rows[0] || {};
    const health = x.block ? (report.blockHealth || []).find((k) => k.block === x.block) : null;
    const element = (top.m ? top.m.element : '') || (health && health[first.kind].elements[0] ? health[first.kind].elements[0].source : '');
    d.where = `${top.page === '/' ? 'the home page' : top.page}${element ? `, the element \`${element}\`` : ''}${x.block ? ` in the ${x.block} block (blocks/${x.block}/)` : ''}`;
    d.cause = speedCause(first.kind, element, top.ttfb);
    // one table: this issue's page, then the other pages where the same block slows them; the
    // visits are the views with a reading that isn't good, as in the Views line above. Shown only
    // with more than one page (one page is the facts above)
    const others = x.block ? report.speed.pages.filter((y) => !rows.some((r) => r.page === y.page)
      && y.metrics[first.kind] && y.metrics[first.kind].rating !== 'good' && y.metrics[first.kind].samples >= 3
      && String(y.metrics[first.kind].element || '').includes(`.${x.block}`))
      .map((y) => ({ page: y.page, m: y.metrics[first.kind] })) : [];
    const all = [...rows, ...others];
    if (all.length > 1) {
      const slowViews = (m) => (m.ids || []).reduce((s, id) => s + (vw[id] || 0), 0);
      const k = first.kind;
      d.tables.push({
        title: SPEED_TITLE[k] || 'Pages this fix speeds up',
        note: `The first ${rows.length === 1 ? 'row is this issue\'s page' : `${rows.length} rows are this issue's pages`}; the others are pages where the same ${x.block} block ${SPEED_DOES[k] || 'slows them'} too. ${SPEED_COL[k] ? `${SPEED_COL[k][0]}: what 3 in 4 visitors get or better.` : ''}`,
        head: ['Page', ...(SPEED_COL[k] || ['p75', 'Good']), 'Visits affected'],
        num: [false, true, true, true],
        rows: all.map((r) => [r.page, format(k, r.m.p75), pct(r.m.good), `~${Math.round(slowViews(r.m)).toLocaleString('en')}`]),
        code: [0],
        tone: all.map((r) => [null, rate(k, r.m.p75), null, null]),
      });
    }
    // the visits are in the Views line and the table above: no list of pages under it
    d.pages = [];
    if (health && health[first.kind].elements.length > 1) {
      d.tables.push({
        title: `Elements in the ${x.block} block`,
        head: ['Element', 'Readings not good'],
        num: [false, true],
        rows: health[first.kind].elements.map((e) => [e.source, String(e.samples)]),
        code: [0],
      });
    }
  } else if (x.type === '404s') {
    // where visitors came from tells the likely cause; links on the site need fixing too
    d.where = `\`${first.page}\``;
    d.pages = [];
    const refs = first.referrers || [];
    const internal = refs.filter((r) => r.kind === 'internal');
    const external = refs.filter((r) => r.kind !== 'internal' && r.kind !== 'direct');
    if (internal.length) d.cause = `A link on this site points here (${internal.slice(0, 2).map((r) => pathOf(r.source)).join(', ')}): the page moved or was removed, and the link wasn't updated.`;
    else if (external.length) d.cause = `Visitors come from ${external.slice(0, 3).map((r) => r.host.replace(/^www\./, '')).join(', ')}: an old link, a search result or a campaign points at an address that no longer exists.`;
    else d.cause = 'Visitors arrive directly: old bookmarks, typed or shared addresses, or links in apps and emails that point at a page that no longer exists.';
    d.fix = 'Add it to the redirects sheet (Source, Destination) and publish the sheet; fix the links on this site that point here. Ask Coworker to find the right page.';
    if (refs.length) {
      d.tables.push({
        title: 'How visitors got here',
        head: ['From', 'Kind', 'Views'],
        num: [false, false, true],
        rows: refs.slice(0, 10).map((r) => [r.source || 'direct or unknown', FROM_KIND[r.kind] || r.kind, Math.round(r.views).toLocaleString('en')]),
        code: [0],
      });
    }
    if ((first.brokenLinks || []).length) {
      d.tables.push({
        title: 'Links on this site',
        note: 'These pages link to the missing address: fix the link there too.',
        head: ['Page'],
        rows: first.brokenLinks.map((l) => [l]),
        code: [0],
      });
    }
  } else if (x.type === 'files') {
    // one file and status: what the status means, the file, and the pages that ask for it
    const b = (report.broken || []).find((y) => `file:${y.url}:${y.status}` === first.id);
    if (b) {
      const from = { own: 'this site', 'third-party': b.host, blocked: `${b.host} (blocked by visitors' ad blockers)` }[b.kind] || b.host;
      d.where = `\`${pathOf(b.url)}\`${b.kind === 'own' ? '' : ` on ${from}`}`;
      d.cause = `${b.status} ${b.statusName || ''}. ${statusInfo(b.status).meaning}`;
      // the status, the file and its views are in the title and the facts above; no table of them
      d.pages = b.pages.map((p) => ({
        page: p.page, views: p.views, share: shareOf(p.views, pv[p.page]),
      }));
    }
  } else if (x.type === 'redirects') {
    // one page reached through redirects: its hops and time, and where those visitors came from
    const r = listedRedirects(report.redirects).find((y) => y.page === first.page);
    d.where = `\`${first.page}\` (the page reached; Operational Telemetry data doesn't record the old address)`;
    const main = r && r.from[0] ? r.from[0].source : '';
    const cause = {
      'this site': 'Links on this site still point at an old address, so visitors are redirected before they get here.',
      search: 'Search engines still list an old address (an old sitemap or canonical link), so visitors from search are redirected first.',
      direct: 'Visitors use old bookmarks or typed and shared addresses, so the browser follows a redirect first.',
    }[main];
    d.cause = cause || (main ? `Links on ${main} point at an old address, so visitors from there are redirected first.` : 'Visitors arrive through links, bookmarks or campaigns that point at an old address.');
    if (r && r.paid) d.cause += ' Part of this traffic comes from campaigns with an old URL.';
    if (r) {
      // the hops, the time and the redirected views are in the title and the facts above
      const fromTotal = r.from.reduce((t, f) => t + f.views, 0) || 1;
      d.tables.push({
        title: 'How visitors got here',
        head: ['From', 'Views', 'Share'],
        num: [false, true, true],
        rows: r.from.slice(0, 10).map((f) => [f.source, Math.round(f.views).toLocaleString('en'), pct(f.views / fromTotal)]),
      });
    }
    d.pages = [];
  } else if (x.type === 'noise') {
    d.cause = 'Browser extensions, ad blockers, lost connections or old browsers, not the site\'s own code.';
    d.tables.push({
      title: 'The errors',
      head: ['Error', 'Views'],
      num: [false, true],
      rows: opps.map((o) => [o.error ? (o.error.message || o.error.source || o.title) : o.title, Math.round(o.affected).toLocaleString('en')]),
      code: [0],
    });
  } else if (first.kind === 'ttfb') {
    d.where = 'every page';
    d.cause = speedCause('ttfb');
  } else {
    // blocks and clicks
    const source = { 'dead-click': first.source, 'image-click': first.block, reach: first.name }[first.kind] || '';
    const blockOf = first.block && first.kind !== 'reach' ? ` in the ${first.block} block (blocks/${first.block}/)` : '';
    d.where = `${first.page === '/' ? 'the home page' : `\`${first.page}\``}${source ? `, the element \`${source}\`${blockOf}` : ''}`;
    d.cause = {
      'dead-click': 'It looks clickable (text, an icon, a card or an image) but has no link or action, so the click does nothing.',
      'image-click': 'Visitors expect the image to open (larger, or the page it shows), but it isn\'t a link.',
      reach: 'It sits low on the page: most visitors stop scrolling before they get to it.',
      'top-block': 'The first block has no clear call to action, so visitors look for one further down.',
    }[first.kind] || '';
    if (first.evidence.length) {
      d.tables.push({
        title: 'What the data shows', head: ['Evidence'], rows: first.evidence.map((e) => [e]), num: [false],
      });
    }
    // one page, already under Where and Views: no list of pages
    d.pages = [];
  }
  // a group's findings, unless a table above lists them already
  if (opps.length > 1 && !['404s', 'files', 'noise', 'speed', 'redirects'].includes(x.type)) {
    d.tables.push({
      title: `The ${opps.length} findings behind it`,
      head: ['Finding', 'Views'],
      num: [false, true],
      rows: opps.map((o) => [o.title, Math.round(o.affected).toLocaleString('en')]),
    });
  }
  return d;
}
