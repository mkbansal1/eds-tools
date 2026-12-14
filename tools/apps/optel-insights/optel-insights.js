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
 * OpTel Insights: the Experience Workspace app, laid out like the apps of adobe-rnd/aem-apps and
 * opened at https://da.live/app/<org>/<repo>/tools/apps/optel-insights/optel-insights. It reads a
 * site's Operational Telemetry data in the browser (with the domain key typed in the form), runs
 * every module on it and ranks what to fix. Stateless: no deep links, nothing stored, nothing
 * read from or written to the site.
 */
import createEngine from './scripts/engine.js';
import { DEFAULT_RULES, parseRules, DEVICES } from './scripts/segments.js';
import { missingPrompt, statusInfo } from './scripts/not-found.js';
import { format } from './scripts/speed.js';
import {
  rank, opportunityPrompt, codePrompt, leverage,
} from './scripts/opportunities.js';
import buildInsights, { AREAS } from './scripts/insights.js';
import { blockPrompt } from './scripts/block-health.js';
import insightDetail from './scripts/detail.js';
import valueOf, { areaGains } from './scripts/value.js';

const $ = (sel, root = document) => root.querySelector(sel);

/* ---------- the form: Experience Workspace's components ---------- */
// sl-input, sl-select and sl-button from Experience Workspace (nx2), as in the other aem-apps.
// Without them (blocked, offline or too slow) the same fields are made in plain HTML, with the
// app's own styles, so the form always works
const SL = 'https://da.live/nx2/public/sl/components.js';
// the period's own words ("Last month"), read before sl-select moves its options out of sight
const PERIODS = Object.fromEntries([...document.querySelectorAll('#days option')]
  .map((o) => [o.value, o.textContent.trim()]));
function nativeFields() {
  const TAG = { 'SL-INPUT': 'input', 'SL-SELECT': 'select', 'SL-BUTTON': 'button' };
  document.querySelectorAll('sl-input, sl-select, sl-button').forEach((el) => {
    const n = document.createElement(TAG[el.tagName]);
    [...el.attributes].forEach((a) => n.setAttribute(a.name, a.value));
    if (n.tagName !== 'INPUT') n.append(...el.childNodes);
    if (n.tagName === 'SELECT') {
      n.removeAttribute('value');
      n.value = el.getAttribute('value') || n.value;
    }
    if (n.tagName === 'BUTTON') {
      n.type = el.getAttribute('type') || 'button';
      const quiet = el.classList.contains('outline');
      n.className = `btn${quiet ? '' : ' btn-accent'}${el.classList.contains('find') ? ' find' : ''}`;
    }
    el.replaceWith(n);
  });
}
try {
  await Promise.race([
    import(SL),
    new Promise((ok, no) => { setTimeout(() => no(new Error('too slow')), 6000); }),
  ]);
  // the select's own name (sl-select doesn't pass it on), and a label click focuses the field
  const days = $('#days');
  await days.updateComplete;
  days.shadowRoot.querySelector('select').setAttribute('aria-label', 'Period');
  document.querySelectorAll('.setup label[for]').forEach((l) => l.addEventListener('click', () => {
    const c = document.getElementById(l.htmlFor);
    if (c && c.shadowRoot) c.shadowRoot.querySelector('input, select').focus();
  }));
} catch (e) {
  nativeFields();
}

const form = $('.setup');
// focus a field or button, Experience Workspace's or plain (an sl- one focuses what it holds)
const focusOn = (el) => {
  const inner = el && el.shadowRoot && el.shadowRoot.querySelector('input, select, button');
  (inner || el).focus();
};
const fieldValue = (id) => String($(`#${id}`).value || '').trim();
const errorEl = $('.error');
const progress = $('.progress');
const results = $('.results');
let report = null;
// the segment shown: device, page type, locale ('' = all)
let segFilter = { device: '', type: '', locale: '' };
// functions defined further down, for the code above them (segments)
const handlers = {};

const esc = (s) => String(s ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');
const num = (n) => Math.round(n).toLocaleString('en');
const pct = (x) => `${Math.round(x * 100)}%`;
// a share as a percentage, "<1%" when it rounds to nothing but isn't
const pctSmall = (x) => (x > 0 && x < 0.005 ? '<1%' : pct(x));
const showError = (text) => {
  errorEl.textContent = text || '';
  errorEl.hidden = !text;
};
const setProgress = (text, share) => {
  progress.hidden = false;
  $('.progress-text').textContent = text;
  $('.bar span', progress).style.width = `${Math.round(share * 100)}%`;
};
const flash = (btn, text) => {
  const label = btn.textContent;
  btn.textContent = text;
  btn.classList.add('is-done');
  setTimeout(() => { btn.textContent = label; btn.classList.remove('is-done'); }, 2500);
};

// info tooltips: hover or focus shows them (CSS); a click or tap keeps one open, Esc closes it
const tips = [...document.querySelectorAll('.info-btn')];
const closeTips = (except) => tips.forEach((b) => { if (b !== except) b.setAttribute('aria-expanded', 'false'); });
tips.forEach((b) => b.addEventListener('click', (e) => {
  e.stopPropagation();
  const open = b.getAttribute('aria-expanded') !== 'true';
  closeTips(b);
  b.setAttribute('aria-expanded', String(open));
}));
document.addEventListener('click', () => closeTips());
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // the popups: close the open one (browsers can skip a dialog's own Escape after repeated opens)
  const dialog = document.querySelector('dialog[open]');
  if (dialog) {
    e.preventDefault();
    dialog.close();
    return;
  }
  closeTips();
  if (tips.includes(document.activeElement)) document.activeElement.blur();
});

/* ---------- rendering ---------- */

// "9 Nov – 8 Dec 2026"
const dayText = (d, year = true) => (d ? new Date(`${d}T12:00:00Z`).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC',
}) : '–');
// "in the last 30 days" (the period of the data), and "1 sample" / "360 samples"
// the period as chosen: "last month", "last 15 days" (the option's own words)
const periodName = () => {
  const days = fieldValue('days');
  return PERIODS[days] ? PERIODS[days].replace(/^Last/, 'last') : `last ${days} days`;
};
const periodWords = () => `in the ${periodName()}`;
const samplesWords = (n) => `${num(n)} ${n === 1 ? 'sample' : 'samples'}`;

// "Last seen 10 Dec 2026 (first seen 11 Nov, on 27 of 30 days)": when the issue last showed in
// the data (it is sampled, so a quiet address can skip days while still broken)
function lastSeenHtml(first, last) {
  if (!last) return '';
  const firstDay = String(first).slice(0, 10);
  const lastDay = String(last).slice(0, 10);
  const span = firstDay === lastDay ? 'only that day' : `first seen ${dayText(firstDay, false)}`;
  return `<div><dt>Last seen</dt><dd>${esc(dayText(lastDay))} <small>(${span})</small></dd></div>`;
}

// every day of the period, with the views of the days that had any (a chart needs the quiet days)
function fillDays(daily) {
  const p = report && report.profile;
  if (!p || !p.from || !p.to) return daily;
  const views = Object.fromEntries(daily.map((y) => [y.day, y.views]));
  const out = [];
  for (let d = new Date(`${p.from}T12:00:00Z`); d <= new Date(`${p.to}T12:00:00Z`); d = new Date(d.getTime() + 86400000)) {
    const day = d.toISOString().slice(0, 10);
    out.push({ day, views: views[day] || 0 });
  }
  return out;
}

