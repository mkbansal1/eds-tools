# Lighthouse Scores: notes for agents and maintainers

How the tool works, the rules it follows, and how to change and test it. The user guide is
[README.md](README.md).

## 1. What it is

A browser app that runs Google PageSpeed Insights (Lighthouse) for a list of page URLs, on Mobile
and Desktop, shows the scores and builds a styled Excel report. With live (source) and EDS URLs
side by side it shows the change per page. It replaces running the `pagespeed-lighthouse`
command-line tool by hand: its comparison rules and report layout follow that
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
  lighthouse.js          form, list parsing, API calls and scheduling, the results as they
                         arrive, the help and row-error popups
  lighthouse.css         the app's styles, on Experience Workspace's shared styles
  icon.svg               the icon (favicon, heading, Marketplace logo)
  README.md              user guide
  NOTES.md               this file
  screenshots/           the README's images (see Testing)
  scripts/
    csv.js               reads an uploaded .csv (commas only) and writes the sample file
    validate.js          the input checks: EDS and live addresses, the API key
    details.js           a page's details: condenses Lighthouse's answer, the EDS next steps,
                         the details popup
    excel.js             the Excel report (Dashboard, Results, Detailed Metrics, Comparison)
    controls.js          the form's fields and buttons: Experience Workspace's components, or
                         plain ones of the same look
  vendor/
    exceljs.min.js       ExcelJS 4.4.0 (MIT): writes the report
