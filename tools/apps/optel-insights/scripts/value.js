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
 * OpTel Insights, the value of a fix: what changes for visitors if a finding is fixed.
 *
 * Measured gains come straight from the data: the visits that no longer hit the problem, the
 * time each slow visit would save (down to the "good" target) and the share of fast visits across
 * the site. The engagement estimate compares how often visits with the problem clicked something
 * with similar visits without it. That is a comparison, not proof: the visits can differ in other
 * ways. Operational Telemetry has no visitor or session id, so nothing here is about retention.
 */
import { isBot, viewKey, pageOf } from './optel.js';
import { METRICS, readings, format } from './speed.js';
import { parseRedirect } from './reliability.js';

// fewest samples on each side for an engagement estimate
export const MIN_SAMPLES = 10;
// no estimate when the problem is on this share of its pages' views or more: the few views without
// it are unusual ones (e.g. visitors who left before the page's script ran), not a fair comparison
export const MAX_COVERAGE = 0.9;
// the share of its pages' sampled views that have the problem
function coverageOf(affected, facts) {
  const pages = new Set([...affected].map((k) => facts[k].p));
  const onPages = Object.values(facts).filter((f) => pages.has(f.p)).length;
  return onPages ? affected.size / onPages : 0;
}

/**
 * One small record per page view, for the value of a fix: { p: page, c: 1 if it clicked
 * something, l/s/i/t: LCP, CLS, INP and TTFB readings, r: redirect time in ms }. Missing
 * fields are left out.
 */
export function viewFacts(bundles) {
  const out = {};
  bundles.filter((b) => !isBot(b)).forEach((b) => {
    const f = { p: pageOf(b.url) };
    if (b.events.some((e) => e.checkpoint === 'click')) f.c = 1;
    const r = readings(b);
    if (r.lcp) f.l = Math.round(r.lcp.value);
    if (r.cls) f.s = Math.round(r.cls.value * 1000) / 1000;
    if (r.inp) f.i = Math.round(r.inp.value);
    if (r.ttfb) f.t = Math.round(r.ttfb.value);
    const red = b.events.filter((e) => e.checkpoint === 'redirect').map((e) => parseRedirect(e.target)).find(Boolean);
    if (red) f.r = red.ms;
    out[viewKey(b)] = f;
  });
  return out;
}

const FIELD = {
  lcp: 'l', cls: 's', inp: 'i', ttfb: 't',
};
const num = (n) => Math.round(n).toLocaleString('en');
const pct = (x) => `${Math.round(x * 100)}%`;

// days in the period (both ends included)
function daysIn(profile) {
  if (!profile || !profile.from || !profile.to) return 30;
  return Math.max(1, Math.round((new Date(profile.to) - new Date(profile.from)) / 86400000) + 1);
}

// "3.2 hours", "45 minutes"
function duration(ms) {
  const minutes = ms / 60000;
  if (minutes >= 600) return `${Math.round(minutes / 60).toLocaleString('en')} hours`;
  if (minutes >= 90) return `${(minutes / 60).toFixed(1)} hours`;
  return `${Math.max(1, Math.round(minutes))} ${Math.round(minutes) === 1 ? 'minute' : 'minutes'}`;
}

// weighted click rate and the raw counts behind it
function clicks(keys, facts, weights) {
  let w = 0;
  let wc = 0;
  let k = 0;
  keys.forEach((key) => {
    const f = facts[key];
    const v = weights[key] || 0;
    w += v;
    if (f.c) {
      wc += v;
      k += 1;
    }
  });
  return {
    n: keys.length, k, views: w, rate: w ? wc / w : 0,
  };
}

// the visits to compare against: like the affected ones, but without the problem
function baselineOf(type, kind, affected, facts) {
  const keys = Object.keys(facts).filter((k) => !affected.has(k));
  if (type === 'speed' || type === 'ttfb') {
    const field = FIELD[kind];
    const good = (k) => facts[k][field] !== undefined && facts[k][field] <= METRICS[kind].good;
    if (type === 'ttfb') return { keys: keys.filter(good), label: 'visits with a fast server response' };
    const pages = new Set([...affected].map((k) => facts[k].p));
    return { keys: keys.filter((k) => pages.has(facts[k].p) && good(k)), label: `visits to the same ${pages.size === 1 ? 'page' : 'pages'} that ${kind === 'cls' ? 'stayed stable' : 'were fast'}` };
  }
  const pages = new Set([...affected].map((k) => facts[k].p));
  const same = keys.filter((k) => pages.has(facts[k].p) && !(type === 'redirects' && facts[k].r !== undefined));
  if (same.length >= MIN_SAMPLES) return { keys: same, label: `other visits to the same ${pages.size === 1 ? 'page' : 'pages'}` };
  return { keys, label: 'visits to the rest of the site' };
}

