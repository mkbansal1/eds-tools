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

// The form's controls: Experience Workspace's components (nx2: sl-input, sl-textarea and
// sl-button), as in OpTel Insights and the other aem-apps. Without them (blocked, offline or too
// slow) the same controls are plain HTML with the app's own styles of the same look, so the tool
// always works. Everything else (the table's buttons, the filters, the checkboxes) stays plain
// HTML, as in OpTel Insights.

const SL = 'https://da.live/nx2/public/sl/components.js';

export const usesSl = await Promise.race([
  import(SL).then(() => true),
  new Promise((ok) => { setTimeout(() => ok(false), 6000); }),
]).catch(() => false);

// The component's field or button inside it (an sl- control); a plain control itself.
export const inner = (control) => control.shadowRoot?.querySelector('input, textarea, button') || control;

// Calls fn with the control's field or button, after its next render (an sl- control renders a
// moment after it is added or changed); at once for a plain control.
export const afterRender = (control, fn) => {
  if (control.updateComplete) control.updateComplete.then(() => fn(inner(control)));
  else fn(control);
};

// Focus a control: an sl- one doesn't take the focus itself, the field or button it holds does.
export const focusControl = (control, options) => afterRender(control, (c) => c.focus(options));

// What the components' own styles don't cover, added to their shadow roots: the key shown as
// dots, an invalid key's red border, room for the key's × button, and the Pages box at the
// app's line height, growing with the list (4 to 12 lines, then it scrolls). Each selector is
// one step more specific than the components' own.
const extra = new CSSStyleSheet();
extra.replaceSync(`
  .sl-inputfield input[type].masked { -webkit-text-security: disc; }
  .sl-inputfield input[type][aria-invalid="true"] { border-color: var(--s2-red-900); }
  .sl-inputfield input[type].with-clear { padding-right: 34px; }
  .sl-inputarea { min-height: 0; }
  .sl-inputfield.sl-inputarea textarea {
    position: static;
    min-height: 96px;
    max-height: 256px;
    padding: 6px 12px;
    color: var(--s2-gray-1000);
    line-height: 20px;
    field-sizing: content;
    resize: vertical;
  }
`);
const addExtra = (control) => afterRender(control, () => {
  const root = control.shadowRoot;
  // connecting the component again gives it its own styles only: add ours back
  if (root.adoptedStyleSheets.includes(extra)) return;
  root.adoptedStyleSheets = [...root.adoptedStyleSheets, extra];
});

// A listener for a field's input or change: the component sends each event twice (the field's
// own, and its copy from the component), so only the copy, or a plain field's own, is heard.
export const onEdit = (control, type, fn) => control.addEventListener(type, (e) => {
  if (e.composedPath()[0] === control) fn(e);
});

// attributes set on an sl- control reach its field when it renders, so set them before
const withAttrs = (control, attrs) => {
  Object.entries(attrs).forEach(([k, v]) => control.setAttribute(k, v));
  return control;
};

// A button: 'accent' (blue), or 'secondary' (outlined). Its click listeners are skipped while it
// is disabled (a disabled sl-button lets a click through to itself).
export function button(text, { variant = 'accent', cls = '' } = {}) {
  let b;
  if (usesSl) {
    b = document.createElement('sl-button');
    const look = variant === 'secondary' ? 'primary outline' : '';
    b.setAttribute('class', `${look} ${cls}`.trim());
  } else {
    b = document.createElement('button');
    b.type = 'button';
    b.className = `lhx-btn${variant === 'secondary' ? '' : ' primary'} ${cls}`.trim();
  }
  b.textContent = text;
  b.addEventListener('click', (e) => {
    if (b.disabled) e.stopImmediatePropagation();
  });
  return b;
}

// A one-line field (sl-input), with `attrs` on it and `cls` on its field.
export function textField(attrs = {}, cls = '') {
  const field = withAttrs(document.createElement(usesSl ? 'sl-input' : 'input'), attrs);
  if (cls) field.setAttribute('class', cls);
  if (usesSl) addExtra(field);
  return field;
}

// A box of several lines (sl-textarea), with `attrs` on it.
export function textArea(attrs = {}) {
  const box = withAttrs(document.createElement(usesSl ? 'sl-textarea' : 'textarea'), attrs);
  if (usesSl) addExtra(box);
  return box;
}
