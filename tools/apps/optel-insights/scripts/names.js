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
 * OpTel Insights: findings in words, for titles and sentences ("the missing page /old", "the
 * signup form in the footer").
 */

// cut at a word, with an ellipsis
const short = (t, max = 72) => {
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max * 0.6)).trimEnd()}…`;
};
const path = (u) => String(u || '').replace(/^https?:\/\/[^/]+/, '') || '/';

// a block selector in words: "footer form.signup" → "the signup form in the footer"
export function blockWords(name) {
  const t = String(name || '').trim().split(/\s+/);
  const [tag, cls] = (t[t.length - 1] || '').split('.');
  let w = cls ? cls.replace(/[-_]+/g, ' ') : tag;
  if (cls && ['form', 'nav', 'section', 'button'].includes(tag) && !w.includes(tag)) w = `${w} ${tag}`;
  const within = t.length > 1 && ['header', 'footer'].includes(t[0]) ? ` in the ${t[0]}` : '';
  return `the ${w}${within}`;
}

// a finding's short name, for a sentence: "the missing page /old", "slow loading on /products"
export function nameOf(o) {
  const page = o.page ? short(path(o.page), 48) : '';
  switch (o.kind) {
    case '404': return `the missing page ${page || short(o.id.slice(4), 48)}`;
    case 'file': return `the broken file ${short(o.title.split(': ').pop(), 48)}`;
    case 'lcp': return `slow loading on ${page}`;
    case 'cls': return `layout shift on ${page}`;
    case 'inp': return `slow interaction on ${page}`;
    case 'ttfb': return 'slow server responses';
    case 'redirect': return `redirects before ${page}`;
    case 'error': return `a JavaScript error${page ? ` on ${page}` : ''}`;
    case 'dead-click': return `clicks on ${short(o.source || '', 40)} that lead nowhere`;
    case 'image-click': return `clicks on images in ${short(o.block || '', 40)}`;
    case 'reach': return `${blockWords(o.name || '')} (few visitors reach it)`;
    case 'top-block': return `the first block on ${page}`;
    default: return `“${short(o.title, 60)}”`;
  }
}
