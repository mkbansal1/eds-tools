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
 * OpTel Insights, insights: the findings turned into a short briefing. Findings with one root
 * cause become one insight (the layout shift of the carousel block on three pages is one fix, not
 * three; all missing pages are one review), each with a plain-language title, why it matters, who
 * fixes it, one next step and its evidence. Insights are ordered by fix leverage: the fewest fixes
 * that remove the most impact first.
 */
import { priorityOf } from './optel.js';
import { METRICS, format } from './speed.js';
import { leverage, isCode } from './opportunities.js';
import { blockOf, blockOfScript } from './block-health.js';
import { nameOf, blockWords } from './names.js';

// the areas of the impact bar, in its order, with the finding types in each
export const AREAS = {
  speed: 'Speed',
  errors: 'Errors',
  missing: '404 pages',
  files: 'Failing files',
  redirects: 'Redirects',
  clicks: 'Clicks and reach',
};
const AREA_OF = {
  speed: 'speed', ttfb: 'speed', errors: 'errors', noise: 'errors', '404s': 'missing', files: 'files', redirects: 'redirects', blocks: 'clicks',
};
const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };
const byPriority = (a, b) => PRIORITY_ORDER[a] - PRIORITY_ORDER[b];

const pageName = (page) => (page === '/' ? 'the home page' : page);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const pathOf = (u) => String(u || '').replace(/^https?:\/\/[^/]+/, '') || '/';

