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
 * OpTel Insights, speed: Core Web Vitals from Operational Telemetry data, per page and device,
 * naming the element behind slow loading (LCP) and layout shift (CLS), with fixes for Edge
 * Delivery sites. Thresholds: https://web.dev/articles/vitals (75th percentile of page views).
 */
import {
  isBot, weightOf, events, pageOf, deviceOf, percentile, sum, cleanUrl, confidenceOfSamples,
  viewKey,
} from './optel.js';

export const METRICS = {
  lcp: {
    name: 'Loading (LCP)', good: 2500, poor: 4000, unit: 'ms', checkpoint: 'cwv-lcp',
  },
  cls: {
    name: 'Layout shift (CLS)', good: 0.1, poor: 0.25, unit: '', checkpoint: 'cwv-cls',
  },
  inp: {
    name: 'Interaction (INP)', good: 200, poor: 500, unit: 'ms', checkpoint: 'cwv-inp',
  },
  ttfb: {
    name: 'Server response (TTFB)', good: 800, poor: 1800, unit: 'ms', checkpoint: 'cwv-ttfb',
  },
};

export const rate = (metric, value) => {
  if (value === null || value === undefined) return null;
  const m = METRICS[metric];
  if (value <= m.good) return 'good';
  if (value <= m.poor) return 'needs-improvement';
  return 'poor';
};

export const format = (metric, value) => {
  if (value === null || value === undefined) return '–';
  if (metric === 'cls') return value.toFixed(2);
  return value >= 1000 ? `${(value / 1000).toFixed(1)} s` : `${Math.round(value)} ms`;
};

