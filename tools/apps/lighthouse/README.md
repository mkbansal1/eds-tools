# EDS Lighthouse Scores Tool

A standalone tool page (`/tools/lighthouse/`) that takes a list of page URLs, runs Google PageSpeed Insights (Lighthouse) for each one, shows the scores on screen and produces a styled Excel report.

It is built to be **EDS-centric**: EDS page URLs are all it needs. It also accepts live (source) URLs only, or both together for a side-by-side comparison.

## Table of contents

1. [Business problem](#business-problem)
2. [Solution at a glance](#solution-at-a-glance)
3. [How to use it](#how-to-use-it)
4. [Input rules](#input-rules)
5. [Business rules](#business-rules)
6. [Approach and architecture](#approach-and-architecture)
7. [Output](#output)
8. [Configuration](#configuration)
9. [Security](#security)
10. [Project rules (AGENTS.md)](#project-rules-agentsmd)
11. [Testing and verification](#testing-and-verification)
12. [Known limitations](#known-limitations)
13. [Troubleshooting](#troubleshooting)
14. [Run locally](#run-locally)
15. [File reference](#file-reference)

## Business problem

Showing that EDS pages are fast needs repeatable Lighthouse numbers (Performance, Accessibility, Best Practices, SEO and Core Web Vitals) for Mobile and Desktop, across many pages, in a format that can be shared.

Before this tool the numbers came from a Node command-line tool (`pagespeed-lighthouse`) that only a developer could run. This page puts the same calculation in front of anyone with a browser:

- No installation, no command line, no `.env` file.
- Input is an Excel or CSV file, which is how URL lists are normally kept.
- Output is both a readable results screen and a downloadable Excel report.
- Only EDS URLs are required. Live URLs are optional.

## Solution at a glance

```mermaid
flowchart LR
  A[Upload Excel or CSV] --> B[Detect columns and mode]
  B --> C[Enter API key and pick Mobile / Desktop]
  C --> D[Run: call Google PageSpeed API per URL]
  D --> E[Retry transient failures]
  E --> F[Results screen: tiles and table]
  F --> G[Download Excel report]
```

- Runs entirely in the browser. There is no backend and nothing is stored on a server.
- The browser calls the Google PageSpeed Insights API (`v5/runPagespeed`) directly with the user's own API key.
- The metric calculation and report layout follow the existing `pagespeed-lighthouse` CLI so results are comparable.

## How to use it

1. Open the page (`/tools/lighthouse/index.html`).
2. **Provide the URLs.** Either upload an Excel (`.xlsx`, `.xls`) or CSV file, or paste URLs into the text box. The **i** button next to the upload field explains which files to choose. The page tells you which mode it detected and how many valid rows it found.
3. **Enter your Google PageSpeed API key.** Use the **Get an API key** link beside the field if you need one. **Clear key** removes it from the field and from the tab's session storage.
4. Choose **Mobile**, **Desktop** or both (both are ticked by default).
5. Click **Run analysis**. A progress bar and status line show progress. **Cancel** stops the run and keeps partial results.
6. Review the score tiles and table. Use the Mobile / Desktop toggle.
7. If any rows failed, click **Retry N failed row(s)** to re-run only those.
8. Click **Download Excel** to get the report.

A 31-URL list with both strategies (62 requests) takes about 8 minutes. The browser tab must stay open while it runs.

## Input rules

The first worksheet of an uploaded file is read. Header names are case-insensitive.

| Mode | Columns needed | Accepted header names |
|---|---|---|
| **EDS only** | One URL column | `EDS URL`, `EDS`, `AEM URL`, or `URL`, `Page URL` |
| **Live (source) only** | One URL column | `Source URL`, `Live URL`, `Source`, `Live` |
| **Live vs EDS** | Two URL columns | Source: `Source URL`, `Live URL`, `Source`, `Live`. EDS: `EDS URL`, `EDS`, `AEM URL` |

Example (EDS only):

```csv
EDS URL
https://main--fox--acs-eds.aem.live/
https://main--fox--acs-eds.aem.live/detail/series/ser000853wtmx/hell-s-kitchen
```

Rules:

- You can upload a file **or** paste URLs. Using one clears the other.
- For files, the first row must be the header row. Pasted text needs no header.
- Pasted URLs: one per line is read as EDS URLs. Two per line (Source, then EDS) separated by a tab, comma or space is read as Live vs EDS. Mixing the two layouts shows an error. A header line pasted from Excel is ignored.
- Rows must contain valid `http://` or `https://` URLs. Rows with an invalid or empty URL are skipped. In Live vs EDS mode, both URLs in the row must be valid.
- Duplicate URLs are analysed once.
- URLs must be **publicly reachable**. Google fetches the page, so protected URLs (for example `*.aem.page` previews behind sign-in) fail. Use public `*.aem.live` or production URLs.
- URLs must return an HTML page. Paths such as `.json` or `.plain.html` are rejected by Lighthouse.

## Business rules

**Mode detection**

- Source and EDS columns both found: Live vs EDS mode.
- Otherwise, an EDS or single URL column found: EDS-only mode.
- Otherwise, a Source column found: Live-only mode (rows and tile labels say Live).
- No usable column: an error message lists the accepted headers.

**Scoring bands** (used for badge colors, tile borders and the Dashboard distribution)

| Band | Performance / category score |
|---|---|
| Good | 90 to 100 |
| Average | 50 to 89 |
| Poor | 0 to 49 |
| N/A | no score, or the analysis failed |

**What is measured** for every URL and strategy:

- Four category scores (0 to 100): Performance, Accessibility, Best Practices, SEO.
- Lab metrics: LCP, FCP, CLS, TBT, Speed Index, TTI, Max Potential FID.
- Field data (real users, from CrUX) when Google has it. Low-traffic or staging sites usually have none, so those columns are blank and "Field: Overall" shows N/A.
- PWA is **not** measured. Lighthouse no longer provides a PWA category.

**Averages and ranking**

- Averages ignore failed analyses and are rounded to whole numbers.
- On-screen score tiles show the average of the EDS pages for the selected strategy.
- Dashboard "Top Performers" and "Lowest Performers" rank pages by the average of their Mobile and Desktop performance. Ties are broken by LCP (faster ranks higher), then by URL, so the two lists never share a page.
- A failed or skipped analysis counts as "Failed" and appears in the Failure Breakdown by error type.

**Retries** (see [Approach](#approach-and-architecture) for the mechanics)

| Situation | Behaviour |
|---|---|
| HTTP 429 (rate limit) or 5xx, or a network error | Retry up to 4 times with growing delays (1 s up to 60 s, with jitter). A 429 pauses all workers. |
| `NOT_HTML` and similar document-fetch errors | Retry 2 times (5 s, then 10 s). After the main run: wait 30 s and retry again, then wait 60 s and retry once more. |
| Invalid URL or other 4xx errors | Not retried. |

## Approach and architecture

**Why client-side.** The Google PageSpeed API accepts browser calls with an API key, so no server is needed. This keeps the tool simple to host (static files on EDS) and keeps each user's key on their own machine.

**Why a standalone page (not an EDS block).** The case-studies portal is a static page with its own header, footer and styles, and the project asked for the tool not to touch existing code. A separate `tools/lighthouse/` folder with its own markup and styles keeps it fully isolated, like the other tools in `tools/`.

**Request scheduling** (mirrors the `pagespeed-lighthouse` CLI):

- 2 requests in flight at a time, with at least 250 ms between request starts.
- Jobs are ordered URL by URL, so a page's Mobile and Desktop runs happen together.
- Each request has a 120 s timeout.

**Why the extra retry passes.** In long runs Google's fetch of an `aem.live` page occasionally gets a non-HTML response and reports `NOT_HTML`. The same page passes moments later. Retrying after a short wait, instead of failing the row, removed these failures in testing (see [Testing](#testing-and-verification)).

**Libraries** (vendored under `assets/vendor/`, loaded only when needed):

| Library | Version | Used for | Loaded |
|---|---|---|---|
| SheetJS | 0.20.3 | Reading the uploaded Excel / CSV | After a file is chosen |
| ExcelJS | 4.4.0 | Writing the styled Excel report | When **Download Excel** is clicked |

Together they are about 1.9 MB, but they never load with the page itself, so the page stays light.

**Cache safety.** The page script and the Excel module are loaded with a version query (`?v=...`) and the page shows a build tag under the API key field, so a stale cached copy is easy to spot and avoid.

## Output

**On screen**

For EDS-only or Live-only input:

- Four score tiles (Performance, Accessibility, Best Practices, SEO), colored by band.
- A table with score badges and LCP, CLS, TBT, FCP and Speed Index for each URL.
- Failed rows show the error text.

For Live vs EDS input the results are laid out as a comparison, one row per page pair:

- Four tiles, one per category, each showing the Live average, the EDS average, the percentage improvement and how many pages are better, worse or unchanged.
- A table with Live, EDS and Change columns for each of the four scores, and Live -> EDS for LCP, FCP, CLS, TBT and Speed Index.
- A Page column with the path and links to both the Live and EDS URL.
- A status per pair (Success, Partial or Failed) with the reason when a side failed.
- Change colors: green means EDS is better, red means EDS is worse, grey means within noise. Noise is 2 points for scores and 5% for timings, the same rules as the CLI report.

**Excel report** (`<input file name>_lighthouse_results.xlsx`)

For EDS-only or Live-only input:

| Sheet | Contents |
|---|---|
| **Dashboard** | KPI tiles (URLs, analyses, successes, failures, retries, average Desktop and Mobile performance, success %), Desktop vs Mobile averages, performance distribution, failure breakdown, Top 10 and Lowest 10 performers |
| **Mobile Results / Desktop Results** | One row per URL: status, four scores, LCP, FCP, CLS, TBT, Speed Index, TTI, retry count, HTTP status, error type and reason, timestamp |
| **Mobile / Desktop Detailed Metrics** | Lighthouse version, final URL, fetch time, display values, Max Potential FID and field data (CrUX) |

Formatting: frozen and filterable header rows, red-yellow-green score colors, data bars on the Dashboard, and highlighted failed rows. When Lighthouse reports "Page is blocked from indexing" for pages on `aem.page` / `aem.live`, the results screen and the Dashboard add a plain-language note ("Why is SEO lower?"): the preview address deliberately asks Google not to list it (an `X-Robots-Tag: noindex` header), which lowers SEO to about 69 and is not a content defect. The note is shown only when the audit actually fails, so it is never claimed without evidence.

For Live vs EDS input the workbook follows the CLI comparison report (3 sheets):

| Sheet | Contents |
|---|---|
| **Dashboard** | Tiles for total pairs, fully successful, partial, failed and total comparisons. Desktop and Mobile tables of Live average, EDS average and Improvement %. Top 10 performance gains and declines in EDS, as percentage change per strategy |
| **Desktop Comparison / Mobile Comparison** | One row per pair: row number, Source URL (Live), EDS URL, status, then Live and EDS scores for Performance, Accessibility, Best Practices and SEO, with red-yellow-green coloring |

Improvement % is `(EDS average - Live average) / Live average`, rounded to one decimal. The comparison sheets have filter buttons but no frozen panes, because Excel can show duplicated rows and columns while scrolling a sheet with frozen panes.

**Reading the numbers**

- Zero values for CLS and TBT mean no layout shift and no blocking time, which is the best result.
- A **Retry Count** above 0 means Google needed more than one attempt and the row recovered.

## Configuration

Values are constants at the top of [`assets/lighthouse.js`](assets/lighthouse.js). There is no environment file because this is a static page.

| Constant | Value | Meaning |
|---|---|---|
| `PSI_ENDPOINT` | `https://www.googleapis.com/pagespeedonline/v5/runPagespeed` | Google PageSpeed API |
| `CONCURRENCY` | 2 | Requests in flight at once |
| `MIN_SPACING_MS` | 250 | Minimum gap between request starts |
| `MAX_RETRIES` | 4 | Retries for 429, 5xx and network errors |
| `RETRY_BASE_MS` / `RETRY_MAX_MS` | 1000 / 60000 | Backoff start and cap |
| `DOC_RETRIES` | 2 | Retries for `NOT_HTML` style errors per request |
| `RETRY_PASS_WAITS_MS` | 30 s, 60 s | Waits before the two extra retry passes |
| `TIMEOUT_MS` | 120000 | Per-request timeout |

The API key is the only runtime setting and is entered on the page.

## Security

- The key is typed into a password field, held in the browser's `sessionStorage` (cleared when the tab closes), and sent only to Google. It is never written to code, committed or logged. The **Clear key** button removes it from the field and from `sessionStorage` at any time.
- Because the call runs in the browser, the key is visible in the browser's developer tools. Treat it accordingly:
  - Restrict it to the **PageSpeed Insights API** (API restriction).
  - Where possible, also restrict it to the sites that host the page (HTTP referrer restriction).
  - Do not show DevTools or share screenshots of network requests.
  - Rotate or delete the key after demos.
- Uploaded files are read locally in the browser and never uploaded anywhere.
- Page content is written to the DOM as text, not HTML, and URLs are only accepted when they start with `http://` or `https://`.

## Project rules (AGENTS.md)

| Rule | How this tool meets it |
|---|---|
| R1 Block selection | No default content, Block Collection or Block Party block covers upload, API calls and results, so a custom page was needed. It is a standalone page rather than a new block. |
| R2 Design tokens | The page is separate from the site's global styles. Its colors, fonts and spacing are defined once as CSS custom properties at the top of `assets/lighthouse.css`, using values taken from the case-studies portal palette. |
| R3 No hardcoded environment values | **Overridden by name for this tool:** the Google API URL is a constant in `lighthouse.js` because it is a fixed public endpoint, not a per-site value. |
| R4 Media | No images or documents are used. |
| R5 Shared content | No shared content is inlined. |
| R6 Self-check | ESLint and Stylelint pass. No existing file was modified. Two new dependencies (SheetJS, ExcelJS) are vendored and loaded on demand. |

## Testing and verification

- **Lint:** ESLint and Stylelint pass on the new files.
- **Logic tests with mocked Google responses:** job ordering, request spacing, concurrency cap, retry counts, the extra retry passes, and the Retry failed rows flow (upload, run, retry, merge results).
- **Real run:** all 31 URLs of the fox sample, Mobile and Desktop, with the real API.
  - Final result 62 of 62 successful, with transient `NOT_HTML` failures recovered by the retry passes.
  - The generated Excel was read back and checked: 5 sheets, correct tiles and no failed rows.
- **Excel layout:** compared with the existing CLI report for sheet names, columns, colors and number formats.

## Known limitations

- The tab must stay open for the whole run. There is no resume after closing it.
- Speed: about 13 s per request, 2 at a time. Large lists take a long time (100 URLs with both strategies is roughly 25 to 30 minutes).
- Google's daily PageSpeed quota applies (default 25,000 requests per day per project).
- Only the first worksheet of an uploaded workbook is read.
- URLs must be public. It cannot analyse sign-in protected previews.
- The tool does not discover pages. The list of URLs must be supplied.
- A page can still show Failed if Google keeps receiving a non-HTML response through all retries. Use **Retry failed rows** and, if it persists, check the page in a browser and with `curl -I`.
- Field (real-user) data is blank for low-traffic sites.

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| "No URL column found" | Header row missing or named differently. Use one of the accepted header names. |
| `NOT_HTML ... text/plain` on a row | Temporary response from the site seen by Google. The tool retries automatically. If it remains, click **Retry failed rows**. |
| HTTP 400 "invalid URL" or similar | The URL is malformed or not public. Open it in a private window to check. |
| HTTP 403 or "key invalid" | Wrong key, the PageSpeed Insights API not enabled for the project, or a key restriction that blocks this site. |
| HTTP 429 | Quota or rate limit. The tool backs off and retries. Wait and retry later if it persists. |
| Old behaviour after an update (for example an old Excel layout) | A cached script. Hard-refresh (Ctrl+Shift+R) and check the build tag under the API key field. |
| Slow progress | Normal for fresh pages (about 13 s each). Cached results from Google return faster. |

## Run locally

From the repository root:

```bash
npx -y @adobe/aem-cli up --no-open --forward-browser-logs
```

Open `http://localhost:3000/tools/lighthouse/index.html`. Run `npm run lint` before committing.

## File reference

| File | Purpose |
|---|---|
| `index.html` | The page: title, description of accepted inputs, form container and footer |
| `assets/lighthouse.js` | Upload and column detection, API calls, scheduling and retries, results screen, Retry failed rows |
| `assets/lighthouse-excel.js` | Builds the Excel report (Dashboard, Results, Detailed Metrics, Comparison) |
| `assets/lighthouse.css` | Self-contained styles and design tokens for the page |
| `assets/vendor/xlsx.full.min.js` | SheetJS, reads uploaded files |
| `assets/vendor/exceljs.min.js` | ExcelJS, writes the report |
| `README.md` | This document |
