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
 * OpTel Insights: runs every module on one set of Operational Telemetry data and ranks what to fix,
 * across modules, by the views it affects and how much it hurts them.
 */
import {
  profile, priorityOf, hostOf, isBot, viewKey, weightOf, viewsByPage,
} from './optel.js';
import { browserOf } from './errors.js';
import { find404s, brokenResources, PROBE } from './not-found.js';
import { analyzeSpeed, speedOpportunities } from './speed.js';
import {
  analyzeRedirects, redirectOpportunities, analyzeErrors, errorOpportunities,
} from './reliability.js';
import { analyzeBlocks, blockOpportunities } from './blocks.js';
import { analyzeBlockHealth } from './block-health.js';
import { viewFacts } from './value.js';

export const VERSION = '0.1.0';

// everything the modules find in the data (nothing is read from the site)
export function analyze(bundles, { host = '' } = {}) {
  const all = bundles.rumBundles || bundles;
  // only pages of the production site, by the page's own URL (a bundle's \`host\` is the server
  // that collected it, e.g. rum.hlx.page, or the origin behind the CDN, not the site): leaves out
  // the site's preview pages (aem.page, aem.live) and other domains
  const bare = (h) => String(h || '').replace(/^www\./, '');
  const list = host ? all.filter((b) => bare(hostOf(b.url)) === bare(host)) : all;
  const errors = analyzeErrors(list, host);
  return {
    otherHosts: all.length - list.length,
    // each page view's weight (the views it stands for), for fix leverage
    viewWeights: Object.fromEntries(list
      .filter((b) => !isBot(b))
      .map((b) => [viewKey(b), weightOf(b)])),
    // each page view's browser, and each page's views: for the details of an insight
    viewBrowsers: Object.fromEntries(list
      .filter((b) => !isBot(b))
      .map((b) => [viewKey(b), browserOf(b.userAgent)])),
    pageViews: viewsByPage(list.filter((b) => !isBot(b))),
    // each page view's page, clicks and readings: for the value of a fix
    viewFacts: viewFacts(list),
    tool: 'optel-insights',
    version: VERSION,
    host,
    createdAt: new Date().toISOString(),
    profile: profile(list),
    notFound: find404s(list, host),
    broken: brokenResources(list, host),
    speed: analyzeSpeed(list),
    redirects: analyzeRedirects(list, host),
    errors,
    blocks: analyzeBlocks(list),
    blockHealth: analyzeBlockHealth(list, { errors }),
  };
}

function notFoundOpportunities(report) {
  const out = [];
  // one finding per missing address; scanners probing for weaknesses (wp-login.php, .env…) are
  // never findings
  report.notFound.filter((n) => n.views && !PROBE.test(n.path)).forEach((n) => {
    const from = n.referrers.filter((x) => x.kind !== 'direct').slice(0, 3).map((x) => x.host);
    out.push({
      module: 'not-found',
      kind: '404',
      id: `404:${n.path}`,
      ids: n.ids || [],
      page: n.path,
      affected: n.views,
      weight: 1,
      title: `Visitors hit a missing page, ${n.path}`,
      detail: `~${Math.round(n.views).toLocaleString('en')} views reached an address that doesn't exist.`,
      evidence: [
        from.length ? `From: ${[...new Set(from)].join(', ')}` : 'Visitors arrived directly (bookmarks, typed or shared links)',
        n.brokenLinks.length ? `Linked from this site: ${n.brokenLinks.slice(0, 3).join(', ')}` : '',
      ].filter(Boolean),
      fix: 'Redirect it to the page visitors were looking for (the redirects sheet), and fix the links on the site that point here.',
      referrers: n.referrers.slice(0, 10),
      brokenLinks: n.brokenLinks,
      confidence: 'fair',
    });
  });
  // every broken file is a finding, with the priority the Broken files tab shows (blocked
  // trackers, rate limits and outages rank Low), so the tab and the Top list count the same
  report.broken.forEach((b) => out.push({
    module: 'files',
    kind: 'file',
    id: `file:${b.url}:${b.status}`,
    ids: b.ids || [],
    page: b.pages[0] ? b.pages[0].page : '',
    affected: b.views,
    weight: 0.6 * (b.severity ?? 1),
    title: `${b.kind === 'own' ? 'A file the site asks for' : `A file from ${b.host}`} fails with ${b.status} ${b.statusName || ''}: ${b.url.replace(/^https?:\/\/[^/]+/, '')}`,
    detail: `Requested on ${b.pages.length} ${b.pages.length === 1 ? 'page' : 'pages'}, ~${Math.round(b.views).toLocaleString('en')} views.`,
    evidence: b.pages.slice(0, 3).map((p) => `${p.page}: ~${Math.round(p.views)} views`),
    fix: b.hint,
    confidence: b.samples >= 10 ? 'good' : 'fair',
    priority: b.priority,
    // fixed in the site's code: its own scripts and styles, or an address code builds from nothing
    code: b.kind === 'own' && (['scripts', 'styles'].includes(b.type)
      || /\/(scripts|blocks|styles)\//.test(b.url) || /\/(null|undefined|NaN)(\.|$|\/)/.test(b.url)),
  }));
  return out;
}

// every module's opportunities, most important first
const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };

