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
 * OpTel Insights, segments: device, page type and locale for every page view, so the briefing
 * can be filtered. Operational Telemetry records no page type: it comes from
 * address rules (editable in the app); the locale from the address (/en/, /ar-kw/) or the page's
 * language.
 */
import {
  isBot, weightOf, events, pathOf,
} from './optel.js';

export const DEVICES = ['iPhone / iPad', 'Android', 'Mac', 'Windows', 'Linux', 'Other'];

export function deviceGroup(userAgent) {
  const [, os] = String(userAgent || '').split(':');
  return {
    ios: 'iPhone / iPad', android: 'Android', mac: 'Mac', windows: 'Windows', linux: 'Linux',
  }[os] || 'Other';
}

const LOCALE = /^[a-z]{2}(?:[-_][a-z]{2})?$/i;

export function localeOf(b) {
  const first = pathOf(b.url).split('/').filter(Boolean)[0] || '';
  if (LOCALE.test(first)) return first.toLowerCase().replace('_', '-');
  const lang = events(b, 'language')[0];
  return lang && lang.source ? String(lang.source).toLowerCase() : '(none)';
}

// page types by address, first match wins; one rule per line, "Type: regular expression", matched
// against the lower-case path
export const DEFAULT_RULES = `Home: ^/([a-z]{2}([-_][a-z]{2})?/?)?$
Cart and checkout: /(cart|basket|bag|checkout|payment|order)(/|$|-)
Account: /(account|login|signin|sign-in|register|profile|my-)
Search: /(search|s)(/|$|\\?)
Product: /(p|product|products|item|dp|sku)/|/buy-|\\.p\\d
Article: /(blog|news|article|articles|stories|insights|press|magazine)(/|$)
Help: /(help|faq|support|contact|customer-service)
Landing: /(offer|offers|promo|campaign|campaigns|lp|landing|shop-offer)(/|$|-)
Listing: /(c|category|categories|shop|collection|collections|catalog|sale|new-arrivals)(/|$|-)|/shop-`;

// "Type: regex" lines → [{ type, re }], with the lines that aren't valid
export function parseRules(text) {
  const rules = [];
  const invalid = [];
  String(text || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'))
    .forEach((line) => {
      const i = line.indexOf(':');
      const type = i > 0 ? line.slice(0, i).trim() : '';
      const pattern = i > 0 ? line.slice(i + 1).trim() : '';
      try {
        if (!type || !pattern) throw new Error('no type or pattern');
        rules.push({ type, re: new RegExp(pattern, 'i') });
      } catch (e) {
        invalid.push(line);
      }
    });
  return { rules, invalid };
}

export const pageTypeOf = (url, rules) => {
  const path = pathOf(url).toLowerCase();
  const hit = rules.find((r) => r.re.test(path));
  return hit ? hit.type : 'Other';
};

// each page view's segments, once per load (or per rules change)
export function tagBundles(bundles, rules) {
  bundles.forEach((b) => {
    b.seg = {
      device: deviceGroup(b.userAgent), type: pageTypeOf(b.url, rules), locale: localeOf(b),
    };
  });
}

export const matches = (b, filter) => (!filter.device || b.seg.device === filter.device)
  && (!filter.type || b.seg.type === filter.type)
  && (!filter.locale || b.seg.locale === filter.locale);

// the views of each value of each dimension, within the other filters
export function segmentCounts(bundles, filter) {
  const out = { device: {}, type: {}, locale: {} };
  bundles.filter((b) => !isBot(b)).forEach((b) => {
    Object.keys(out).forEach((dim) => {
      if (!matches(b, { ...filter, [dim]: '' })) return;
      out[dim][b.seg[dim]] = (out[dim][b.seg[dim]] || 0) + weightOf(b);
    });
  });
  return out;
}