const WHY = {
  lcp: (v) => `The main content takes ${v} to show for one in four visitors (good is under ${format('lcp', METRICS.lcp.good)}); slow pages lose visitors and rank lower.`,
  cls: (v) => `Content moves after it appears (layout shift ${v}; good is under ${format('cls', METRICS.cls.good)}), so visitors lose their place or tap the wrong thing.`,
  inp: (v) => `The page reacts late to taps and clicks (${v}; good is under ${format('inp', METRICS.inp.good)}), so it feels broken.`,
};
const TITLE = {
  lcp: (where) => `${where} loads slowly`,
  cls: (where) => `${where} jumps while loading`,
  inp: (where) => `${where} responds slowly to taps and clicks`,
};
const blockLabel = (b) => (['header', 'footer'].includes(b) ? b : `${b} block`);
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);
// an element's selector in words: ".teaser .teaser-title" → "teaser title", "a img" → "image"
function elementName(selector) {
  const last = String(selector || '').trim().split(/\s+/).pop() || '';
  const cls = (last.match(/\.([a-z0-9_-]+)/i) || [])[1];
  if (cls) return cls.replace(/[-_]+/g, ' ');
  return {
    img: 'image',
    picture: 'image',
    h1: 'heading',
    h2: 'heading',
    h3: 'heading',
    h4: 'heading',
    p: 'text',
    span: 'text',
    a: 'link',
    button: 'button',
    li: 'list item',
    svg: 'icon',
    div: 'element',
  }[last.replace(/[.#:[].*$/, '').toLowerCase()] || 'element';
}

// the speed reading behind a speed finding: its element and p75
function speedMetric(report, o) {
  const p = report.speed.pages.find((x) => x.page === o.page);
  return p && p.metrics[o.kind] ? { ...p.metrics[o.kind], views: p.views } : null;
}

// the title, why, next step and action of an insight
function describe(ins, g, members, report) {
  const first = members[0];
  if (g.type === 'speed') {
    const m = speedMetric(report, first);
    const value = m ? format(g.kind, m.p75) : '';
    const mobile = / on mobile/.test(first.title) ? ' on mobile' : '';
    ins.title = `${TITLE[g.kind](cap(pageName(first.page)))}${mobile} (${value})${g.block ? `, in the ${blockLabel(g.block)}` : ''}`;
    ins.why = WHY[g.kind](value);
    ins.next = 'A developer changes the page\'s first section or the block behind it';
    ins.action = { type: 'code', index: g.members[0] };
    if (g.block) {
      // the same block on other pages: fixing it once helps all of them
      const blockInfo = (report.blockHealth || []).find((k) => k.block === g.block);
      const known = new Set((report.blockHealth || []).map((k) => k.block));
      const sameBlock = (o) => o.module === 'speed' && o.kind === g.kind && o.page !== first.page
        && blockOf((speedMetric(report, o) || {}).element, known) === g.block;
      const others = report.opportunities.filter(sameBlock).length;
      ins.block = g.block;
      if (others) ins.why += ` The same ${blockLabel(g.block)} does it on ${plural(others, 'other page', 'other pages')}: one fix in blocks/${g.block}/ helps them all.`;
      ins.next = `A developer fixes the ${blockLabel(g.block)}`;
      ins.action = {
        type: 'block', block: g.block, health: blockInfo, index: g.members[0],
      };
    }
    return;
  }
  if (g.type === '404s') {
    // one missing address; Coworker finds the page it should lead to
    ins.title = `Visitors hit a missing page: ${first.page}`;
    ins.next = 'An author picks the page visitors want and adds a redirect';
    ins.why = 'Visitors land on an error page instead of what they were looking for, and search engines drop the old address.';
    ins.action = { type: 'missing', index: g.members[0] };
    ins.owner = 'author';
    return;
  }
  if (g.type === 'files') {
    // one file and status: what it is, where it comes from, who fixes it
    const b = (report.broken || []).find((y) => `file:${y.url}:${y.status}` === first.id);
    const file = b ? pathOf(b.url) : pathOf(first.title.split(': ').pop());
    const status = b ? ` (${b.status}${b.statusName ? ` ${b.statusName}` : ''})` : '';
    const kind = b ? b.kind : 'own';
    if (kind === 'blocked') ins.title = `A tracker from ${b.host} is blocked by visitors${status}: ${file}`;
    else if (kind === 'third-party') ins.title = `A file from ${b.host} fails to load${status}: ${file}`;
    else ins.title = `A file fails to load${status}: ${file}`;
    const what = {
      scripts: 'A script', styles: 'A stylesheet', images: 'An image or icon', fonts: 'A font', fragments: 'A fragment or page', data: 'Data the page loads', media: 'A video or audio file', documents: 'A document',
    }[b && b.type] || 'A file';
    const effect = {
      scripts: 'part of the page may not work',
      styles: 'part of the page may look broken',
      fragments: 'part of the page is missing',
      data: 'part of the page may stay empty',
      fonts: 'text shows in a fallback font',
      documents: 'the link to it leads to an error',
    }[b && b.type] || 'the page shows a gap or a broken image';
    ins.why = kind === 'blocked'
      ? 'Visitors\' ad blockers stop it: the page should work without it, and it only costs tracking data.'
      : `${what} the pages ask for doesn't load, so ${effect}.`;
    if (g.code) ins.next = 'A developer fixes the code that asks for it';
    else if (kind === 'own') ins.next = 'An author publishes the file or fixes the link to it';
    else if (kind === 'blocked') ins.next = 'Nothing to fix: check the page works without it';
    else ins.next = 'A developer checks the provider\'s address and settings, and that the page works without it';
    ins.action = g.code || kind !== 'own' ? { type: 'code', index: g.members[0] } : { type: 'coworker', index: g.members[0] };
    if (!g.code && kind !== 'own') ins.owner = 'developer';
    return;
  }
  if (g.type === 'redirects') {
    // one page reached through redirects, with its hops and time
    const r = report.redirects.find((y) => y.page === first.page);
    const hops = r && r.hops >= 2 ? `${r.hops} redirects` : 'a redirect';
    ins.title = `Visitors reach ${pageName(first.page)} through ${hops}${r ? ` (${Math.round(r.p75ms)} ms)` : ''}`;
    ins.why = `${r ? `${Math.round(r.share * 100)}% of its views were redirected first. ` : ''}Each redirect is an extra round trip before the page starts to load.`;
    ins.next = 'An author points links, campaigns and the redirects sheet at the final address';
    ins.action = { type: 'coworker', index: g.members[0] };
    ins.owner = 'author';
    return;
  }
  if (g.type === 'errors' || g.type === 'noise') {
    const e = first.error;
    const script = e && e.location && !e.location.inline ? e.location.path : '';
    const block = blockOfScript(script);
    const where = (() => {
      if (block) return `in the ${blockLabel(block)}`;
      if (script) return `in ${script.split('/').pop()}`;
      return 'in a script on the page';
    })();
    const on = e ? ` (${e.pages.length === 1 ? pageName(e.pages[0].page) : plural(e.pages.length, 'page', 'pages')})` : '';
    if (g.type === 'noise') {
      ins.title = `${plural(members.length, 'browser or network error', 'browser or network errors')} (not the site's code)`;
      ins.why = 'Errors from extensions, ad blockers or lost connections; worth a look only if one is frequent.';
      ins.next = 'Nothing to do unless one keeps growing';
      ins.action = { type: 'none' };
      ins.priority = 'low';
      return;
    }
    const third = e && e.kind === 'third-party';
    // an inline script (an embed or tag snippet in the page): named by its pages
    let pagesOf = 'a page';
    if (e) pagesOf = e.pages.length === 1 ? pageName(e.pages[0].page) : plural(e.pages.length, 'page', 'pages');
    if (third) ins.title = `A third-party script fails${on}`;
    else if (script) ins.title = `A script error ${where}${on}`;
    // no file or line recorded (an unhandled rejection records only its time): say what it is,
    // not where, which nobody knows
    else if (e && !e.location) {
      ins.title = /rejection/i.test(e.source || '')
        ? `A promise fails with nothing to catch it, on ${pagesOf}`
        : `A script error on ${pagesOf} (the browser recorded no file or line)`;
    } else ins.title = `A script error in the HTML of ${pagesOf}`;
    ins.why = e && e.explanation ? e.explanation.what : first.detail;
    if (e) ins.pages = e.pages.map((p) => ({ page: p.page, views: p.views || 0, share: p.share }));
    if (third) ins.next = 'A developer checks the vendor\'s script and makes the page work without it';
    else if (e && !e.location && !block) ins.next = 'A developer finds it from the clues in the details';
    else ins.next = `A developer fixes ${block ? `blocks/${block}/` : 'the script'}`;
    ins.action = { type: 'error', index: g.members[0] };
    if (block) ins.block = block;
    return;
  }
  // blocks and clicks, server response, others: the finding's own words, shortened
  if (first.kind === 'ttfb') {
    ins.title = `The server responds slowly across the site (${format('ttfb', report.speed.site.ttfb.p75)})`;
    ins.why = 'Every page waits for the first byte before anything loads.';
    ins.next = 'A developer or the CDN team checks caching';
    ins.action = { type: 'code', index: g.members[0] };
    return;
  }
  ins.title = cap(nameOf(first).replace(/^“|”$/g, ''));
  // these name their pages in their own title ("on 4 pages")
  // one page each: the element or block in words, and the page
  const on = pageName(first.page);
  // the element in words, and its block when the selector's own name is only a tag ("the link in
  // the cards block")
  if (first.kind === 'dead-click') {
    const tagOnly = !/[.#]/.test(String(first.source || '').trim().split(/\s+/).pop() || '');
    const what = `${elementName(first.source)}${tagOnly && first.block ? ` in the ${blockLabel(first.block)}` : ''}`;
    ins.title = `Visitors click the ${what} on ${on}, but nothing happens`;
  }
  if (first.kind === 'reach') ins.title = `Only ${first.title.match(/\d+%/)[0]} of visitors reach ${blockWords(first.name)} on ${on}`;
  if (first.kind === 'image-click') ins.title = `Visitors click the images in the ${blockLabel(first.block)} on ${on}, but they don't open`;
  if (first.kind === 'top-block') ins.title = `The first block on ${on} gets almost no clicks`;
  ins.why = first.kind === 'dead-click' ? `Visitors expect it to do something: ${first.detail.replace(/^~/, 'about ')}` : first.detail;
  ins.next = ins.owner === 'developer' ? 'A developer makes it a link or button, or less clickable' : 'An author changes the page content';
  ins.action = ins.owner === 'developer' ? { type: 'code', index: g.members[0] } : { type: 'coworker', index: g.members[0] };
}

// the site summary's numbers: the three vitals and the page views
function health(report) {
  const s = report.speed.site;
  const vitals = ['lcp', 'cls', 'inp'].map((k) => ({
    key: k,
    name: { lcp: 'Loading', cls: 'Layout shift', inp: 'Interaction' }[k],
    value: s[k] && s[k].samples >= 10 ? s[k].p75 : null,
    rating: s[k] && s[k].samples >= 10 ? s[k].rating : 'none',
    good: s[k] ? s[k].good : null,
    needsImprovement: s[k] ? s[k].needsImprovement : null,
    poor: s[k] ? s[k].poor : null,
  }));
  return { vitals, views: report.profile.views };
}

/**
 * The briefing: { health, fix: [insight], thin }.
 * insight: { key, title, why, owner: 'author' | 'developer', priority, status, affected, share,
 *   members: [opportunity index], pages: [{ page, views }], evidence, fix, action, block }
 */
export default function buildInsights(report) {
  const opps = report.opportunities || [];
  const total = report.profile.views || 1;
  const known = new Set((report.blockHealth || []).map((k) => k.block));
  const groups = new Map();
  const add = (key, i, extra) => {
    if (!groups.has(key)) groups.set(key, { key, members: [], ...extra });
    groups.get(key).members.push(i);
  };
  opps.forEach((o, i) => {
    if (o.module === 'speed' && ['lcp', 'cls', 'inp'].includes(o.kind)) {
      const m = speedMetric(report, o);
      const block = m && m.element ? blockOf(m.element, known) : '';
      // one insight per page and metric; the block behind it, when there is one, is named
      add(o.id, i, { type: 'speed', kind: o.kind, block: block === 'default content' ? '' : block });
    } else if (o.kind === 'ttfb') add(o.id, i, { type: 'ttfb', kind: 'ttfb' });
    else if (o.module === 'not-found') add(`404:${o.page}`, i, { type: '404s' });
    else if (o.module === 'files') add(o.id, i, { type: 'files', code: !!o.code });
    else if (o.module === 'redirects') add(o.id, i, { type: 'redirects' });
    else if (o.module === 'errors' && o.errorKind === 'noise') add('errors:noise', i, { type: 'noise' });
    else add(o.id, i, { type: o.module, kind: o.kind });
  });

  const vw = report.viewWeights || {};
  const insights = [...groups.values()].map((g) => {
    const members = g.members.map((i) => opps[i]);
    const first = members[0];
    const ids = [...new Set(members.flatMap((o) => o.ids || []))];
    const affected = ids.length && Object.keys(vw).length
      ? ids.reduce((s, id) => s + (vw[id] || 0), 0)
      : members.reduce((s, o) => s + o.affected, 0);
    const weight = Math.max(...members.map((o) => o.weight));
    const pageViews = {};
    members.forEach((o) => { if (o.page && o.page !== '(all pages)') pageViews[o.page] = Math.max(pageViews[o.page] || 0, o.affected); });
    const pages = Object.entries(pageViews).sort((a, b) => b[1] - a[1])
      .map(([page, views]) => ({ page, views }));
    const evidence = [...new Set(members.flatMap((o) => o.evidence || []))].slice(0, 8);
    const ins = {
      key: g.key,
      type: g.type,
      members: g.members,
      ids,
      weight,
      affected,
      share: affected / total,
      priority: members.map((o) => o.priority).sort(byPriority)[0],
      pages,
      evidence,
      fix: first.fix,
      owner: members.some(isCode) ? 'developer' : 'author',
      confidence: members.some((o) => o.confidence !== 'low') ? 'ok' : 'low',
    };
    // a group is as urgent as the share of views it touches (a broken file keeps its own: blocked
    // trackers and rate limits are Low however many views they touch)
    if (g.type !== 'files') {
      [ins.priority] = [ins.priority, priorityOf(affected * Math.min(1, weight * 1.25), total)]
        .sort(byPriority);
    }
    describe(ins, g, members, report);
    ins.area = AREA_OF[g.type] || 'clicks';
    // the HTTP status, where there is one: a missing page is always 404; a file has its own.
    // 404 pages are every 404 or 410 (pages and files); failing files fail otherwise
    if (g.type === '404s') ins.http = 404;
    if (g.type === 'files') {
      const b = (report.broken || []).find((y) => `file:${y.url}:${y.status}` === first.id);
      ins.http = b ? b.status : null;
      if ([404, 410].includes(ins.http)) ins.area = 'missing';
    }
    ins.impact = affected * weight;
    return ins;
  });

  // order by fix leverage over the insights, then by priority and impact
  const lev = leverage(
    insights.map((x) => ({ ids: x.ids, weight: x.weight })),
    vw,
    { max: insights.length },
  );
  const rankOf = new Map(lev.picks.map((p, r) => [p.index, r]));
  insights.forEach((x, i) => { x.lever = rankOf.has(i) ? lev.picks[rankOf.get(i)] : null; });
  // High first, then Medium, then Low; within each, the fix leverage order, then impact
  const ordered = insights.map((x, i) => ({ x, i })).sort((a, b) => {
    const ra = rankOf.has(a.i) ? rankOf.get(a.i) : Infinity;
    const rb = rankOf.has(b.i) ? rankOf.get(b.i) : Infinity;
    return byPriority(a.x.priority, b.x.priority) || (ra - rb)
      || (b.x.affected * b.x.weight - a.x.affected * a.x.weight);
  }).map(({ x }) => x);

  return {
    health: health(report),
    // browser and network noise last: it rarely needs anything
    fix: [...ordered.filter((x) => x.type !== 'noise'), ...ordered.filter((x) => x.type === 'noise')],
    thin: report.profile.samples < 100,
  };
}
