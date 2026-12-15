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
 * Input checks. Each returns '' when the value is valid, or a short sentence to show the user.
 */

export const EDS_FORMAT = 'https://<branch>--<repo>--<org>.aem.live';
export const NEEDS_COMMA = 'Separate the two addresses with a comma.';

// One part of an EDS host: letters and digits, single hyphens between them.
const PART = '[a-z0-9]+(?:-[a-z0-9]+)*';
const EDS_HOST = new RegExp(`^${PART}--${PART}--${PART}\\.aem\\.live$`);

function parse(value) {
  try {
    return new URL(value);
  } catch (e) {
    return null;
  }
}

// What is wrong with an address in general ('' when it is a full http(s) address).
function addressProblem(subject, value) {
  if (!value) return `${subject} is missing.`;
  // the URL parser would encode a space or drop a tab, so two addresses would become one
  if (/https?:\/\/\S*\s+https?:\/\//i.test(value)) return NEEDS_COMMA;
  const full = `${subject} must be a full address starting with https://.`;
  if (!/^https?:\/\//i.test(value)) return full;
  if (/\s/.test(value)) return `${subject} can't contain spaces.`;
  const url = parse(value);
  if (!url || !/^https?:$/.test(url.protocol)) return full;
  return '';
}

/** A live (source) address: any full http(s) address. */
export function checkSource(value) {
  return addressProblem('Live address', value);
}

/** An EDS address: https://<branch>--<repo>--<org>.aem.live/... */
export function checkEds(value) {
  const problem = addressProblem('EDS address', value);
  if (problem) return problem;
  const url = parse(value);
  const host = url.hostname;
  if (host.endsWith('.aem.page')) return 'EDS address must use .aem.live, not .aem.page.';
  if (!host.endsWith('.aem.live')) return `EDS address must end with .aem.live (${EDS_FORMAT}).`;
  if (!EDS_HOST.test(host)) return `EDS address must be in the form ${EDS_FORMAT}.`;
  if (url.protocol !== 'https:') return 'EDS address must start with https://.';
  return '';
}

/** A Google API key: 39 characters, starting with "AIza", letters, digits, - and _. */
export function checkApiKey(value) {
  if (!value) return 'Enter your API key.';
  if (/\s/.test(value)) return 'The key can\'t contain spaces.';
  if (!value.startsWith('AIza')) return 'A Google API key starts with "AIza".';
  if (!/^[A-Za-z0-9_-]+$/.test(value)) return 'The key can only contain letters, digits, - and _.';
  if (value.length !== 39) return `A Google API key has 39 characters; this one has ${value.length}.`;
  return '';
}
