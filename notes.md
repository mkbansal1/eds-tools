# eds-tools: working notes (full context)

Everything needed to pick this repository up again: what was asked, what was built, the rules
and decisions behind it, how to test it, what is still open. Written in Dec 2026 when the work
paused. The Lighthouse tool's developer notes are in
[`tools/apps/lighthouse/NOTES.md`](tools/apps/lighthouse/NOTES.md) (more detail on the code) and
its user guide in [`tools/apps/lighthouse/README.md`](tools/apps/lighthouse/README.md).

This repository is public: no customer names, customer URLs, keys or local paths in it (docs,
tests, screenshots, commit messages).

---

## 1. Where things stand (read first)

| Item | State |
|---|---|
| **OpTel Insights** (`tools/apps/optel-insights/`) | Copied from `mkbansal1/optel-insights`, merged to `main` (PR #1). Unchanged copy. |
| **Lighthouse Scores** (`tools/apps/lighthouse/`) | Built on branch **`mkbansal1-patch-1`**, **PR #2 open** ("Add Lighthouse Scores app"), not merged. |
| Branch preview | `https://mkbansal1-patch-1--eds-tools--mkbansal1.aem.page/tools/apps/lighthouse/lighthouse.html` |
| Experience Workspace address (after merge) | `https://da.live/app/mkbansal1/eds-tools/tools/apps/lighthouse/lighthouse` (add `?ref=mkbansal1-patch-1` before) |
| Real run with a real API key | **Not done by the agent** (no key; Google refuses keyless calls). The owner ran it in Chrome and reported issues, all fixed; a final real run after the last fixes is still to confirm. |
| Inside Experience Workspace | **Not tested** (needs the owner's sign-in). Tested only in a plain iframe. |
| DA Marketplace listing | **Not submitted** (ask the owner first). Entry text in `tools/apps/lighthouse/NOTES.md`. |
| Last reported issue | A 404 EDS page showed scores → fixed (page error statuses now fail the row). Waiting for the owner to re-run. |
| Earlier feature (17 Dec) | **A page's details**: selecting a row opens a popup with Lighthouse's details and actionable next steps, including Edge Delivery Services tips (`scripts/details.js`). Tested with Lighthouse's sample report; not yet with a real run. |
| Latest round (18 Dec, fourth) | **Score targets** in Settings (one per score, 0–100, 90 by default, **Use 90 for all**): EDS scores below their target get a ring (and hidden "below target" text), headers say "target N", tiles say "N of M meet the target (T)" (bold when short), the filter chip is **Below target**. Kept in the tab; colours and Excel unchanged. **Find pages automatically was not built** (owner: "avoid this feature" — aem.live sends no CORS headers for `query-index.json` / `sitemap.xml`, so the browser can't read them). All 11 tests pass (mocks). |
| Round of 18 Dec (third) | **Sort and filter** the results table (click a header: worst first, best first, list order; chips Below 90 / EDS worse than Live / Not fully scored with counts; Filter by address; "Show them" in the failed-rows note) and **keep the last run after a reload** (sessionStorage: results, view, device, form; "Interrupted" if the reload stopped a run; too big → scores without details). All 10 tests pass (mocks). |
| Round of 18 Dec (second) | **Run analysis** at the bottom right of the form; while running the form **folds into a run bar** ("Analyzing 7 pages on Mobile & Desktop…", scores done, time left, progress; Cancel; after the run "Compared … in 1 min 32 s" and **Edit pages**); the details popup has a **Mobile / Desktop** switch when both ran (keeps the page and tab); **no links out** of the results table (the ↗ is gone; the path opens the details, the address is linked in the popup header); one spinner only; focus kept on the bar. All tests pass (mocks). |
| Round of 18 Dec | Settings: no × in the key field, **Remove key** a link under it, clearer vitals note; form in one column; device-labelled results (colour, heading, fade); comparison table with one cell per score. All tests pass (mocks). |
| Round of 17 Dec | **Setup step and Settings; clearer results**: the key first (step 1), then the form; Settings (gear, top right) to change/remove the key and to show the Core Web Vitals columns (off by default); Mobile/Desktop switch only when both ran (else a label); one loader, tiles at the end, no colour bar; no Status column (the reason is in the row; no (i)); SEO on aem.live rated without the noindex check, also in the comparison. All tests pass (mocks). |
| Context and tests | `notes.md` (this file), `tools/apps/lighthouse/test/` (the test scripts) and the `.eslintignore` / `.hlxignore` lines that ignore the test folder are committed on `mkbansal1-patch-1` (part of PR #2). |

---

## 2. Repository, environment and way of working

### The repository

- `mkbansal1/eds-tools`: an AEM Edge Delivery Services (EDS) project from the boilerplate, meant
  to host helpful tools for EDS users. AGENTS.md / CLAUDE.md apply (no build step, `scripts/aem.js`
  vendored, every committed file is served unless `.hlxignore` lists it; `*.md` is ignored, so
  docs aren't served).
- A PR **must** include a `https://<branch>--eds-tools--mkbansal1.aem.page/<path>` link (AGENTS.md
  rule) — we always add Before (main) and After (branch) test URLs.
- Lint: `npm run lint` (ESLint Airbnb, Stylelint standard). Must pass before every push.

### Git / GitHub specifics (this environment)

- `git fetch` only fetches `main` (the remote's fetch refspec is limited). Fetch another branch
  explicitly: `git fetch origin <branch>:refs/remotes/origin/<branch>`.
- No git identity is configured. Commit with the identity of the repository's first commit
  (`git log --reverse --format='%an <%ae>' | head -1`), passed per command:
  `git -c user.name="…" -c user.email="…" commit …`. Don't change git config.
- The `gh` CLI isn't installed. Use the GitHub REST API with `curl` (credentials are injected):
  create PR `POST /repos/mkbansal1/eds-tools/pulls`, update its description
  `PATCH /repos/mkbansal1/eds-tools/pulls/2` with `{"body": …}`.
- Commit messages end with the Co-Authored-By line; PR bodies end with the "Generated with
  Claude Code" line (from the session's attribution instructions).
- Never commit `.agents/` (local add-on setting: `modern-web-guidance` enabled at the owner's
  request) or `.migration/` (workspace tooling).

### How the owner works (keep doing this)

- Works on a branch, PR to `main`, the owner merges. Push to the branch and **update the PR
  description** after each round of changes.
- Asks in small rounds, often with screenshots. **When something is ambiguous, ask with options
  and a recommendation** (the owner explicitly said "ask me in case of doubt") — several key
  decisions below came from such questions.
- Wants plain, professional language in the UI and docs; compact, "thin" UI; clear errors.
- Keep README (users) and NOTES (developers) current in the same commit.
- Screenshots and examples only with made-up sites: `www.example.com` and
  `main--mysite--myorg.aem.live`. The owner tests with real customer sites — never copy those
  into the repo.

---

## 3. The business ask (Lighthouse Scores)

Showing that EDS pages are fast needs repeatable Lighthouse numbers (Performance, Accessibility,
Best Practices, SEO, Core Web Vitals) on Mobile and Desktop, across many pages, in a shareable
format — and, for migrations, **live (old) pages compared with their EDS versions**. Before, this
came from a Node CLI (`pagespeed-lighthouse`) that only developers could run.

The tool puts this in a browser page, usable in Experience Workspace (da.live) and listable in
the DA Marketplace: paste or upload a list, enter a Google PageSpeed Insights API key, run, read
the scores, download an Excel report. No backend.

Origin: the owner first asked to copy it from `acs-eds/learn` (branch `feature/lighthouse-block`,
`tools/lighthouse`), which wasn't reachable (the GitHub connector had no access to `acs-eds`).
The owner then uploaded the files on branch `mkbansal1-patch-1` (`index.html`,
`lighthouse.js`, `lighthouse-excel.js`, `lighthouse.css`, SheetJS and ExcelJS, an empty
`assets/abc.txt`), and everything since was built on that branch.

---

## 4. The solution

### Files (`tools/apps/lighthouse/`, the `adobe-rnd/aem-apps` layout)

```
lighthouse.html        the page: heading, one-line intro, #lhx container
lighthouse.js          form, list parsing, run (PSI calls), results as they arrive, popups
lighthouse.css         styles on Experience Workspace's shared styles (nx2), light only
icon.svg               original icon (score gauge above a list): favicon, heading, Marketplace logo
scripts/csv.js         CSV reading (commas only, RFC 4180, line numbers) and writing (the sample)
scripts/validate.js    checks: EDS address, live address, API key
scripts/details.js     a page's details: condenses Lighthouse's answer, EDS next steps, the panel
scripts/excel.js       the Excel report (ExcelJS)
vendor/exceljs.min.js  ExcelJS 4.4.0 (MIT), loaded only on Download Excel
README.md              user guide (with screenshots/)
NOTES.md               developer notes
screenshots/           0-setup, 1-form, 2-compare, 3-scores, 4-help, 5-details, 6-settings (made-up sites, mocked API)
test/                  Playwright test scripts (see §8); ignored by lint and by the site
```

Every source file carries the Apache 2.0 licence header ("Copyright 2026 Adobe Systems
Incorporated"), as `adobe-rnd/aem-apps` requires.

### Flow

1. **Page load:** nx2 styles from `https://da.live/nx2/styles/styles.css`, our CSS, our module.
   `html.in-frame` when inside a frame (Experience Workspace). The API key and settings are
   restored from `sessionStorage` (`lh-key`, `lh-settings`) if the tab had them. **No valid key →
   step 1** ("Step 1 of 2 · Set up your API key": the key field, **Save and continue**, Enter
   works, **Get an API key**); the form and the Settings button are hidden until it's saved.
2. **Input** (left column): paste into the **Pages** box (grows 4 → 12 lines), or **Upload
   CSV**; **Download sample** gives a CSV made in the browser (`SAMPLE_ROWS`, no file in the
   repo). On each change the list is parsed and checked (§5.1); under the box: a green "N pages
   ready to score" / "N page pairs ready to compare" / "N live pages ready to score", and an
   orange box listing skipped lines ("Line 3: EDS address must use .aem.live, not .aem.page.").
3. **Under the box:** Mobile / Desktop on the left, **Run analysis** at the bottom right
   (disabled until a valid page + a device; the note before it says what's missing). On Run
   the form **folds into a run bar**: "Analyzing 7 pages on Mobile & Desktop…", "3 of 14 scores
   done · about 2 min left", a progress line, **Cancel**; at the end "Compared 5 page pairs on
   Mobile & Desktop · 20 scores in 1 min 32 s" and **Edit pages** (opens the form again). An
   error that stops the run brings the form back. **Settings** (gear, top right) is a popup: the key
   (masked, no ×, checked as typed, §5.2; **Remove key**, a link under the field → back to
   step 1) and "Show the Core
   Web Vitals (LCP, CLS, TBT, FCP, Speed Index) in the results table" (off by default). Save
   checks the key and redraws the results.
4. **Run:** jobs = unique URL × device, URL by URL. 2 in flight, ≥ 250 ms apart, 120 s timeout,
   **each sent once** (§5.4). Errors that affect every page stop the run (§5.5).
5. **Results as they arrive:** after every answer the results area is redrawn: "Results" with a
   Mobile/Desktop switch (icons; only when both ran, else a label with the device), Download
   Excel (disabled during the run), a quiet placeholder ("The averages appear when the run
   ends") in place of the tiles (the run bar is the only spinner), and the table with **only finished rows**, in list order. No Status column. A
   failed row is red with its reason across the score cells ("404 · Page not found — select the
   row for details"); a half-failed pair is orange with the reason under the page name.
6. **End:** tiles show averages (no colour bar; the number is coloured); SEO note if aem.live
   pages lost SEO points; "N rows couldn't be fully scored: select a row for the reason";
   Download Excel enabled. **Cancel** keeps the finished rows.
7. **Details:** selecting a row (its page name or anywhere on it) opens a popup: scores,
   tabs Performance / Accessibility / Best Practices / SEO / Real visitors with issue counts;
   Performance shows lab metrics, the LCP element and its time split, layout-shift elements,
   long tasks and "What to improve"; each issue opens to Lighthouse's explanation, an "On Edge
   Delivery Services" next step and the affected files/elements; pairs open on EDS with a Live
   tab; with both devices a **Mobile / Desktop** switch (keeps the page and tab); **Open in
   PageSpeed Insights** in the footer. The table has no links out: the page's address is linked
   in the popup header.
8. **Sort and filter:** column headers sort (worst first → best first → list order); chips
   above the table (All, Below target, EDS worse than Live, Not fully scored, with counts) and
   **Filter by address**; for the device on screen; Excel always has every page.
8a. **Score targets:** in Settings, one per score (90 by default); EDS scores under it are
   ringed, headers say "target N", tiles count the pages that meet it, **Below target** filters.
9. **Reload:** the last run of the tab comes back (results, view, device, the list in the
   form); a run the reload stopped is "Interrupted"; too big for the storage → scores only.
10. **Excel:** `scripts/excel.js` + ExcelJS load on click; a styled workbook downloads
   (`<list name>_lighthouse_results.xlsx`).

---

## 5. Business rules

### 5.1 Input

- **Paste or CSV only** (the owner: no Excel input). Other files: "Upload a CSV file (.csv). In
  Excel, choose File > Save As > CSV (Comma delimited)."
- **Commas only** (the owner: no tabs/spaces/semicolons). CSV per RFC 4180 (quotes, BOM, blank
  lines ignored). A semicolon CSV gets "No address column found…".
- **Pasting:** one address per line → EDS pages; `live,EDS` per line → pairs. The layout most
  lines use counts (tie → EDS); lines in the other layout or with 3+ addresses are skipped with a
  reason. A first line without `http(s)://` (header) is ignored.
- **CSV columns** (first row, any case): `Source URL` + `EDS URL` → compare; `EDS URL` (or `URL`)
  → EDS pages; `Source URL` only → live pages (**live-only kept**, the owner's choice). Aliases:
  `Live URL`, `Source`, `Live`, `EDS`, `AEM URL`, `Page URL`.
- **EDS address:** `https://<branch>--<repo>--<org>.aem.live` (each part letters/digits with
  single hyphens). Reasons: `.aem.page` → "must use .aem.live, not .aem.page"; other domain →
  "must end with .aem.live"; wrong pattern → "must be in the form …"; `http://` → "must start
  with https://".
- **Live address:** any full `http(s)://` address.
- **No whitespace in an address** (the URL parser would encode a space or drop a tab, turning
  two addresses into one wrong one — this caused a real bug); a space/tab between two addresses
  → "Separate the two addresses with a comma."
- **Invalid lines are skipped with a warning** (the owner's choice, not blocking): the valid
  lines can run. Warning lists the first 5 ("Line N: reason" + the line), then "and N more". CSV
  line numbers are the file's. Duplicates are scored once.

### 5.2 API key

- Format check: 39 characters, starts with `AIza`, letters/digits/`-`/`_`. Specific messages
  ("A Google API key has 39 characters; this one has 24."). `aria-invalid` + red border.
- Stored only in `sessionStorage` (this tab), sent only to Google, in the request URL (visible
  in DevTools — hence the advice to restrict the key to the PSI API and to the hosting site).
- **No password field on the page** (§7, the extension issue): the key is `type="text"` masked
  with `-webkit-text-security: disc` (falls back to `type="password"` where unsupported); copy
  and cut blocked. Both fields carry password-manager opt-outs (`autocomplete="off"`,
  `data-1p-ignore`, `data-lpignore`, `data-bwignore`, `data-form-type="other"`); the box has the
  Grammarly opt-outs (`data-gramm`, `data-gramm_editor`, `data-enable-grammarly`).

### 5.3 Run gating

Run analysis enabled only when: not running, ≥ 1 valid page, ≥ 1 device (the form only shows
once a valid key is saved; without one the hint is "Set up your API key first."). During a
run the form's list is separate from the run's list (editing the box never changes the run).

### 5.4 Requests

- One request per page and device, **no automatic retries, no Retry button** (the owner: PSI is
  slow; retries — including the old 30 s / 60 s retry passes — made a run look stuck; to try
  again, run again).
- 2 concurrent, ≥ 250 ms between starts, 120 s timeout ("Google took longer than 2 minutes").

### 5.5 Errors that stop the run (one message, no table)

`fatalKind` on Google's error reasons/messages: invalid key (`API_KEY_INVALID`), website
restriction (`API_KEY_HTTP_REFERRER_BLOCKED`), API not enabled (`SERVICE_DISABLED`), API blocked
for the key (`API_KEY_SERVICE_BLOCKED`), quota / rate limit (429), other 401/403. The first one
aborts the rest; the results area shows title, what to do, Google's message. (Based on Google's
documented error formats; verified with mocks only.)

### 5.6 Errors on one page (the row fails, the run continues)

- PSI error answers (e.g. `NOT_HTML`, `FAILED_DOCUMENT_REQUEST`, invalid URL), timeouts, network
  errors.
- **Pages that answer with an error status** (after the owner saw a 404 EDS page "scored"):
  Lighthouse scores whatever comes back and PSI answers 200. A result is a failure when
  `runtimeError` is set, or the page status is ≥ 400 — from the main document in
  `network-requests` (at the final address, so 301 → 200 is fine), from "(Status code: N)" in
  `runtimeError`/`runWarnings`, or from a failing `http-status-code` audit. No scores shown.
- The row popup: per failed page its address, device, error, page status (or Google's HTTP
  status), what happened / Google's message, "What to do" (404/410 not published; 401/403
  sign-in/blocked; 5xx server error; non-HTML answer; timeout; network; 400), **Open the page**.

### 5.7 Scores and comparison (same as the CLI)

- Bands: good 90–100, average 50–89, poor 0–49, n/a.
- Averages ignore failed pages; tiles whole numbers, comparison one decimal.
- Change: positive = EDS better (scores: EDS − live; timings: live − EDS); within 2 points
  (scores) / 5% (timings) = same. Improvement % = (EDS avg − live avg) / live avg.
- Pair status: Success (both), Partial (one; orange), Failed (none; red).
- **SEO on aem.page/aem.live** (`X-Robots-Tag: noindex`, so `is-crawlable` fails and SEO drops,
  often 60–70; the owner: "61 is the maximum, don't show it red"): `seoWithoutNoindex` recomputes
  the SEO score from `categories.seo.auditRefs` without `is-crawlable` (weighted mean of the other
  scored audits). The badge shows **Lighthouse's real score, coloured by that rating**, with a
  tooltip ("100 without the aem.live noindex check…"); list tiles likewise. In compare mode the
  **Change** chip and the SEO tile compare the ratings (`row.changes`, `stat.ratedImprovement`;
  tooltip, and the tile says "Compared without the aem.live noindex check"). `row.scores` and
  `stat.improvement` stay raw for the **Excel report**, whose SEO note keeps "the EDS SEO scores
  are lower than they will be on the production address". The on-screen note says colours and
  changes leave the check out.

### 5.8 A page's details

- Kept per result (`rec.details`): lab metrics with Lighthouse's rating; failed audits per
  category (score < 0.9, scored audits only, not the `metrics`/`hidden` groups), most time
  saved first (then bytes, weight, score); LCP element and parts; layout-shift elements; 3
  longest tasks; field data (page, else origin). Works with Lighthouse 12 and 13 names.
- EDS next steps for ~60 audit ids (render-blocking → lazy-styles.css / delayed.js; JS →
  delayed.js, small blocks; images → createOptimizedPicture; LCP → first section, eager;
  fonts → fallback-font technique; CLS → reserve space; meta description/title → Metadata
  block; alt text → authors in the document; `is-crawlable` → expected on aem.live; …).
- Failed rows (no scored page) open the error popup, not the panel. A half-failed pair opens the
  panel; the failed page's tab shows the same facts and "What to do" as the error popup
  (`row.failed` callback from `lighthouse.js`).

### 5.9 Excel report

- List mode: Dashboard (URLs, analyses, successful, failed, **not run**, avg Desktop/Mobile
  performance, success %, Desktop vs Mobile averages, distribution, failure breakdown, top/lowest
  10), Mobile/Desktop Results, Mobile/Desktop Detailed Metrics (Lighthouse version, final URL,
  field data).
- Compare mode: Dashboard (pairs success/partial/failed, averages and improvement, top 10 gains
  and declines), Desktop/Mobile Comparison.
- "HTTP Status" column = the page's status when known. Retry columns removed (no retries).

---

## 6. UI and design (current)

- Experience Workspace shared styles (nx2: Adobe Clean, Spectrum 2 `--s2-*`), light only,
  `color-scheme: light`. Plain HTML fields styled like nx2 (nx2 has no file input/checkbox; plain
  fields keep working if da.live scripts fail). No Google Fonts.
- Thin and compact (the owner's choice): 24px heading + one-line intro, Settings pill at the
  right; step 1 card (max 600px) until a key is saved; then one form card in **one column**
  (Pages, then Devices on the left and Run analysis on the right of one line); while running
  and after, the form is folded into a slim run bar.
- Help in **(i) popups** (modal `<dialog>` + `showModal()`, `closedby="any"` with a Safari click
  fallback; one builder `makeDialog`): "Adding pages" (two labelled examples with 2 rows each,
  never wrapped; CSV columns table; "Before you run"; footer **Download sample CSV**) and
  "Google PageSpeed Insights API key" (3 steps, quota, "Keep it secure"; footer **Get an API
  key**). Invoker Commands not used (need Safari 26.2 / a third-party polyfill).
- Results: "Results" + device switch/label + Download on one line, 22px tile numbers (no top
  colour bar), 13px dense single-line rows (path + muted host, no ↗), one spinner (the run
  bar's; still with `prefers-reduced-motion`), red/orange rows with the reason in the row (no (i)).
- Mobile: no sideways scrolling at 375px; tables scroll inside their frame; popups scroll.

---

## 7. Decisions log (owner's choices — don't undo without asking)

| Topic | Decision |
|---|---|
| Name | Keep **Lighthouse Scores** (I flagged "Lighthouse" is Google's product name; owner kept it). |
| Layout | aem-apps layout (no `assets/`): `<name>.html/.js/.css` at the top, `scripts/`, `vendor/`. |
| Libraries | SheetJS removed; ExcelJS kept (styled report). |
| Look | Thin compact bar → then two-column form. |
| Input | Paste or CSV only; commas only; sample CSV download; live-only CSV kept. |
| Invalid lines | Skip with a warning (not block). |
| EDS rule | `https://<branch>--<repo>--<org>.aem.live` only. |
| Key | Format check (39 chars, `AIza`); Run disabled until valid. |
| Run errors | Key/quota/restriction/API errors stop the run, one message, no table. |
| Retries | None automatic; no Retry button. |
| Results | Rows appear as they finish (finished rows only); the summary shows a loader until the end. |
| Failed rows (earlier) | Red / orange, (i) at the row start → popup with the error (replaced 17 Dec, see below). |
| 404 pages | A page with an error status fails (no scores). |
| Status line | No "Done."; status only during a run / after Cancel / for messages. |
| Hint text | "One address per line" removed (the example text shows it). |
| Clear key | × inside the step 1 key field; **none in Settings**, where **Remove key** is a link under the field's bottom right (owner, 18 Dec). |
| Add-on | `modern-web-guidance` enabled locally (asked twice to disable; kept on). |
| Devices | Mobile ticked by default, Desktop not (owner, 17 Dec). |
| Issue layout | Each issue: What it means / Found on this page (table with Lighthouse's column names) / How to fix (EDS step + Lighthouse's guide); expected issues (no indexing on aem.live) grey, last, not counted (owner found the raw rows hard to understand). |
| Page details | A centred popup (first built as a side panel; the owner preferred a popup); all four kinds (opportunities, CWV elements, failed checks, field data); EDS-specific next steps added; pairs open on EDS with a Live tab. |
| API key flow | Step 1 asks for the key, then the form; Settings changes/removes it. Kept in **this tab only** (sessionStorage; owner's choice). |
| Devices in results | A clearer **switch** (icons, one device at a time) when both ran; **a label, no tabs** when only one. |
| Loader | One loader for the summary; tiles only when all data is in; no colour bar on the tiles. |
| CWV columns | Off by default; a **Settings** option turns them on (they're always in the details popup). |
| Status column | Removed: the **reason is in the row** (owner's choice); select the row for the details. |
| Failed rows | No (i): the colour shows it; the page name is a button (keyboard) and the row opens the error. |
| SEO on aem.live | **Rate without the noindex check** (owner's choice): real score shown, coloured by the rating, tooltip; the comparison change uses the rating too (agent's call, to be consistent; Excel stays raw). |
| Form layout | **One column** (owner, 18 Dec): Pages, then Devices on one line, then Run analysis. |
| Device switch | Switching must look different (owner): **device-labelled results** (owner's choice): a bigger switch filled with the device's colour, a "Mobile results" / "Desktop results" heading with the icon and how Google tests it (Mobile indigo, Desktop cyan), a short fade on switch. |
| Comparison table | Too much data (owner): **one cell per score** (owner's choice): the EDS score large, "Live N" and the change under it; 4 score columns instead of 12. |
| Add-on | `modern-web-guidance` kept on (asked again 18 Dec). |
| Run button | At the **bottom right** of the form, on the Devices line (owner, 18 Dec). |
| While running | The form **folds into a run bar** (owner's idea, agent's design): what runs, scores done, time left, progress, Cancel; after: what was scored, how long, **Edit pages**. |
| Details devices | With both devices, the popup has a **Mobile / Desktop** switch (owner, 18 Dec); it keeps the page and the tab. |
| Sort / filter | Asked 18 Dec: header sort (worst → best → list order), chips Below 90 / EDS worse / not scored, an address box (agent's design). A new run resets the filter, keeps the sort. |
| Keep after reload | Asked 18 Dec: **sessionStorage** like the key (this tab only), not IndexedDB; scores without details when too big (agent's call). |
| Score targets | Asked 18 Dec: per-score targets in **Settings** (90 by default, 0–100), a ring on scores below (not a new colour), "target N" in headers, "N of M meet the target" in tiles, the chip renamed **Below target** (agent's design). Kept in sessionStorage; Excel unchanged. |
| Find pages automatically | **Dropped** (owner, 18 Dec: "avoid this feature"). aem.live's `query-index.json` and `sitemap.xml` send no CORS headers, so the app can't read them from the browser; a proxy was not wanted. |
| Links in the table | **Removed** (owner asked "do we need this link?"): the ↗ suggested a new window; the address is linked in the popup header. |

### Notable problems found and fixed along the way

- Cancel then Retry skipped never-started pages (Retry later removed entirely).
- Editing the list during a run could start a second run / mix lists.
- Status line kept "Done." from the previous run.
- Space/tab between two addresses became one wrong, encoded address.
- Enter and arrow keys didn't work in the Pages box in the owner's Chrome — worked in Incognito,
  so an extension (password manager / Grammarly) was taking the keys → removed the password
  field and added opt-outs. **Owner to confirm in a normal window.**
- A 404 page showed scores (§5.6).

---

## 8. Testing

### What exists

Playwright scripts in `tools/apps/lighthouse/test/` (functions `async (page) => {…}` for the
Playwright MCP tool `browser_run_code_unsafe`, which can only read files under `/tmp/playwright`
or the workspace). They mock PSI by replacing `window.fetch` in `page.addInitScript` (no real
key, no quota). Dummy key: `'AIza' + 'X'.repeat(35)`.

| Script | Checks |
|---|---|
| `flow-test.js` | Step 1 (messages, save, Enter, reload keeps the key), the "Mobile results" heading and the loader, tiles without the bar, SEO 43 rated green with its tooltip, no Status/vitals columns, the failed row's reason and click, Settings (key, vitals toggle, bad key refused, no ×, Remove key link), the pairs switch (Desktop in cyan, the fade), one cell per score, the SEO change rated (+8, not red), Remove key. |
| `run-test.js` | Live vs EDS run with a failing page, Excel download and its error message, the form folded into the run bar during a run (its text), Cancel ("Cancelled: …", Edit pages), no retry button, one call per URL and device. |
| `input-test.js` | Paste rules, sample download/upload, CSV uploads (.xlsx refused, semicolons, quotes), Grammarly attribute, both help popups (the key's from step 1; modal, Esc, backdrop, ×, focus back). |
| `validate-test.js` | EDS rule cases, pair layouts, CSV line numbers, live-only CSV, key messages, run hint, run-stopping errors (bad key, referrer, API disabled). |
| `stream-test.js` | Rows as they arrive (fast and slow pages), the placeholder and a single spinner, focus on Cancel then Edit pages, Download disabled, no retries, red/orange rows (reason in the row), the half-failed pair's details (error on the EDS tab, scores on Live), the failed pair's popup, Cancel. |
| `sort-test.js` | Sorting (worst/best/list order, aria-sort, failed last), the chips and the address box, Show them, then a reload: the same view, bar, form, details, Excel; too big for storage (scores only, popup note); a reload during a run (Interrupted). |
| `targets-test.js` | Score targets: defaults (target 90 headers, ringed scores and titles, "1 of 3 meet the target", Below target count), Settings (three sections, 120 refused with message/aria-invalid/focus, 80 saved), only the right rows ringed and filtered, Use 90 for all, kept after a reload, pairs tiles ("2 of 3 EDS pages meet …"). |
| `status-test.js` | 404 via `http-status-code`/`network-requests`, 404 via run warning, `runtimeError` with status 500, 503 → failed; redirect and normal page scored. |
| `details-test.js` | The details panel, the popup's Mobile / Desktop switch (keeps the page and tab) and no links out of the table, on Lighthouse's sample report (download `https://raw.githubusercontent.com/GoogleChrome/lighthouse/main/core/test/results/sample_v2.json` to `migration-work/lighthouse-fixtures/lhr-sample.json` first; that folder is excluded from git). |
| `grow-test.js` | The Pages box grows 4 → 12 lines, and the no-`field-sizing` fallback. |
| `shots.js` | Makes the README screenshots 0-setup, 1-form, 2-compare (both devices: the switch), 3-scores (one device: the label) and 6-settings in `/tmp/playwright/lh-shots` (copy them into `screenshots/`; 5-details is `details-test`'s `details-devices.png`; 4-help is taken by hand). Tests that change the list after a run click **Edit pages** first (`openForm`). Every test except `flow-test`/`input-test`/`shots` saves the dummy key in step 1 if it's shown and first removes the run kept in the tab (`lh-results`). |

Run: start the local preview (`npx -y @adobe/aem-cli up`), copy a script to `/tmp/playwright/`,
call `browser_run_code_unsafe` with `filename`, read the JSON result, close the browser.

### Limits

- Only Chromium is available (WebKit can't run in this environment): Safari behaviour
  (`closedby` fallback, `field-sizing`, `-webkit-text-security`) not tested in Safari.
- No real PSI call (Google refuses keyless calls here): error formats and the 404 detection are
  from Google's / Lighthouse's documented behaviour, tested with mocks.
- Experience Workspace frame not tested (needs sign-in).
- Tests aren't wired into `npm` or CI.

---

## 9. Gaps and risks

1. **Confirm with a real key** (owner): the last changes (setup step, Settings, results layout,
   SEO rating from real `auditRefs` weights) haven't had a real run.
2. **Extension issue**: confirm Enter/arrows now work in a normal Chrome window; if not, find the
   extension and add its opt-out.
3. **Experience Workspace**: test the app at the da.live address (frame, downloads, popups).
4. **Lighthouse output shapes**: if Google's error JSON or Lighthouse's 404 signals differ from
   what `fatalKind` / `pageProblem` expect, a fatal error could show as a failed row (or a page
   error could be missed). Capture a real answer and adjust.
5. **Quota**: a single 429 stops the run (no retry by design). Large lists may hit Google's
   per-minute limit; if this happens often, revisit (owner decided no retries).
6. **Name**: "Lighthouse" is Google's trademark — owner kept it; may come up in Marketplace
   review.
7. The Excel module (`scripts/excel.js`) was only adjusted (retry columns, status), not fully
   reviewed; the report layout follows the original CLI report.
8. README's "Open it" links point to `main` and da.live; they work only after merge.
9. Tests are manual (MCP); no automated pipeline.

## 10. Next steps (in order)

1. (Done: `notes.md`, the tests and the ignore lines are committed on the branch.)
2. Owner re-runs a real list (with a 404 page) → check step 1 / Settings, results stream, failed
   rows, the SEO rating on aem.live, Excel, and the details panel (real Lighthouse version, tips,
   field data).
3. Owner confirms the Pages box works in a normal window.
4. Test in Experience Workspace (`?ref=mkbansal1-patch-1`).
5. Merge PR #2 (owner).
6. Ideas the owner may pick (suggested 18 Dec; sort/filter, keep-after-reload and score
   targets built 18 Dec; discovering pages from `query-index.json` / sitemap dropped by the
   owner, CORS): run each page 2–3 times and show the median (Lighthouse scores vary ±5–10);
   CSV export next to Excel; compare against the production domain once it's live (no noindex
   effect); a short history of runs to compare before/after a fix.
7. Optionally: DA Marketplace row (Title *Lighthouse Scores*, Category *Extension*, Type *App*,
   Status *Early Access*, Doc Url the README, Try Url the da.live address, Logo `icon.svg`) and
   add the app to `https://da.live/apps#/adobe-rnd/aem-apps` — **ask first**.

---

## 11. OpTel Insights (for completeness)

- Copied unchanged from `https://github.com/mkbansal1/optel-insights/tree/main/tools/apps/optel-insights`
  (self-contained, relative imports), PR #1, merged.
- Reads a site's Operational Telemetry (RUM) with a domain key and ranks what to fix. Its own
  README and NOTES (in its folder) are the reference; its conventions (nx2 styles, aem-apps
  layout, licence headers, Marketplace entry) were the model for Lighthouse Scores.
- Its README's standalone link still points to the original `optel-insights` site (not changed).
