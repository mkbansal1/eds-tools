# Lighthouse Scores: notes for agents and maintainers

How the tool works, the rules it follows, and how to change and test it. The user guide is
[README.md](README.md).

## 1. What it is

A browser app that runs Google PageSpeed Insights (Lighthouse) for a list of page URLs, on Mobile
and Desktop, shows the scores and builds a styled Excel report. With live (source) and EDS URLs
side by side it shows the change per page. It replaces running the `pagespeed-lighthouse`
command-line tool by hand: its scheduling, retries, comparison rules and report layout follow that
tool, so results are comparable.

- **Who uses it:** site owners, developers and account teams showing how fast EDS pages are.
- **Demo data:** only made-up sites (`www.example.com`, `main--mysite--myorg.aem.live`) in docs,
  tests and screenshots: never customer sites or keys.

## 2. Where it lives and how it's served

- **The app:** `tools/apps/lighthouse/lighthouse.html`, laid out like the apps of
  `adobe-rnd/aem-apps`.
  - In Experience Workspace (an iframe):
    `https://da.live/app/mkbansal1/eds-tools/tools/apps/lighthouse/lighthouse`
    (`?ref=<branch>` for a branch).
  - On its own: `https://main--eds-tools--mkbansal1.aem.live/tools/apps/lighthouse/lighthouse.html`;
    a branch: `https://<branch>--eds-tools--mkbansal1.aem.page/tools/apps/lighthouse/lighthouse.html`.
  - Locally: `npx -y @adobe/aem-cli up --no-open`, then
    `http://localhost:3000/tools/apps/lighthouse/lighthouse.html`.
