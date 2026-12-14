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
 * OpTel Insights, blocks and clicks: per page, the share of visitors who see each block
 * (viewblock) and click in it (click), the links and CTAs ranked by clicks, and clicks on things
 * that aren't links ("dead clicks"). Operational Telemetry records the block's CSS selector
 * (".hero", ".footer form.signup") and, for a link, where it leads.
 */
import {
  isBot, weightOf, events, pageOf, cleanUrl, sum, confidenceOfSamples, viewKey,
} from './optel.js';

// controls that work without a link: a click on them with no target is normal
const INTERACTIVE = /\b(button|input|select|textarea|label|summary|details|video|audio|iframe|form)\b|burger|hamburger|toggle|close|nav-|tab\b|\.tab|accordion|carousel|slide|dot|arrow|prev|next|play|search/i;
// the blocks that usually matter most for the page's goal
const GOAL = /form|signup|sign-up|subscribe|newsletter|contact|cta|book|reserv|quote|apply|register|download|demo|trial|pricing/i;
const MEDIA = /\/media_|\.(jpe?g|png|webp|gif|avif|svg)(\?|#|$)/i;

// ".footer form.signup" → "footer form.signup", "header .header" → "header"
export const blockName = (source) => {
  const words = String(source || '').trim().split(/\s+/).map((t) => t.replace(/^\./, ''));
  return [...new Set(words)].join(' ') || '(page)';
};

// the block class a selector starts in: ".hero .hero-scroll-hint" → "hero"; none → ''
const blockClassOf = (source) => {
  const token = String(source || '').trim().split(/\s+/).find((t) => t.startsWith('.'));
  return token ? token.slice(1).split('.')[0] : '';
};

export function analyzeBlocks(bundles) {
  const humans = bundles.filter((b) => !isBot(b));
  const pages = new Map();
  humans.forEach((b) => {
    const page = pageOf(b.url);
    const w = weightOf(b);
    const p = pages.get(page) || {
      page, views: 0, samples: 0, blocks: {}, links: {}, nonLinks: {}, ids: [],
    };
    const id = viewKey(b);
    p.views += w;
    p.samples += 1;
    p.ids.push(id);
    // the blocks seen, in the order they came into view
    const seen = events(b, 'viewblock')
      .sort((x, y) => (x.timeDelta || 0) - (y.timeDelta || 0))
      .map((e) => String(e.source || '').trim())
      .filter((src, i, all) => src && all.indexOf(src) === i);
    const clickedClasses = new Set();
    events(b, 'click').forEach((e) => {
      const source = String(e.source || '').trim();
      const target = cleanUrl(e.target);
      const cls = blockClassOf(source);
      if (cls) clickedClasses.add(cls);
      if (target && !MEDIA.test(target)) {
        const key = `${target}|${cls}`;
        const l = p.links[key] || {
          target, block: cls, sources: {}, views: 0, samples: 0,
        };
        l.views += w;
        l.samples += 1;
        l.sources[source] = (l.sources[source] || 0) + w;
        p.links[key] = l;
      } else {
        const n = p.nonLinks[source] || {
          source, block: cls, views: 0, samples: 0, clicks: 0, media: false, ids: [],
        };
        // the visits that clicked it (three clicks by one visitor are one visit), and the clicks
        n.clicks += w;
        if (!n.ids.includes(id)) {
          n.views += w;
          n.samples += 1;
          n.ids.push(id);
        }
        n.media = n.media || MEDIA.test(target);
        p.nonLinks[source] = n;
      }
    });
    seen.forEach((src, i) => {
      const k = p.blocks[src] || {
        source: src,
        name: blockName(src),
        cls: blockClassOf(src),
        seenViews: 0,
        samples: 0,
        clickViews: 0,
        order: [],
        ids: [],
      };
      k.seenViews += w;
      k.samples += 1;
      k.ids.push(id);
      k.order.push(i);
      if (k.cls && clickedClasses.has(k.cls)) k.clickViews += w;
      p.blocks[src] = k;
    });
    pages.set(page, p);
  });

  const median = (list) => {
    const s = [...list].sort((a, b) => a - b);
    return s.length ? s[Math.floor(s.length / 2)] : 0;
  };

  const out = [...pages.values()].map((p) => {
    const blocks = Object.values(p.blocks).map((k) => ({
      source: k.source,
      name: k.name,
      seen: p.views ? k.seenViews / p.views : 0,
      seenViews: k.seenViews,
      clicked: k.seenViews ? k.clickViews / k.seenViews : 0,
      samples: k.samples,
      position: median(k.order),
      goal: GOAL.test(k.source),
      ids: k.ids,
    })).sort((a, b) => a.position - b.position || b.seen - a.seen);
    const links = Object.values(p.links).map((l) => ({
      target: l.target,
      block: l.block,
      where: Object.entries(l.sources).sort((a, b) => b[1] - a[1])[0][0],
      views: l.views,
      samples: l.samples,
      share: p.views ? l.views / p.views : 0,
    })).sort((a, b) => b.views - a.views);
    const nonLinks = Object.values(p.nonLinks).map((n) => ({
      ...n,
      share: p.views ? n.views / p.views : 0,
      dead: !n.media && !INTERACTIVE.test(n.source),
    })).sort((a, b) => b.views - a.views);
    return {
      page: p.page,
      views: p.views,
      samples: p.samples,
      ids: p.ids,
      confidence: confidenceOfSamples(p.samples),
      clickShare: p.views ? sum(links, (l) => l.views) / p.views : 0,
      blocks,
      links,
      nonLinks,
    };
  }).filter((p) => p.blocks.length || p.links.length || p.nonLinks.length)
    .sort((a, b) => b.views - a.views);

  // block types across the site: how far down they sit and how they do
  const types = {};
  out.forEach((p) => p.blocks.forEach((k) => {
    const t = types[k.name] || {
      name: k.name, pages: 0, seenViews: 0, pageViews: 0, clickViews: 0,
    };
    t.pages += 1;
    t.seenViews += k.seenViews;
    t.pageViews += p.views;
    t.clickViews += k.clicked * k.seenViews;
    types[k.name] = t;
  }));
  return {
    pages: out,
    types: Object.values(types).map((t) => ({
      name: t.name,
      pages: t.pages,
      seen: t.pageViews ? t.seenViews / t.pageViews : 0,
      clicked: t.seenViews ? t.clickViews / t.seenViews : 0,
      views: t.seenViews,
    })).sort((a, b) => b.views - a.views),
  };
}

// a selector naming a whole block or its wrapper (".cards", "footer .footer"), not an element:
// a click there is usually on text or empty space, a weak signal
const isContainer = (source) => {
  const words = String(source || '').trim().split(/\s+/);
  return words.length === 1 || (words.length === 2 && words[1].replace(/^\./, '') === words[0].replace(/^\./, ''))
    || /wrapper$|container$/.test(source);
};

const short = (url) => url.replace(/^https?:\/\/[^/]+/, '') || '/';

// one finding per page: a goal block few visitors reach, clicks on an element that isn't a link,
// clicks on images that don't open, a first block without clicks
export function blockOpportunities(analysis) {
  const out = [];
  analysis.pages.forEach((p) => {
    if (p.samples < 10) return;
    // a goal block (form, signup, booking…) that few visitors reach
    p.blocks.filter((k) => k.goal && k.seen < 0.35 && k.samples >= 2).forEach((k) => {
      const reached = new Set(k.ids);
      out.push({
        module: 'blocks',
        kind: 'reach',
        id: `reach:${k.name}:${p.page}`,
        name: k.name,
        ids: p.ids.filter((x) => !reached.has(x)),
        page: p.page,
        affected: p.views * (1 - k.seen),
        weight: 0.12,
        title: `Only ${Math.round(k.seen * 100)}% of visitors reach ${k.name} on ${p.page}`,
        detail: `~${Math.round(p.views * (1 - k.seen)).toLocaleString('en')} of ~${Math.round(p.views).toLocaleString('en')} views never get to it: it is block ${k.position + 1} of ${p.blocks.length}.`,
        evidence: [`Seen on ${Math.round(k.seen * 100)}% of views, block ${k.position + 1} of ${p.blocks.length}`, ...p.blocks.slice(0, Math.min(k.position, 5)).map((b, i) => `Above it, block ${i + 1}: ${b.name} (reached by ${Math.round(b.seen * 100)}%)`)],
        fix: `Bring ${k.name} (or a button that opens it) higher, e.g. in the first two sections, or add a short version above the fold.`,
        confidence: confidenceOfSamples(k.samples),
      });
    });
    // clicks on an element that isn't a link
    p.nonLinks.filter((n) => n.dead && !isContainer(n.source) && n.samples >= 3).forEach((n) => {
      out.push({
        module: 'blocks',
        kind: 'dead-click',
        id: `dead:${n.source}:${p.page}`,
        source: n.source,
        block: n.block,
        ids: n.ids,
        page: p.page,
        affected: n.views,
        weight: 0.35,
        title: `Visitors click ${n.source} on ${p.page}, but it isn't a link`,
        detail: `~${Math.round(n.views).toLocaleString('en')} visits clicked it and nothing happened (${n.share >= 0.1 ? Math.round(n.share * 100) : (n.share * 100).toFixed(1)}% of the page's visits${n.clicks > n.views ? `; ~${Math.round(n.clicks).toLocaleString('en')} clicks in all` : ''}).`,
        // the samples and the block are in the popup's facts already
        evidence: [],
        fix: 'Visitors expect it to do something: make it a link or button to what they want (e.g. the section it points at), or make it look less clickable. If it already runs a script, ignore this.',
        confidence: confidenceOfSamples(n.samples),
      });
    });
    // clicks on images that don't open, by block
    const images = {};
    p.nonLinks.filter((n) => n.media).forEach((n) => {
      const key = n.block || n.source;
      const g = images[key] || {
        block: key, views: 0, samples: 0, ids: [],
      };
      g.ids.push(...n.ids);
      g.views += n.views;
      g.samples += n.samples;
      images[key] = g;
    });
    Object.values(images).filter((g) => g.samples >= 3).forEach((g) => {
      out.push({
        module: 'blocks',
        kind: 'image-click',
        id: `img:${g.block}:${p.page}`,
        block: g.block,
        ids: g.ids,
        page: p.page,
        affected: g.views,
        weight: 0.15,
        title: `Visitors click the images in ${g.block} on ${p.page}`,
        detail: `~${Math.round(g.views).toLocaleString('en')} clicks on images that don't open anything.`,
        evidence: [],
        fix: 'Link the images to the page they show, or open them larger (a lightbox).',
        confidence: confidenceOfSamples(g.samples),
      });
    });
    // the first block gets almost no clicks
    const top = p.blocks[0];
    if (top && top.seen >= 0.7 && top.clicked < 0.03 && p.samples >= 30 && p.links.length) {
      out.push({
        module: 'blocks',
        kind: 'top-block',
        id: `top:${p.page}`,
        name: top.name,
        ids: top.ids,
        page: p.page,
        affected: top.seenViews,
        weight: 0.15,
        title: `The first block on ${p.page} (${top.name}) gets clicks on only ${(top.clicked * 100).toFixed(1)}% of views`,
        detail: `Seen by ${Math.round(top.seen * 100)}% of visitors; the page's most clicked link is ${short(p.links[0].target)}.`,
        evidence: p.links.slice(0, 3).map((l) => `${short(l.target)}: ${(l.share * 100).toFixed(1)}% of views (from ${l.block || 'the page'})`),
        fix: 'Give the first block one clear call to action, pointing at what visitors click most further down.',
        confidence: confidenceOfSamples(p.samples),
      });
    }
  });
  return out;
}