// a two-proportion z-test on the samples (each stands for about the same number of views): is
// the lower click rate of `a` likely real, at 95% confidence?
function likely(a, b) {
  const p = (a.k + b.k) / (a.n + b.n);
  const se = Math.sqrt(p * (1 - p) * (1 / a.n + 1 / b.n));
  return se ? (b.k / b.n - a.k / a.n) / se >= 1.96 : false;
}

// why there is no engagement estimate for a type, if there is none
const NO_LIFT = {
  '404s': 'Not estimated for missing pages: there is no working version of the page to compare with.',
  blocks: 'Not estimated for clicks and reach: these visits are picked by what they clicked or scrolled to, so their click rate says nothing new.',
  noise: 'Not estimated: these errors come from browsers and networks, not from something the site can fix.',
};

/**
 * The engagement estimate: how often visits with the problem clicked something, against
 * similar visits without it. { status: 'lift' | 'none' | 'thin' | 'n/a', text, ... }
 */
function engagement(x, facts, weights, perMonth) {
  // not estimated for these types: nothing to show (the reasons stay in NO_LIFT, for the code)
  if (NO_LIFT[x.type] || !facts) return { status: 'n/a', text: '' };
  const affected = new Set(x.ids.filter((k) => facts[k]));
  if (affected.size && coverageOf(affected, facts) >= MAX_COVERAGE) return { status: 'n/a', text: '' };
  const base = baselineOf(x.type, x.kind, affected, facts);
  const a = clicks([...affected], facts, weights);
  const b = clicks(base.keys, facts, weights);
  const out = {
    with: a.rate, without: b.rate, label: base.label, samples: [a.n, b.n],
  };
  if (a.n < MIN_SAMPLES || b.n < MIN_SAMPLES) {
    return {
      ...out,
      status: 'thin',
      text: `Not enough data to estimate: it needs ${MIN_SAMPLES} or more sampled visits with the problem and without it (there are ${a.n} and ${b.n}).`,
    };
  }
  if (b.rate - a.rate < 0.01) {
    return {
      ...out,
      status: 'none',
      text: `No sign that it lowers engagement: ${pct(a.rate)} of these visits clicked something, and ${pct(b.rate)} of ${base.label}.`,
    };
  }
  const extra = (b.rate - a.rate) * a.views * perMonth;
  return {
    ...out,
    status: 'lift',
    likely: likely(a, b),
    extra,
    relative: a.rate ? b.rate / a.rate - 1 : null,
    text: `${pct(a.rate)} of visits with the problem clicked something, against ${pct(b.rate)} of ${base.label}. If fixed visits behaved like those, that would be up to ~${num(extra)} more engaged visits a month${a.rate ? ` (+${pct(b.rate / a.rate - 1)})` : ''}.`,
  };
}

// the site's share of visits with a good reading of a metric, now and with these visits fixed
function siteShare(kind, affected, facts, weights) {
  const field = FIELD[kind];
  let total = 0;
  let good = 0;
  let gained = 0;
  Object.entries(facts).forEach(([k, f]) => {
    if (f[field] === undefined) return;
    const w = weights[k] || 0;
    total += w;
    if (f[field] <= METRICS[kind].good) good += w;
    else if (affected.has(k)) gained += w;
  });
  return total ? { now: good / total, after: (good + gained) / total } : null;
}

const SITE_LABEL = {
  lcp: 'of visits across the site load fast',
  cls: 'of visits across the site stay stable',
  inp: 'of visits across the site respond fast to taps',
  ttfb: 'of visits get a fast server response',
};

/**
 * What fixing an insight is worth: { gains: [{ value, label }], engagement, note }.
 * `x`: { type, kind, ids, affected } (an insight, or an error's finding with type 'errors').
 */
