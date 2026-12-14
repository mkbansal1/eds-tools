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
 * OpTel Insights, block health: per EDS block (hero, cards, carousel…), across every page that
 * has it, what it does to visitors: whether it holds the element loading is measured on (LCP) and
 * how often that is slow, the share of the site's layout shift and slow interactions it causes, the
 * JavaScript errors from its code (blocks/<name>/), and the clicks on it that lead nowhere. A block
 * is fixed once in its code, so this is where a developer starts.
 *
 * Operational Telemetry names elements by a CSS selector that starts at their block (".carousel
 * .slide img"); errors by the script's address (/blocks/carousel/carousel.js).
 */
import {
  isBot, weightOf, events, pageOf,
} from './optel.js';
import { METRICS, rate } from './speed.js';

// classes that are page structure, not a block
const STRUCTURE = /^(section|block|button|button-container|default-content|default-content-wrapper|icon|icon-.*|appear|picture)$/;

// the block a selector is in: ".carousel .slide img" → "carousel", ".cards-wrapper .cards" →
// "cards", "header .nav-brand" → "header", ".default-content-wrapper p" → "default content";
// `known`: the block classes the site's viewblock events name, to map ".hero-image" → "hero"
export function blockOf(source, known = new Set()) {
  const words = String(source || '').trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '';
  if (/^(header|footer|nav)\b/.test(words[0])) return words[0].replace(/[.#].*$/, '');
  if (words.some((w) => /default-content/.test(w))) return 'default content';
  for (let i = 0; i < words.length; i += 1) {
    // ".block.hero": the first class that isn't page structure
    const cls = [...words[i].matchAll(/\.([a-z0-9_-]+)/gi)].map((m) => m[1]).find((c) => !STRUCTURE.test(c));
    if (cls) {
      const name = cls.replace(/-(wrapper|container)$/, '');
      if (known.has(name)) return name;
      // an element class named after its block: "hero-image" → "hero"
      const parent = [...known].find((k) => name.startsWith(`${k}-`));
      return parent || name;
    }
  }
  return '';
}

// a script of a block: /blocks/carousel/carousel.js → "carousel"
export const blockOfScript = (path) => (String(path || '').match(/\/blocks\/([^/]+)\//) || [])[1] || '';

const firstValue = (b, checkpoint) => {
  const evs = events(b, checkpoint).filter((e) => Number.isFinite(Number(e.value)));
  if (!evs.length) return null;
  const worst = evs.reduce((a, e) => (Number(e.value) > Number(a.value) ? e : a));
  return { value: Number(worst.value), source: String(worst.source || '').replace(/\s+/g, ' ').trim() };
};

// what is wrong with a block, in words, with enough samples to say so
function issuesOf(k) {
  const out = [];
  const p = (x) => `${Math.round(x * 100)}%`;
  if (k.cls.bad >= 5 && k.cls.share >= 0.15) out.push({ metric: 'cls', text: `behind ${p(k.cls.share)} of the layout shift problems` });
  if (k.lcp.slow >= 5 && k.lcp.share >= 0.15) out.push({ metric: 'lcp', text: `behind ${p(k.lcp.share)} of slow loading (it holds the largest element)` });
  if (k.inp.bad >= 5 && k.inp.share >= 0.15) out.push({ metric: 'inp', text: `behind ${p(k.inp.share)} of slow interactions` });
  if (k.errors.samples >= 2) out.push({ metric: 'errors', text: `${k.errors.clusters.length === 1 ? 'a JavaScript error' : `${k.errors.clusters.length} JavaScript errors`} in its code` });
  if (k.deadClicks.samples >= 3) out.push({ metric: 'dead', text: 'clicks on it that lead nowhere' });
  return out;
}

/**
 * Per block: { block, pages, views (of pages that show it), seenViews, samples,
 *   lcp: { held, slow, slowViews, share }, cls: { bad, badViews, share }, inp: {…},
 *   errors: { samples, views, clusters }, deadClicks: { views, samples }, elements: {…}, score }
 * `errors`: the error clusters (reliability.js), for the ones from blocks/<name>/.
 */
export function analyzeBlockHealth(bundles, { errors = [] } = {}) {
  const humans = bundles.filter((b) => !isBot(b));
  // the block classes the site has, from what visitors saw
  const known = new Set();
  humans.forEach((b) => events(b, 'viewblock').forEach((e) => {
    const name = blockOf(e.source);
    if (name) known.add(name);
  }));
  const blocks = new Map();
  const get = (name) => {
    if (!blocks.has(name)) {
      blocks.set(name, {
        block: name,
        pages: new Map(),
        seenViews: 0,
        samples: 0,
        lcp: {
          held: 0, slow: 0, slowViews: 0, elements: {},
        },
        cls: { bad: 0, badViews: 0, elements: {} },
        inp: { bad: 0, badViews: 0, elements: {} },
        errors: { samples: 0, views: 0, clusters: [] },
        deadClicks: { samples: 0, views: 0, sources: {} },
      });
    }
    return blocks.get(name);
  };
  // the site's readings that aren't good, per metric: what each block's share is of
  const siteBad = { lcp: 0, cls: 0, inp: 0 };
  humans.forEach((b) => {
    const w = weightOf(b);
    const page = pageOf(b.url);
    const seen = new Set(events(b, 'viewblock').map((e) => blockOf(e.source, known)).filter(Boolean));
    seen.forEach((name) => {
      const k = get(name);
      k.seenViews += w;
      k.samples += 1;
      k.pages.set(page, (k.pages.get(page) || 0) + w);
    });
    ['lcp', 'cls', 'inp'].forEach((metric) => {
      const r = firstValue(b, METRICS[metric].checkpoint);
      if (!r) return;
      const good = rate(metric, r.value) === 'good';
      if (!good) siteBad[metric] += 1;
      const name = blockOf(r.source, known);
      if (!name) return;
      const k = get(name);
      const m = k[metric];
      if (metric === 'lcp') {
        m.held += 1;
        if (!good) { m.slow += 1; m.slowViews += w; }
      } else if (!good) {
        m.bad += 1;
        m.badViews += w;
      }
      if (!good) m.elements[r.source] = (m.elements[r.source] || 0) + 1;
      if (!good) k.pages.set(page, (k.pages.get(page) || 0));
    });
    // clicks that lead nowhere (no link), on an element of a block
    events(b, 'click').forEach((e) => {
      if (e.target) return;
      const src = String(e.source || '').trim();
      if (/\b(button|input|select|textarea|label|summary|video|audio|iframe|form)\b|toggle|close|tab|accordion|carousel|slide|dot|arrow|prev|next|play|search|burger|nav-/i.test(src)) return;
      const name = blockOf(src, known);
      if (!name || src.split(/\s+/).length < 2) return;
      const k = get(name);
      k.deadClicks.samples += 1;
      k.deadClicks.views += w;
      k.deadClicks.sources[src] = (k.deadClicks.sources[src] || 0) + 1;
    });
  });
  // errors from the block's own script
  errors.filter((e) => e.kind === 'site' && e.location && !e.location.inline).forEach((e) => {
    const name = blockOfScript(e.location.path);
    if (!name) return;
    const k = get(name);
    k.errors.samples += e.samples;
    k.errors.views += e.views;
    k.errors.clusters.push({
      message: e.message || e.source || e.label,
      where: `${e.location.path}:${e.location.line}`,
      fn: e.location.fn || '',
      views: e.views,
      pages: e.pages.slice(0, 3).map((p) => p.page),
    });
  });
  const top = (counts, n = 3) => Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, n)
    .map(([source, samples]) => ({ source, samples }));
  return [...blocks.values()].map((k) => {
    const share = (metric) => (siteBad[metric] ? k[metric].bad / siteBad[metric] : 0);
    const out = {
      block: k.block,
      pages: k.pages.size,
      pageList: [...k.pages.entries()].sort((a, b) => b[1] - a[1])
        .map(([page, views]) => ({ page, views })),
      seenViews: k.seenViews,
      samples: k.samples,
      lcp: {
        held: k.lcp.held,
        slow: k.lcp.slow,
        slowViews: k.lcp.slowViews,
        slowShare: k.lcp.held ? k.lcp.slow / k.lcp.held : 0,
        share: siteBad.lcp ? k.lcp.slow / siteBad.lcp : 0,
        elements: top(k.lcp.elements),
      },
      cls: {
        bad: k.cls.bad, badViews: k.cls.badViews, share: share('cls'), elements: top(k.cls.elements),
      },
      inp: {
        bad: k.inp.bad, badViews: k.inp.badViews, share: share('inp'), elements: top(k.inp.elements),
      },
      errors: { ...k.errors, clusters: k.errors.clusters.sort((a, b) => b.views - a.views) },
      deadClicks: {
        samples: k.deadClicks.samples,
        views: k.deadClicks.views,
        sources: top(k.deadClicks.sources),
      },
    };
    // how much it hurts, as the findings weigh it (slow loading 0.6, layout shift and slow
    // interaction 0.5, errors 0.8, dead clicks 0.35): the order of the table
    out.score = out.lcp.slowViews * 0.6 + out.cls.badViews * 0.5 + out.inp.badViews * 0.5
      + out.errors.views * 0.8 + out.deadClicks.views * 0.35;
    out.issues = issuesOf(out);
    return out;
  }).filter((k) => k.seenViews || k.score)
    .sort((a, b) => b.score - a.score || b.seenViews - a.seenViews);
}

// a prompt for a coding agent to fix one block, with the evidence
export function blockPrompt(report, k) {
  const lines = [
    `Fix the ${k.block} block in this AEM Edge Delivery Services project (blocks/${k.block}/${k.block}.js and .css), based on Operational Telemetry data for ${report.host} (${report.profile.from} to ${report.profile.to}).`,
    '',
    `It is on ${k.pages} ${k.pages === 1 ? 'page' : 'pages'} (most viewed: ${k.pageList.slice(0, 5).map((x) => x.page).join(', ')}).`,
    '',
    'What the data shows:',
  ];
  if (k.cls.bad) lines.push(`- Layout shift: it causes ${Math.round(k.cls.share * 100)}% of the site's layout shift readings that aren't good (${k.cls.bad} samples). Elements: ${k.cls.elements.map((e) => `${e.source} (${e.samples})`).join(', ')}. Reserve their space (min-height, aspect-ratio, image width and height) and don't insert content above what is visible.`);
  if (k.lcp.slow) lines.push(`- Slow loading: it holds the largest element (LCP) on ${k.lcp.held} samples, slow on ${Math.round(k.lcp.slowShare * 100)}% of them. Elements: ${k.lcp.elements.map((e) => `${e.source} (${e.samples})`).join(', ')}. Keep the image eager in the first section, serve the optimized <picture>, and load nothing before it.`);
  if (k.inp.bad) lines.push(`- Slow interaction: ${k.inp.bad} samples with slow responses to taps and clicks. Elements: ${k.inp.elements.map((e) => `${e.source} (${e.samples})`).join(', ')}. Break up long tasks in its event handlers.`);
  k.errors.clusters.slice(0, 5).forEach((e) => lines.push(`- JavaScript error: "${e.message}" at ${e.where}${e.fn ? ` (${e.fn})` : ''}, ~${Math.round(e.views)} views, on ${e.pages.join(', ')}.`));
  if (k.deadClicks.samples) lines.push(`- Clicks with no link: ${k.deadClicks.sources.map((e) => `${e.source} (${e.samples})`).join(', ')}. Make them links or buttons, or make them look less clickable.`);
  lines.push(
    '',
    'Please:',
    `1. Read blocks/${k.block}/ and explain the root cause of each issue in one or two sentences.`,
    '2. Make the smallest changes that fix them; don\'t edit scripts/aem.js, and keep the block\'s content structure (authors depend on it).',
    '3. Check the pages listed on the branch preview (mobile and desktop) and run the linter.',
    '4. Open a pull request with the changes and how you checked them.',
  );
  return lines.join('\n');
}
