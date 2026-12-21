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
 * A page's Lighthouse details: what to improve, with next steps. extractDetails() condenses a
 * PageSpeed Insights answer (Lighthouse 12 or 13) into what the details popup shows; openDetails()
 * opens the panel for a row.
 */

const CATEGORIES = [
  ['performance', 'Performance'],
  ['accessibility', 'Accessibility'],
  ['best-practices', 'Best Practices'],
  ['seo', 'SEO'],
];
// Lab metrics, in the order Lighthouse shows them.
const LAB = [
  ['largest-contentful-paint', 'Largest Contentful Paint (LCP)'],
  ['cumulative-layout-shift', 'Cumulative Layout Shift (CLS)'],
  ['total-blocking-time', 'Total Blocking Time (TBT)'],
  ['first-contentful-paint', 'First Contentful Paint (FCP)'],
  ['speed-index', 'Speed Index'],
];
// Real-visitor metrics (Chrome UX Report).
const FIELD = [
  ['LARGEST_CONTENTFUL_PAINT_MS', 'Largest Contentful Paint (LCP)', 'ms'],
  ['INTERACTION_TO_NEXT_PAINT', 'Interaction to Next Paint (INP)', 'ms'],
  ['CUMULATIVE_LAYOUT_SHIFT_SCORE', 'Cumulative Layout Shift (CLS)', 'cls'],
  ['FIRST_CONTENTFUL_PAINT_MS', 'First Contentful Paint (FCP)', 'ms'],
  ['EXPERIMENTAL_TIME_TO_FIRST_BYTE', 'Time to First Byte (TTFB)', 'ms'],
];
const MAX_ROWS = 5;
// audits Lighthouse doesn't score, or that don't apply
const UNSCORED = ['notApplicable', 'manual', 'informative', 'error'];
// shown in their own section of the Performance tab, not as issues
const OWN_SECTION = [
  'lcp-breakdown-insight', 'largest-contentful-paint-element', 'lcp-phases-insight',
  'cls-culprits-insight', 'layout-shifts', 'long-tasks',
];

/* ---------- reading Lighthouse's answer ---------- */

