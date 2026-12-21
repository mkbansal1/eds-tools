# OpTel Insights: notes for agents and maintainers

**Read this first.** It is the working context for OpTel Insights: what the tool is for, how it
is built, the business rules behind every number, the decisions the product owner has made (and
what was removed on purpose), how to work on it and what is still open. It is kept up to date with
the code: **when you change the tool, update this file in the same pull request.**

The other documents:
- [README.md](README.md): the user guide (what people read before opening the app).
- [tools/optel-insights/README.md](../../optel-insights/README.md): the long developer
  documentation (every screen element and popup in detail, with examples).
- [tools/optel-insights/SKILL.md](../../optel-insights/SKILL.md): the Coworker skill for the
  prompts the app copies.

Built in December 2026 as a prototype in another repository and moved here on 11 Dec 2026; this
repository's history starts with the move.

---

## 1. What it is

OpTel Insights reads an AEM Edge Delivery Services site's **Operational Telemetry** (the sampled,
privacy-first data every Edge Delivery site collects from real visits; Adobe's former name was
RUM) and turns it into **one briefing**: what hurts visitors, what to fix first, and what each fix
is worth. Each finding comes with a prompt: **Copy fix prompt** for a coding agent (code
findings) or **Ask Coworker** for authors (content findings).

- **Tagline:** "Analyze site telemetry, surface key insights, grow conversion." The tool measures
  engagement (clicks), not conversions: never claim conversion numbers.
- **Who uses it:** site owners, authors, developers and account teams of Edge Delivery sites.
- **Why it exists:** OpTel Explorer, OpTel Detective and AEM Sites Optimizer show, report or flag
  the data. This tool turns it into a ranked to-do list of root causes (block level, clustered
  errors), with the value of each fix and a ready prompt in the authoring and coding workflow.
- **Companion:** [OpTel Explorer](https://www.aem.live/docs/optel-explorer) (explore the same data
  over time). The app links to it once ("Open in OpTel Explorer", top right).
- **Demo data:** `emigrationbrewing.com` with the domain key `open` (its data is open to everyone).
  Use only this or made-up data in demos, docs and tests: never real customer data or keys.

## 2. Where it lives and how it's served

