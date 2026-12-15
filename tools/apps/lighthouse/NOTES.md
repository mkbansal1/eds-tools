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
    read-sheet.js        reads an uploaded .xlsx (first sheet) or .csv, with no library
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

1. **Input:** a file (read by `scripts/read-sheet.js`, first sheet, first non-empty row =
   headers) or pasted text. The mode
   comes from the columns (see the README's "Which lists work"): `pairs` (live and EDS), `eds` or
   `source`. Pasted text: one URL per line is `eds`, two per line is `pairs`, a mix is an error.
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
6. **Retry unfinished requests:** runs every job of the run without a successful result: failed,
   or never started because of **Cancel**. Results already in are kept. It needs a key in the
   field (it says so if it's empty).
7. **Results:** `parseResult` keeps the four category scores (0 to 100), LCP, CLS, TBT, FCP,
   Speed Index, TTI, Max Potential FID, the `is-crawlable` audit and CrUX field data.
8. **Excel:** on **Download Excel**, `scripts/excel.js` and ExcelJS load (the button shows
   "Preparing Excel…"); if that fails, a message says so and the button comes back.

**Reading files without a library** (`scripts/read-sheet.js`, Dec 2026, replacing SheetJS's
950 KB): an `.xlsx` is a zip of XML files. The reader finds the zip's central directory,
inflates the entries it needs with the browser's `DecompressionStream('deflate-raw')` (Chrome 103,
Firefox 113, Safari 16.4), and reads `xl/workbook.xml` and its relationships (the first sheet's
path), `xl/sharedStrings.xml` and the sheet with `DOMParser`. Cells: shared strings (`t="s"`),
inline strings, rich text (phonetic hints left out), numbers; columns come from the cell
references, so gaps keep their place. CSV: RFC 4180 quotes, a byte-order mark, and the delimiter
of the first line (comma, semicolon or tab). Old `.xls` (BIFF) files are refused with a message
to save as `.xlsx` or CSV. 5,000 rows read in about 0.2 s.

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
  it adds that a fair comparison needs the EDS pages' production address.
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
  form is one card: **Pages** (label, (i), **Upload Excel or CSV** on the right) over a 4-line
  box, then one row with the API key ((i) and **Clear**), Mobile / Desktop and **Run analysis**.
  Help lives in the (i) tips, not on the page. A 4px progress line. Results: Mobile / Desktop on
  the left and the actions on the right on one line; tiles 22px numbers; table rows 13px with the
  page's Live and EDS links on the same line. Body text 14px, small text 12px.
- **Form fields are plain HTML** styled like Experience Workspace's components (8px radius; pill
  buttons, accent `--s2-blue-900`). The nx2 components have no file upload or checkbox, and plain
  fields keep the form working if da.live's scripts can't load. The file input sits, visually
  hidden but focusable, inside the **Upload** label.
- **Status colours:** `--good`, `--warn`, `--bad` for borders, `--good-ink`, `--warn-ink`,
  `--bad-ink` for text on their tints (Spectrum 2 1100 shades, WCAG AA).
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
  - mode detection for files and pasted text;
  - the file reader: `.xlsx` files written by ExcelJS (shared and inline strings, rich text, a
    hyperlink cell, a gap column, a second sheet that must be ignored), the tool's own report,
    CSV with semicolons, quotes, a byte-order mark and blank lines, an `.xls` and a broken file
    (their messages), and 5,000 rows;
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
  results). Keep each under about 120 KB.

## 9. Known limitations

- The tab must stay open; a closed tab can't resume.
- About 13 s per request, 2 at a time: 100 URLs on both strategies take 25 to 30 minutes.
- Google's quota: 25,000 requests a day per project.
- Only the first sheet of a workbook is read; pages must be public; it doesn't discover pages.
- The API key is in the request URL (Google's API needs it there), so it shows in the browser's
  developer tools: hence the key restrictions in the README.

## 10. Status and next steps

Done (Dec 2026): moved to `tools/apps/lighthouse/` with `lighthouse.html`, Experience
Workspace's shared styles, an icon, licence headers, a user guide with screenshots, and fixes
(Retry covers cancelled and skipped requests; the form's list is separate from the run's; Retry
asks for a missing key; Download Excel shows progress and errors; the status line resets when a
run starts). Then the owner's decisions: the name stays **Lighthouse Scores**; the aem-apps file
layout (no `assets/` folder); SheetJS replaced by `scripts/read-sheet.js` (`.xls` dropped),
ExcelJS kept; the thin, compact screen.

Open, in order:
1. **Test inside Experience Workspace** (needs the owner's sign-in): the app at the
   Experience Workspace address above, a run, the Excel download from inside the frame.
2. **A real run** with a real key, after the changes above.
3. Optionally add it to the **DA Marketplace** (ask first): Title *Lighthouse Scores*, Category
   *Extension*, Type *App*, Status *Early Access*, Doc Url this folder's README, Try Url the
   Experience Workspace address, Logo `icon.svg`.