- **No backend, no build step.** Plain ES modules and CSS. AEM Code Sync serves every committed
  file except what `.hlxignore` lists (all `*.md`, so the docs aren't served).
- It doesn't read the site it's served from: it calls only the PageSpeed Insights API, with the
  key typed in the page, so it can be served from any repository.

### Files

```
tools/apps/lighthouse/
  lighthouse.html        the page: heading, one-line intro, the app's container
  lighthouse.js          form, list parsing, API calls, scheduling and retries, results screen,
                         Retry unfinished requests
  lighthouse.css         the app's styles, on Experience Workspace's shared styles
  icon.svg               the icon (favicon, heading, Marketplace logo)
  README.md              user guide
  NOTES.md               this file
  screenshots/           the README's images (see Testing)
  scripts/
    csv.js               reads an uploaded .csv (commas only) and writes the sample file
    validate.js          the input checks: EDS and live addresses, the API key
    excel.js             the Excel report (Dashboard, Results, Detailed Metrics, Comparison)
  vendor/
    exceljs.min.js       ExcelJS 4.4.0 (MIT): writes the report
```

Every source file of ours starts with the Apache 2.0 licence header ("Copyright 2026 Adobe Systems
Incorporated"), as `adobe-rnd/aem-apps` requires. Keep it on new files. ExcelJS keeps its own licence
banner.

The layout follows `adobe-rnd/aem-apps`: `<name>.html`, `<name>.js` and `<name>.css` at the top of
the folder, helper modules in a named subfolder (`scripts/`), and the one library in `vendor/`.

## 3. How it works

1. **Input** (the owner's decision, Dec 2026: pasted text or a CSV file, **commas only**):
   - **CSV upload** (`scripts/csv.js`): `.csv` files only (others get a message to save as CSV
     (Comma delimited) from Excel). RFC 4180: quoted fields may hold commas, line breaks and
     doubled quotes; a byte-order mark and blank lines are ignored. The first row names the
     columns; the mode comes from them: `Source URL` + `EDS URL` is `pairs`, `EDS URL` (or `URL`)
     is `eds`, `Source URL` is `source` (aliases: `Live URL`, `Source`, `Live`, `EDS`, `AEM URL`,
     `Page URL`, any case). A file saved with semicolons has one column named
     `Source URL;EDS URL`, so it gets the "No address column found" message.
   - **Pasted text:** split on line breaks, then on commas. One address per line is `eds`, two
     (live, EDS) is `pairs`; the layout most lines use wins (a tie is `eds`), and lines in the
     other layout, or with more than two addresses, are skipped with a reason. A first line
     without `http(s)://` (a copied header row) is ignored.
   - **Checks** (`scripts/validate.js`, each returns '' or a sentence for the user):
     - `checkEds`: `https://<branch>--<repo>--<org>.aem.live` (each part letters, digits and
       single hyphens; `--` between them), with specific reasons for `.aem.page`, other domains,
       the wrong pattern and `http://`;
     - `checkSource`: any full `http(s)://` address;
     - both refuse whitespace (the URL parser would encode a space or drop a tab, turning two
       addresses into one wrong one; two addresses with a space between get "Separate the two
       addresses with a comma.");
     - `checkApiKey`: 39 characters, starting with `AIza`, letters, digits, `-` and `_`
       (Google's API key format). Shown under the key once something is typed; the field gets
       `aria-invalid`.
   - **Invalid lines are skipped** (the owner's choice, Dec 2026): the valid ones can run; a
     warning box under the box lists the first 5 as "Line N: reason" with the line's text, then
     "and N more". CSV line numbers are the file's (`row.line` from `parseCsv`, blank lines
     counted). A live-only CSV (`Source URL` only) is still accepted (the owner's choice).
   - **The line under the box** (`readyText`) says what is ready, with a green check: "5 page
     pairs ready to compare", "6 pages ready to score", "2 live pages ready to score"; "No valid
     pages to score yet." (red) when none is valid, and file errors in red.
   - **Run analysis** is disabled until there is a valid page, a valid key and a device;
     `blocker()` gives the first missing one, shown under the button.
   - **The sample** (`Download sample` next to **Upload CSV**, and in the Pages help): made in the
     browser from `SAMPLE_ROWS` as a Blob URL, `lighthouse-scores-sample.csv`, both columns and
     three made-up pairs. There is no sample file in the repository: the rows live next to the
     code that reads them, so the two can't drift apart.
2. **The list in the form vs the run's list:** the form's list (`input`) becomes the run's list
   (`state`) only when **Run analysis** is clicked. Editing the form during or after a run never
   changes the results or what Retry runs. **Run analysis** stays disabled during a run.
3. **Jobs:** one per unique URL and strategy, ordered URL by URL (a page's Mobile and Desktop run
   together). `state.jobs` keeps them for Retry.
4. **Scheduling:** 2 requests in flight, at least 250 ms between request starts, 120 s timeout per
   request. A 429 pauses every worker.
5. **Retries:**

   | Situation | Behaviour |
   |---|---|
   | HTTP 429, 5xx, network error | up to 4 retries, backoff 1 s doubling to 60 s, with jitter |
   | `NOT_HTML`, `FAILED_DOCUMENT_REQUEST`, `ERRORED_DOCUMENT_REQUEST` (HTTP 400) | 2 retries (5 s, 10 s); after the main run, wait 30 s and retry, then 60 s and retry once more |
   | other 4xx, invalid URL | not retried |

   In long runs Google's fetch of an `aem.live` page sometimes gets a non-HTML answer that passes
   moments later; the extra passes remove most of these failures.
   **Errors that stop the run** (`FATAL`, `fatalKind`, the owner's choice): an invalid key
   (`API_KEY_INVALID`), a website restriction (`API_KEY_HTTP_REFERRER_BLOCKED`), the API not
   enabled (`SERVICE_DISABLED`), the API blocked for the key (`API_KEY_SERVICE_BLOCKED`), the
   quota (429 after its retries) or another 401/403. The first one aborts the other requests and
   the results area shows one message (title, what to do, Google's message) instead of a table.
   A failure on one page (e.g. `NOT_HTML`, an invalid URL) doesn't stop the run: it shows in
   the table with its reason.
6. **Retry unfinished requests:** runs every job of the run without a successful result: failed,
   or never started because of **Cancel**. Results already in are kept. It needs a key in the
   field (it says so if it's empty).
7. **Results:** `parseResult` keeps the four category scores (0 to 100), LCP, CLS, TBT, FCP,
   Speed Index, TTI, Max Potential FID, the `is-crawlable` audit and CrUX field data.
8. **Excel:** on **Download Excel**, `scripts/excel.js` and ExcelJS load (the button shows
   "Preparing Excel…"); if that fails, a message says so and the button comes back.

No library reads the input (SheetJS was removed in Dec 2026, then Excel input altogether).
ExcelJS (about 950 KB) loads only on **Download Excel**, so the page itself stays light. Writing
the styled report ourselves (fills, conditional formatting, data bars, frozen panes) would be a
large rewrite, so it stays.

## 4. Business rules

- **Score bands:** good 90 to 100, average 50 to 89, poor 0 to 49, n/a when there's no score.
- **Averages** ignore failed requests and are rounded (tiles: whole numbers; comparison: one
  decimal).
- **Comparison** (same as the CLI): a positive change always means EDS is better (scores: EDS
  minus live; timings: live minus EDS). Within 2 points (scores) or 5% (timings) is "same".
  Improvement % = (EDS average − live average) / live average.
- **Pair status:** Success (both scored), Partial (one), Failed (neither).
- **Ranking** (Dashboard): Top and Lowest performers by the average of Mobile and Desktop
  performance; ties by LCP, then URL, so the two lists never share a page. Comparison movers: by
  the percentage change in performance, Desktop first.
- **The SEO note:** shown only when the `is-crawlable` audit actually fails on an `aem.page` /
  `aem.live` / `hlx.page` / `hlx.live` URL (they send `X-Robots-Tag: noindex`). In `pairs` mode
  it adds that the live pages aren't affected, so the EDS SEO scores are lower than they will be
  on the production address (EDS addresses must be aem.live, so there's no other way to run it).
- **PWA** isn't measured: Lighthouse no longer has that category.

## 5. Configuration

Constants at the top of `lighthouse.js` (no environment file: it's a static page):

| Constant | Value | Meaning |
|---|---|---|
| `PSI_ENDPOINT` | `https://www.googleapis.com/pagespeedonline/v5/runPagespeed` | the Google API (a fixed public endpoint) |
| `CONCURRENCY` | 2 | requests in flight |
| `MIN_SPACING_MS` | 250 | minimum gap between request starts |
| `MAX_RETRIES` | 4 | retries for 429, 5xx and network errors |
| `RETRY_BASE_MS` / `RETRY_MAX_MS` | 1000 / 60000 | backoff start and cap |
| `DOC_RETRIES` | 2 | retries for `NOT_HTML`-style errors per request |
| `RETRY_PASS_WAITS_MS` | 30 s, 60 s | waits before the two extra retry passes |
| `TIMEOUT_MS` | 120000 | per-request timeout |

The API key is the only runtime setting. It is kept in `sessionStorage` (`lh-key`); where a frame
blocks storage, it stays in the field only.

## 6. The screen and design

- **Experience Workspace's shared styles** (`https://da.live/nx2/styles/styles.css`, linked
  first): Adobe Clean and the Spectrum 2 tokens (`--s2-*`). Our CSS comes after and sets
  `color-scheme: light`. Light only, as Experience Workspace is.
- **Thin and compact** (Dec 2026, the owner's choice): a 24px heading and a one-line intro; the
  form is one card in two columns:
  - left, **Pages**: label and (i), with **Download sample** and **Upload CSV** on the right; a
    box that starts at 4 lines and grows with the list up to 12, then scrolls
    (`field-sizing: content`; elsewhere, such as Firefox, a few lines of script set its
    height); the example text in the empty box shows the format; the ready line under it;
  - right (280px, a divider on its left), **API key** and (i), the key field with a clear (×)
    button inside it (shown only when there is a key), Mobile / Desktop, and **Run analysis**
    filling the column (Cancel beside it during a run);
  - below 900px the columns stack.
  Help lives in the (i) popups, not on the page. A 4px progress line. The status line shows only
  during a run, after Cancel, or for a message (no "Done."). Results: Mobile / Desktop on the
  left and the actions on the right on one line; tiles 22px numbers; table rows 13px; the
  single-list table shows the address only and a plain status (Scored, Failed: …, Not run).
  Body text 14px, small text 12px. Writing assistants (Grammarly) are switched off on the box.
- **Form fields are plain HTML** styled like Experience Workspace's components (8px radius; pill
  buttons, accent `--s2-blue-900`). The nx2 components have no file upload or checkbox, and plain
  fields keep the form working if da.live's scripts can't load. The file input sits, visually
  hidden but focusable, inside the **Upload** label.
- **No password field on the page** (Dec 2026, after Enter and the arrow keys stopped working in
  the Pages box in the owner's Chrome): password managers treat the field before a password
  field as a "username" field and attach a menu to it, which takes over Enter and the arrow keys.
  So the API key is a text field shown as dots (`-webkit-text-security: disc`, class `masked`),
  with copy and cut blocked like a password field; where a browser can't mask a text field it
  stays `type="password"`. Both fields carry the opt-outs password managers respect
  (`autocomplete="off"`, `data-1p-ignore`, `data-lpignore`, `data-bwignore`,
  `data-form-type="other"`), and the box Grammarly's (`data-gramm`, `data-gramm_editor`,
  `data-enable-grammarly`). Keep the page free of password fields.
- **Status colours:** `--good`, `--warn`, `--bad` for borders, `--good-ink`, `--warn-ink`,
  `--bad-ink` for text on their tints (Spectrum 2 1100 shades, WCAG AA).
- **Help popups** (`helpDialog`): an (i) button (`aria-haspopup="dialog"`, labelled with the
  popup's title) opens a modal `<dialog>` with `showModal()`: it traps focus, Esc closes it, and
  focus returns to the button. `closedby="any"` closes it on a click outside; Safari doesn't
  support `closedby` yet, so a small click handler does the same there. Layout (680px wide):
  a header with an icon badge, the title and a one-line summary (tinted, with ×); the body
  scrolls; a footer with **Close** and the main action. Building blocks: `section` (an
  uppercase heading), `example` (a labelled code block, one address or pair per line, never
  wrapped: it scrolls sideways when narrow), `columnsTable` (CSV columns and their result),
  `steps` (numbered), `callout` (a tinted box with checked points). Two popups:
  - **Adding pages**: pasting with two examples (Score pages, Compare live and EDS pages, two
    rows each), the CSV columns table, "Before you run"; footer action **Download sample CSV**;
  - **Google PageSpeed Insights API key**: three steps to get a key and the quota, "Keep it
    secure"; footer action **Get an API key**.
  Plain, professional wording; keep them short and in step with the code. Not used: Invoker Commands (`commandfor`), which need Safari 26.2 or a
  third-party polyfill.
- **Inside Experience Workspace** (a frame) the page gets `html.in-frame` and a smaller top
  margin.
- Everything the app draws is in `#lhx` (`.lhx …` selectors). Page text is set with
  `textContent`, never as HTML; links accept only `http://` and `https://` URLs.
- Mobile first: no sideways scrolling at 375px; wide tables scroll inside their frame.

## 7. Way of working

- Work on a branch and open a pull request with the link
  `https://<branch>--eds-tools--mkbansal1.aem.page/tools/apps/lighthouse/lighthouse.html` (the
  repository's AGENTS.md rejects PRs without it).
- **Ask first** before anything public beyond the PR: the DA Marketplace, `adobe-rnd/aem-apps`,
  publishing.
- **Never use an API key pasted in a chat;** say it should be rotated. Tests use made-up keys and a
  mocked API.
- `npm run lint` (ESLint Airbnb, Stylelint standard) before pushing.
- Keep the README (what users see) and these notes (how it works) current in the same PR.

## 8. Testing

- **Lint:** `npm run lint`.
- **Mocked API:** in a Playwright script, `page.addInitScript` replaces `window.fetch` for
  `https://www.googleapis.com/pagespeedonline/…` with generated PageSpeed answers (scores,
  audits, `is-crawlable`), a delay, and an HTTP 400 for chosen URLs. Check:
  - pasting: comma pairs (with a space after the comma), a header line, single addresses with
    a blank and an invalid line, mixed layouts (the minority skipped), a space or a tab between
    two addresses (skipped, with the comma hint);
  - the EDS rule: `.aem.page`, another domain, `http://`, `main--site.aem.live`,
    `main--my--site--org.aem.live` skipped with their reasons; `feature-x--my-site--my-org`
    accepted; pairs with a single address, three addresses, a live address without `https://`,
    an EDS address on another domain; CSV line numbers with blank lines; a live-only CSV;
  - the key: empty, short, too long, wrong characters (their messages), valid; no device
    ticked; what the hint under Run says in each case;
  - errors that stop the run (mocked 400 `API_KEY_INVALID`, 403 referrer, 403
    `SERVICE_DISABLED`): one message, no table, only the first two requests sent;
  - the sample: downloaded from the link and from the popup, its content, uploaded back
    (3 pairs);
  - uploads: an `.xlsx` (refused), a semicolon file (no address column), an `EDS URL` file with
    an invalid line, a fully quoted CRLF file;
  - the popups: open as modal, focus inside, closed by Esc (focus back on the (i)), by a click
    outside and by Close; on a phone they fit and scroll;
  - a `pairs` run with one failing live page: tiles, Partial status, the SEO note with its fair
    comparison sentence;
  - **Download Excel** (the file downloads; with a broken `window.ExcelJS` the error message
    shows and the button comes back);
  - **Cancel** mid-run, then **Retry unfinished requests**: it runs the cancelled and the skipped
    requests and keeps the finished ones; with an empty key it asks for one;
  - editing the list during a run keeps **Run analysis** disabled;
  - in a frame (an iframe on a test page): `html.in-frame`, and the form works;
  - 375px wide: no sideways scrolling.
- **Real run:** with a real key on public made-up or own pages, both strategies; open the Excel
  report and check its sheets.
- **Screenshots** (`screenshots/`, in the README): the mocked API, made-up sites, 1280px wide:
  `1-form` (pairs pasted, a dummy key), `2-compare` (pairs results), `3-scores` (EDS-only
  results), `4-help` (the Adding pages popup). Keep each under about 120 KB.

## 9. Known limitations

- The tab must stay open; a closed tab can't resume.
- About 13 s per request, 2 at a time: 100 URLs on both strategies take 25 to 30 minutes.
- Google's quota: 25,000 requests a day per project.
- Input is pasted text or a comma-separated CSV file only; pages must be public; it doesn't
  discover pages.
- The API key is in the request URL (Google's API needs it there), so it shows in the browser's
  developer tools: hence the key restrictions in the README.

## 10. Status and next steps

Done (Dec 2026): moved to `tools/apps/lighthouse/` with `lighthouse.html`, Experience
Workspace's shared styles, an icon, licence headers, a user guide with screenshots, and fixes
(Retry covers cancelled and skipped requests; the form's list is separate from the run's; Retry
asks for a missing key; Download Excel shows progress and errors; the status line resets when a
run starts). Then the owner's decisions: the name stays **Lighthouse Scores**; the aem-apps file
layout (no `assets/` folder); ExcelJS kept for the report; the thin, compact screen; input
from pasted text or a CSV file only, commas only, with a sample to download; help in (i)
popups.

Open, in order:
1. **Test inside Experience Workspace** (needs the owner's sign-in): the app at the
   Experience Workspace address above, a run, the Excel download from inside the frame.
2. **A real run** with a real key, after the changes above.
3. Optionally add it to the **DA Marketplace** (ask first): Title *Lighthouse Scores*, Category
   *Extension*, Type *App*, Status *Early Access*, Doc Url this folder's README, Try Url the
   Experience Workspace address, Logo `icon.svg`.