// views per day as columns, with the scale (the busiest day at the top, 0 at the bottom), the
// average and the peak above them, the first and last day under them, and each day's views on hover
// a long period (over two months) reads per week, not per day
const WEEKLY_FROM = 62;
const dailyTitle = (daily, what) => `${what}, per ${daily.length > WEEKLY_FROM ? 'week' : 'day'}`;
function dailyHtml(dailyIn, what) {
  if (!dailyIn.length) return '';
  const weekly = dailyIn.length > WEEKLY_FROM;
  // weeks counted back from the last day, so the latest week is whole (a short one comes first):
  // each the sum of its days, named by its first day
  const lead = dailyIn.length % 7;
  const daily = weekly ? dailyIn.reduce((out, y, i) => {
    if (i === 0 || (i - lead) % 7 === 0) out.push({ day: y.day, views: 0, days: 0 });
    out[out.length - 1].views += y.views;
    out[out.length - 1].days += 1;
    return out;
  }, []) : dailyIn;
  const unit = weekly ? 'week' : 'day';
  const when = (day) => (weekly ? `the week of ${dayText(day, false)}` : dayText(day, false));
  const peak = daily.reduce((m, y) => (y.views > m.views ? y : m), daily[0]);
  const max = Math.max(peak.views, 1);
  const avg = daily.reduce((s, y) => s + y.views, 0) / daily.length;
  const cols = daily.map((y) => `<span class="day-col" data-tip="${weekly ? 'Week of ' : ''}${esc(dayText(y.day))}${weekly && y.days < 7 ? ` (${y.days} days)` : ''}: ~${num(y.views)}"><span class="err-day${y.views ? '' : ' is-zero'}" style="height:${y.views ? Math.max(4, (y.views / max) * 100) : 0}%"></span></span>`).join('');
  return `<p class="day-sum">~${num(avg)} a ${unit} on average · peak ~${num(peak.views)} ${weekly ? 'in' : 'on'} ${esc(when(peak.day))}</p>
    <div class="day-plot">
      <span class="day-axis" aria-hidden="true"><span>~${num(max)}</span><span>0</span></span>
      <div class="err-days" role="img" aria-label="${esc(what)} per ${unit}, ${esc(dayText(dailyIn[0].day))} to ${esc(dayText(dailyIn[dailyIn.length - 1].day))}: ~${num(avg)} a ${unit} on average, peak ~${num(peak.views)} ${weekly ? 'in' : 'on'} ${esc(when(peak.day))}">${cols}</div>
    </div>
    <p class="day-range"><span>${esc(dayText(dailyIn[0].day, false))}</span><span>${esc(dayText(dailyIn[dailyIn.length - 1].day, false))}</span></p>`;
}

// a share as a small meter (the error popup's browsers)
const bar = (share, cls = '') => `<span class="meter ${cls}" role="img" aria-label="${pct(share)}"><span class="meter-fill" style="width:${Math.min(100, share * 100)}%"></span></span>`;

const compact = (n) => new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 }).format(Math.round(n));
// "~1.22M", "~355K", "~900": three significant digits from 10,000
const approx = (n) => `~${n >= 10000 ? new Intl.NumberFormat('en', { notation: 'compact', maximumSignificantDigits: 3 }).format(Math.round(n)) : num(n)}`;
// views in the period → a month of them
const perMonth = (views) => {
  const p = report && report.profile;
  const span = p && p.from && p.to ? (Date.parse(p.to) - Date.parse(p.from)) / 86400000 : 29;
  const days = Math.max(1, Math.round(span) + 1);
  return (views * 30) / days;
};
const PRIORITY = { high: 'High', medium: 'Medium', low: 'Low' };

/* ---------- the briefing: the site summary, the gains, what to fix ---------- */
// the list's filters, sort and page; a filter at '' shows all
const brief = {
  area: '', priority: '', hideThin: false, sort: 'priority', size: 20, limit: 20, data: null, query: '',
};
const FILTERS_DEFAULT = {
  area: '', priority: '', hideThin: false,
};
// each impact area's icon (16 px line icons, in the area's colour)
const AREA_ICON = {
  speed: '<path d="M2.5 11.5a5.5 5.5 0 1 1 11 0"/><path d="M8 11.5l2.8-3.6"/><circle cx="8" cy="11.5" r="1" fill="currentColor"/>',
  errors: '<path d="M8 2.2l6.2 11H1.8z"/><path d="M8 6.8v2.8M8 11.4v.1"/>',
  missing: '<path d="M4 1.8h5.2L12 4.6v9.6H4z"/><path d="M6.6 7.4a1.4 1.4 0 1 1 2 1.3c-.4.2-.6.5-.6.9M8 11.6v.1"/>',
  files: '<path d="M4 1.8h5.2L12 4.6v9.6H4z"/><path d="M6.4 8.2l3.2 3.2M9.6 8.2l-3.2 3.2"/>',
  redirects: '<path d="M3 13V8.5a3.5 3.5 0 0 1 3.5-3.5H13"/><path d="M10.5 2.5L13 5l-2.5 2.5"/>',
  clicks: '<path d="M3.5 2.5l9 4.6-3.8 1.2-1.4 3.8z"/><path d="M9 8.6l3.6 3.6"/>',
};
const areaIcon = (key) => `<svg class="area-icon" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${AREA_ICON[key] || ''}</svg>`;

// an insight's area as a tag (the area colours)
const AREA_TAG = {
  speed: 'Speed', errors: 'Error', missing: 'Not found', files: 'Failing file', redirects: 'Redirect', clicks: 'Clicks',
};
// does an insight pass the filters (leaving one out, for that filter's own counts)
function passes(x, skip = '') {
  if (skip !== 'area' && brief.area && x.area !== brief.area) return false;
  if (skip !== 'priority' && brief.priority && x.priority !== brief.priority) return false;
  return !(brief.hideThin && x.confidence === 'low');
}
const SORTS = {
  priority: null, // the order of the insights: High first, then by fix leverage
  impact: (a, b) => b.impact - a.impact,
  views: (a, b) => b.affected - a.affected,
  az: (a, b) => a.title.localeCompare(b.title),
};

const RATING_WORD = {
  good: 'good', 'needs-improvement': 'needs work', poor: 'poor', none: 'no data',
};
const periodText = (from, to) => (from && to && from.slice(0, 4) === to.slice(0, 4)
  ? `${dayText(from, false)} – ${dayText(to)}` : `${dayText(from)} – ${dayText(to)}`);

// the site summary: its key numbers in one row (period, views, pages, samples, the three vitals),
// then the notes (thin data, other hosts)
function renderSummary(b) {
  const h = b.health;
  const p = report.profile;
  const facts = [
    p.from && p.to && p.from.slice(0, 4) === p.to.slice(0, 4)
      ? { label: 'Period', value: `${dayText(p.from, false)} – ${dayText(p.to, false)}`, sub: `${p.to.slice(0, 4)}, ${fieldValue('days')} days` }
      : { label: 'Period', value: periodText(p.from, p.to), sub: `${fieldValue('days')} days` },
    { label: 'Page views', value: `~${compact(h.views)}` },
    { label: 'Pages', value: num(p.pages) },
    { label: 'Samples', value: num(p.samples), sub: p.samples ? `each stands for ~${num(p.views / p.samples)} views` : '' },
  ];
  $('.site-facts').innerHTML = facts.map((f) => `<li class="site-fact">
      <span class="fact-label">${esc(f.label)}</span>
      <strong class="fact-value">${esc(f.value)}</strong>
      ${f.sub ? `<span class="fact-sub">${esc(f.sub)}</span>` : ''}
    </li>`).join('') + h.vitals.map((v) => `<li class="site-fact fact-vital r-${v.rating}">
      <span class="fact-label"><span class="vital-dot" aria-hidden="true"></span>${esc(v.name)} <small>p75</small></span>
      <strong class="fact-value">${v.value === null ? '–' : format(v.key, v.value)} <small>${RATING_WORD[v.rating]}</small></strong>
      ${v.value === null ? '' : `<span class="vital-split" role="img" aria-label="${pct(v.good)} good, ${pct(v.needsImprovement)} needs work, ${pct(v.poor)} poor" title="${pct(v.good)} good · ${pct(v.needsImprovement)} needs work · ${pct(v.poor)} poor">
        <span class="split-good" style="width:${v.good * 100}%"></span><span class="split-ni" style="width:${v.needsImprovement * 100}%"></span><span class="split-poor" style="width:${v.poor * 100}%"></span></span>`}
    </li>`).join('');
  const notes = [];
  if (b.thin) notes.push(`Thin data: ${num(p.samples)} samples. Treat these as hints, or pick a longer period.`);
  if (report.otherHosts) notes.push(`${num(report.otherHosts)} samples from other hosts (e.g. preview pages) left out.`);
  if (report.domain && report.domain !== report.host) notes.push(`Recorded as ${esc(report.domain)}.`);
  $('.site-note').innerHTML = notes.join('<br>');
  $('.site-note').hidden = !notes.length;
}