- **Repository:** `mkbansal1/optel-insights` (public), an Edge Delivery Services project from
  the AEM boilerplate. AEM Code Sync serves every committed file except what `.hlxignore` lists
  (all `*.md`, so these notes aren't served).
- **The app:** `tools/apps/optel-insights/optel-insights.html`, laid out like the apps of
  `adobe-rnd/aem-apps`.
  - In Experience Workspace (an iframe):
    `https://da.live/app/mkbansal1/optel-insights/tools/apps/optel-insights/optel-insights`
    (`?ref=<branch>` for a branch, `?ref=local` for `aem up`).
  - On its own: `https://main--optel-insights--mkbansal1.aem.live/tools/apps/optel-insights/optel-insights.html`;
    a branch: `https://<branch>--optel-insights--mkbansal1.aem.page/tools/apps/optel-insights/optel-insights.html`.
  - Locally: `npx -y @adobe/aem-cli up --no-open`, then
    `http://localhost:3000/tools/apps/optel-insights/optel-insights.html`.
- **It doesn't analyse the site it's served from:** it reads only the Operational Telemetry bundles
  API (with the key typed in it) and Experience Workspace's shared styles and components from
  da.live. It can be served from any repository.
- **No build step, no dependencies.** Plain ES modules and CSS. `package.json` in the app folder
  only says `"type": "module"` (so Node can import the modules, e.g. for tests).
- **The command line (`cli.mjs`) and its In short summary were removed** (Dec 2026, the owner's
  request): the app is the only way to run the tool.

### Files

```
tools/apps/optel-insights/
  optel-insights.html   the page: form, loader, results, filters, list, dialogs
  optel-insights.js     the page's script: form, rendering, filters, search, popups, copy
  optel-insights.css    all styles (on nx2 tokens)
  icon.svg              the tool's icon (favicon, top bar, Marketplace logo)
  README.md             user guide
  NOTES.md              this file
  screenshots/          the README's images (see Testing: retake them when the screen changes)
  package.json          "type": "module"
  scripts/
    optel.js            bundles API loader; shared helpers (views, devices, percentiles, priority)
    engine.js           loads once, tags segments, analyses any segment
    worker.js           runs the engine in a Web Worker (messages: load, rules, analyze)
    segments.js         device, page type (rules) and locale per view; segment counts
    opportunities.js    runs the modules, ranks findings, fix leverage, the two prompt builders
    not-found.js        404s and broken files (status advice, severity, Coworker prompt)
    speed.js            Core Web Vitals per page and device, the element behind them, advice
    reliability.js      redirects (hops, cost); JavaScript errors (variants, clusters, clues)
    errors.js           error locations, explanations, browser names, message normalization
    blocks.js           block reach, clicks, dead clicks, clicked images, goal blocks
    block-health.js     per block across pages; the block's coding-agent prompt
    insights.js         findings → insights (root causes): titles, why, next step, area, order
    detail.js           what each insight's popup shows
    value.js            "If you fix this": measured gains and the engagement estimate
    names.js            findings in words for titles ("the signup form in the footer")
tools/optel-insights/
  README.md             developer documentation
  SKILL.md              Coworker skill
```

Every source file starts with the Apache 2.0 licence header ("Copyright 2026 Adobe Systems
Incorporated"), as `adobe-rnd/aem-apps` requires. Keep it on new files.

## 3. How it works (data flow)

1. **Form:** Domain, Domain key, Period (Last week 7, Last 15 days 15, Last month 30 (default),
   Last 3 months 90). Checked before loading (empty domain, not a domain, empty key: shown on the
   field).
2. **Load** (`optel.js` `loadBundles`): one request per day, up to yesterday, six at a time:
   `https://bundles.aem.page/bundles/<domain>/<yyyy>/<mm>/<dd>?domainkey=<key>`. A lost connection,
   429 or 5xx is retried once after 1.5 s. 404 for a day = no data that day. The engine tries the
   domain with and without `www.` (data is stored under the domain as browsers report it).
3. **Engine** (`engine.js`, in `worker.js`; on the page where module workers aren't available):
   keeps only page views whose URL host is the site (with or without `www.`), tags each with its
   segment (device, page type, locale), and analyses the whole site or a segment on request.
4. **Analyse** (`opportunities.js` `analyze`): the modules (404s and files, speed, redirects,
   errors, blocks, block health) produce **findings** (opportunities) with `views`, `affected`,
   `samples`, `weight`, `priority`, evidence, fix and the ids of the views they touch; `rank` orders
   them and `leverage` computes the fix leverage. `viewFacts` keeps one small record per view for
   the value of a fix.
5. **Insights** (`insights.js`): findings grouped into insights (root causes), each with a plain
   title, why, next step, area, priority and action (`code`, `coworker`, `missing`, `error`,
   `none`).
6. **Render** (`optel-insights.js`): site summary, gains panel, filters, the list; a popup per
   insight (`detail.js`, `value.js`), with its prompt.

### The data

A bundle (sample) is one page view: `id`, `url`, `host` (the collector, **not** the site), `time`
/ `timeSlot`, `userAgent` (`mobile:ios:webkit`, `desktop:windows`, `bot…`), `weight` (the views
it stands for, usually 100) and `events`, each with `checkpoint`, `source`, `target`, `timeDelta`.
Checkpoints used: `404`, `missingresource` (source = the file, target = the status), `cwv-lcp`,
`cwv-cls`, `cwv-inp`, `cwv-ttfb` (value, and the element as target), `viewblock`, `click`,
`error`, `redirect`, `enter` (referrer), `top`.

- **Filter by the host of `b.url`, never `b.host`** (the collector, e.g. `rum.hlx.page`, or the
  origin behind the CDN: filtering on it once dropped all of a large site's data). Bots are left
  out; preview hosts (`aem.page`, `aem.live`) don't count as the site.
- A view's key is `id|time` (ids repeat across days).
- Confidence by samples: 30 and more good, 10 fair, else low ("thin data"; under 100 samples the
  whole run is thin).
- Numbers shown are estimates: `~` before them, three significant digits in tiles (~355K).
- "A month" = the period's number × 30 / its days.

## 4. Business rules

### Priority and impact

- **Priority** = the share of the site's views a finding (or insight) affects: **High ≥ 5%,
  Medium ≥ 1%, else Low**. An insight takes its most urgent finding's priority, or more when its
  findings together touch many views.
- **Impact** = views affected × weight (how much it hurts):

  | Finding | Weight |
  | --- | --- |
  | Missing page (404) | 1 (the visit is lost) |
  | JavaScript error: the site's / a third party's / browser or network noise | 0.8 / 0.2 / 0.05 |
  | Slow loading (LCP) poor / needs improvement | 0.6 / 0.36 |
  | Slow interaction (INP) | 0.5 (× 0.6 when needs improvement) |
  | Layout shift (CLS) | 0.4 (× 0.6 when needs improvement) |
  | Slow server response (TTFB, site-wide, ≥ 10 samples) | 0.3 |
  | Broken file | 0.6 × its severity (below) |
  | Dead click | 0.35 |
  | Clicked images that don't open; a first block nobody clicks | 0.15 |
  | A goal block few visitors reach | 0.12 |
  | Redirect | a quick single hop (< 100 ms): 0.02; else 0.15 × (p75 ms / 300, 1 to 4) × hops |

- **Broken-file severity:** the site's own file: missing (404 / 410 / 400) 1, forbidden 0.9,
  server error 0.8, no answer 0.3, rate-limited 0.2, other 0.6. A third party's: missing 0.6,
  forbidden 0.3, server error 0.2, rate-limited or no answer 0.1, other 0.3. Trackers blocked by
  visitors' ad blockers (Google Tag Manager, Analytics, Meta, Hotjar, Adobe Launch…): 0.05.
- **Order of the list:** High, Medium, Low; within a priority by **fix leverage** (below), then
  impact.
- **Fix leverage:** every finding keeps the views it affects; a view's impact is its worst
  issue's weight, so a view with several issues counts once and fixing its worst issue lowers it to
  the next. Fixes are picked greedily (lazy greedy: each step the fix that removes the most
  remaining impact), up to 15.

### Minimums to be a finding

- Redirects and the site's own errors: 2 samples; third-party and browser errors: 3.
- Speed: a page and metric whose p75 isn't good, with 3 or more readings.
- Dead clicks: 3 distinct **visits** (not clicks: three clicks by one visitor are one visit);
  containers, menus and controls are left out. Clicked images: 3 samples.
- A goal block (form, signup, subscribe, contact, booking, quote, demo, pricing…) few reach: seen
  by under 35% of the page's visits, 2+ samples, on a page with 10+ samples.
- A first block nobody clicks: seen by 70%+, clicked by under 3%, on a page with 30+ samples and
  links.
- Block health tags: behind 15%+ of the site's layout shift, slow loading (it holds the LCP
  element) or slow interactions (each 5+ samples); a JavaScript error from its code (2+); dead
  clicks on it (3+). Block weights: loading 0.6, layout shift and interaction 0.5, errors 0.8,
  dead clicks 0.35.

### Core Web Vitals (p75, "3 in 4 visitors")

| Metric | Good | Poor |
| --- | --- | --- |
| Loading (LCP) | ≤ 2.5 s | > 4 s |
| Layout shift (CLS) | ≤ 0.1 | > 0.25 |
| Interaction (INP) | ≤ 200 ms | > 500 ms |
| Server response (TTFB) | ≤ 800 ms | > 1.8 s |

- "Loads slowly **on mobile**" only when mobile is slow and desktop is good (or has too few
  readings).
- iPhones report Core Web Vitals only since iOS 26.
- The **block** of an element comes from Operational Telemetry's selector, which starts at the
  block (`.carousel .carousel-slide img` → carousel; `.block.hero`, `.hero-image` → hero;
  `header …` → header; `.default-content-wrapper` → default content); a script's block from its
  path (`/blocks/<name>/<name>.js`).

### Insights (one per root cause, one per entry)

- **Speed:** one insight per page and metric ("The home page loads slowly (4.2 s), in the hero
  block"); it names the block and on how many other pages the same block does it ("one fix in
  blocks/carousel/ helps them all") and offers the block's prompt.
- **Missing pages:** one per address ("Visitors hit a missing page, /old-pricing"). Scanner probes
  (`/wp-login.php`, `.env`, `xmlrpc`, `phpmyadmin`…, `PROBE` in `not-found.js`) are never
  findings.
- **Broken files:** one per file and status ("A file fails to load (404 Not found):
  /icons/null.svg"). Areas: **404 pages** = everything answering 404 or 410 (pages and files);
  **Failing files** = other failures (401, 403, 429, 5xx, no answer).
- **Redirects:** one per page reached ("Visitors reach /about through 2 redirects (640 ms)"). A hop
  count above 20 is read as one redirect of unknown length. Operational Telemetry records the page
  reached, not the old address.
- **Errors:** clusters: the same root cause in different browser wordings is one finding
  (Safari "Can't find variable: x" = Chrome "x is not defined"; "null is not an object (evaluating
  'a.b')" = "Cannot read properties of null (reading 'b')" = Firefox "a is null" / "x is
  undefined"; destructuring, not a function, invalid URL, JSON and missing-export families). A
  missing global (a library not loaded) anywhere is one problem; otherwise the same normalized
  message in the same file or inline script. Browser and network noise (failed dynamic imports,
  ResizeObserver loop, "Script error.", failed fetches) is one insight, last, low.
- **Errors with no location:** an unhandled rejection records only its time (no file, line or
  message). Title: "A promise fails with nothing to catch it, on <page>"; next step "A developer
  finds it from the clues in the details". The popup's Where says "not recorded" and why, and
  **Clues to find it**: When (median time after page start, the middle half, the phase: loading
  < 1.5 s, finishing loading < 3 s, else after load: delayed.js, a third party or a click); files
  that failed in the same visits (≥ 10% of them and ≥ 20 points more than other visits to the same
  pages); blocks those visits had (≥ 50% and ≥ 20 points more; the comparison needs 10 other
  visits). The fix prompt carries the same clues.
- **Clicks and reach:** one per page ("Only 17% of visitors reach the signup form in the footer on
  /menu", "Visitors click the link in the cards block on /about, but nothing happens": a selector
  ending in a bare tag is named with its block).
- **Titles** are plain language: no percentiles, no raw selectors, pages as "the home page" or the
  path. Each insight has one sentence of why and one **next step** naming who does it ("A developer
  fixes blocks/cards/", "An author …").

### What to do about a broken file

| Status | The site's own file | A third party's file |
| --- | --- | --- |
| 404 / 410 / 400 | Publish it, fix the link or redirect it (`null` / `undefined` in the address: code builds it from an empty value) | Update the address from the provider's docs, or remove it |
| 403 / 401 / 451 | Published and not protected? CDN bot, hotlink or region rules | The service's allowed domains, keys or regions |
| 429 | Usually nothing; the CDN's rate limits if real visitors hit it | The visitor's own traffic: nothing on the page |
| 5xx / 408 | CDN and origin logs; a fragment or API failing under load | The provider's outage: the page must work without it |
| 0 (no answer) | Use https:// on the site | Ad blockers or network: the page must work without it |

### Who fixes it and the prompts

- **Code findings** (errors, speed, dead clicks and clicked images, the site's own scripts and
  styles, addresses built from nothing such as `/null`): **Copy fix prompt** (`codePrompt`, or
  `blockPrompt` for a block with all its problems) asks a coding agent in the site's repository to
  find the root cause, make the smallest fix (never in `scripts/aem.js`), test on the pages listed
  on the branch preview and open a pull request, or say where it belongs if not in the repository.
- **Content findings** (missing pages, redirects, goal blocks few reach, a first block nobody
  clicks, third-party settings): **Ask Coworker** (`opportunityPrompt`; `missingPrompt` for a
  missing page: find the page the address should lead to and draft the redirects sheet row, or
  "leave as 404", never the home page as a catch-all). Coworker works on Experience Workspace
  content, not the code. Every prompt says "draft only, don't publish".
- The app has **no** download or copy-the-whole-result buttons.

### The value of a fix (`value.js`)

- **Measured gains**, per month, assuming the fix brings every affected visit to the target (the
  most a fix can give): the visits a month that would no longer hit it; for speed the time each
  slow visit saves (down to "good"), the visitors' waiting saved a month and the share of fast
  visits across the site before → after; for layout shift the stable share; for redirects the time
  saved per redirected visit and the waiting saved.
- **Engagement estimate:** the share of visits that clicked something, with the problem against
  without it (speed: visits to the same pages with a good reading, TTFB across the site; redirects:
  the same page's visits that weren't redirected; errors and files: other visits to the same pages,
  or the rest of the site when those are under 10 samples). Two-proportion z-test: "Likely real
  (95% confidence)" or "Could be chance: treat it as a hint"; "No sign that it lowers engagement"
  within a point; "Not enough data to estimate" under 10 samples a side (`MIN_SAMPLES`).
  **Not estimated, and nothing shown**, when the problem is on 90%+ of its pages' views
  (`MAX_COVERAGE`), for missing pages (nothing to compare with), clicks and reach (visits picked by
  what they clicked) and browser noise. It is a comparison, not proof.
- **Overall gains** (`areaGains`): the same per impact area and in total, each visit once however
  many problems touch it; per visit the waiting is the larger of loading and redirect time plus the
  interaction delay; noise left out; follows the visitors segment only.
- **Never shown:** money (no revenue in the data), conversions, retention (no visitor or session
  id).

### Segments and page types

- Devices: iPhone / iPad, Android, Mac, Windows, Linux, Other. Locale: the first path segment
  (`/en/`, `/en-gb/`), else the page's `language` checkpoint, else "(none)". A segment re-analyses the whole briefing.
- Page types come from address rules (Operational Telemetry has none), `Type: regular expression`
  per line, against the lower-case path, first match wins, else Other. Defaults (`DEFAULT_RULES`):
  Home, Cart and checkout, Account, Search, Product, Article, Help, Landing, Listing. **Edit page
  types** changes them for the session only (`sessionRules`, per host; nothing stored).

## 5. The screen

1. **Header:** "OpTel Insights" and **Open in OpTel Explorer** (top right). The link follows the
   form: `domain`, `view` (`week` for 7 days, `month` for 30, else `custom` with `startDate` /
   `endDate` ending yesterday) and `domainkey` (Explorer links carry the key by design). Then one
   intro sentence.
2. **Form** (a card, one row on desktop): Experience Workspace's `sl-input`, `sl-select`,
   `sl-button`; plain HTML fields if they don't load in 6 s. Info tooltips on the labels (hover,
   focus or tap; Esc closes). Hidden after a run; **Edit** opens it again.
3. **Loader:** spinner, step ("Reading Operational Telemetry data: day 3 of 30"), progress bar.
4. **Errors:** form problems on the field (red, message under it, field focused, `aria-invalid`
   and the message as its description; cleared as you type). Data problems above the results with
   the focus back on Find opportunities: 401 "no data under <domain> for this key" (unknown or
   mistyped domain), 403 "the key isn't valid for <domain>", 429 / 5xx "busy, try again in a
   minute", no connection, unreadable answer; a `branch--site--org.aem.page/live` address adds "the
   data is usually under the live domain".
5. **Top bar** (once the site summary scrolls away; hidden inside Experience Workspace's frame):
   icon and name, the site's icon, host and period, views, the problem in red, the issues.
6. **Site summary:** the site's icon (its `/favicon.ico`, `/favicon.svg`, `/apple-touch-icon.png`
   or `/icons/favicon.svg`; none if none loads), host, period, **Edit**; facts: Period, Page views,
   Pages, Samples, Loading, Layout shift, Interaction (p75, a coloured dot, rating, a good / needs
   work / poor bar); notes (thin data, other hosts left out, the domain as recorded).
7. **Gains panel** (two columns from 900px): left, ten dots ("8 in 10 visits run into a problem")
   and **If you fix them** (up to three green stat tiles); right, **Where fixing helps most**: a
   carousel of area tiles (two and about 12% of the third; one and 12% on phones), biggest first
   ("Biggest win"), arrows on hover (always on touch), no autoplay; a tile filters the list to its
   area.
8. **Filters panel** (left, sticky; above the list on phones): **Filters** with a count and
   **Clear filters**; **Items per page** 10 / 20 (default) / 25 / 50 / 100; then an accordion (one
   group open): **Impact area** (open first, with "N% of the impact"), **Priority**, **Visitors**
   (device, page type, locale, **Edit page types**), **Data** (hide thin data). Every option shows
   its count given the other filters.
9. **What to fix (N):** a sticky heading bar with the quick search (centre) and **Sort by**
   (priority, impact, visits affected, A–Z); "Showing … (n of N)" when filtered; column headings
   (Impact area / Issue and next step / Priority / Visits affected). Rows: a bar in the area's
   colour with its icon and name, title, why · Next, priority pill (and the response code, "thin
   data"), visits a month affected ("~59K", "a month · 3% of visits"), a popup icon. **Show N more ·
   N left** below. The search matches every word in any order over titles, why, next step, area,
   priority, code, pages, addresses, elements, blocks and error messages, highlights matches, and
   narrows only the filtered list.
10. **Popup** (one layout for every type; `detail.js`): eyebrow (type · who fixes · priority),
    title; **Where**, **Views** ("~36,000 in the last month (7.5% of all, 360 samples)"), **Last
    seen** ("10 Dec 2026 (first seen 11 Nov)" or "(only that day)"); cards **What it means**,
    **Likely cause**, **How to fix**; **If you fix this** (gains | engagement, two columns);
    **Browsers** (only speed, errors, files, noise) and **Views affected, per day** (average, peak,
    scale, first and last day; per week over 62 days, weeks counted back from the latest day;
    every day of the period filled); the table for its type (speed: one **Pages this fix speeds
    up** / **steadies** table when the block does it on more than one page; redirect: **How
    visitors got here**; clicks and reach: **What the data shows**; missing page: **How visitors got
    here** and **Links on this site**); **Pages where it happens** (**Pages that load this file**);
    the action button and **Close** (×, Esc, a click outside). JavaScript errors have their own
    popup (location or clues, variants, pages, prompt). The page behind doesn't scroll; focus
    returns to the row.

### Design system

- **Experience Workspace's nx2 styles** (`https://da.live/nx2/styles/styles.css`, linked first):
  Adobe Clean and the Spectrum 2 tokens (`--s2-*`). Our CSS comes after and sets
  `color-scheme: light`. Follow the Experience Workspace style guide.
- **Light only** (Dec 2026, the owner's decision): no dark theme, as Experience Workspace is light.
  The nx2 tokens are `light-dark()` pairs; `color-scheme: light` makes them resolve to light, also
  inside the `sl-` components. Don't add `light-dark()`, `prefers-color-scheme` or a theme switch.
- **Status colours:** `--good`, `--warn`, `--bad` (fills, dots, borders) and `--good-ink`,
  `--warn-ink`, `--bad-ink` (text, Spectrum 2 1100 shades, WCAG AA 4.5:1 on their tint and on
  white). Grey text no lighter than `--s2-gray-700` on grey backgrounds.
- **Area colours:** a validated categorical palette (`--area-*`, in a fixed order), never status colours; each area also has a line icon (Speed gauge, Errors warning
  triangle, 404 pages page with ?, Failing files page with ×, Redirects turning arrow, Clicks and
  reach pointer), so colour never carries identity alone.
- **Buttons:** `.btn` matches `sl-button` (5px 14px, 18px line, 700 14px, radius 16px, accent
  `--s2-blue-900`). The popups keep `.btn` (they need the "Copied" state and the AI-gradient
  border).
- **Layout:** mobile first, breakpoints 600 / 900 / 1200px; compact and professional, light
  surfaces, little colour (tints, not saturated panels).

## 6. Standing decisions (don't undo without asking)

- **Telemetry only:** nothing is read from the site (no `query-index.json`, `sitemap.xml`,
  redirects sheet; no destination matching for missing pages). Reasons: matching is a guess,
  Operational Telemetry also runs on sites without those files, and cross-origin reads hit CORS.
  Ask Coworker finds destinations.
- **Stateless:** no deep links (the key must never be in the address), nothing filled in from the
  site configuration, nothing stored in the browser.
- **No period comparison** (built and removed: "not value proofed"), no fix verification through
  it, unless asked.
- **Value = measured gains + engagement estimate.** No money inputs (a later option).
- **One page, each finding once, one insight per entry;** no tabs, no Explore view, no duplicate
  lists, no dense tables; don't group findings across pages in the list.
- **Removed on purpose:** the health strip; In short; Fix these first; the "N fixes remove X% of
  the impact" line; the audience switch and Author / Developer tags; item numbers; the priority
  colour bar; Download results and Copy summary; the device / page-type comparison table and the
  "Loading is slowest on Android" note; the dark hero panel; the dark theme (the app followed the
  system's dark setting until 11 Dec 2026); carousel autoplay and pause; Hide
  filters; the OpTel Explorer line under the title (README only); 6 months and a year in the
  Period menu; the command line.
- **Names:** "Operational Telemetry" in all text (never RUM in the UI or docs); "OpTel
  Explorer". The API field `rumBundles` and host `rum.hlx.page` are real names and stay.
- **Wording:** plain language; "visits a month", "Last seen", "How visitors got here", "Pages
  where it happens"; dates like "10 Dec 2026"; approximations with `~`.
- Known and left as is: a redirect's title uses the p75 time while its tile uses the average; the
  layout-shift stable share counts only visits with a reading.

## 7. Way of working

How the owner works with agents on this tool:

- **Branches and pull requests:** don't commit to `main` unless asked. Work on a branch, open a
  pull request with a link to
  `https://<branch>--optel-insights--mkbansal1.aem.page/tools/apps/optel-insights/optel-insights.html`
  (the repository's AGENTS.md rejects PRs without it), and let the owner merge.
- **Ask first** before anything public or remote beyond the PR: issues or PRs to other
  repositories (e.g. `adobe-rnd/aem-apps`), the DA Marketplace, publishing. This repository is
  public: no customer names or data, no keys, no internal material (e.g. the GarageWeek kit), no
  local paths.
- **Never use a domain key pasted in a chat;** say it should be rotated. Use `emigrationbrewing.com`
  / `open` or made-up data.
- **Iterate in small steps:** the owner reviews screenshots and asks for specific changes. Do what
  was asked, don't add features; when a request is ambiguous, ask with options and a recommendation.
- **Honest data:** every number must come from the data and be explainable; say when data is thin;
  don't show estimates without their caveat; if something can't be measured, say so instead of
  inventing it.
- **UI:** compact, clean, professional, accessible; reuse Experience Workspace's styles and
  components; no new dependencies, no build step.
- **Check before you push:** `npm run lint` (ESLint Airbnb, Stylelint standard; lines ≤ 100),
  then the app in a browser on the open data and on made-up data (see Testing), desktop and phone.
  Report what was and wasn't tested.
- **Keep the docs current** in the same PR: the user README for what users see, the developer
  README for details, and these notes for rules, decisions and history.
- Commit messages: a short subject ("OpTel Insights: …"), a body saying what and why.

## 8. Testing

- **Open data:** `emigrationbrewing.com`, key `open`, a month and three months (loads in seconds;
  it has an unhandled rejection on the home page, redirects, reach and dead clicks).
- **Made-up data:** in a Playwright script, set `window.Worker = undefined` (the worker fetches by
  itself) and replace `window.fetch` with an `addInitScript` that answers
  `bundles.aem.page/bundles/...` with generated bundles (e.g. a slow hero, a carousel shifting on
  three pages, a cards block throwing an error, a failing `/icons/null.svg`, a redirect chain, dead
  clicks, an unhandled rejection with a failing fragment). The generator isn't in the repository
  yet: adding it with a test script is a good next step.
- **Experience Workspace components:** they copy the host's attributes to the element inside, so
  `#site` matches both (use `#site input`, `[data-…]:not([part])`); Playwright needs
  `click({ force: true })` on `sl-button`. `sl-select` doesn't pass `aria-label` on (the app sets
  it on the inner select); attributes are copied but never removed (clear with
  `aria-invalid="false"`); options move inside (the app reads the period names first). Test the
  fallback by blocking `https://da.live/nx2/public/**`.
- **Accessibility:** axe-core (WCAG 2.1 AA + best practices) on the form, results and popups:
  clean. Check that a system set to dark still shows the light app. Keyboard: carousel arrows on focus, popups with Enter, Esc returns to
  the row, tooltips close with Esc. Phone: 375px with no sideways scrolling.
- **Frames:** to test inside a frame from `localhost` in Chrome, use an http parent page and
  `--disable-features=LocalNetworkAccessChecks`. Inside Experience Workspace the top bar hides
  (`html.in-frame`), and copying falls back from the clipboard to `execCommand`, then to a
  selected text box.
- **Screenshots** (`screenshots/`, in the user README): the live app on the open data,
  `emigrationbrewing.com` / `open`, Last 3 months, 1280px wide at 1×:
  `1-form` (the form filled in), `2-overview` (site summary and gains panel), `3-what-to-fix`
  (filters and the first rows), `4-popup-error` (the unhandled rejection with its clues),
  `5-popup-reach` (a form few visitors reach). No dark or phone screenshots (the owner's choice).
  Hide the top bar (`.app-bar`) before taking them; keep each under ~120 KB;
  only open or made-up data.
- **Demo video** (`screenshots/OpTel-Insight-Recording.mp4`, 2:33, 1280×720, ~39 MB; made for
  GarageWeek, Dec 2026): linked from the user README through `video-poster.png` (its title frame
  with a play button) to the file on `main--optel-insights--mkbansal1.aem.live`, as GitHub doesn't
  play a video stored in the repository. The one exception to "only open or made-up data" (the
  owner's decision): it shows a customer site's real data with the site anonymised. Before
  replacing it, check every frame for the site's domain (titles, the address bar, captions, copied
  prompts), its folder names in file paths (`/etc.clientlibs/<site>/…`) and the domain key.
- **Browsers:** Chrome, Safari and Firefox checked by the owner (Dec 2026). Needs Safari 17.5+
  and Firefox 130+ (`light-dark()` in the nx2 tokens, exclusive `<details name>`, module workers with a fallback,
  form-associated custom elements).

## 9. Limits of the data

- Sampled: small pages need longer periods; every number is an estimate with its sample count.
- One stack frame per error (no full trace, no values); the page reached after a redirect, not
  the old address; no page types; no form values, user ids or full browser details (so no
  journeys, retention or revenue); most bots don't run scripts.

## 10. History

- **1–3 Dec 2026, from an opportunity finder to a briefing:** a dashboard of opportunities (404s
  and broken files, speed, redirects and errors), with 404 Rescue folded in. After a team review:
  fix leverage, error clustering, segments with editable page types, the engine in a Web Worker.
  Then a redesign because it was too complex: insights as root causes in plain language with one
  next step, one page, every finding once, the error-style popup for every type, one insight per
  missing address, a filters panel and Sort.
- **9 Dec, rename and value:** RUM Opportunity Finder → OpTel Insights. "If you fix this" in every
  popup, then the overall gains per area. Domain shown once. The gains panel went dark, then light
  (ten dots, three stat tiles, area tiles in the categorical palette). Period comparison and the
  Android note removed.
- **10 Dec, filters and list:** filters card and accordion, sticky top bar, gains in two columns
  with the areas' carousel (no autoplay), area icons, the list with column headings, the area on
  the left, visits a month affected, a centred Show more, sticky headings.
- **11 Dec, telemetry only, popups, hosting, production readiness:** 404s from the telemetry alone;
  popups tidied (How visitors got here, Pages where it happens, the per-day chart, Last seen, one
  speed table, Browsers only where relevant, two-column value, quick search); aem-apps layout,
  nx2 styles, stateless; Open in OpTel Explorer; Period menu like Explorer's (then trimmed to 3
  months); clues for errors with no location; Experience Workspace's form components with a
  fallback; clearer errors; WCAG contrast; moved to this repository (not the GarageWeek kit or
  samples); modules into `scripts/`; the command line removed; these notes.
- **16 Dec, demo video:** the GarageWeek demo video in the user README (Watch the demo), on a
  customer site's data with the site anonymised.

## 11. Status and next steps

Open, in order:
1. **Test inside Experience Workspace** (needs the owner's sign-in): loading in the frame, Copy fix
   prompt and Ask Coworker (copying inside the frame), Open in OpTel Explorer, the page-type
   dialog.
2. **Tests in the repository:** the made-up data generator and a Playwright script for every popup
   type, the fallback and axe.
3. Optionally **propose it to `adobe-rnd/aem-apps`** (steps in the developer README) and send the
   **DA Marketplace** row (Title OpTel Insights, Category Extension, Type App, Status Early Access,
   Doc Url the README, Try Url the Experience Workspace address, Logo `icon.svg`). Public: ask
   first.

Ideas not built (ask before starting): fix verification before / after a release date, optional
money inputs, fix with an agent → pull request, MCP tools and a skill with real numbers, an
AI-written summary (no LLM service chosen; may telemetry be sent to it?), a portfolio view across
sites, release correlation, resource and third-party intelligence, more modules (form funnel,
campaign landing pages, localization demand, journeys).