export function rank(report) {
  const total = report.profile.views;
  const all = [
    ...notFoundOpportunities(report),
    ...speedOpportunities(report.speed),
    ...redirectOpportunities(report.redirects),
    ...errorOpportunities(report.errors),
    ...(report.blocks ? blockOpportunities(report.blocks) : []),
  ];
  return all
    .map((o) => ({
      ...o,
      impact: o.affected * o.weight,
      // a finding may bring its own priority (broken files: the one their tab shows)
      priority: o.priority || priorityOf(o.affected * Math.min(1, o.weight * 1.25), total),
    }))
    // High first, then Medium, then Low; within each, the most impact first
    .sort((a, b) => (PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority])
      || (b.impact - a.impact));
}

/**
 * Fix leverage (Pareto): the fewest fixes that remove the most impact. A page view's impact is the
 * severity of the worst issue it still has (so a view with two issues counts once): fixing that
 * issue lowers it to the next one. Picked greedily, each step taking the fix that removes the most
 * impact still left. Returns the picks with what each adds, and the totals.
 */
export function leverage(opportunities, viewWeights, { max = 15 } = {}) {
  const vw = viewWeights || {};
  const candidates = opportunities
    .map((o, index) => ({ o, index, ids: [...new Set(o.ids || [])].filter((id) => vw[id]) }))
    .filter((c) => c.ids.length && c.o.weight > 0);
  // per page view, the issues it has, most severe first
  const issues = new Map();
  candidates.forEach((c, k) => c.ids.forEach((id) => {
    if (!issues.has(id)) issues.set(id, []);
    issues.get(id).push(k);
  }));
  issues.forEach((list) => list.sort((x, y) => candidates[y].o.weight - candidates[x].o.weight));
  const fixed = new Set();
  // the worst unfixed severity of a view, leaving out one issue (or none)
  const worst = (id, without = -1) => {
    const k = issues.get(id).find((x) => !fixed.has(x) && x !== without);
    return k === undefined ? 0 : candidates[k].o.weight;
  };
  let totalImpact = 0;
  let affectedViews = 0;
  issues.forEach((list, id) => { totalImpact += worst(id) * vw[id]; affectedViews += vw[id]; });
  if (!totalImpact) return { totalImpact: 0, affectedViews: 0, picks: [] };
  const gainOf = (k) => candidates[k].ids
    .reduce((g, id) => g + (worst(id) - worst(id, k)) * vw[id], 0);
  // lazy greedy: a fix's gain only shrinks as others are picked, so a stale gain is an upper bound
  let queue = candidates.map((c, k) => ({ k, gain: gainOf(k) })).sort((x, y) => y.gain - x.gain);
  const picks = [];
  let removed = 0;
  while (queue.length && picks.length < max) {
    const top = queue.shift();
    const fresh = gainOf(top.k);
    if (queue.length && fresh < queue[0].gain - 1e-9) {
      top.gain = fresh;
      queue.push(top);
      queue = queue.sort((x, y) => y.gain - x.gain);
    } else {
      if (fresh <= 1e-9) break;
      fixed.add(top.k);
      removed += fresh;
      let clear = 0;
      issues.forEach((list, id) => { if (!worst(id)) clear += vw[id]; });
      picks.push({
        index: candidates[top.k].index,
        gain: fresh / totalImpact,
        cumulative: removed / totalImpact,
        viewsCleared: clear,
      });
    }
  }
  return { totalImpact, affectedViews, picks };
}