// one row: the title, then why and the next step; the tags and the share of views on the right
// the quick search: an insight's words (title, why, next step, area, priority, its findings'
// pages, addresses, elements and error messages), lower case, once
function searchText(x) {
  if (x.searchText) return x.searchText;
  const opps = report ? x.members.map((i) => report.opportunities[i]).filter(Boolean) : [];
  const parts = [
    x.title, x.why, x.next, AREAS[x.area], AREA_TAG[x.area], PRIORITY[x.priority], x.http,
    ...x.pages.map((p) => p.page),
    ...opps.flatMap((o) => [o.title, o.page, o.source, o.block, o.error && o.error.message,
      ...(o.error && o.error.pages ? o.error.pages.map((p) => p.page) : [])]),
  ];
  // eslint-disable-next-line no-param-reassign
  x.searchText = parts.filter((v) => v !== undefined && v !== null).join(' \n ').toLowerCase();
  return x.searchText;
}
// every word of the query, in any order
const queryWords = () => brief.query.toLowerCase().split(/\s+/).filter(Boolean);
const matchesQuery = (x) => queryWords().every((w) => searchText(x).includes(w));
// the query's words marked in a text (escaped first)
function marked(text) {
  const safe = esc(text);
  const words = queryWords().map((w) => esc(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!words.length) return safe;
  return safe.replace(new RegExp(`(${words.join('|')})`, 'gi'), '<mark>$1</mark>');
}

function insightHtml(x) {
  return `<li class="insight area-${x.area}">
    <button type="button" class="insight-main" data-insight="${esc(x.key)}">
      <span class="insight-area"><span class="insight-icon">${areaIcon(x.area)}</span>${AREA_TAG[x.area] || 'Other'}</span>
      <span class="insight-text">
        <span class="insight-title">${marked(x.title)}</span>
        <span class="insight-sub">${marked(x.why)} <span class="insight-next">Next: ${marked(x.next)}.</span></span>
      </span>
      <span class="insight-tags">
          <span class="pill pill-prio-${x.priority}">${PRIORITY[x.priority]}</span>
          ${x.http !== undefined && x.http !== null ? `<span class="tag tag-http" title="The response: ${esc(statusInfo(x.http).name || '')}">${x.http || 'No answer'}</span>` : ''}
          ${x.confidence === 'low' ? '<span class="tag tag-thin" title="Few samples: treat as a hint">thin data</span>' : ''}
      </span>
      <span class="insight-side"><strong>${approx(perMonth(x.affected))}</strong><small>a month · ${pctSmall(x.share)} of visits</small></span>
      <span class="insight-open" title="Open the details"><svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" aria-hidden="true"><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2"/><path d="M1.8 6h12.4"/></svg><span class="visually-hidden">Open the details</span></span>
    </button>
  </li>`;
}

// one option of a filter: a toggle with its count (greyed out at none, unless it's picked)
const optionHtml = (group, value, label, n, on, extra = '') => `<button type="button" class="fp-option${extra ? ' has-meter' : ''}" data-${group}="${value}" aria-pressed="${on}"${!n && !on ? ' disabled' : ''}>
    <span class="fp-label">${label}</span><span class="fp-count">${n}</span>${extra}
  </button>`;

// the filter panel: impact area (with its share of the impact), priority, data
function renderFilters(b) {
  const byArea = b.fix.filter((x) => passes(x, 'area'));
  const total = byArea.reduce((t, x) => t + x.impact, 0);
  const areas = Object.keys(AREAS).map((key) => {
    const list = byArea.filter((x) => x.area === key);
    return { key, count: list.length, impact: list.reduce((t, x) => t + x.impact, 0) };
  }).filter((a) => a.count || brief.area === a.key);
  $('.area-list').innerHTML = optionHtml('area', '', 'All areas', byArea.length, !brief.area)
    + areas.map((a) => optionHtml('area', a.key, `<span class="area-${a.key}">${areaIcon(a.key)}</span>${esc(AREAS[a.key])}`, a.count, brief.area === a.key, `
      <span class="fp-meter area-${a.key}" aria-hidden="true"><span class="fp-meter-fill" style="width:${total ? Math.max(2, (a.impact / total) * 100) : 0}%"></span></span>
      <span class="fp-share">${total ? pctSmall(a.impact / total) : '–'} of the impact</span>`)).join('');
  const byPrio = b.fix.filter((x) => passes(x, 'priority'));
  $('.prio-list').innerHTML = optionHtml('priority', '', 'All', byPrio.length, !brief.priority)
    + ['high', 'medium', 'low'].map((p) => optionHtml('priority', p, `<span class="pill pill-prio-${p}">${PRIORITY[p]}</span>`, byPrio.filter((x) => x.priority === p).length, brief.priority === p)).join('');
  $('.hide-thin').checked = brief.hideThin;
  document.querySelectorAll('.page-sizes [data-size]').forEach((btn) => btn.setAttribute('aria-pressed', String(Number(btn.dataset.size) === brief.size)));
  // the panel's own choices, and the visitors segment: Clear filters resets them all
  const seg = Object.values(segFilter).filter(Boolean);
  const chosen = {
    area: brief.area ? AREAS[brief.area] : '',
    priority: brief.priority ? PRIORITY[brief.priority] : '',
    visitors: seg.join(' · '),
    data: brief.hideThin ? 'Thin data hidden' : '',
  };
  document.querySelectorAll('[data-chosen]').forEach((el) => {
    el.textContent = chosen[el.dataset.chosen];
    el.hidden = !chosen[el.dataset.chosen];
  });
  const active = [brief.area, brief.priority, brief.hideThin].filter(Boolean).length + seg.length;
  $('.fp-active').textContent = active;
  $('.fp-active').hidden = !active;
  $('.fp-clear').disabled = !active;
}

function renderInsights(b) {
  const filteredList = b.fix.filter((x) => passes(x));
  // the search works on the filtered list only
  let list = brief.query ? filteredList.filter(matchesQuery) : filteredList;
  if (SORTS[brief.sort]) list = [...list].sort(SORTS[brief.sort]);
  const shown = list.slice(0, brief.limit);
  let empty = 'Nothing to fix in this period: no missing pages, broken files, slow pages, redirect costs or site errors with enough data.';
  if (b.fix.length) empty = brief.query ? `Nothing matches “${esc(brief.query)}”${filteredList.length < b.fix.length ? ' with these filters' : ''}.` : 'Nothing to fix with these filters.';
  $('.insights').innerHTML = shown.length ? shown.map(insightHtml).join('') : `<li class="empty">${empty}</li>`;
  $('.fix-count').textContent = list.length || brief.query ? `(${list.length}${brief.query ? ` of ${filteredList.length}` : ''})` : '';
  const more = $('.insights-more');
  const left = list.length - shown.length;
  more.hidden = left <= 0;
  more.innerHTML = `Show ${Math.min(left, brief.size)} more <small>${left} left</small><svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3.5 6l4.5 4.5L12.5 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  const filtered = $('.insights-filtered');
  const what = [
    brief.area ? AREAS[brief.area] : '',
    brief.priority ? `${PRIORITY[brief.priority]} priority` : '',
    brief.hideThin ? 'without thin data' : '',
    brief.query ? `matching “${brief.query}”` : '',
  ].filter(Boolean).join(' · ');
  filtered.hidden = !what;
  // with a search, the heading's count is of the filtered list ("2 of 4"); without, of all
  filtered.textContent = what ? `Showing ${what}${brief.query ? '' : ` (${list.length} of ${b.fix.length})`}` : '';
}

// the gains cards show the area the list is filtered to
const markGains = () => document.querySelectorAll('.gain-tile').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.gainArea === brief.area)));

// a filter or sort change: the list from its first page, and the panel's counts
function refreshList() {
  brief.limit = brief.size;
  renderFilters(brief.data);
  renderInsights(brief.data);
  markGains();
}

// the gains panel: the problem (the share of visits that hit one, as ten dots, and what the
// problems are), what fixing them is worth (visits, waiting, engagement), then a tile per impact
// area, biggest first (a tile filters the list)
const PROBLEM_WORDS = {
  clicks: 'clicks that do nothing or content never seen',
  speed: 'slow or jumpy pages',
  errors: 'script errors',
  redirects: 'redirects',
  missing: 'missing pages and files',
  files: 'failing files',
};
const listText = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0] || '');
// the headline: its figure (large) and the rest
function problemHeadline(share) {
  if (share >= 0.95) return { figure: 'Almost every', rest: 'visit runs into a problem' };
  if (share >= 0.15) return { figure: `${Math.round(share * 10)} in 10`, rest: 'visits run into a problem' };
  return { figure: pctSmall(share), rest: 'of visits run into a problem' };
}
const ENGAGEMENT_LINE = {
  lift: (e) => `Up to ${approx(e.extra)} more engaged visits${e.likely ? '' : ' (could be chance)'}`,
  none: () => 'No sign it lowers clicks',
  thin: () => 'Too little data for an engagement estimate',
};
function renderGains(b) {
  const g = areaGains(report, b.fix);
  const box = $('.gains');
  box.hidden = !g.areas.length;
  if (!g.areas.length) return;
  const tot = g.total;
  const head = problemHeadline(tot.share);
  // the bar at the top: the period, the views, the problem in short, the issues
  $('.app-bar-host').textContent = report.host;
  $('.app-bar-period').textContent = periodName();
  $('.app-bar-facts').innerHTML = [
    `<span>${approx(report.profile.views)} views</span>`,
    `<span class="app-bar-problem">${esc(head.figure)} ${esc(head.rest.replace('run into', 'hit').replace('runs into', 'hits'))}</span>`,
    `<span>${num(tot.issues)} ${tot.issues === 1 ? 'issue' : 'issues'}</span>`,
  ].join('');
  const tenths = Math.min(10, Math.round(tot.share * 10));
  const dots = $('.visit-dots');
  dots.hidden = !tenths;
  // a severity meter: red from half the visits, orange below
  dots.classList.toggle('is-serious', tot.share >= 0.5);
  dots.setAttribute('aria-label', `${tenths} in 10 visits`);
  dots.innerHTML = Array.from({ length: 10 }, (x, i) => `<span class="visit-dot${i < tenths ? ' is-hit' : ''}"></span>`).join('');
  $('.gains-headline').innerHTML = `<span class="gains-figure">${esc(head.figure)}</span> ${esc(head.rest)}`;
  $('.gains-sub').innerHTML = `<strong>${approx(tot.views)} visits a month</strong> (${pctSmall(tot.share)} of all) hit at least one of ${num(tot.issues)} ${tot.issues === 1 ? 'issue' : 'issues'}: ${esc(listText(g.areas.map((a) => PROBLEM_WORDS[a.key]).filter(Boolean)))}.`;
  const e = tot.engagement;
  const kpis = [
    { value: approx(tot.views), label: 'Visits a month free of these problems' },
    tot.waitingText ? { value: tot.waitingText, label: 'Visitor waiting saved a month' } : null,
    e.status === 'lift' ? { value: `Up to ${approx(e.extra)}`, label: `More engaged visits a month${e.likely ? '' : ' (could be chance)'}` } : null,
  ].filter(Boolean);
  $('.gains-kpis').innerHTML = kpis.map((k) => `<li class="gains-kpi"><strong class="gains-kpi-value">${esc(k.value)}</strong><span class="gains-kpi-label">${esc(k.label)}</span></li>`).join('');
  $('.gains-areas').innerHTML = g.areas.map((a, i) => {
    const ae = a.engagement;
    const line = ENGAGEMENT_LINE[ae.status] ? ENGAGEMENT_LINE[ae.status](ae) : '';
    const facts = [
      ...a.gains.map((x) => `<span class="gain-fact">${esc(x.charAt(0).toUpperCase() + x.slice(1))}</span>`),
      line ? `<span class="gain-fact gain-eng-${ae.status}${ae.status === 'lift' && !ae.likely ? ' is-hint' : ''}">${esc(line)}</span>` : '',
    ].filter(Boolean).join('');
    // the number and what it means on one line; the other gains as chips under it
    return `<li><button type="button" class="gain-tile area-${a.key}" data-gain-area="${a.key}" aria-pressed="${brief.area === a.key}">
      <span class="gain-name"><span class="gain-icon">${areaIcon(a.key)}</span>${esc(AREAS[a.key])}<small>${num(a.count)} ${a.count === 1 ? 'issue' : 'issues'}</small>${i === 0 && g.areas.length > 1 ? '<span class="gain-top">Biggest win</span>' : ''}</span>
      <span class="gain-line"><strong class="gain-value">${approx(a.views)}</strong> <span class="gain-label">${esc(a.label)} <span class="gain-share">· ${pctSmall(a.share)} of visits</span></span></span>
      ${facts ? `<span class="gain-facts">${facts}</span>` : ''}
    </button></li>`;
  }).join('');
  $('.gains-note').textContent = `Visits a month, each counted once even when several problems touch it. These are the most the fixes can give: every affected visit brought to the target. Engagement compares how often visits with the problems clicked something with other visits: a hint, not proof. Browser noise is left out.${g.note ? ` ${g.note}` : ''}`;
}

// the areas' carousel: an arrow on each side, shown only where there is more to see
const carTrack = $('.gains-areas');
const carPrev = $('.car-prev');
const carNext = $('.car-next');
function carArrows() {
  const max = carTrack.scrollWidth - carTrack.clientWidth;
  carPrev.hidden = carTrack.scrollLeft <= 4;
  carNext.hidden = carTrack.scrollLeft >= max - 4;
}
function slide(dir) {
  const first = carTrack.querySelector('li');
  if (!first) return;
  const gap = parseFloat(getComputedStyle(carTrack).columnGap) || 0;
  const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  carTrack.scrollBy({ left: dir * (first.offsetWidth + gap), behavior: smooth ? 'smooth' : 'auto' });
}
carPrev.addEventListener('click', () => slide(-1));
carNext.addEventListener('click', () => slide(1));
carTrack.addEventListener('scroll', carArrows, { passive: true });
new ResizeObserver(carArrows).observe(carTrack);

$('.gains-areas').addEventListener('click', (e) => {
  const card = e.target.closest('[data-gain-area]');
  if (!card || !brief.data) return;
  brief.area = brief.area === card.dataset.gainArea ? '' : card.dataset.gainArea;
  refreshList();
});

function renderBrief() {
  brief.data = buildInsights(report);
  renderSummary(brief.data);
  renderGains(brief.data);
  renderFilters(brief.data);
  renderInsights(brief.data);
}

$('.filters-panel').addEventListener('click', (e) => {
  if (!brief.data) return;
  const opt = e.target.closest('.fp-option');
  if (opt && !opt.disabled) {
    const [[key, value]] = Object.entries(opt.dataset);
    brief[key] = value;
    refreshList();
    return;
  }
  const size = e.target.closest('[data-size]');
  if (size) {
    brief.size = Number(size.dataset.size);
    refreshList();
  }
});
// one filter group open at a time
const fpGroups = [...document.querySelectorAll('.filters-panel details')];
fpGroups.forEach((d) => d.addEventListener('toggle', () => {
  if (d.open) fpGroups.forEach((o) => { if (o !== d) o.open = false; });
}));

// inside Experience Workspace (a frame), its own bar is above: no bar of ours
const inFrame = window.self !== window.top;
document.documentElement.classList.toggle('in-frame', inFrame);
// the bar at the top shows once the site summary has scrolled away
new IntersectionObserver(([entry]) => {
  document.body.classList.toggle('has-app-bar', !inFrame && !entry.isIntersecting && entry.boundingClientRect.top < 0 && !results.hidden);
}).observe($('.brief-head'));

const fixQ = $('#fix-q');
const fixClear = $('.fix-search-clear');
let searchTimer = 0;
function setQuery(value) {
  brief.query = value.trim();
  fixClear.hidden = !value;
  brief.limit = brief.size;
  if (brief.data) renderInsights(brief.data);
}
fixQ.addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => setQuery(fixQ.value), 150);
});
fixQ.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !fixQ.value) return;
  // Esc in the box clears it (and doesn't close anything else)
  e.stopPropagation();
  fixQ.value = '';
  setQuery('');
});
fixClear.addEventListener('click', () => {
  fixQ.value = '';
  setQuery('');
  fixQ.focus();
});

$('.hide-thin').addEventListener('change', (e) => {
  brief.hideThin = e.target.checked;
  if (brief.data) refreshList();
});
$('.sort-select').addEventListener('change', (e) => {
  brief.sort = e.target.value;
  if (brief.data) refreshList();
});
// "Clear all" in the panel, and "Clear filters" under the list
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-clear-filters]') || !brief.data) return;
  Object.assign(brief, FILTERS_DEFAULT);
  if (Object.values(segFilter).some(Boolean)) {
    segFilter = { device: '', type: '', locale: '' };
    handlers.applySegments();
  } else refreshList();
});
$('.insights-more').addEventListener('click', () => {
  brief.limit += brief.size;
  renderInsights(brief.data);
});

// the site's own icon before its name: its favicon, else other usual icon files; hidden if
// none loads (an image, so the site needn't allow the app to read it)
const siteLogo = $('.site-logo');
function showLogo(host) {
  if (siteLogo.dataset.host === host) return;
  siteLogo.dataset.host = host;
  siteLogo.hidden = true;
  $('.app-bar-logo').hidden = true;
  const sources = ['/favicon.ico', '/favicon.svg', '/apple-touch-icon.png', '/icons/favicon.svg']
    .map((path) => `https://${host}${path}`);
  let i = 0;
  siteLogo.onload = () => {
    siteLogo.hidden = false;
    // the same icon in the bar at the top
    $('.app-bar-logo').src = siteLogo.src;
    $('.app-bar-logo').hidden = false;
  };
  siteLogo.onerror = () => {
    i += 1;
    if (i < sources.length) siteLogo.src = sources[i];
    else siteLogo.removeAttribute('src');
  };
  [siteLogo.src] = sources;
}

function renderOverview() {
  $('.results-host').textContent = report.host;
  $('.site-period').textContent = periodName();
  showLogo(report.host);
  renderBrief();
}

function show(r, { keep = false } = {}) {
  report = r;
  showError('');
  results.hidden = false;
  if (!report.opportunities) report.opportunities = rank(report);
  report.leverage = leverage(report.opportunities, report.viewWeights);
  if (!keep) Object.assign(brief, FILTERS_DEFAULT);
  brief.limit = brief.size;
  handlers.renderSegments();
  renderOverview();
  if (!keep) results.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

/* ---------- running ---------- */

// the engine (engine.js) in a Web Worker, so a big site doesn't freeze the page; on the page itself
// where module workers aren't available
function engineClient() {
  try {
    const worker = new Worker(new URL('./scripts/worker.js', import.meta.url), { type: 'module' });
    let n = 0;
    const pending = new Map();
    worker.onmessage = ({ data }) => {
      const call = pending.get(data.id);
      if (!call) return;
      if (data.progress) {
        if (call.onProgress) call.onProgress(data.progress);
        return;
      }
      pending.delete(data.id);
      if (data.error) call.reject(new Error(data.error));
      else call.resolve(data.result);
    };
    worker.onerror = (e) => {
      pending.forEach((call) => call.reject(new Error(e.message || 'The analysis stopped.')));
      pending.clear();
    };
    const ask = (type, args, onProgress) => new Promise((resolve, reject) => {
      n += 1;
      pending.set(n, { resolve, reject, onProgress });
      worker.postMessage({ id: n, type, args });
    });
    return {
      load: (args, onProgress) => ask('load', args, onProgress),
      rules: (text) => ask('rules', { text }),
      analyze: (filter) => ask('analyze', { filter }),
    };
  } catch (e) {
    const engine = createEngine();
    return {
      load: (args, onProgress) => engine.load(args, onProgress),
      rules: async (text) => engine.setRules(text),
      analyze: async (filter) => engine.analyze(filter),
    };
  }
}
const client = engineClient();

/* ---------- segments: device, page type, locale ---------- */

let rulesText = DEFAULT_RULES;
// page-type rules edited in this session, per site: nothing is stored, they're gone with the page
const sessionRules = new Map();
const rulesFor = (host) => sessionRules.get(host) || DEFAULT_RULES;

const DIM_LABEL = { device: 'devices', type: 'page types', locale: 'locales' };
handlers.renderSegments = () => {};

function renderSegments() {
  const seg = report.segments;
  if (!seg) return;
  document.querySelectorAll('.segment-bar select').forEach((sel) => {
    const { dim } = sel.dataset;
    const counts = seg.counts[dim];
    const total = Object.values(counts).reduce((t, v) => t + v, 0);
    const order = (a, b) => (dim === 'device'
      ? DEVICES.indexOf(a) - DEVICES.indexOf(b) : counts[b] - counts[a]);
    const keys = Object.keys(counts).sort(order);
    sel.innerHTML = `<option value="">All ${DIM_LABEL[dim]} (${compact(total)})</option>${keys.map((k) => `<option value="${esc(k)}"${segFilter[dim] === k ? ' selected' : ''}>${esc(k)} (${compact(counts[k])})</option>`).join('')}`;
    sel.classList.toggle('is-filtered', !!segFilter[dim]);
  });
  $('[data-reset-seg]').hidden = !Object.values(segFilter).some(Boolean);
}

// a segment change: analyse that segment (no reload), keeping the tab and the Top view
async function applySegments() {
  if (!report) return;
  const { host, domain } = report;
  setProgress('Analysing this segment…', 0.5);
  try {
    const r = await client.analyze(segFilter);
    r.domain = domain;
    r.host = host;
    show(r, { keep: true });
  } catch (err) {
    showError(err.message);
  } finally {
    progress.hidden = true;
  }
}

document.querySelectorAll('.segment-bar select').forEach((sel) => sel.addEventListener('change', () => {
  segFilter = { ...segFilter, [sel.dataset.dim]: sel.value };
  applySegments();
}));
handlers.renderSegments = renderSegments;
handlers.applySegments = applySegments;
$('[data-reset-seg]').addEventListener('click', () => {
  segFilter = { device: '', type: '', locale: '' };
  applySegments();
});

// the page-type rules editor
const rulesDialog = $('.rules-dialog');
$('[data-edit-types]').addEventListener('click', () => {
  $('.rules-text').value = rulesText;
  $('.rules-invalid').hidden = true;
  rulesDialog.showModal();
  $('.rules-text').focus();
});
$('[data-rules-default]').addEventListener('click', () => { $('.rules-text').value = DEFAULT_RULES; });
$('[data-rules-cancel]').addEventListener('click', () => rulesDialog.close());
$('[data-rules-apply]').addEventListener('click', async () => {
  const text = $('.rules-text').value;
  const { invalid } = parseRules(text);
  if (invalid.length) {
    $('.rules-invalid').hidden = false;
    $('.rules-invalid').textContent = `These lines aren't "Type: pattern" with a valid regular expression: ${invalid.join(' · ')}`;
    return;
  }
  rulesText = text;
  if (report) sessionRules.set(report.host, text);
  rulesDialog.close();
  await client.rules(text);
  segFilter = { ...segFilter, type: '' };
  applySegments();
});

// a new run starts from a clean page: no results or messages from the last one
function clearResults() {
  report = null;
  results.hidden = true;
  ['.insights', '.site-facts', '.area-list', '.prio-list', '.gains-areas']
    .forEach((sel) => { $(sel).innerHTML = ''; });
  if ($('.err-dialog').open) $('.err-dialog').close();
  showError('');
}

// after a run the form hides: the site summary shows the site and period, and Edit opens it
function setCompact(on) {
  form.hidden = on;
}
$('[data-edit-setup]').addEventListener('click', () => {
  setCompact(false);
  form.scrollIntoView({ block: 'nearest' });
  focusOn($('#site'));
});

// a problem with what was typed in a field
const fieldProblem = (field, message) => Object.assign(new Error(message), { field });
// shows (or, without a message, clears) a field's problem: on Experience Workspace's field its own
// error (and, for screen readers, the invalid state and the message on the field); false for a
// plain field, whose message goes above the results
function markField(id, message) {
  const el = $(`#${id}`);
  if (!el) return false;
  // set, not removed, when cleared: an sl- field copies its attributes to what it holds, but
  // doesn't take one away
  el.setAttribute('aria-invalid', message ? 'true' : 'false');
  el.setAttribute('aria-description', message || '');
  if (!el.tagName.startsWith('SL-')) return false;
  el.error = message || '';
  return true;
}
form.addEventListener('input', (e) => {
  const id = e.target && e.target.id;
  if (id && $(`#${id}`) && $(`#${id}`).getAttribute('aria-invalid') === 'true') markField(id, '');
});

let runs = 0;

async function run() {
  runs += 1;
  const id = runs;
  let active = true;
  // requests of a run that has ended may still answer: they must not touch the page
  const step = (text, share) => { if (active && id === runs) setProgress(text, share); };
  const button = form.querySelector('[type="submit"]');
  button.disabled = true;
  clearResults();
  setProgress('Starting…', 0);
  try {
    markField('site', '');
    markField('key', '');
    const value = fieldValue('site');
    if (!value) throw fieldProblem('site', 'Enter the site\'s domain, e.g. www.example.com.');
    let host = '';
    try {
      ({ host } = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`));
    } catch (e) {
      host = '';
    }
    if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(host)) throw fieldProblem('site', 'That isn\'t a domain: type it like www.example.com.');
    if (!fieldValue('key')) throw fieldProblem('key', 'Enter your site\'s domain key: the same one you use in OpTel Explorer.');
    rulesText = rulesFor(host);
    const loaded = await client.load({
      host, domainKey: fieldValue('key'), days: Number(fieldValue('days')), rulesText,
    }, ({ done, total }) => step(`Reading Operational Telemetry data: day ${done} of ${total}`, (done / total) * 0.8));
    if (!loaded.samples) {
      throw new Error(loaded.loaded
        ? `The Operational Telemetry data has ${loaded.loaded} samples, but none for pages on ${host}${loaded.seenHosts.length ? ` (they're on ${loaded.seenHosts.slice(0, 3).join(', ')})` : ''}. Check the domain.`
        : `No Operational Telemetry data for ${host} (or ${host.startsWith('www.') ? host.slice(4) : `www.${host}`}) ${periodWords()}. Check the domain and the period.`);
    }
    step('Finding opportunities…', 0.85);
    // a new run starts with all visitors
    segFilter = { device: '', type: '', locale: '' };
    const r = await client.analyze(segFilter);
    r.domain = loaded.domain;
    show(r);
    setCompact(true);
  } finally {
    active = false;
    if (id === runs) {
      button.disabled = false;
      progress.hidden = true;
    }
  }
}

// a run that fails shows only its message, never a half-drawn result; a field's problem shows on
// the field (Experience Workspace's way: red, the message under it) and the field takes the focus,
// any other problem above the results, the focus back on Find opportunities. A branch--site--org
// aem.page or aem.live address gets a hint: the data is usually under the live domain
const PREVIEW_HOST = /--[a-z0-9-]+\.(aem|hlx)\.(page|live)$/i;
const failed = (err) => {
  results.hidden = true;
  if (err.field) {
    const el = $(`#${err.field}`);
    if (!markField(err.field, err.message)) showError(err.message);
    focusOn(el);
    return;
  }
  const host = (() => {
    try { return new URL(`https://${fieldValue('site').replace(/^https?:\/\//i, '')}`).host; } catch (e) { return ''; }
  })();
  showError(`${err.message}${PREVIEW_HOST.test(host) ? ' This is an aem.page or aem.live address: Operational Telemetry usually has the data under the live domain visitors use.' : ''}`);
  focusOn($('.find'));
};
form.addEventListener('submit', (e) => {
  e.preventDefault();
  run().catch(failed);
});

/* ---------- actions ---------- */

/* ---------- an error in detail (popup) ---------- */

const errDialog = $('.err-dialog');
const KIND_NAME = { site: 'The site\'s code', 'third-party': 'Third-party script', noise: 'Browser or network' };
// what the popup shows: { insight } and / or { error } (a JavaScript error finding)
let popupShown = null;
const setFoot = (label) => {
  $('.err-foot', errDialog).innerHTML = `${label ? `<button type="button" class="btn btn-ai" data-popup-act>${esc(label)}</button>` : ''}
    <button type="button" class="btn" data-err-close>Close</button>`;
};

// "If you fix this", in two columns: the measured gains, and the engagement estimate (a
// comparison, not proof); the gains alone take the width
function valueHtml(v) {
  if (!v || !v.gains.length) return '';
  const e = v.engagement;
  let eng = '';
  if (e.status === 'lift' || e.status === 'none') {
    eng = `<ul class="err-bars value-bars">
        <li><span>With the problem</span>${bar(e.with, 'meter-bad')}<strong>${pct(e.with)}</strong></li>
        <li><span>Without it</span>${bar(e.without, 'meter-good')}<strong>${pct(e.without)}</strong></li>
      </ul>`;
  }
  const badge = e.status === 'lift'
    ? `<span class="pill ${e.likely ? 'pill-good' : 'pill-warn'}">${e.likely ? 'Likely real (95% confidence)' : 'Could be chance: treat it as a hint'}</span>`
    : '';
  return `<section class="value-box" aria-labelledby="value-title">
    <h3 id="value-title">If you fix this</h3>
    <div class="value-cols${e.text ? ' has-eng' : ''}">
    <ul class="value-gains">${v.gains.map((g) => `<li><strong>${esc(g.value)}</strong><span>${esc(g.label)}</span></li>`).join('')}</ul>
    ${e.text ? `<div class="value-eng">
      <h4>Engagement <small>(estimate: visits that clicked something)</small></h4>
      ${eng}
      <p>${esc(e.text)} ${badge}</p>
      ${e.status === 'lift' || e.status === 'none' ? '<p class="why">A comparison, not proof: these visits may differ in other ways (device, where they came from). After the fix, a new run shows the real change.</p>' : ''}
    </div>` : ''}
    </div>
    ${v.note ? `<p class="why">${esc(v.note)}</p>` : ''}
  </section>`;
}

function openError(o) {
  const e = o.error;
  const loc = e.location;
  $('.err-eyebrow', errDialog).textContent = `${e.explanation.type} · ${KIND_NAME[e.kind] || e.kind} · ${PRIORITY[o.priority]} priority`;
  $('#err-title').textContent = e.message || e.source || 'An error without a message';
  const where = loc
    ? `${loc.fn ? `<code>${esc(loc.fn)}</code> in ` : ''}${loc.inline
      ? `an inline script in the page HTML (line ${loc.line}, column ${loc.col}): an embed, a tag snippet or head.html`
      : `<a href="${esc(loc.url)}" target="_blank" rel="noopener"><code>${esc(loc.path)}</code></a>, line ${loc.line}, column ${loc.col}`}`
    : `not recorded <small>(the browser gives no file or line for ${e.source && /rejection/i.test(e.source) ? 'a promise that fails with nothing to catch it' : 'this error'}${e.clues ? '; see the clues below' : ''})</small>`;
  const errDays = fillDays(e.daily);
  const c = e.clues;
  const sec = (ms) => `${(Math.round(ms / 100) / 10).toLocaleString('en')} s`;
  const clueRows = c ? [
    c.timing ? `<li><strong>When:</strong> about ${sec(c.timing.median)} after the page starts (half of them between ${sec(c.timing.p25)} and ${sec(c.timing.p75)}), ${esc(c.timing.phase)}.</li>` : '',
    c.failed.length ? `<li><strong>Failed in the same visits:</strong> ${c.failed.map((f) => `<code>${esc(f.url.replace(/^https?:\/\/[^/]+/, ''))}</code> (${f.status || 'no answer'}, ${pct(f.share)} of them)`).join(', ')}. A fetch that fails like this, with nothing to catch it, gives exactly this error.</li>` : '',
    c.blocks.length ? `<li><strong>Blocks those visits had:</strong> ${c.blocks.map((b) => `<code>${esc(b.block)}</code> (${pct(b.share)}${b.others === null ? '' : ` of them, against ${pct(b.others)} of other visits to the same pages`})`).join(', ')}. Its code (blocks/&lt;name&gt;/) is the first place to look.</li>` : '',
  ].filter(Boolean) : [];
  const cluesHtml = clueRows.length ? `<section class="err-clues">
      <h3>Clues to find it</h3>
      <ul>${clueRows.join('')}</ul>
    </section>` : '';
  $('.err-body', errDialog).innerHTML = `
    <dl class="err-facts">
      <div><dt>Where</dt><dd>${where}</dd></div>
      <div><dt>Views</dt><dd>~${num(e.views)} ${periodWords()} <small>(${(e.share * 100).toFixed(1)}% of all, ${samplesWords(e.samples)}, ${e.confidence} confidence)</small></dd></div>
      ${lastSeenHtml(e.first, e.last)}
    </dl>
    <div class="err-explain">
      <section><h3>What it means</h3><p>${esc(e.explanation.what)}</p></section>
      <section><h3>Likely cause</h3><p>${esc(e.explanation.cause)}</p></section>
      <section><h3>How to fix</h3><p>${esc(e.hint)}</p></section>
    </div>
    ${valueHtml(valueOf(report, { type: 'errors', ids: o.ids || [], affected: e.views }))}
    ${cluesHtml}
    <div class="err-grid">
      <section>
        <h3>Browsers</h3>
        <ul class="err-bars">${e.browsers.slice(0, 6).map((x) => `<li><span>${esc(x.browser)}</span>${bar(x.share)}<strong>${pct(x.share)}</strong></li>`).join('')}</ul>
      </section>
      <section>
        <h3>${dailyTitle(errDays, 'Views with this error')}</h3>
        ${dailyHtml(errDays, 'Views with this error')}
      </section>
    </div>
    ${e.variants && e.variants.length > 1 ? `<section>
      <h3>${e.variants.length} variants of one problem</h3>
      <p class="why">Different browsers word the same error differently, and the same problem can show in several places; these are grouped as one root cause.</p>
      <div class="table-wrap"><table class="table"><thead><tr><th>Message</th><th>Where</th><th>Browsers</th><th class="num">Views</th><th class="num">Pages</th></tr></thead>
      <tbody>${e.variants.slice(0, 15).map((v) => `<tr><td><code>${esc(v.message)}</code></td><td>${esc(v.where || '–')}</td><td>${esc(v.browsers.join(', '))}</td><td class="num">${num(v.views)}</td><td class="num">${v.pages}</td></tr>`).join('')}</tbody></table></div>
    </section>` : ''}
    <section>
      <h3>Pages where it happens</h3>
      <div class="table-wrap"><table class="table"><thead><tr><th>Page</th><th class="num">Views with the error</th><th class="num">Of the page's views</th></tr></thead>
      <tbody>${e.pages.slice(0, 20).map((p) => `<tr><td><code>${esc(p.page)}</code></td><td class="num">${num(p.views)}</td><td class="num">${pct(p.share)}</td></tr>`).join('')}</tbody></table></div>
      ${e.pages.length > 20 ? `<p class="why">and ${e.pages.length - 20} more pages</p>` : ''}
    </section>`;
  popupShown = { error: o };
  errDialog.classList.remove('is-insight');
  setFoot('Copy fix prompt for a coding agent');
  if (!errDialog.open) errDialog.showModal();
  // every time: from the top, with focus on the error's title
  $('.err-body', errDialog).scrollTop = 0;
  const title = $('#err-title');
  title.tabIndex = -1;
  title.focus();
}

/* ---------- any insight in detail: the same popup ---------- */

const POPUP_ACTIONS = {
  code: 'Copy fix prompt for a coding agent',
  block: 'Copy fix prompt for the block',
  coworker: 'Ask Coworker',
  missing: 'Ask Coworker',
};
// `code` in a sentence as code
const withCode = (t) => esc(t).replace(/`([^`]+)`/g, '<code>$1</code>');

function tableHtml(t) {
  const cls = (i) => (t.num && t.num[i] ? ' class="num"' : '');
  return `<section>
    <h3>${esc(t.title)}</h3>${t.note ? `<p class="why">${esc(t.note)}</p>` : ''}
    <div class="table-wrap"><table class="table"><thead><tr>${t.head.map((h, i) => `<th${cls(i)}>${esc(h)}</th>`).join('')}</tr></thead>
    <tbody>${t.rows.slice(0, 20).map((r, ri) => `<tr>${r.map((c, i) => {
    const tone = t.tone && t.tone[ri] && t.tone[ri][i] ? ` r-${t.tone[ri][i]}` : '';
    const text = t.code && t.code.includes(i) && c !== '–' ? `<code>${esc(c)}</code>` : esc(c);
    return `<td class="${t.num && t.num[i] ? 'num' : ''}${tone}">${text}</td>`;
  }).join('')}</tr>`).join('')}</tbody></table></div>
    ${t.rows.length > 20 ? `<p class="why">and ${t.rows.length - 20} more</p>` : ''}
  </section>`;
}

function renderInsightPopup(x) {
  const first = report.opportunities[x.members[0]];
  // a JavaScript error: its own popup, with the variants and the location
  if (x.type === 'errors' && first.error) {
    openError(first);
    return;
  }
  const d = insightDetail(report, x);
  popupShown = { insight: x };
  // an insight's title is a sentence, an error's a message (in code type)
  errDialog.classList.add('is-insight');
  $('.err-eyebrow', errDialog).textContent = d.eyebrow;
  $('#err-title').textContent = x.title;
  const samples = new Set(x.ids).size;
  // the browsers only where they can be the cause (speed, errors, files); a redirect, a click or a
  // missing address is the same in every browser
  const showBrowsers = d.browsers.length > 0 && !['redirects', 'blocks', '404s'].includes(x.type);
  $('.err-body', errDialog).innerHTML = `
    <dl class="err-facts">
      ${d.where ? `<div><dt>Where</dt><dd>${withCode(d.where)}</dd></div>` : ''}
      <div><dt>Views</dt><dd>~${num(x.affected)} ${periodWords()} <small>(${(x.share * 100).toFixed(1)}% of all, ${samplesWords(samples)}${x.confidence === 'low' ? ', few: treat it as a hint' : ''})</small></dd></div>
      ${d.seen ? lastSeenHtml(d.seen.first, d.seen.last) : ''}
    </dl>
    <div class="err-explain">
      <section><h3>What it means</h3><p>${withCode(d.means)}</p></section>
      <section><h3>Likely cause</h3><p>${withCode(d.cause || 'See the readings below.')}</p></section>
      <section><h3>How to fix</h3><p><strong>${esc(x.next)}.</strong> ${withCode(d.fix)}</p></section>
    </div>
    ${valueHtml(valueOf(report, x))}
    ${d.daily.length ? `<div class="err-grid${showBrowsers ? '' : ' is-single'}">
      ${showBrowsers ? `<section>
        <h3>Browsers</h3>
        <ul class="err-bars">${d.browsers.slice(0, 6).map((y) => `<li><span>${esc(y.browser)}</span>${bar(y.share)}<strong>${pct(y.share)}</strong></li>`).join('')}</ul>
      </section>` : ''}
      <section>
        <h3>${dailyTitle(d.daily, 'Views affected')}</h3>
        ${dailyHtml(d.daily, 'Views affected')}
      </section>
    </div>` : ''}
    ${d.note ? `<p class="why">${esc(d.note)}</p>` : ''}
    ${d.tables.map(tableHtml).join('')}
    ${d.pages.length ? tableHtml({
    title: x.type === 'files' ? 'Pages that load this file' : 'Pages where it happens',
    head: ['Page', 'Views affected', 'Of the page\'s views'],
    num: [false, true, true],
    code: [0],
    rows: d.pages.map((p) => [p.page, num(p.views), p.share === null || p.share === undefined ? '–' : pct(p.share)]),
  }) : ''}`;
  const a = x.action || {};
  setFoot(POPUP_ACTIONS[a.type] || '');
  if (!errDialog.open) errDialog.showModal();
  $('.err-body', errDialog).scrollTop = 0;
  const title = $('#err-title');
  title.tabIndex = -1;
  title.focus();
}

// copying in a frame: browsers can refuse the clipboard to a page framed by another site
// (Experience Workspace frames the app); then the old copy command, then the text to copy by hand
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) { /* refused: try the old way */ }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  errDialog.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
  area.remove();
  return ok;
}
// the prompt in the popup, selected, to copy with Ctrl+C (Cmd+C on a Mac)
function showCopyFallback(text) {
  const body = $('.err-body', errDialog);
  let box = $('.copy-fallback', body);
  if (!box) {
    box = document.createElement('section');
    box.className = 'copy-fallback';
    box.innerHTML = '<h3>Copy it by hand</h3><p class="why">This browser doesn\'t let the app copy here: the text is selected, press Ctrl+C (Cmd+C on a Mac).</p><textarea readonly rows="8" aria-label="The text to copy"></textarea>';
    body.prepend(box);
  }
  const area = $('textarea', box);
  area.value = text;
  body.scrollTop = 0;
  area.focus();
  area.select();
}

errDialog.addEventListener('click', async (e) => {
  if (e.target === errDialog || e.target.closest('.err-close, [data-err-close]')) {
    errDialog.close();
    return;
  }
  const act = e.target.closest('[data-popup-act]');
  if (!act || !popupShown) return;
  const x = popupShown.insight;
  const a = (x && x.action) || {};
  let text;
  if (popupShown.error) text = codePrompt(report, popupShown.error);
  else if (a.type === 'block' && a.health) text = blockPrompt(report, a.health);
  else if (a.type === 'missing') text = missingPrompt(report.host, report.opportunities[a.index]);
  else if (a.type === 'coworker') text = opportunityPrompt(report, report.opportunities[a.index]);
  else text = codePrompt(report, report.opportunities[a.index ?? x.members[0]]);
  if (!(await copyText(text))) {
    showCopyFallback(text);
    return;
  }
  let done = 'Copied: paste it in your coding agent';
  if (['coworker', 'missing'].includes(a.type) && !popupShown.error) done = 'Copied: paste it in the Coworker panel';
  flash(act, done);
});

// a popup opens at once with a loader, then fills in (its charts and tables take a moment)
function openInsight(x) {
  errDialog.classList.add('is-insight');
  $('.err-eyebrow', errDialog).textContent = '';
  $('#err-title').textContent = x.title;
  $('.err-body', errDialog).innerHTML = '<div class="popup-loading" role="status"><span class="spinner" aria-hidden="true"></span>Loading the details…</div>';
  setFoot('');
  if (!errDialog.open) errDialog.showModal();
  requestAnimationFrame(() => setTimeout(() => {
    if (errDialog.open) renderInsightPopup(x);
  }, 0));
}

$('.insights').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-insight]');
  if (!btn || !brief.data) return;
  const x = brief.data.fix.find((i) => i.key === btn.dataset.insight);
  if (x) openInsight(x);
});

/* ---------- start ---------- */

// no deep links: the domain key never goes in this page's address, so a run always starts from
// the form

// the companion OpTel Explorer, opened on the site, period and key entered (its links carry
// them by design: share them only with people who may see the data). A week, a month and a year
// are its own views; other periods are a custom range ending yesterday
const EXPLORER = 'https://tools.aem.live/tools/optel/oversight/explorer.html';
function explorerHref() {
  const raw = fieldValue('site');
  let domain = '';
  try { domain = raw ? new URL(/^https?:\/\//.test(raw) ? raw : `https://${raw}`).host : ''; } catch (e) { domain = ''; }
  if (!domain) return EXPLORER;
  const url = new URL(EXPLORER);
  url.searchParams.set('domain', domain);
  const days = Number(fieldValue('days'));
  const named = { 7: 'week', 30: 'month', 365: 'year' }[days];
  if (named) url.searchParams.set('view', named);
  else {
    const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
    url.searchParams.set('view', 'custom');
    url.searchParams.set('startDate', day(days));
    url.searchParams.set('endDate', day(1));
  }
  if (fieldValue('key')) url.searchParams.set('domainkey', fieldValue('key'));
  return url.href;
}
const updateExplorer = () => document.querySelectorAll('.explorer-link').forEach((a) => { a.href = explorerHref(); });
form.addEventListener('input', updateExplorer);
form.addEventListener('change', updateExplorer);
updateExplorer();
