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
 * OpTel Insights, the Web Worker: runs the engine (engine.js) off the page's main thread.
 * Messages: { id, type, args } → { id, result } or { id, error }; type is 'load', 'rules',
 * or 'analyze';
 * 'load' also sends { id, progress } while it reads the days.
 */
/* eslint-env worker */
/* eslint-disable no-restricted-globals */
import createEngine from './engine.js';

const engine = createEngine();

self.onmessage = async ({ data }) => {
  const { id, type, args } = data;
  try {
    let result;
    if (type === 'load') result = await engine.load(args, (progress) => self.postMessage({ id, progress }));
    else if (type === 'rules') result = engine.setRules(args.text);
    else if (type === 'analyze') result = engine.analyze(args.filter);
    else throw new Error(`Unknown request: ${type}`);
    self.postMessage({ id, result });
  } catch (e) {
    self.postMessage({ id, error: e.message || String(e) });
  }
};
