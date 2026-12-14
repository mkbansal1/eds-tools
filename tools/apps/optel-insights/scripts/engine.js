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
 * OpTel Insights, the engine: loads a site's Operational Telemetry data once, tags every page view
 * with its segments, and analyses any segment on request. Runs in a Web Worker (worker.js) so a big
 * site doesn't freeze the page, or on the page itself where module workers aren't available.
 */
import { loadBundles, hostOf } from './optel.js';
import { analyze } from './opportunities.js';
import {
  parseRules, tagBundles, matches, segmentCounts, DEFAULT_RULES,
} from './segments.js';

const bare = (h) => String(h || '').replace(/^www\./, '');

export default function createEngine() {
  let bundles = [];
  let host = '';
  let { rules } = parseRules(DEFAULT_RULES);

  return {
    // the bundles of the site; when there are none, or the key isn't for this domain, the same
    // domain with or without "www." (Operational Telemetry records the domain as browsers report
    // it)
    async load({
      host: h, domainKey, days, rulesText,
    }, onProgress) {
      host = h;
      if (rulesText) rules = parseRules(rulesText).rules;
      const options = { domainKey, days, onProgress };
      let first;
      let loaded = null;
      try {
        const list = await loadBundles({ ...options, domain: host });
        if (list.length) loaded = { list, domain: host };
      } catch (e) {
        first = e;
      }
      if (!loaded) {
        const other = host.startsWith('www.') ? host.slice(4) : `www.${host}`;
        try {
          const list = await loadBundles({ ...options, domain: other });
          if (list.length) loaded = { list, domain: other };
        } catch (e) {
          if (!first) first = e;
        }
      }
      if (!loaded && first) throw first;
      const all = loaded ? loaded.list : [];
      bundles = all.filter((b) => bare(hostOf(b.url)) === bare(host));
      tagBundles(bundles, rules);
      return {
        domain: loaded ? loaded.domain : host,
        loaded: all.length,
        samples: bundles.length,
        seenHosts: [...new Set(all.map((b) => hostOf(b.url)).filter(Boolean))].slice(0, 5),
      };
    },

    // new page-type rules: retag; returns the lines that aren't valid
    setRules(text) {
      const parsed = parseRules(text || DEFAULT_RULES);
      rules = parsed.rules;
      tagBundles(bundles, rules);
      return parsed.invalid;
    },

    // the analysis of the page views in a segment, with the segment counts
    analyze(filter = {}) {
      const list = bundles.filter((b) => matches(b, filter));
      const report = analyze(list, { host });
      report.filter = filter;
      report.segments = { counts: segmentCounts(bundles, filter) };
      return report;
    },
  };
}