// a prompt for Coworker (or any assistant) about one opportunity
export function opportunityPrompt(report, o) {
  return [
    `OpTel Insights on ${report.host} (Operational Telemetry data ${report.profile.from} to ${report.profile.to}, ~${Math.round(report.profile.views).toLocaleString('en')} views):`,
    `${o.title}.`,
    o.detail,
    o.evidence.length ? `Evidence:\n- ${o.evidence.join('\n- ')}` : '',
    `Suggested fix: ${o.fix}`,
    'Explain the impact in one sentence, then draft the exact change (content, code or configuration) for my review. Point out if the data is too thin to act on. Draft only: do not publish anything.',
  ].filter(Boolean).join('\n');
}

// findings fixed in the site's code (blocks, scripts, styles), not in content: their prompt is
// for a coding agent working in the repository, not for Coworker
export function isCode(o) {
  if (['errors', 'speed'].includes(o.module)) return true;
  if (o.module === 'blocks') return ['dead-click', 'image-click'].includes(o.kind);
  if (o.module === 'files') return !!o.code;
  return false;
}

// a prompt for a coding agent (e.g. Claude Code in the project's repository) to fix one finding
export function codePrompt(report, o) {
  const e = o.error;
  const lines = [
    `Fix an issue in this AEM Edge Delivery Services project (blocks/, scripts/, styles/, head.html in this repository), found in Operational Telemetry data for ${report.host} (${report.profile.from} to ${report.profile.to}).`,
    '',
    `Finding: ${o.title}.`,
    o.detail,
  ];
  if (e) {
    lines.push('', `Message: ${e.message || '(none recorded)'}`);
    if (e.location) {
      lines.push(e.location.inline
        ? `Location: an inline script in the page HTML (${e.location.fn || 'global code'}, line ${e.location.line}): an embed, a tag snippet or head.html, so it may be authored content rather than a file here.`
        : `Location: ${e.location.fn ? `${e.location.fn} in ` : ''}${e.location.path}, line ${e.location.line}, column ${e.location.col} (${e.location.url}).`);
    } else if (e.source) {
      lines.push(`Recorded as: ${e.source} (the browser recorded no file or line)`);
    }
    if (e.clues) {
      const c = e.clues;
      if (c.timing) lines.push(`When: about ${Math.round(c.timing.median / 100) / 10} s after the page starts (half between ${Math.round(c.timing.p25 / 100) / 10} and ${Math.round(c.timing.p75 / 100) / 10} s), ${c.timing.phase}.`);
      if (c.failed.length) lines.push(`Failed in the same visits: ${c.failed.map((f) => `${f.url} (${f.status || 'no answer'}, ${Math.round(f.share * 100)}% of them)`).join(', ')}.`);
      if (c.blocks.length) lines.push(`Blocks those visits had more than others: ${c.blocks.map((b) => `${b.block} (${Math.round(b.share * 100)}%${b.others === null ? '' : ` vs ${Math.round(b.others * 100)}%`})`).join(', ')}.`);
    }
    lines.push(
      `Likely cause: ${e.explanation.cause}`,
      `Browsers: ${e.browsers.slice(0, 4).map((x) => `${x.browser} ${Math.round(x.share * 100)}%`).join(', ')}`,
      `Pages: ${e.pages.slice(0, 5).map((p) => `${p.page} (${Math.round(p.share * 100)}% of its views)`).join(', ')}`,
      `Seen: ${e.first === e.last ? e.first : `${e.first} to ${e.last}`}, on ${e.days} ${e.days === 1 ? 'day' : 'days'}; ~${Math.round(e.views)} views (${e.samples} samples).`,
    );
  } else if (o.evidence.length) {
    lines.push('', `Evidence:\n- ${o.evidence.join('\n- ')}`);
  }
  lines.push(
    '',
    `Suggested fix: ${o.fix}`,
    '',
    'Please:',
    '1. Find the code (search for the function, file or selector above) and explain the root cause in two sentences.',
    '2. Make the smallest change that fixes it; don\'t edit scripts/aem.js.',
    '3. Test it on the pages listed (in the browsers listed) on the branch preview.',
    '4. Open a pull request with the change and how you checked it.',
    'If the code isn\'t in this repository (an inline script authored in a page, or a third-party script), say so and where it should be fixed instead.',
  );
  return lines.join('\n');
}