const ms = (v) => (v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
const kib = (v) => `${Math.round(v / 1024).toLocaleString('en-US')} KiB`;

function formatValue(value, type) {
  if (typeof value !== 'number') return '';
  if (type === 'bytes') return kib(value);
  if (type === 'ms' || type === 'timespanMs') return ms(value);
  if (type === 'numeric') return value.toFixed(value < 1 ? 3 : 0);
  return String(value);
}

// The text of a table cell: a string, a page element, a source location, a URL, a code value.
function cellText(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (v.type === 'node') return v.nodeLabel || v.selector || v.snippet || '';
  if (v.type === 'source-location') return `${v.url}${typeof v.line === 'number' ? `:${v.line + 1}` : ''}`;
  if ('value' in v) return cellText(v.value);
  return '';
}

const LABEL_TYPES = ['url', 'node', 'source-location', 'text', 'code'];
const VALUE_TYPES = ['bytes', 'ms', 'timespanMs', 'numeric'];

// The rows of a table: what (a URL, an element, a text) and how much (time, bytes, score).
const headingLabel = (h) => (typeof h?.label === 'string' ? h.label : h?.text || '');

// The rows of a table: what (a URL, an element, a text), how much (time, bytes, score) and a
// second text column when there is one (e.g. an error's description), with Lighthouse's names
// for those columns.
function tableRows(table) {
  const headings = table.headings || [];
  const textHeadings = headings.filter((h) => LABEL_TYPES.includes(h.valueType));
  const [labelHeading, detailHeading] = textHeadings;
  const valueHeadings = headings.filter((h) => VALUE_TYPES.includes(h.valueType));
  const valueHeading = valueHeadings.find((h) => /^wasted/.test(h.key))
    || valueHeadings[valueHeadings.length - 1];
  const rows = (table.items || []).map((item) => {
    const raw = labelHeading ? item[labelHeading.key] : null;
    const label = cellText(raw);
    if (!label) return null;
    const node = raw?.type === 'node' ? raw : null;
    return {
      label,
      code: node?.snippet || '',
      value: valueHeading ? formatValue(item[valueHeading.key], valueHeading.valueType) : '',
      detail: detailHeading ? cellText(item[detailHeading.key]) : '',
    };
  }).filter(Boolean);
  const columns = {
    what: headingLabel(labelHeading),
    value: valueHeading ? headingLabel(valueHeading) : '',
    detail: detailHeading ? headingLabel(detailHeading) : '',
  };
  return { rows, columns };
}

// The rows and unmet checks of an audit's details, whatever their shape.
function readDetails(details, out = { rows: [], checks: [], columns: null }) {
  if (!details) return out;
  const { type } = details;
  if (type === 'table' || type === 'opportunity') {
    const { rows, columns } = tableRows(details);
    out.rows.push(...rows);
    if (!out.columns && rows.length) out.columns = columns;
  } else if (type === 'checklist') {
    Object.values(details.items || {}).forEach((c) => {
      if (c && c.value === false) out.checks.push(c.label);
    });
  } else if (type === 'node') {
    out.rows.push({
      label: details.nodeLabel || details.selector || '', code: details.snippet || '', value: '', detail: '',
    });
  } else if (type === 'list') {
    (details.items || []).forEach((sub) => readDetails(sub, out));
  }
  return out;
}

// Estimated time saved (the largest of the metric savings), for sorting.
function timeSaved(audit) {
  const savings = Object.entries(audit.metricSavings || {})
    .filter(([metric]) => metric !== 'CLS')
    .map(([, v]) => v || 0);
  return Math.max(audit.details?.overallSavingsMs || 0, ...savings, 0);
}

function issueOf(audit, weight) {
  const { rows, checks, columns } = readDetails(audit.details);
  return {
    id: audit.id,
    title: audit.title,
    description: audit.description || '',
    display: audit.displayValue || '',
    score: audit.score,
    weight,
    savedMs: timeSaved(audit),
    savedBytes: audit.details?.overallSavingsBytes || 0,
    rows: rows.slice(0, MAX_ROWS),
    more: Math.max(0, rows.length - MAX_ROWS),
    columns: columns || { what: '', value: '', detail: '' },
    checks,
  };
}

// The failed audits of a category, most impact first.
function issuesOf(lh, key) {
  const category = lh.categories?.[key];
  if (!category) return [];
  const refs = (category.auditRefs || [])
    .filter((r) => r.group !== 'hidden' && r.group !== 'metrics');
  const issues = refs.map((r) => {
    const audit = lh.audits?.[r.id];
    if (!audit || OWN_SECTION.includes(r.id)) return null;
    if (UNSCORED.includes(audit.scoreDisplayMode)) return null;
    if (typeof audit.score !== 'number' || audit.score >= 0.9) return null;
    return issueOf({ ...audit, id: r.id }, r.weight || 0);
  }).filter(Boolean);
  return issues.sort((a, b) => b.savedMs - a.savedMs || b.savedBytes - a.savedBytes
    || b.weight - a.weight || a.score - b.score);
}

// The LCP element and how its time splits (Lighthouse 13: lcp-breakdown-insight; 12: the
// largest-contentful-paint-element audit).
function lcpOf(lh) {
  const audit = lh.audits?.['lcp-breakdown-insight'] || lh.audits?.['largest-contentful-paint-element'];
  if (!audit?.details) return null;
  let element = null;
  const phases = [];
  const walk = (d) => {
    if (!d) return;
    if (d.type === 'node' && !element) element = { label: d.nodeLabel || d.selector, code: d.snippet };
    if (d.type === 'list') d.items?.forEach(walk);
    if (d.type === 'table') {
      d.items?.forEach((i) => {
        if (i.node?.type === 'node' && !element) element = { label: i.node.nodeLabel || i.node.selector, code: i.node.snippet };
        const time = i.duration ?? i.timing;
        if (typeof time === 'number' && (i.label || i.phase)) phases.push({ label: i.label || i.phase, ms: time });
      });
    }
  };
  walk(audit.details);
  return element || phases.length ? { element, phases } : null;
}

// The elements that shifted the layout (13: cls-culprits-insight; 12: layout-shifts).
function shiftsOf(lh) {
  const audit = lh.audits?.['cls-culprits-insight'] || lh.audits?.['layout-shifts'] || lh.audits?.['layout-shift-elements'];
  const out = [];
  const walk = (d) => {
    if (!d) return;
    if (d.type === 'list') d.items?.forEach(walk);
    if (d.type === 'table') {
      d.items?.forEach((i) => {
        if (i.node?.type === 'node') {
          out.push({ label: i.node.nodeLabel || i.node.selector, code: i.node.snippet, value: typeof i.score === 'number' ? i.score.toFixed(3) : '' });
        }
      });
    }
  };
  walk(audit?.details);
  return out.slice(0, MAX_ROWS);
}

function longTasksOf(lh) {
  const items = lh.audits?.['long-tasks']?.details?.items || [];
  return items.slice(0, 3).map((i) => ({ label: cellText(i.url), value: ms(i.duration || 0) }));
}

// Real-visitor data: this page's, else the whole site's (origin).
function fieldOf(json) {
  const page = json.loadingExperience;
  const usePage = page?.metrics && !page.origin_fallback;
  const source = usePage ? page : json.originLoadingExperience;
  if (!source?.metrics) return null;
  const metrics = FIELD.map(([key, label, kind]) => {
    const m = source.metrics[key];
    if (!m) return null;
    const value = kind === 'cls' ? (m.percentile / 100).toFixed(2) : ms(m.percentile);
    return { label, value, category: m.category };
  }).filter(Boolean);
  return metrics.length ? { scope: usePage ? 'page' : 'origin', overall: source.overall_category, metrics } : null;
}

/** The details the panel shows, from a PageSpeed Insights answer. */
export function extractDetails(json) {
  const lh = json.lighthouseResult || {};
  return {
    lab: LAB.map(([key, label]) => {
      const a = lh.audits?.[key];
      return a ? { label, value: a.displayValue || '', score: a.score } : null;
    }).filter(Boolean),
    issues: Object.fromEntries(CATEGORIES.map(([key]) => [key, issuesOf(lh, key)])),
    lcp: lcpOf(lh),
    shifts: shiftsOf(lh),
    longTasks: longTasksOf(lh),
    field: fieldOf(json),
  };
}

/* ---------- next steps on Edge Delivery Services ---------- */

const TIP = {
  renderBlocking: 'On Edge Delivery Services, only styles.css and the first section\'s blocks should load before the page shows. Load other styles from lazy-styles.css and third-party scripts from scripts/delayed.js.',
  javascript: 'On Edge Delivery Services, load third-party scripts (tag managers, chat, consent) from scripts/delayed.js, which runs about 3 seconds after the page loads, and keep block JavaScript small: a block\'s code loads only on pages that use it.',
  css: 'On Edge Delivery Services, keep styles.css to what the first section needs; put the rest in the block\'s own CSS (loaded only with the block) or in lazy-styles.css.',
  images: 'On Edge Delivery Services, images authored in the document are served optimized (WebP, several widths) through createOptimizedPicture. Images hard-coded in blocks or loaded from other domains skip that: build them with createOptimizedPicture too.',
  imageSize: 'On Edge Delivery Services, pictures built with createOptimizedPicture get a width and height; set them (or an aspect-ratio in CSS) for images added in block code.',
  lcp: 'On Edge Delivery Services, keep the LCP image or heading in the first section: scripts.js loads it eagerly with high priority. Avoid blocks in the first section that fetch content or images after load (fragments, carousels with script-loaded slides), and don\'t lazy-load the hero image.',
  fonts: 'On Edge Delivery Services, use the fallback-font technique: a size-adjusted local fallback font in styles.css, with the web fonts loaded later from fonts.css, so text doesn\'t shift or stay invisible while the fonts load.',
  cls: 'On Edge Delivery Services, reserve space for what renders later: a min-height for the header and for blocks that decorate after load, width and height on images. Blocks that move content after decoration shift the page.',
  server: 'aem.live pages come from the CDN. A slow first response usually means a cold cache (run the page again) or a redirect; check the production address too.',
  redirects: 'Test the final address (with or without the trailing slash, as the site serves it), so no redirect happens before the page loads.',
  cache: 'aem.live sets caching for its own files; long-cache warnings usually point to third-party files. Ask their providers, or load them later from scripts/delayed.js.',
  chains: 'Avoid files loaded one after another above the fold (a fragment that loads a block that loads data): Edge Delivery Services pages are fastest when the first section needs nothing beyond the document, styles.css and its blocks.',
  dom: 'Very large pages are slower to render and to respond: split long content, and keep block markup shallow.',
  crawlable: 'Expected on aem.page and aem.live, which send X-Robots-Tag: noindex. Check SEO on the production address.',
  metadata: 'On Edge Delivery Services, authors set the page title and description in the page\'s Metadata block (Title, Description).',
  alt: 'On Edge Delivery Services, authors add alt text to images in the document; for images added in block code, set the alt attribute there.',
  contrast: 'Adjust the colours in styles.css (the colour variables) or in the block\'s CSS.',
  names: 'Give icons and buttons an accessible name in the block code (visible text or aria-label); authored links need link text in the document.',
  headings: 'Authors: use heading levels in order in the document (Heading 1, then 2, and so on); blocks shouldn\'t change heading levels.',
  lang: 'On Edge Delivery Services, set the lang attribute of the page in head.html or scripts.js (or per page from metadata for multilingual sites).',
  console: 'Check the errors listed: an error in one block can stop the blocks after it from decorating.',
  linkText: 'Authors: replace link texts like "click here" or "more" with text that says where the link goes.',
  anchors: 'Links need a real href: in block code use <a href="…"> rather than click handlers on other elements.',
};
const TIP_FOR = {
  'render-blocking-resources': 'renderBlocking',
  'render-blocking-insight': 'renderBlocking',
  'unused-javascript': 'javascript',
  'legacy-javascript': 'javascript',
  'legacy-javascript-insight': 'javascript',
  'duplicated-javascript': 'javascript',
  'duplicated-javascript-insight': 'javascript',
  'unminified-javascript': 'javascript',
  'bootup-time': 'javascript',
  'mainthread-work-breakdown': 'javascript',
  'third-party-summary': 'javascript',
  'third-parties-insight': 'javascript',
  'long-tasks': 'javascript',
  'forced-reflow-insight': 'javascript',
  'unused-css-rules': 'css',
  'unminified-css': 'css',
  'uses-responsive-images': 'images',
  'modern-image-formats': 'images',
  'uses-optimized-images': 'images',
  'offscreen-images': 'images',
  'efficient-animated-content': 'images',
  'image-delivery-insight': 'images',
  'unsized-images': 'imageSize',
  'image-aspect-ratio': 'imageSize',
  'image-size-responsive': 'images',
  'largest-contentful-paint-element': 'lcp',
  'lcp-lazy-loaded': 'lcp',
  'prioritize-lcp-image': 'lcp',
  'lcp-breakdown-insight': 'lcp',
  'lcp-discovery-insight': 'lcp',
  'lcp-phases-insight': 'lcp',
  'font-display': 'fonts',
  'font-display-insight': 'fonts',
  'layout-shifts': 'cls',
  'layout-shift-elements': 'cls',
  'cls-culprits-insight': 'cls',
  'non-composited-animations': 'cls',
  'server-response-time': 'server',
  'document-latency-insight': 'server',
  redirects: 'redirects',
  'uses-long-cache-ttl': 'cache',
  'cache-insight': 'cache',
  'critical-request-chains': 'chains',
  'network-dependency-tree-insight': 'chains',
  'dom-size': 'dom',
  'dom-size-insight': 'dom',
  'is-crawlable': 'crawlable',
  'meta-description': 'metadata',
  'document-title': 'metadata',
  'image-alt': 'alt',
  'input-image-alt': 'alt',
  'color-contrast': 'contrast',
  'link-name': 'names',
  'button-name': 'names',
  label: 'names',
  'aria-command-name': 'names',
  'heading-order': 'headings',
  'html-has-lang': 'lang',
  'html-lang-valid': 'lang',
  'errors-in-console': 'console',
  'link-text': 'linkText',
  'crawlable-anchors': 'anchors',
};
export const edsTip = (id) => TIP[TIP_FOR[id]] || '';

/* ---------- the details popup ---------- */

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}