export default function valueOf(report, x) {
  const facts = report.viewFacts;
  const weights = report.viewWeights || {};
  const days = daysIn(report.profile);
  const perMonth = 30 / days;
  const ids = [...new Set(x.ids || [])];
  // the views affected: as the popup's Views line says, else from the page views
  const views = x.affected ?? ids.reduce((t, k) => t + (weights[k] || 0), 0);
  const monthly = views * perMonth;
  const gains = [];
  const visits = (label) => gains.push({ value: `~${num(monthly)}`, label });

  // an insight's kind is its first finding's (an LCP, a dead click…)
  const first = x.members && report.opportunities ? report.opportunities[x.members[0]] : null;
  const kind = x.type === 'ttfb' ? 'ttfb' : x.kind || (first && first.kind);
  if ((x.type === 'speed' || x.type === 'ttfb') && facts) {
    const field = FIELD[kind];
    const slow = ids.filter((k) => facts[k] && facts[k][field] > METRICS[kind].good);
    const slowViews = slow.reduce((t, k) => t + (weights[k] || 0), 0);
    visits({
      lcp: 'visits a month would load fast instead of slowly',
      cls: 'visits a month without the page jumping',
      inp: 'visits a month where taps respond fast',
      ttfb: 'visits a month with a fast server response',
    }[kind]);
    if (kind !== 'cls' && slowViews) {
      const over = (k) => (facts[k][field] - METRICS[kind].good) * (weights[k] || 0);
      const saved = slow.reduce((t, k) => t + over(k), 0);
      gains.push({ value: format(kind, saved / slowViews), label: `faster for each slow visit, on average (down to the ${format(kind, METRICS[kind].good)} target)` });
      gains.push({ value: duration(saved * perMonth), label: `of visitors' ${kind === 'inp' ? 'waiting after taps' : 'waiting'} saved a month` });
    }
    const share = siteShare(kind, new Set(slow), facts, weights);
    if (share && share.after - share.now >= 0.005) gains.push({ value: `${pct(share.now)} → ${pct(share.after)}`, label: SITE_LABEL[kind] });
  } else if (x.type === 'redirects') {
    visits('visits a month would reach the page directly');
    const timed = facts ? ids.filter((k) => facts[k] && facts[k].r) : [];
    const tv = timed.reduce((t, k) => t + (weights[k] || 0), 0);
    if (tv) {
      const saved = timed.reduce((t, k) => t + facts[k].r * (weights[k] || 0), 0);
      gains.push({ value: format('ttfb', saved / tv), label: 'saved on each redirected visit, on average' });
      gains.push({ value: duration(saved * perMonth), label: 'of visitors\' waiting saved a month' });
    }
  } else if (x.type === '404s') visits('visits a month would reach a working page instead of a dead end');
  else if (x.type === 'files') visits('visits a month would load without the failing file');
  else if (x.type === 'errors') visits('visits a month without this error');
  else if (x.type === 'noise') visits('visits a month see these errors (mostly outside the site\'s control)');
  else if (kind === 'reach') visits('more visits a month could see the block, if it moved up');
  else if (kind === 'top-block') visits('visits a month would see a clear call to action first');
  else visits('visits a month where the click would work');

  return {
    gains,
    engagement: engagement({ ...x, ids, kind }, facts, weights, perMonth),
    note: days < 28 ? `A month is estimated from ${days} ${days === 1 ? 'day' : 'days'} of data.` : '',
  };
}

/* ---------- the overall gains, per impact area ---------- */

// what the visits of each area would get; engagement only where the comparison is fair
const AREA_VISITS = {
  speed: 'visits a month would load fast and stay stable',
  errors: 'visits a month without a script error',
  missing: 'visits a month without a missing page or file',
  files: 'visits a month would load all their files',
  redirects: 'visits a month would arrive directly',
  clicks: 'visits a month where clicks work and blocks are seen',
};
const LIFT_AREAS = new Set(['speed', 'errors', 'files', 'redirects']);

// an area's engagement: its visits against other visits to the same pages (for speed, with a
// reading), else the rest of the site
function areaEngagement(key, affected, facts, weights, perMonth) {
  if ((key !== 'all' && !LIFT_AREAS.has(key)) || !facts) return { status: 'n/a' };
  if (affected.size && coverageOf(affected, facts) >= MAX_COVERAGE) return { status: 'n/a' };
  const keys = Object.keys(facts).filter((k) => !affected.has(k)
    && (key !== 'speed' || facts[k].l !== undefined || facts[k].i !== undefined));
  const pages = new Set([...affected].map((k) => facts[k].p));
  const same = keys.filter((k) => pages.has(facts[k].p));
  const a = clicks([...affected], facts, weights);
  const b = clicks(same.length >= MIN_SAMPLES ? same : keys, facts, weights);
  if (a.n < MIN_SAMPLES || b.n < MIN_SAMPLES) return { status: 'thin' };
  if (b.rate - a.rate < 0.01) return { status: 'none', with: a.rate, without: b.rate };
  return {
    status: 'lift',
    likely: likely(a, b),
    with: a.rate,
    without: b.rate,
    extra: (b.rate - a.rate) * a.views * perMonth,
  };
}

/**
 * The gains of fixing everything in each impact area, and in all of them: each visit counts
 * once, however many problems touch it. Browser noise is left out (not the site's to fix).
 * { total: { issues, views, share, waiting, engagement },
 *   areas: [{ key, count, views, share, gains, engagement }] }
 * (views a month; waiting in ms a month).
 */