```

Every source file of ours starts with the Apache 2.0 licence header ("Copyright 2026 Adobe Systems
Incorporated"), as `adobe-rnd/aem-apps` requires. Keep it on new files. ExcelJS keeps its own licence
banner.

`scripts/details.js` also exports the small helpers `lighthouse.js` shares with it (`el`,
`link`, `AEM_HOST`, `closeOnBackdrop`), so they exist once.

The layout follows `adobe-rnd/aem-apps`: `<name>.html`, `<name>.js` and `<name>.css` at the top of
the folder, helper modules in a named subfolder (`scripts/`), and the one library in `vendor/`.

## 3. How it works

0. **The API key first** (the owner's ask, Dec 2026): with no valid key in `sessionStorage`
   (`lh-key`), the page shows step 1 (`.setup`: "Step 1 of 2", "Set up your API key", the key
   field from `keyField(id)`, **Save and continue** (or Enter), **Get an API key**); the form
   (`.main`) and the **Settings** button are hidden until a valid key is saved (`showStep()`).
   **Settings** (gear, top right, `makeDialog('lh-settings')`): the key (filled in; **Remove the
   key** aborts a run, clears it and shows step 1) and "Show the Core Web Vitals … in the results
   table" (`lh-settings`, `{ vitals }`, off by default). **Save** refuses an invalid key, stores
   both, and redraws the results. Both are kept in this tab only (the owner's choice).
1. **Input** (the owner's decision, Dec 2026: pasted text or a CSV file, **commas only**; on 21
   Dec the owner asked for spreadsheet cells pasted with tabs to work too):
   - **CSV upload** (`scripts/csv.js`): `.csv` files only (others get a message to save as CSV
     (Comma delimited) from Excel). RFC 4180: quoted fields may hold commas, line breaks and
     doubled quotes; a byte-order mark and blank lines are ignored. The first row names the
     columns; the mode comes from them: `Source URL` + `EDS URL` is `pairs`, `EDS URL` (or `URL`)
     is `eds`, `Source URL` is `source` (aliases: `Live URL`, `Source`, `Live`, `EDS`, `AEM URL`,
     `Page URL`, any case). A file saved with semicolons has one column named
     `Source URL;EDS URL`, so it gets the "No address column found" message.
   - **Pasted text:** split on line breaks, then on commas or tabs (`cellsOf`; spaces between two
     full addresses also become a comma, `BETWEEN_ADDRESSES`). Pasting text with tabs (cells
     copied from Excel, Sheets or Numbers) puts commas in the box instead (a `paste` handler:
     empty cells and trailing empty rows dropped, an empty first cell kept so a missing live
     address is reported; then an `input` event). One address per line is `eds`, two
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
   - **Run analysis** is disabled until there is a valid page and a device (the key is set up
     before the form shows); `blocker()` gives the first missing one, shown under the button.
   - **The sample** (`Download sample` next to **Upload CSV**, and in the Pages help): made in the
     browser from `SAMPLE_ROWS` as a Blob URL, `lighthouse-scores-sample.csv`, both columns and
     three made-up pairs. There is no sample file in the repository: the rows live next to the
     code that reads them, so the two can't drift apart.
   - **After an upload** (the owner's ask, 21 Dec): the file's valid rows go into the box as
     `listText` ("live,EDS" or one address per line; `fitBox` sets its height where
     `field-sizing` isn't supported), and its skipped rows show as "Row N" ("2 rows of the file
     skipped", `renderIssues(…, fromFile)`). Editing the box reads it as pasted text but keeps
     the file's name for the report (`listFrom`, also set when a reload restores a file's run);
     emptying the box clears it. A live-only file (`source` mode) isn't written to the box: a
     single address there is an EDS page.
2. **The list in the form vs the run's list:** the form's list (`input`) becomes the run's list
   (`state`) only when **Run analysis** is clicked. Editing the form during or after a run never
   changes the results. **Run analysis** stays disabled during a run.
   - **The run bar** (`section.run-bar`, the owner's ask, Dec 2026: fold the form while it
     runs): `execute` hides the form (`showForm(false)`) and shows the bar in its place, with
     the focus moved to **Cancel**. `drawBar(stage, done, total, ms)` (`data-stage`): running,
     "Analyzing 7 pages on Mobile & Desktop…" / "Comparing 5 page pairs…" (`runSubject`), "3 of
     14 scores done · about 2 min left" (`timeLeft`: before 2 results it assumes 13 s per
     request, 2 at a time; then the pace so far) and a `progress.run-bar-progress`; done,
     "Scored / Compared …", "14 scores in 1 min 32 s" (`duration`); cancelled, "Cancelled: …",
     "6 of 14 scores done in …". Cancel shows only while running; **Edit pages** (`.edit-btn`)
     after, and takes the focus when the run ends; it opens the form again (`showForm(true)`)
     and focuses the paste box. The text line is the only live region (`role="status"`) and
     its icon the only spinner. An error that stops the run brings the form back (focus on
     **Run analysis**) with the message under it.
3. **Jobs:** one per unique URL and strategy, ordered URL by URL (a page's Mobile and Desktop run
   together). A live page compared with an EDS page is `lite` (the owner's ask, 21 Dec): its
   request adds Google's `fields` option (`LIVE_FIELDS`: the run facts, `runWarnings`,
   `runtimeError`, the category scores and `loadingExperience`; the owner's "option A"), so the
   answer is about 1 KB instead of up to 1 MB. Google can't trim inside `audits` (a map): the
   owner's checks on 21 Dec showed `audits/*/score` and `audits/<id>/numericValue` both refused,
   so no audits are asked for: live pages have no timings (n/a), no `is-crawlable` flag and no
   SEO rating without noindex. Google still runs the full test: it takes as
   long and is one request of the quota. `parseResult(json, lite)` keeps no details
   (the popup shows a pair's EDS page only, with the live scores under it). EDS pages and live
   pages scored on their own get the full answer. A live error page is caught only by the run
   warnings ("(Status code: 404)") or a runtime error; one Lighthouse doesn't warn about is
   scored. If the code isn't known the row says "Error page" (`PAGE_HTTP_ERROR`). If Google
   refuses the field list (any 400 that isn't a Lighthouse page error or a key problem: on 21
   Dec the lists with audits got a 400 for every live page), that page is asked again without
   it and `liveFieldsRefused` sends the rest of the session's live pages in full.
4. **Scheduling:** 2 requests in flight, at least 250 ms between request starts, 120 s timeout per
   request. **Each request is sent once** (the owner's decision, Dec 2026: Google's answers are
   slow, and the old automatic retries and 30 s / 60 s retry passes made a run look stuck). No
   Retry button either: to try again, run the list again.
5. **Errors that stop the run** (`FATAL`, `fatalKind`, the owner's choice): an invalid key
   (`API_KEY_INVALID`), a website restriction (`API_KEY_HTTP_REFERRER_BLOCKED`), the API not
   enabled (`SERVICE_DISABLED`), the API blocked for the key (`API_KEY_SERVICE_BLOCKED`), the
   quota or rate limit (429) or another 401/403. The first one aborts the other requests and
   the results area shows one message (title, what to do, Google's message) instead of a table.
   A failure on one page (`NOT_HTML`, an invalid URL, a timeout, a network error) doesn't stop
   the run: its row is shown as failed.
6. **Results as they arrive** (`renderResults(container, state, phase)`, phase `running`,
   `done` or `cancelled`): `runAll` writes each result into `state.results` and the view is
   drawn again after each one (the table's sideways scroll and the focused control are kept).
   - The header: "Results", then a switch (`.devices`, `button.device-tab` with an icon,
     `aria-pressed` and `data-device`) only when both devices were run (the owner: no tabs for
     one device); **Download Excel** on the right.
   - Below it, everything is for one device, in `section.device-view.<device>` (the owner:
     switching looked like nothing happened): `h3.device-heading` "Mobile results · A mid-range
     phone on a slow 4G connection" (`DEVICE_CONTEXT`), tinted in the device's colour
     (`--device-bg/-ink/-solid`: Mobile indigo, Desktop cyan; the active switch button is filled
     with it), then the loader or tiles, the notes and the table. A switch sets
     `state.switched`, so only that redraw gets the `.switched` fade (`lhx-fade`, 0.25 s; none
     with `prefers-reduced-motion`), not the redraws while results arrive.
   - A row shows once its pages are done for the device on screen (a pair: both pages), in the
     list's order. Before the first one: "The first results appear here in about 15 seconds."
   - While running, a quiet placeholder for the summary (`.summary-loader`, a dashed circle,
     not a live region: the run bar shows the progress): "The averages appear when the run
     ends · Each row shows below as soon as its pages are scored." The tiles appear only
     when the run ends (averages over part of the list could mislead); they have no colour bar,
     only the number is coloured. **Download Excel** is disabled until then.
   - **No Status column** (the owner's choice): a failed row (`row-failed`) is red and has one
     cell across the scores (`td.reason-cell`, `shortReason`: "404 · Page not found", "Timed
     out", "No web page received", …) ending "— select the row for details"; a half-failed pair
     (`row-partial`) is orange with the reason under the page name (`.row-reason`, `pairReason`).
     No (i): the page name is still a button (`row-open`) for the keyboard, and the whole row
     opens the same as it. A row with no scored page opens the error popup (`showRowError`, the
     shared `makeDialog` in red): per failed page `errorFacts` (address, device, error type,
     page or HTTP status, Google's message), then "What to do" (`errorAdvice`) and **Open the
     page**. A half-failed pair opens the details, which show the same facts and advice for
     the failed page (`row.failed`): under the scores when it's the live page. After the run, the note says how many rows couldn't be fully
     scored.
   - **The Live vs EDS table** (`drawPairs`; the owner: 12 score columns were too much): one
     column per score (header: the name and "EDS · vs Live"); each cell (`scoreCell`) shows the
     EDS score as a large badge (`.lhx-badge.big`; "–" when the page wasn't scored) and under it
     "Live 55" and the change chip (from `row.changes`, so SEO is compared without the noindex
     check; tooltip). The legend says how to read it.
   - **Timings columns** (LCP, CLS, TBT, FCP, Speed Index) only with Settings' `vitals` on
     (pairs: "Live → EDS").
   - **Cancel** keeps the finished rows: "Cancelled: 2 of 6 pages finished."
7. **Pages that answer with an error status** (`pageProblem`, after a 404 page came back with
   scores): Lighthouse scores whatever page it gets, also a "not found" page, and PageSpeed
   Insights answers 200. So a result counts as failed when
   - `runtimeError` is set (Lighthouse couldn't load the page), or
   - the page's status is 400 or more: the main document in `network-requests` (the one at the
     final address, so a redirect 301 → 200 is fine), the "(Status code: 404)" of
     `runtimeError` or `runWarnings`, or the SEO audit `http-status-code` failing.
   The row is red with no scores; its popup shows "Page status 404 Not Found", what happened
   and the advice (404/410: not published at this address; 401/403: sign-in or blocked; 5xx:
   server error). The Excel "HTTP Status" column shows the page's status.
8. **Results:** `parseResult` keeps the four category scores (0 to 100), LCP, CLS, TBT, FCP,
   Speed Index, TTI, Max Potential FID, the `is-crawlable` audit and CrUX field data.
9. **A page's details** (`scripts/details.js`, Dec 2026, the owner's ask: "more details from
   Lighthouse on clicking a row, with actionable next steps"; owner's choices: a popup (first a side panel; the owner then preferred a centred popup), all
   four kinds of details, EDS advice; a pair shows only its EDS page, with the live score and
   the change under each score (the owner, 21 Dec: no Live page tab)):
   - A pair's page has `live` (`liveVs` in `lighthouse.js`): the live `url` (a second header
     line, "Compared with the live page …"), `rec`, `scores`, `reason` and per score `changes`
     (`compareValues` on `ratingOf`, as in the table, with `RATED_TIP` when SEO is rated
     without the noindex check). Each score shows "Live N" and a `.lhx-vs-chip` (better /
     worse / same). A failed live page: a `.run-error.lhx-live-error` box under the scores
     ("The live page couldn't be scored", `row.failed`); a failed EDS page: its error, then
     "The live page's scores: …".
   - `extractDetails(json)` runs in `parseResult` and keeps a compact `rec.details`: the lab
     metrics with their audit score; per category the failed audits (score < 0.9, not
     `notApplicable` / `manual` / `informative` / `error`, groups other than `metrics` and
     `hidden`), sorted by time saved (`metricSavings` / `overallSavingsMs`), then bytes, weight
     and score; the LCP element and its parts (13: `lcp-breakdown-insight`; 12:
     `largest-contentful-paint-element`); the layout-shift elements (13: `cls-culprits-insight`;
     12: `layout-shifts`); the 3 longest tasks; field data (`loadingExperience`, else
     `originLoadingExperience`).
   - Affected items are read generically from each audit's `details` (table / opportunity:
     the first url / node / source-location / text column, and a wasted-bytes / ms / numeric
     column from `headings`; list: its sub-tables and nodes; checklist: unmet checks), 5 per
     issue then "and N more".
   - Each issue is drawn in three parts (`issueItem`): **What it means** (the description,
     without its trailing guide link: `splitDescription`), **Found on this page** (`foundTable`:
     the rows with Lighthouse's column names from `headings` — the first text column, a second
     text column such as an error's description, and a time / bytes / score column), **How to
     fix** (the EDS tip, then "Lighthouse's guide: …"). Unmet checklist items under **Not met**.
   - **Expected issues** (`EXPECTED`, today only `is-crawlable` on aem.page / aem.live / hlx
     hosts): grey dot, an "Expected on aem.live" badge, listed last, left out of the tab count,
     a **Why** part instead of How to fix. Add others here when a check fails by design.
   - `edsTip(id)` maps about 60 audit ids (Lighthouse 12 and 13 names) to ~23 Edge Delivery
     Services next steps (`TIP` / `TIP_FOR`). Keep them short, accurate and EDS-specific; add new
     audit ids as Lighthouse renames them.
   - `openDetails(row)` builds the popup (`<dialog class="lhx-panel">`, centred, a fixed size so
     switching tabs doesn't make it jump: min(820px, 100vw − 32px) × min(860px, 100dvh − 48px),
     almost full screen on phones; `showModal()`,
     `closedby="any"` with the Safari fallback, `closeOnBackdrop`): head (path, device, address;
     for a pair also the live address), then the switch (`.lhx-panel-switches`, `deviceSwitch`):
     **Mobile / Desktop** (`.lhx-panel-devices`, icon + `data-device`, the active one filled
     with the device colour) when the run had both devices; the scores, category tabs with counts (`role="tab"`, sticky while the list
     scrolls), the tab's content, a footer with **Close** and **Open in PageSpeed Insights**.
     Lighthouse's markdown is rendered only as text, `[links](https://…)` and `` `code` ``.
   - `openDetails({ title, devices, device, failed })`: `devices` is one entry per device the
     run had (`detailDevices`: key, label, icon and its one page, `{ url, rec, live? }`),
     left out when a page of it has no result yet; `device` is the one the results show, where
     the popup opens. Switching device keeps the page (EDS / Live) and the category tab: the
     owner asked for both devices in the popup, since the data is already there.
   - Rows: the page name is a button (`row-open`, its full address as the tooltip) and the
     whole row is clickable (`tr.clickable`, clicks on buttons excepted). The table has **no
     links out** (the owner, Dec 2026: the ↗ looked like "opens a new window" next to a name
     that opens the popup): the list shows the path and the host (`.page-host`); the address
     is a link in the popup's header. Rows with no scored page open the error popup instead.
     `failed(page, device)` returns what to show for a page that failed (`failedDetails`: the
     error facts and what to do).
10. **Sorting and filtering** (the owner's ask, Dec 2026), in `renderResults`, for the device
   on screen:
   - Each finished row becomes an item (`items`): `failed` (pairs: not `Success`), `below`
     (a rating under 90: SEO without the noindex check; pairs: the EDS page), `worse` (pairs:
     a score change rated `worse`, beyond the 2-point noise), `text` (its addresses) and
     `value(key)` for the sort (the EDS value for pairs; none for a failed row).
   - `state.view = { filter, query, sort: { key, order } }`, shared by both devices.
     **Chips** (`.filter-chip`, `aria-pressed`, with counts): All, Below 90, EDS worse than
     Live (pairs only), Not fully scored / Couldn't be scored. **Filter by address**
     (`.filter-search`) matches part of an address. "3 of 12 pages" shows when some are
     hidden; none left: "No pages match. Show all". The failed-rows note has **Show them**.
   - **Headers sort** (`sortHeader`, a button in each `th`, `aria-sort`): worst first, best
     first, back to the list's order (`SORT_CYCLE`). Scores and the name go up for worst
     first (A to Z), timings down (`sortAscending`); rows without the value stay last.
   - Typing in the box redraws only the table (`drawTable`); a redraw while rows arrive keeps
     the box's focus and caret. A new run keeps the sort and resets the filter and the box.
     Excel always has every page.
11. **Kept after a reload** (`resultsStore`, `sessionStorage` `lh-results`, version 1): the
   run's mode, list, file name, devices, results, device on screen, view, phase, start time
   and duration. Saved a second after each result or view change (`saveSoon`), at once at the
   start and end of a run (`saveNow`) and on `pagehide`. If it doesn't fit, it is saved again
   without the details (`details: null, detailsDropped: true`: the popup shows the scores and
   says why); if that fails too, nothing is kept. An error that stops the run clears it. On
   load the run comes back: the bar ("Compared … · run at 14:05", or "Interrupted: … done
   before the page was reloaded"), the results, and the list (`listText`) and devices in the
   form; live-only lists (from a CSV) don't refill the box.
12. **Excel:** on **Download Excel**, `scripts/excel.js` and ExcelJS load (the button shows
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
- **SEO on aem.page / aem.live** (the owner: "if SEO is 61 on an EDS page, don't show it red";
  owner's choice: rate without the noindex check): these hosts send `X-Robots-Tag: noindex`, so
  `is-crawlable` fails and SEO drops, often to 60–70. `seoWithoutNoindex(lh)` recomputes the
  SEO score from `categories.seo.auditRefs` (weighted mean of the other scored audits) when
  `is-crawlable` fails on such a host; `rec.seoRating`. `ratingOf(rec, key)` gives it for SEO.
  - A badge shows Lighthouse's score, **coloured by the rating**, with a tooltip ("100 without
    the aem.live noindex check …"); list tiles: the average, coloured by the average rating.
  - Comparison: `row.changes` (the Change chips, the better/worse/same counts) and
    `stat.ratedImprovement` (the tile's %) compare the ratings, with a tooltip (`RATED_TIP`) and
    "Compared without the aem.live noindex check" on the tile. `row.scores` and
    `stat.improvement` stay Lighthouse's own, for the Excel report.
  - **The SEO note:** shown only when the `is-crawlable` audit actually fails on an `aem.page` /
    `aem.live` / `hlx.page` / `hlx.live` URL. On screen it says colours and changes leave the
    check out (`seoNote(…, onScreen)`); in the Excel report, in `pairs` mode, that the live pages
    aren't affected, so the EDS SEO scores are lower than they will be on the production
    address.
- **PWA** isn't measured: Lighthouse no longer has that category.

## 5. Configuration

Constants at the top of `lighthouse.js` (no environment file: it's a static page):

| Constant | Value | Meaning |
|---|---|---|
| `PSI_ENDPOINT` | `https://www.googleapis.com/pagespeedonline/v5/runPagespeed` | the Google API (a fixed public endpoint) |
| `CONCURRENCY` | 2 | requests in flight |
| `MIN_SPACING_MS` | 250 | minimum gap between request starts |
| `TIMEOUT_MS` | 120000 | per-request timeout |

Runtime settings: the API key (`sessionStorage` `lh-key`) and the Settings popup's options
(`lh-settings`, JSON: `{ vitals: boolean }`), both for this tab only; where a frame blocks
storage, they last until the page is reloaded.

## 6. The screen and design

- **Experience Workspace's shared styles** (`https://da.live/nx2/styles/styles.css`, linked
  first): Adobe Clean and the Spectrum 2 tokens (`--s2-*`). Our CSS comes after and sets
  `color-scheme: light`. Light only, as Experience Workspace is.
- **Same family as OpTel Insights** (compared on 22 Dec 2026): the same shared styles, font,
  colours, score tones and popups. Bold is 700 (the shared styles load only regular and bold,
  so 800 showed as 700). The popups' backdrop is 40% black, without a blur. Lighthouse stays one
  step smaller (14px body text, a 24px heading) for its dense results table, the owner's earlier
  choice.
- **Thin and compact** (Dec 2026, the owner's choice): a 24px heading and a one-line intro, the
  **Settings** pill on the right of the heading; step 1 is a card (max 600px) with the key; then
  the form is one card in **one column** (the owner's choice, Dec 2026):
  - **Pages**: label and (i), with **Download sample** and **Upload CSV** on the right; a box that
    starts at 4 lines and grows with the list up to 12, then scrolls (`field-sizing: content`;
    elsewhere, such as Firefox, a few lines of script set its height); the example text in the
    empty box shows the format; the ready line under it;
  - **Devices** on one line (`.settings`: the label, then Mobile / Desktop in
    `fieldset.device-boxes`);
  - Devices on the left and **Run analysis** on the right on one line (`.form-foot`; the
    owner: Run at the bottom right of the box), with the hint of what's missing before the
    button (`.run-line`; the button is min 160px). During and after a run the form folds into
    the run bar (see the flow).
  The step 1 key field has a clear (×) button inside it, shown only when there is a key. The
  Settings key field has none (`keyField(id, { clearable: false, foot })`): under it, the note
  "Kept only in this browser tab…" on the left and **Remove key** as a link on the right
  (`.field-foot`, `button.link-btn`). The vitals option has a note: "Off: the table shows only
  the four scores. Either way, select a page in the results to see all its timings in its
  details."
  Help lives in the (i) popups, not on the page. A 4px progress line in the run bar. The status line shows only
  during a run, after Cancel, or for a message (no "Done.", "Settings saved."). Results:
  "Results" and the device switch on the left and Download on the right on one line, then the
  device heading;
  tiles 22px numbers; table rows 13px; the single-list table shows the path and host (no
  link out) and the scores, or the reason across them.
  Body text 14px, small text 12px. Writing assistants (Grammarly) are switched off on the box.
- **Experience Workspace's fields and buttons** (22 Dec 2026, the owner's choice, as in OpTel
  Insights and the other aem-apps): `scripts/controls.js` loads its components
  (`https://da.live/nx2/public/sl/components.js`, up to 6 s) before the tool is built, and makes:
  - `sl-input` for the API key (step 1 and Settings), `sl-textarea` for the Pages box;
  - `sl-button` for Save and continue, Run analysis, Cancel, Edit pages, Download Excel, and the
    popups' Close and Save: accent (blue) for the main action, `primary outline` for the others.
  If they can't load (blocked, offline, too slow), the same controls are plain HTML in the same
  look (`.lhx-btn`, the field rules in the CSS), so the tool always works. As in OpTel Insights,
  the rest stays plain HTML: the checkboxes, the file upload (visually hidden but focusable,
  inside the **Upload CSV** label), the table's buttons, filters, search and switches, and links
  shown as buttons (`a.lhx-btn`, in the sl-button look).
  What the components need, all in `controls.js`:
  - **Inside them:** a field or button lives in the component's shadow root, so the page's CSS
    can't style it, a label can't name it, and an id can't reach into it. So each field gets an
    `aria-label`, a label click focuses it (`focusControl`), and the key's message is linked with
    `ariaDescribedByElements` where the browser allows (it's announced in any case).
  - **Their attributes:** a component copies its own attributes to its field when it renders, so
    they're set when it's made (`textField(attrs)`, `textArea(attrs)`). `aria-invalid` is set on
    both.
  - **Extra styles** (`addExtra`, a stylesheet added to each shadow root): the key as dots, the
    red border, room for the ×, and the Pages box at a 20px line height, 4 to 12 lines
    (`field-sizing: content`). The component's own textarea is a fixed 64px box with a 28px line
    height. Each selector is one step more specific than the component's.
  - **Events:** a component sends `input` and `change` twice (the field's own, and its copy):
    `onEdit` hears the copy only. A paste is written into the field inside (`inner()`), which then
    tells the component.
  - **Buttons:** `focus()` on a component does nothing, so `focusControl()` focuses what it holds
    after it renders. A disabled `sl-button` still lets a click through to itself, so `button()`
    stops its listeners while disabled. `hidden` needs `sl-button[hidden] { display: none; }`,
    and Run analysis's 160px is set on `::part(base)`.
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
  - **Google PageSpeed Insights API key** (the (i) by the key, labelled "About the API key"):
    three steps to get a key and the quota, "Keep it secure"; footer action **Get an API key**.
  The same builder makes **Settings** (gear icon; sections API key and Results table; footer
  **Save**) and the error popup.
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
- **Mocked API:** the test scripts aren't in the repository (the owner's choice). In a
  Playwright script, `page.addInitScript` replaces `window.fetch` for
  `https://www.googleapis.com/pagespeedonline/…` with generated PageSpeed answers (scores,
  audits, `is-crawlable`), a delay, and an HTTP 400 for chosen URLs. Check:
  - pasting: comma pairs (with a space after the comma), a header line, single addresses with
    a blank and an invalid line, mixed layouts (the minority skipped), a space or a tab between
    two addresses (read as a pair); spreadsheet cells pasted with tabs (commas in the box, a
    header row, empty columns);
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
  - step 1 and Settings: the key's messages, Save and Enter, a reload
    keeps the key, Settings filled in, the vitals option adds the columns, a bad key refused,
    no × in its key field and Remove key a link, Remove key back to step 1; one device: the
    "Mobile results" heading and the loader; both: the switch, Desktop in cyan with the fade;
    one cell per score ("43 Live 92 +8", a half-failed pair "– Live 55"); tiles
    without the bar; SEO 43 rated green with its tooltip, and its Change rated (+8, not red);
    no Status column; a failed row's reason and click;
  - results as they arrive (mocked pages at 0.3 s and 3 s): finished rows shown while the slow
    one runs, in order; the quiet placeholder, no tiles, a single spinner (the run bar's) and
    the focus on Cancel; Download disabled; each URL requested once per
    device, also `NOT_HTML` (no retries); after the run, the failed pair red with its reason
    (popup: sections) and the half-failed pair orange (details: the failed page's error and
    advice; focus back on the page name); Cancel keeps the finished rows;
    the focus on **Edit pages** after the run and after Cancel;
  - a page's details: Google's answer is Lighthouse's own sample report
    (`core/test/results/sample_v2.json` of the Lighthouse repository, v13), served by the local
    preview from the git-excluded scratch folder `migration-work/lighthouse-fixtures/lhr-sample.json`
    (download it there first; it isn't in the repository): the panel opens from the page name and
    from a click on the row, scores, tab counts, lab metrics, LCP element and parts, shifts, long
    tasks, sorted issues with their tips and items, code in titles, field data for the page / the
    site / none; a pair: no page switch, the live score and the change under each EDS score,
    a failed live page's error under the scores, a failed EDS page's error with the live
    scores; with both devices the Mobile / Desktop switch (Desktop keeps the comparison and
    the tab, the subtitle and the PageSpeed link say
    Desktop, cyan when active); no link out in the table; Esc and focus back, 375px;
  - pages with an error status (mocked 200 answers): a 404 through `http-status-code` and
    `network-requests`, a 404 only in `runWarnings`, a `runtimeError` with "(Status code: 500)",
    a 503; all red with no scores and the right popup; a redirect 301 → 200 and a normal page
    scored; the tiles averaging only the scored pages;
  - a `pairs` run with one failing live page: tiles, Partial status, the SEO note with its fair
    comparison sentence;
  - **Download Excel** (the file downloads; with a broken `window.ExcelJS` the error message
    shows and the button comes back);
  - **Cancel** mid-run: the finished rows stay, the note says how many; no Retry button;
  - during a run the form is folded into the run bar ("Analyzing 6 pages on Mobile & Desktop…
    0 of 12 scores done · about 1 min left"); after Cancel the bar says "Cancelled: …" and
    **Edit pages** brings the form back with **Run analysis** enabled. Tests that change the
    list after a run click **Edit pages** first (`openForm`);
  - sorting and filtering, and a reload (a mocked pairs run on both
    devices): Performance worst first / best first / list order (`aria-sort`, the next
    action as the tooltip), the page name Z to A, failed rows last; the chips' counts and
    rows (Below 90, EDS worse than Live, Not fully scored, also from the note's Show them);
    the address box, no match and Show all; after a reload the same rows, view, device, bar
    ("run at"), form (list and devices), details and Excel; a run too big for the storage
    (setItem refusing the details): kept without them, the popup says so; a reload during a
    run: "Interrupted", the finished rows. Every other test removes the kept run first;
  - scores-only live pages (a mock that trims its answer like `fields`): live pages of pairs
    sent with `fields`, EDS pages and a live-only CSV list without; the live row's scores,
    no timings (n/a) and the field data, a live 404 in the run warnings still failed ("404 ·
    Page not found"), a live `NOT_HTML` failed
    (not taken for a refused list), Excel; a refused field
    list ("Request contains an invalid argument."): that page asked again in full, the rest in
    full;
  - in a frame (an iframe on a test page): `html.in-frame`, and the form works;
  - 375px wide: no sideways scrolling.
- **Real run:** with a real key on public made-up or own pages, both strategies; open the Excel
  report and check its sheets.
- **Experience Workspace's components** (22 Dec): the components load and the controls are
  theirs; their look (32px, 2px border, 14px; pill buttons); label clicks focus the fields; Enter
  saves the key; a wrong key's red border, message and `aria-invalid`; copy blocked in the key;
  the Pages box grows from 4 to 12 lines, then scrolls; the focus moves to the box, Cancel, Edit
  pages and Run analysis as before; a disabled Run ignores clicks; the popups' Close and Save; and
  every test above again. **Without the components** (their file made to fail): plain controls
  of the same look, a full run, Settings, no errors.
- **The README's images** (`screenshots/`): a short guide (22 Dec 2026, the owner: "keep it to
  the point"), with an infographic in place of the long step list. Keep each image under about
  120 KB.
  - `how-to-use` (the 5 steps and 3 tips): an HTML page in the tool's look (Adobe Clean from
    the shared styles, the Spectrum 2 colours, drawn copies of the tool's buttons and fields),
    1000px wide, saved at 1.5x (1500px) with Playwright. Redraw it when a step's wording,
    buttons or timing changes, and keep its alt text (the steps in words) in step;
  - screenshots with the mocked API and made-up sites, 1280px wide: `2-compare` (the run bar and
    the pairs results, both devices) and `5-details` (a pair's details on Desktop: the EDS scores
    with the live score and change).
- **The video** (`screenshots/lighthouse-scores.mp4`, 1:02, 1280×720, H.264 and AAC, about
  2.2 MB; 22 Dec 2026, the owner's ask: "a 1 min video, with audio, explaining the tool"):
  linked from the README through `video-poster.jpg` (a results frame with a play button) to the
  file on `main--eds-tools--mkbansal1.aem.live`, as GitHub doesn't play a video stored in the
  repository; the README has its transcript.
  - Seven scenes, each with a caption and a spoken part: what the tool does, the API key, the
    pages, the devices and Run, the results (sort and filter), a page's details, Excel.
  - **The voice:** Piper (offline text-to-speech), voice `en_US-ljspeech-high`, trained on the
    LJ Speech dataset, which is **public domain**. Don't swap in a voice whose dataset is
    licensed non-commercial (e.g. `hfc_female`) or restricted (`lessac`).
  - **The picture:** a real run on the local preview, recorded with Playwright (`recordVideo`),
    with the PageSpeed API mocked and made-up sites only. For the video only: the page at 125%
    (`main.app { zoom: 1.25 }`), a drawn pointer and the caption (popovers, above the popups).
    Each scene waits for its spoken part's start, so the voice and the picture stay in step.
  - **Put together** with ffmpeg: the spoken parts placed at their scenes' starts, levelled
    (`loudnorm`), and the recording, trimmed of the page load.
  - The scripts aren't in the repository (like the tests). Remake the video when a step, a
    button or the results look changes, and update the transcript with it.

## 9. Known limitations

- The tab must stay open while it runs; a reload keeps what had finished (shown as
  interrupted) but doesn't resume the run.
- Results are kept in the tab's `sessionStorage` (about 5 MB per site): a page's details take
  about 25 KB, so past about 200 page × device results only the scores are kept.
- About 13 s per request, 2 at a time: 100 URLs on both strategies take 25 to 30 minutes.
- Google's quota: 25,000 requests a day per project.
- Input is pasted text or a comma-separated CSV file only; pages must be public; it doesn't
  discover pages. **Find pages automatically** (from a site's `query-index.json` or
  `sitemap.xml`) was considered and dropped by the owner (18 Dec): aem.live sends no CORS
  headers for them, so the browser can't read them from this app.
- The API key is in the request URL (Google's API needs it there), so it shows in the browser's
  developer tools: hence the key restrictions in the README.

## 10. Status and next steps

Done (Dec 2026): moved to `tools/apps/lighthouse/` with `lighthouse.html`, Experience
Workspace's shared styles, an icon, licence headers, a user guide with screenshots, and fixes
(the form's list is separate from the run's; Download Excel shows progress and errors; the
status line resets when a run starts). Then the owner's decisions: the name stays **Lighthouse
Scores**; the aem-apps file layout (no `assets/` folder); ExcelJS kept for the report; the thin,
compact screen; input from pasted text or a CSV file only, commas only, with a sample to
download; help in (i) popups; input and key checks; no password field; each request sent once
(no automatic retries, no Retry button); rows shown as they finish, tiles when the run ends; a
page's details in a popup. Last round: the API key as step 1 and a Settings popup (key, Core Web
Vitals columns); the device switch only when both ran; one loader; no Status column (the reason
in the row, no (i)); SEO on aem.live rated without the noindex check. 18 Dec: the form in one
column; device-labelled results (Mobile indigo, Desktop cyan, a fade on switch); one cell per
score in the comparison; Settings' key field without × and Remove key as a link. Then: **Run
analysis** at the bottom right of the form; the form folds into a run bar while it runs (what,
how far, time left; Edit pages after); a Mobile / Desktop switch in the details popup when both
ran; no links out of the results table (the ↗ is gone). Then: sorting by column and filters (Below 90, EDS worse than Live, not
scored, by address); the last run kept in the tab across a reload. 21 Dec: live pages compared
with EDS ask Google for the scores only (`fields`; the owner checked the field list in the
browser); a pair's details show only the EDS page, with the live score and change under each
score. 22 Dec: Experience Workspace's fields and buttons (as in OpTel Insights), bold at 700,
and the popups' backdrop as in OpTel Insights. Then: the README cut to the point, with a
5-step infographic for How to use it. Then a 1-minute narrated video, with a transcript.

Open, in order:
1. **Test inside Experience Workspace** (needs the owner's sign-in): the app at the
   Experience Workspace address above, a run, the Excel download from inside the frame, and the
   fields and buttons (Experience Workspace's components) in Chrome, Safari and Firefox.
2. **A real run** with a real key, after the changes above: also check that Google accepts
   `LIVE_FIELDS` (the live rows have scores and field data; a live 404 fails).
3. Optionally add it to the **DA Marketplace** (ask first): Title *Lighthouse Scores*, Category
   *Extension*, Type *App*, Status *Early Access*, Doc Url this folder's README, Try Url the
   Experience Workspace address, Logo `icon.svg`.
