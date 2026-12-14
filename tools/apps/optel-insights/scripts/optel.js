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
 * OpTel Insights: Operational Telemetry data loading and the helpers every module shares.
 *
 * Operational Telemetry samples page views: each bundle is one page view and stands for `weight`
 * views (usually 100). A bundle has a url, a device class (userAgent "mobile:ios:webkit"), a time
 * and its events (checkpoints): https://www.aem.live/developer/operational-telemetry
 */

export const OPTEL_API = 'https://bundles.aem.page/bundles';

const ymd = (d) => [d.getUTCFullYear(), String(d.getUTCMonth() + 1).padStart(2, '0'), String(d.getUTCDate()).padStart(2, '0')];

/**
 * The bundles of the last `days` days (up to yesterday), from the Operational Telemetry bundles
 * API. Needs the site's domain key (the same as in OpTel Explorer). Never stores it.
 */
export async function loadBundles({
  domain, domainKey, days = 30, onProgress = () => {},
  fetch: fetchImpl = (...a) => fetch(...a),
}) {
  if (!domain) throw new Error('Give the domain, e.g. www.example.com.');
  if (!domainKey) throw new Error('Enter your site\'s domain key: the same one you use in OpTel Explorer.');
  const end = new Date(Date.now() - 86400000);
  const dates = Array.from({ length: days }, (x, i) => new Date(end.getTime() - i * 86400000));
  let done = 0;
  const load = async (d) => {
    const [y, m, day] = ymd(d);
    const url = `${OPTEL_API}/${encodeURIComponent(domain)}/${y}/${m}/${day}?domainkey=${encodeURIComponent(domainKey)}`;
    try {
      // a lost connection, a busy or failing service: once more after a moment, then the reason
      let res;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        /* eslint-disable no-await-in-loop */
        if (attempt) await new Promise((ok) => { setTimeout(ok, 1500); });
        try {
          res = await fetchImpl(url);
        } catch (e) {
          res = null;
        }
        /* eslint-enable no-await-in-loop */
        if (res && res.status !== 429 && res.status < 500) break;
      }
      if (!res) {
        throw new Error('The Operational Telemetry data couldn\'t be loaded: check your connection, then try again.');
      }
      // 401: no key for this domain (an unknown or mistyped domain); 403: not this domain's key
      if (res.status === 401) throw new Error(`Operational Telemetry has no data under ${domain} for this key: check the domain (the live one visitors use) and the key (answer 401).`);
      if (res.status === 403) throw new Error(`The domain key isn't valid for ${domain}: check it, or ask your site's admin for the right one (answer 403).`);
      if (res.status === 404) return [];
      if (res.status === 429 || res.status >= 500) {
        throw new Error(`The Operational Telemetry service is busy or unavailable (answer ${res.status}): try again in a minute.`);
      }
      if (!res.ok) throw new Error(`The Operational Telemetry data couldn't be read (answer ${res.status}).`);
      try {
        return (await res.json()).rumBundles || [];
      } catch (e) {
        throw new Error('The Operational Telemetry data came back incomplete: try again.');
      }
    } finally {
      done += 1;
      onProgress({ done, total: dates.length });
    }
  };
  let all = [];
  for (let i = 0; i < dates.length; i += 6) {
    // eslint-disable-next-line no-await-in-loop
    const chunk = await Promise.all(dates.slice(i, i + 6).map(load));
    all = all.concat(...chunk);
  }
  return all;
}

/* ---------- helpers ---------- */

// a page view's own key: Operational Telemetry ids repeat now and then across days
export const viewKey = (b) => `${b.id}|${b.time || b.timeSlot || ''}`;

export const deviceOf = (b) => String(b.userAgent || '').split(':')[0] || 'unknown';
export const isBot = (b) => deviceOf(b) === 'bot';
export const weightOf = (b) => Number(b.weight) || 1;
export const events = (b, checkpoint) => (b.events || [])
  .filter((e) => e.checkpoint === checkpoint);
export const sum = (list, fn = (x) => x) => list.reduce((s, x) => s + fn(x), 0);
export const dayOf = (b) => String(b.timeSlot || b.time || '').slice(0, 10);

export const pathOf = (url) => {
  try {
    return new URL(url).pathname;
  } catch (e) {
    return String(url || '').split(/[?#]/)[0];
  }
};

// a page path with ids grouped: /orders/12345 → /orders/:id, so templates add up
export const pageOf = (url) => pathOf(url)
  .split('/')
  .map((seg) => (/^\d{3,}$|^[0-9a-f]{8,}(-[0-9a-f]{4,})*$/i.test(seg) ? ':id' : seg))
  .join('/');

// Operational Telemetry writes URLs with a trailing "#" when it dropped the fragment
export const cleanUrl = (u) => String(u || '').replace(/#$/, '');
export const hostOf = (u) => {
  try { return new URL(u).host; } catch (e) { return ''; }
};

// the weighted value at a share (0.75 = p75) of a list of { value, weight }
export function percentile(list, share = 0.75) {
  const sorted = list.filter((x) => Number.isFinite(x.value)).sort((a, b) => a.value - b.value);
  if (!sorted.length) return null;
  const total = sum(sorted, (x) => x.weight);
  let acc = 0;
  for (let i = 0; i < sorted.length; i += 1) {
    acc += sorted[i].weight;
    if (acc >= total * share) return sorted[i].value;
  }
  return sorted[sorted.length - 1].value;
}

// how sure a number is: with fewer than 10 samples it's a hint, not a finding
export const confidenceOfSamples = (n) => {
  if (n >= 30) return 'good';
  if (n >= 10) return 'fair';
  return 'low';
};

// the share of all views that becomes the priority of an opportunity
export function priorityOf(affected, total) {
  const share = total ? affected / total : 0;
  if (share >= 0.05) return 'high';
  if (share >= 0.01) return 'medium';
  return 'low';
}

// a quick profile of the data: views, devices, days, pages
export function profile(bundles) {
  const humans = bundles.filter((b) => !isBot(b));
  const views = sum(humans, weightOf);
  const devices = {};
  humans.forEach((b) => { devices[deviceOf(b)] = (devices[deviceOf(b)] || 0) + weightOf(b); });
  const days = [...new Set(bundles.map(dayOf))].filter(Boolean).sort();
  return {
    samples: humans.length,
    views,
    botSamples: bundles.length - humans.length,
    devices,
    from: days[0] || null,
    to: days[days.length - 1] || null,
    pages: new Set(humans.map((b) => pageOf(b.url))).size,
    hosts: [...new Set(bundles.map((b) => hostOf(b.url)).filter(Boolean))],
  };
}

// { key: count } → [{ [name]: key, views: count }], most first
export const ranked = (counts, name) => Object.entries(counts)
  .sort((a, b) => b[1] - a[1])
  .map(([key, views]) => ({ [name]: key, views }));

// estimated views per page
export function viewsByPage(bundles) {
  const out = {};
  bundles.forEach((b) => {
    const page = pageOf(b.url);
    out[page] = (out[page] || 0) + weightOf(b);
  });
  return out;
}