function link(text, href) {
  const a = el('a', '', text);
  a.href = href;
  a.target = '_blank';
  a.rel = 'noopener';
  return a;
}

const band = (score) => {
  if (typeof score !== 'number') return 'na';
  if (score >= 0.9) return 'good';
  return score >= 0.5 ? 'average' : 'poor';
};

// Lighthouse's texts: plain text with [links](https://…) and `code`; nothing else is rendered.
function inline(text) {
  const nodes = [];
  const re = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|`([^`]+)`/g;
  let last = 0;
  let m = re.exec(text);
  while (m) {
    nodes.push(text.slice(last, m.index));
    nodes.push(m[3] ? el('code', '', m[3]) : link(m[1], m[2]));
    last = re.lastIndex;
    m = re.exec(text);
  }
  nodes.push(text.slice(last));
  return nodes;
}

function richText(text) {
  const p = el('p', 'lhx-desc');
  p.append(...inline(text));
  return p;
}

// One row of a list: what (with its markup), and how much.
function rowList(rows, more) {
  const ul = el('ul', 'lhx-rows');
  rows.forEach((r) => {
    const li = el('li');
    const what = el('span', 'what', r.label);
    li.append(what);
    if (r.value) li.append(el('span', 'value', r.value));
    if (r.code) li.append(el('code', '', r.code));
    ul.append(li);
  });
  if (more) ul.append(el('li', 'more', `and ${more} more`));
  return ul;
}

// Adobe preview/live hosts ask search engines not to index them (X-Robots-Tag: noindex).
const AEM_HOST = /^https?:\/\/[^/]+\.(aem|hlx)\.(page|live)(\/|$)/i;
// Issues that are expected on some pages, and why.
const EXPECTED = {
  'is-crawlable': (url) => (AEM_HOST.test(url)
    ? 'aem.page and aem.live addresses ask search engines not to index them (X-Robots-Tag: noindex), so this check always fails there. It doesn\'t happen on the production address: nothing to fix.'
    : ''),
};
const expectedReason = (issue, url) => EXPECTED[issue.id]?.(url) || '';

// Lighthouse's description ends with its guide ("[Learn more about …](https://…)."): keep the
// explanation, and the guide as a separate link.
function splitDescription(text) {
  const m = text.match(/\s*\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)\.?\s*$/);
  if (!m) return { text, guide: null };
  return { text: text.slice(0, m.index).trim(), guide: { label: m[1], href: m[2] } };
}

function part(title, ...nodes) {
  const s = el('div', 'lhx-part');
  s.append(el('h4', '', title), ...nodes);
  return s;
}

// The affected items as a small table, with Lighthouse's column names.
function foundTable(issue) {
  const { columns } = issue;
  const table = el('table', 'lhx-found');
  const head = el('tr');
  head.append(el('th', '', columns.what || 'Item'));
  if (columns.detail) head.append(el('th', '', columns.detail));
  if (columns.value) head.append(el('th', 'num', columns.value));
  const thead = el('thead');
  thead.append(head);
  const tbody = el('tbody');
  issue.rows.forEach((r) => {
    const tr = el('tr');
    const what = el('td', 'what');
    what.append(el('span', '', r.label));
    if (r.code) what.append(el('code', '', r.code));
    tr.append(what);
    if (columns.detail) tr.append(el('td', 'detail', r.detail));
    if (columns.value) tr.append(el('td', 'num', r.value));
    tbody.append(tr);
  });
  table.append(thead, tbody);
  const wrap = el('div', 'lhx-found-wrap');
  wrap.append(table);
  if (issue.more) wrap.append(el('p', 'more', `and ${issue.more} more`));
  return wrap;
}

function issueItem(issue, url) {
  const expected = expectedReason(issue, url);
  const item = el('details', `lhx-issue ${expected ? 'expected' : band(issue.score)}`);
  const summary = el('summary');
  const title = el('span', 'title');
  title.append(...inline(issue.title));
  summary.append(el('span', 'dot'), title);
  if (expected) summary.append(el('span', 'expected-badge', 'Expected on aem.live'));
  else if (issue.display) summary.append(el('span', 'saving', issue.display));
  item.append(summary);

  const body = el('div', 'lhx-issue-body');
  const { text, guide } = splitDescription(issue.description);
  if (text) body.append(part('What it means', richText(text)));
  if (issue.rows.length) body.append(part('Found on this page', foundTable(issue)));
  if (issue.checks.length) {
    const ul = el('ul', 'lhx-checks');
    issue.checks.forEach((c) => ul.append(el('li', '', c)));
    body.append(part('Not met', ul));
  }
  const fix = [];
  if (expected) {
    fix.push(el('p', 'lhx-expected', expected));
  } else {
    const tip = edsTip(issue.id);
    if (tip) {
      const box = el('div', 'lhx-tip');
      box.append(el('strong', '', 'On Edge Delivery Services'), el('p', '', tip.replace(/^On Edge Delivery Services, /, '').replace(/^./, (c) => c.toUpperCase())));
      fix.push(box);
    }
    if (guide) {
      const p = el('p', 'lhx-guide');
      p.append('Lighthouse\'s guide: ', link(guide.label, guide.href));
      fix.push(p);
    }
  }
  if (fix.length) body.append(part(expected ? 'Why' : 'How to fix', ...fix));
  item.append(body);
  return item;
}

// The issues to fix first, then the ones expected on this page.
function issueList(issues, none, url) {
  const wrap = el('div', 'lhx-issues');
  if (!issues.length) {
    wrap.append(el('p', 'lhx-none', none));
    return wrap;
  }
  const real = issues.filter((i) => !expectedReason(i, url));
  const expected = issues.filter((i) => expectedReason(i, url));
  if (!real.length) wrap.append(el('p', 'lhx-none', none));
  [...real, ...expected].forEach((i) => wrap.append(issueItem(i, url)));
  return wrap;
}

// The number of issues to fix (expected ones left out).
const issueCount = (issues, url) => issues.filter((i) => !expectedReason(i, url)).length;

function block(title, ...nodes) {
  const s = el('section', 'lhx-block');
  s.append(el('h3', '', title), ...nodes);
  return s;
}

function performanceTab(d, url) {
  const out = [];
  const lab = el('dl', 'lhx-lab');
  d.lab.forEach((m) => {
    const dd = el('dd', band(m.score), m.value || 'n/a');
    lab.append(el('dt', '', m.label), dd);
  });
  out.push(block('Lab metrics', lab));
  if (d.lcp) {
    const nodes = [];
    if (d.lcp.element) nodes.push(rowList([{ label: d.lcp.element.label, code: d.lcp.element.code, value: '' }], 0));
    if (d.lcp.phases.length) {
      const total = d.lcp.phases.reduce((a, p) => a + p.ms, 0) || 1;
      const bars = el('ul', 'lhx-phases');
      d.lcp.phases.forEach((p) => {
        const li = el('li');
        const bar = el('span', 'bar');
        bar.style.setProperty('--w', `${Math.max(2, Math.round((p.ms / total) * 100))}%`);
        li.append(el('span', 'what', p.label), bar, el('span', 'value', ms(p.ms)));
        bars.append(li);
      });
      nodes.push(bars);
    }
    const tip = el('p', 'lhx-tip-inline', TIP.lcp);
    out.push(block('Largest Contentful Paint element', ...nodes, tip));
  }
  if (d.shifts.length) out.push(block('Elements that shifted the layout', rowList(d.shifts, 0)));
  if (d.longTasks.length) out.push(block('Longest main-thread tasks', rowList(d.longTasks, 0)));
  out.push(block('What to improve', issueList(d.issues.performance, 'No performance issues found.', url)));
  return out;
}

function fieldTab(field) {
  if (!field) {
    return [el('p', 'lhx-none', 'Google has no real-visitor data for this page. That\'s common for new or low-traffic pages, and for aem.page / aem.live addresses: check the production address once it has traffic.')];
  }
  const dl = el('dl', 'lhx-lab');
  field.metrics.forEach((m) => {
    const tone = { FAST: 'good', AVERAGE: 'average', SLOW: 'poor' }[m.category] || 'na';
    dl.append(el('dt', '', m.label), el('dd', tone, m.value));
  });
  const scope = field.scope === 'page'
    ? 'This page, from Chrome users over the last 28 days (75th percentile).'
    : 'No data for this page: these are the whole site\'s values (origin), from Chrome users over the last 28 days (75th percentile).';
  return [el('p', 'lhx-scope', scope), dl];
}

let panel = null;

function makePanel() {
  const dialog = el('dialog', 'lhx-panel');
  dialog.id = 'lh-details';
  dialog.setAttribute('closedby', 'any');
  dialog.setAttribute('aria-labelledby', 'lh-details-title');
  if (!('closedBy' in HTMLDialogElement.prototype)) {
    dialog.addEventListener('click', (ev) => {
      if (ev.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      const inside = r.top <= ev.clientY && ev.clientY <= r.bottom
        && r.left <= ev.clientX && ev.clientX <= r.right;
      if (!inside) dialog.close();
    });
  }
  document.body.append(dialog);
  return dialog;
}

// A switch of buttons (aria-pressed): the devices.
function switchGroup(cls, label, items, current, onPick) {
  const group = el('div', cls);
  group.setAttribute('role', 'group');
  group.setAttribute('aria-label', label);
  items.forEach((item, i) => {
    const b = el('button', 'lhx-page-tab');
    b.type = 'button';
    if (item.device) b.dataset.device = item.device;
    if (item.icon) {
      const icon = el('span', 'lhx-tab-icon');
      icon.innerHTML = item.icon;
      b.append(icon);
    }
    b.append(item.label);
    b.setAttribute('aria-pressed', String(i === current));
    b.addEventListener('click', () => onPick(i));
    group.append(b);
  });
  return group;
}

/**
 * Opens the details popup for a row.
 * @param {{ title: string,
 *   devices: { key: string, label: string, icon?: string,
 *     pages: { label: string, url: string, rec: object, live?: object }[] }[],
 *   device: string,
 *   failed?: (page: object, device: string) => Node[] }} row
 *   devices: each device the row was scored on (the popup switches between them); device: the
 *   one to open on; failed: what to show for a page that failed; live (a pair's EDS page): the
 *   live page's `url`, `rec`, `scores` (null if it failed), `reason` and per score `changes`
 *   ({ live, diff, verdict, title }), shown under the EDS scores
 */
export function openDetails(row) {
  panel = panel || makePanel();
  let deviceIndex = Math.max(0, row.devices.findIndex((d) => d.key === row.device));
  let pageIndex = 0;
  let tab = 'performance';

  const draw = () => {
    const device = row.devices[deviceIndex];
    const page = device.pages[pageIndex] || device.pages[0];
    const { rec } = page;
    panel.textContent = '';

    const head = el('div', 'lhx-panel-head');
    const heading = el('div', 'lhx-panel-heading');
    const h = el('h2', '', row.title);
    h.id = 'lh-details-title';
    const sub = el('p');
    sub.append(`${device.label} · `, link(page.url, page.url));
    heading.append(h, sub);
    if (page.live) {
      const vs = el('p');
      vs.append('Compared with the live page ', link(page.live.url, page.live.url));
      heading.append(vs);
    }
    const x = el('button', 'lhx-dialog-x', '×');
    x.type = 'button';
    x.setAttribute('aria-label', 'Close');
    x.addEventListener('click', () => panel.close());
    head.append(heading, x);
    panel.append(head);

    // the device (when both were run); switching keeps the category tab
    const switches = el('div', 'lhx-panel-switches');
    if (row.devices.length > 1) {
      switches.append(switchGroup('lhx-panel-pages lhx-panel-devices', 'Device', row.devices.map((d) => ({
        label: d.label, icon: d.icon, device: d.key,
      })), deviceIndex, (i) => {
        deviceIndex = i;
        draw();
        panel.querySelector('.lhx-panel-devices [aria-pressed="true"]')?.focus();
      }));
    }
    if (device.pages.length > 1) {
      switches.append(switchGroup('lhx-panel-pages', 'Page', device.pages, pageIndex, (i) => {
        pageIndex = i;
        draw();
        panel.querySelector('.lhx-panel-pages:not(.lhx-panel-devices) [aria-pressed="true"]')?.focus();
      }));
    }
    if (switches.childElementCount) panel.append(switches);

    const body = el('div', 'lhx-panel-body');
    // the page's scores; for a pair's EDS page, the live score and the change under each
    const { live } = page;
    const scoreList = () => {
      const scores = el('ul', 'lhx-panel-scores');
      CATEGORIES.forEach(([key, label], i) => {
        const s = rec.scores?.[key];
        const li = el('li', band(typeof s === 'number' ? s / 100 : null));
        li.append(el('span', 'num', s ?? 'n/a'), el('span', 'lbl', label));
        if (live) {
          const vs = el('span', 'vs');
          vs.append(el('span', 'vs-live', `Live ${live.scores?.[key] ?? '–'}`));
          const c = live.changes[i];
          if (c.diff !== null) {
            const chip = el('span', `lhx-vs-chip ${c.verdict}`, `${c.diff > 0 ? '+' : ''}${c.diff}`);
            chip.title = c.title || `EDS ${c.verdict === 'same' ? 'about the same as' : `${c.verdict} than`} Live`;
            vs.append(chip);
          }
          li.append(vs);
        }
        scores.append(li);
      });
      return scores;
    };
    // a pair whose live page failed: its error and what to do, under the scores
    const liveNote = () => {
      if (!live?.reason) return [];
      if (!live.rec || !row.failed) return [el('p', 'lhx-live-note', `Live page: ${live.reason}.`)];
      const box = el('div', 'run-error lhx-live-error');
      box.append(el('h3', '', 'The live page couldn\'t be scored'), ...row.failed(live, device.key));
      return [box];
    };
    if (rec.status === 'ok' && !rec.details) {
      // kept after a reload without its details (the run was too big for the tab's storage)
      body.append(scoreList(), ...liveNote(), el('p', 'lhx-none', rec.detailsDropped
        ? 'The scores were kept when the page was reloaded, but not the details: this run is too big to keep them all in the browser tab. Run the page again to see them here, or open it in PageSpeed Insights.'
        : 'No details for this page.'));
    } else if (rec.status !== 'ok') {
      const box = el('div', 'run-error');
      box.append(el('h3', '', 'This page couldn\'t be scored'));
      if (row.failed) box.append(...row.failed(page, device.key));
      else box.append(el('p', '', rec.error || 'No details.'));
      body.append(box);
      // the live page was scored: its scores still show
      if (live?.scores) {
        body.append(el('p', 'lhx-live-note', `The live page's scores: ${CATEGORIES.map(([k, l]) => `${l} ${live.scores[k] ?? 'n/a'}`).join(', ')}.`));
      }
    } else {
      const d = rec.details;
      body.append(scoreList(), ...liveNote());

      const tabs = el('div', 'lhx-panel-tabs');
      tabs.setAttribute('role', 'tablist');
      const sections = [
        ...CATEGORIES.map(([key, label]) => [key, label, issueCount(d.issues[key], page.url)]),
        ['field', 'Real visitors', null],
      ];
      sections.forEach(([key, label, count]) => {
        const b = el('button', 'lhx-panel-tab');
        b.type = 'button';
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(key === tab));
        b.append(label);
        if (count) b.append(el('span', 'count', String(count)));
        b.addEventListener('click', () => {
          tab = key;
          draw();
          panel.querySelector('.lhx-panel-tab[aria-selected="true"]')?.focus();
        });
        tabs.append(b);
      });
      body.append(tabs);

      const content = el('div', 'lhx-panel-content');
      content.setAttribute('role', 'tabpanel');
      if (tab === 'performance') content.append(...performanceTab(d, page.url));
      else if (tab === 'field') content.append(...fieldTab(d.field));
      else {
        const label = CATEGORIES.find(([k]) => k === tab)[1];
        content.append(issueList(d.issues[tab], `No ${label} issues to fix.`, page.url));
      }
      body.append(content);
    }
    panel.append(body);

    const foot = el('div', 'lhx-dialog-foot');
    const close = el('button', 'lhx-btn', 'Close');
    close.type = 'button';
    close.addEventListener('click', () => panel.close());
    const psi = link('Open in PageSpeed Insights', `https://pagespeed.web.dev/analysis?url=${encodeURIComponent(page.url)}&form_factor=${device.key}`);
    psi.className = 'lhx-btn primary';
    psi.append(el('span', 'visually-hidden', ' (opens in a new tab)'));
    foot.append(close, psi);
    panel.append(foot);
  };

  draw();
  if (!panel.open) panel.showModal();
}