// one reading per page view and metric: the largest (CLS and INP add up or take the worst)
export function readings(b) {
  const out = {};
  Object.entries(METRICS).forEach(([key, m]) => {
    const evs = events(b, m.checkpoint).filter((e) => Number.isFinite(Number(e.value)));
    if (!evs.length) return;
    const worst = evs.reduce((a, e) => (Number(e.value) > Number(a.value) ? e : a));
    out[key] = { value: Number(worst.value), source: String(worst.source || '').replace(/\s+/g, ' ').replace(/^["'\s]+|["'\s]+$/g, ''), target: cleanUrl(worst.target) };
  });
  return out;
}

function summarizeMetric(key, list) {
  // list: [{ value, weight, source, target, device }]
  const total = sum(list, (x) => x.weight);
  const weightOfRating = (r) => sum(list.filter((x) => rate(key, x.value) === r), (x) => x.weight);
  const share = (r) => (total ? weightOfRating(r) / total : 0);
  const p75 = percentile(list);
  // the element named most among the readings that aren't good
  const bad = list.filter((x) => rate(key, x.value) !== 'good' && x.source);
  const elements = {};
  (bad.length ? bad : list.filter((x) => x.source)).forEach((x) => {
    elements[x.source] = (elements[x.source] || 0) + x.weight;
  });
  const element = Object.entries(elements).sort((a, b) => b[1] - a[1])[0];
  const targets = {};
  list.filter((x) => x.target && (!element || x.source === element[0])).forEach((x) => {
    targets[x.target] = (targets[x.target] || 0) + x.weight;
  });
  const target = Object.entries(targets).sort((a, b) => b[1] - a[1])[0];
  return {
    p75,
    rating: rate(key, p75),
    samples: list.length,
    confidence: confidenceOfSamples(list.length),
    good: share('good'),
    needsImprovement: share('needs-improvement'),
    poor: share('poor'),
    element: element ? element[0] : '',
    target: target ? target[0] : '',
    // the page views whose reading isn't good
    ids: list.filter((x) => rate(key, x.value) !== 'good').map((x) => x.id),
  };
}

// what to do, from the metric, the element and the server response
export function adviceFor(key, m, ttfb) {
  const el = m.element ? `\`${m.element}\`` : 'the main element';
  if (key === 'lcp') {
    if (ttfb && ttfb.p75 > METRICS.ttfb.good) {
      return `Most of the wait is before the page arrives (server response p75 ${format('ttfb', ttfb.p75)}). Check the CDN caches the HTML (push invalidation), visitors don't land on redirects, and nothing bypasses the cache.`;
    }
    if (/img|picture|image|video/i.test(m.element)) {
      return `The slowest element is the image ${el}. Keep it in the first section so Edge Delivery loads it eagerly (never lazy), serve the optimized <picture> (no larger than 2000 px, webp), and load nothing (fonts, third-party scripts, fragments) before it. If a block builds the hero from a fragment or JSON, render it from the page itself.`;
    }
    if (/h1|h2|p\b|default-content|text|title/i.test(m.element)) {
      return `The slowest element is text (${el}): it waits for the web font. Add a size-adjusted fallback font so text paints at once, and preload only the one font it needs.`;
    }
    return `The slowest element is ${el}. Keep it in the first section, out of late-loading blocks, and load third-party scripts in delayed.js.`;
  }
  if (key === 'cls') {
    if (/header|nav/i.test(m.element)) return `${el} changes size after the page shows: give the header a fixed height before nav.plain.html loads (min-height in styles.css), and don't add banners above it later.`;
    return `${el} moves after the page shows. Reserve its space (min-height or aspect-ratio), give images width and height, use a fallback font with matching size, and don't insert content above what's already visible.`;
  }
  if (key === 'inp') return 'Taps and clicks wait for JavaScript. Break up long tasks in click handlers, move third-party scripts to delayed.js, and avoid heavy work on interaction.';
  return 'The server answers slowly. Check the CDN caches pages (Cache-Control and push invalidation), and that the domain points at the CDN, not the origin.';
}

const emptyReadings = () => Object.fromEntries(Object.keys(METRICS).map((k) => [k, []]));
// { metric: readings } → { metric: summary }, for the metrics with readings
const summarizeAll = (byMetric) => Object.fromEntries(Object.entries(byMetric)
  .filter(([, list]) => list.length)
  .map(([k, list]) => [k, summarizeMetric(k, list)]));

/**
 * Speed by page: views, and for each metric the p75, its rating, its share of good / poor views
 * and the element behind it; plus the whole site, by device.
 */
export function analyzeSpeed(bundles) {
  const humans = bundles.filter((b) => !isBot(b));
  const byPage = new Map();
  const site = Object.fromEntries(Object.keys(METRICS).map((k) => [k, []]));
  const byDevice = { mobile: {}, desktop: {} };
  humans.forEach((b) => {
    const page = pageOf(b.url);
    const entry = byPage.get(page) || { page, views: 0, readings: emptyReadings() };
    entry.views += weightOf(b);
    const r = readings(b);
    const device = deviceOf(b);
    Object.entries(r).forEach(([k, v]) => {
      const reading = {
        ...v, weight: weightOf(b), device, id: viewKey(b),
      };
      entry.readings[k].push(reading);
      site[k].push(reading);
      if (byDevice[device]) (byDevice[device][k] = byDevice[device][k] || []).push(reading);
    });
    byPage.set(page, entry);
  });
  const pages = [...byPage.values()].map((p) => {
    const metrics = Object.fromEntries(Object.entries(p.readings)
      .filter(([, list]) => list.length)
      .map(([k, list]) => [k, summarizeMetric(k, list)]));
    const mobileLcp = p.readings.lcp.filter((x) => x.device === 'mobile');
    const desktopLcp = p.readings.lcp.filter((x) => x.device === 'desktop');
    return {
      page: p.page,
      views: p.views,
      metrics,
      mobileLcp: mobileLcp.length >= 3 ? percentile(mobileLcp) : null,
      desktopLcp: desktopLcp.length >= 3 ? percentile(desktopLcp) : null,
    };
  }).sort((a, b) => b.views - a.views);
  return {
    site: summarizeAll(site),
    devices: Object.fromEntries(Object.entries(byDevice).map(([d, ms]) => [d, summarizeAll(ms)])),
    pages,
  };
}

// opportunities: a page and metric whose p75 isn't good, with enough readings to say so
export function speedOpportunities(speed) {
  const out = [];
  const FACTOR = {
    lcp: 0.6, cls: 0.4, inp: 0.5, ttfb: 0.3,
  };
  speed.pages.forEach((p) => {
    ['lcp', 'cls', 'inp'].forEach((k) => {
      const m = p.metrics[k];
      if (!m || m.rating === 'good' || m.samples < 3) return;
      const affected = p.views * (1 - m.good);
      // "on mobile" only when phones are slow and desktops aren't (or there are too few to tell)
      const device = k === 'lcp' && p.mobileLcp && rate('lcp', p.mobileLcp) !== 'good'
        && (!p.desktopLcp || rate('lcp', p.desktopLcp) === 'good') ? ' on mobile' : '';
      const value = k === 'lcp' && device ? p.mobileLcp : m.p75;
      out.push({
        module: 'speed',
        kind: k,
        id: `speed:${k}:${p.page}`,
        ids: m.ids,
        page: p.page,
        affected,
        weight: FACTOR[k] * (m.rating === 'poor' ? 1 : 0.6),
        title: `${METRICS[k].name} ${m.rating === 'poor' ? 'is poor' : 'needs work'} on ${p.page}: ${format(k, value)} at p75${device}${m.element ? `, from ${m.element}` : ''}`,
        detail: `${Math.round((1 - m.good) * 100)}% of its ~${Math.round(p.views).toLocaleString('en')} views are not good (target: ${format(k, METRICS[k].good)} or better).`,
        evidence: [
          `p75 ${format(k, m.p75)} from ${m.samples} samples (${m.confidence} confidence)`,
          m.element ? `Element: ${m.element}` : '',
          m.target ? `Resource: ${m.target}` : '',
          p.metrics.ttfb ? `Server response p75: ${format('ttfb', p.metrics.ttfb.p75)}` : '',
        ].filter(Boolean),
        fix: adviceFor(k, m, p.metrics.ttfb),
        confidence: m.confidence,
      });
    });
  });
  const { ttfb } = speed.site;
  if (ttfb && ttfb.rating !== 'good' && ttfb.samples >= 10) {
    const views = speed.pages.reduce((s, p) => s + p.views, 0);
    out.push({
      module: 'speed',
      kind: 'ttfb',
      id: 'speed:ttfb:site',
      ids: ttfb.ids,
      page: '(all pages)',
      affected: views * (1 - ttfb.good),
      weight: FACTOR.ttfb,
      title: `Slow server response across the site: ${format('ttfb', ttfb.p75)} at p75`,
      detail: `${Math.round((1 - ttfb.good) * 100)}% of views wait more than ${format('ttfb', METRICS.ttfb.good)} for the first byte.`,
      evidence: [`p75 from ${ttfb.samples} samples`],
      fix: adviceFor('ttfb', ttfb),
      confidence: ttfb.confidence,
    });
  }
  return out;
}