export function areaGains(report, insights) {
  const facts = report.viewFacts || null;
  const weights = report.viewWeights || {};
  const weighed = Object.keys(weights).length > 0;
  const perMonth = 30 / daysIn(report.profile);
  const all = report.profile.views || 0;
  const kindOf = (x) => x.kind || (report.opportunities && report.opportunities[x.members[0]]
    ? report.opportunities[x.members[0]].kind : '');
  // per page view: the loading time a fix would save (LCP, or the server response), the
  // interaction delay and the redirect time; loading includes any redirect, so a view saves the
  // larger of the two
  const loading = new Map();
  const tapping = new Map();
  const redirect = new Map();
  const over = (k, field, kind) => (facts && facts[k] && facts[k][field] > METRICS[kind].good
    ? facts[k][field] - METRICS[kind].good : 0);
  const keep = (map, k, ms) => { if (ms > 0) map.set(k, Math.max(map.get(k) || 0, ms)); };
  const lcpSlow = new Set();
  const groups = new Map();
  insights.filter((x) => x.type !== 'noise').forEach((x) => {
    const g = groups.get(x.area) || {
      key: x.area, count: 0, ids: new Set(), affected: 0,
    };
    g.count += 1;
    g.affected += x.affected || 0;
    (x.ids || []).forEach((k) => g.ids.add(k));
    groups.set(x.area, g);
    const kind = x.type === 'ttfb' ? 'ttfb' : kindOf(x);
    (x.ids || []).forEach((k) => {
      if (x.area === 'speed' && (kind === 'lcp' || kind === 'ttfb')) {
        const ms = over(k, FIELD[kind], kind);
        keep(loading, k, ms);
        if (kind === 'lcp' && ms) lcpSlow.add(k);
      }
      if (x.area === 'speed' && kind === 'inp') keep(tapping, k, over(k, 'i', 'inp'));
      if (x.area === 'redirects' && facts && facts[k] && facts[k].r) keep(redirect, k, facts[k].r);
    });
  });
  const viewsOf = (ids, fallback) => (weighed
    ? [...ids].reduce((t, k) => t + (weights[k] || 0), 0) : fallback);
  const waitOf = (map) => [...map].reduce((t, [k, ms]) => t + ms * (weights[k] || 0), 0) * perMonth;

  const areas = [...groups.values()].map((g) => {
    const views = viewsOf(g.ids, g.affected);
    const gains = [];
    if (g.key === 'speed') {
      const wait = waitOf(loading) + waitOf(tapping);
      if (wait) gains.push(`${duration(wait)} of waiting saved`);
      const share = facts && lcpSlow.size ? siteShare('lcp', lcpSlow, facts, weights) : null;
      if (share && share.after - share.now >= 0.005) gains.push(`fast loading ${pct(share.now)} → ${pct(share.after)} of visits`);
    }
    if (g.key === 'redirects' && redirect.size) gains.push(`${duration(waitOf(redirect))} of waiting saved`);
    const affected = new Set([...g.ids].filter((k) => facts && facts[k]));
    return {
      key: g.key,
      count: g.count,
      views: views * perMonth,
      share: all ? Math.min(1, views / all) : 0,
      label: AREA_VISITS[g.key] || 'visits a month',
      gains,
      engagement: areaEngagement(g.key, affected, facts, weights, perMonth),
    };
  }).sort((a, b) => b.views - a.views);

  const every = new Set([...groups.values()].flatMap((g) => [...g.ids]));
  const views = viewsOf(every, areas.reduce((t, a) => t + a.views / perMonth, 0));
  // per view: the larger of loading and redirect time, plus the interaction delay
  let waiting = 0;
  new Set([...loading.keys(), ...redirect.keys(), ...tapping.keys()]).forEach((k) => {
    const ms = Math.max(loading.get(k) || 0, redirect.get(k) || 0) + (tapping.get(k) || 0);
    waiting += ms * (weights[k] || 0);
  });
  // all the areas with a fair comparison together, each visit once
  const liftIds = new Set([...groups.values()].filter((g) => LIFT_AREAS.has(g.key))
    .flatMap((g) => [...g.ids]).filter((k) => facts && facts[k]));
  return {
    total: {
      issues: [...groups.values()].reduce((n, g) => n + g.count, 0),
      engagement: areaEngagement('all', liftIds, facts, weights, perMonth),
      views: views * perMonth,
      share: all ? Math.min(1, views / all) : 0,
      waiting: waiting * perMonth,
      waitingText: waiting ? duration(waiting * perMonth) : '',
    },
    areas,
    note: daysIn(report.profile) < 28 ? `A month is estimated from ${daysIn(report.profile)} days of data.` : '',
  };
}
