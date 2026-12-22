# Lighthouse Scores

Score a whole list of pages with Lighthouse, compare live pages with their Edge Delivery
Services versions, and share the results as an Excel report.

Lighthouse Scores runs Google PageSpeed Insights (Lighthouse) for every page in a list, on Mobile
and Desktop, and shows the four scores (Performance, Accessibility, Best Practices, SEO) and the
Core Web Vitals behind them. Give it a site's live pages next to their Edge Delivery Services
(EDS) versions, and it shows how much each page improved.

![Lighthouse Scores comparing five live pages with their EDS versions: the folded form ("Compared 5 page pairs on Mobile & Desktop", Edit pages), the Mobile / Desktop switch, the "Mobile results" heading, four score tiles with the change, the filters (All, Below 90, EDS worse than Live, Not fully scored, Filter by address), sortable column headers, and one row per page with the EDS score, the live score and the change](screenshots/2-compare.png)

## Open it

In Experience Workspace: **https://da.live/app/mkbansal1/eds-tools/tools/apps/lighthouse/lighthouse**

Or on its own: https://main--eds-tools--mkbansal1.aem.live/tools/apps/lighthouse/lighthouse.html

You need:
- **a list of pages**: addresses pasted into the page, or a CSV file;
- **a Google PageSpeed Insights API key**: free, from
  [Google's Get started page](https://developers.google.com/speed/docs/insights/v5/get-started)
  (see [Your API key](#your-api-key) for how to restrict it).

## How to use it

1. **Set up your API key.** The first time you open the tool (in a tab), it asks for the key:
   paste it and click **Save and continue**. The **(i)** next to the field explains how to get
   and protect one. To change or remove it later, click **Settings** at the top right.
2. **Give it the pages.** Type or paste the addresses into **Pages**, one per line (press Enter
   for a new line; the box grows with the list), or click **Upload CSV**
   (**Download sample** gives you a file to start from). Under the box the page says what's
   ready, for example "5 page pairs ready to compare", and how many lines it skipped. The
   **(i)** next to **Pages** explains the formats.
3. **Choose Mobile, Desktop or both** under the box (Mobile is ticked to start with; ticking
   Desktop doubles the requests and the time).
4. **Click Run analysis** (bottom right of the form). The form folds into a slim bar that
   says what's running, for example "Analyzing 7 pages on Mobile & Desktop…", with how many
   scores are done, about how long is left, and a progress bar. Each row of the results appears
   as soon as its pages are scored; the score tiles appear when the whole run is done.
   **Cancel** stops the run and keeps the rows already finished. When the run ends, the bar
   says what was scored and how long it took; **Edit pages** opens the form again for the next
   run.
5. **Read the results.** They're headed with the device, for example **Mobile results** (a
   mid-range phone on a slow 4G connection) in indigo, or **Desktop results** in cyan. With both
   devices, switch between them next to **Results**. **Select a row** (its page name, or anywhere on
   it) for the page's details: what to improve, with next steps (see
   [A page's details](#a-pages-details)). A row that couldn't be scored is red and says why in
   place of its scores, for example "404 · Page not found": select it for the details and what
   to do.
6. **Sort and filter the table.** Click a column header to sort by it: worst first, then best
   first, then back to your list's order (the page name sorts A to Z). Above the table, show
   only the pages **Below 90** (any score under 90; SEO without the aem.live noindex check),
   only the pairs where **EDS is worse than Live**, or only the rows that **couldn't be
   scored**, each with its count; or type part of an address in **Filter by address**. The
   filters and the sort apply to both devices; a new run shows all its rows again.
7. Click **Download Excel** for the report (available when the run ends). It always has every
   page, whatever the table shows.

Each page takes about 13 seconds, two at a time: 30 pages on Mobile and Desktop take about
8 minutes. Keep the tab open while it runs.

**After a reload** the last run of the tab comes back: the results, the device, the sort and
filters, and the list and devices in the form (**Edit pages**), with the time it ran. A run
the reload stopped shows what had finished, marked "Interrupted". Closing the tab forgets
it, like the API key. A very big run (hundreds of pages and devices) may not fit in the
tab's storage: then the scores are kept but not the pages' details, and the details popup
says so.

![Step 1: set up your API key, with Save and continue and a link to get a key](screenshots/0-setup.png)

![The form: a list of pasted live and EDS pages, then Devices with Mobile ticked on the left and Run analysis on the right; Settings at the top right](screenshots/1-form.png)

## Which lists work

**Pasting:** one address per line scores those pages (as EDS pages). To compare, put the live
address and the EDS address on the same line, **separated by a comma**:

```
https://www.example.com/about,https://main--mysite--myorg.aem.live/about
```

You can also copy the two columns from Excel, Google Sheets or Numbers (or from a CSV file
open in one of them) and paste them: the tab between the cells becomes a comma in the box.
Spaces between two full addresses also count as a separator.

Use the same layout on every line: the layout most lines use counts, and lines in the other
layout are skipped. A first line without an address (a header row) is ignored.

**Uploading a CSV file:** a comma-separated `.csv` file whose first row names the columns:

| What you want | Columns |
|---|---|
| **Compare live and EDS pages** | `Source URL` and `EDS URL` |
| **Score EDS pages** | `EDS URL` |
| **Score live pages** | `Source URL` |

**Download sample** (next to **Upload CSV**) gives this file; replace the example addresses with
your own, or delete a column to score one set of pages:

```csv
Source URL,EDS URL
https://www.example.com/,https://main--mysite--myorg.aem.live/
https://www.example.com/products,https://main--mysite--myorg.aem.live/products
https://www.example.com/about,https://main--mysite--myorg.aem.live/about
```

- After the upload, the file's valid rows show in **Pages** in the pasted layout (`live,EDS`, or
  one address per line), so you can check and edit them; the report keeps the file's name. A
  file of live pages only stays a file: its pages aren't shown in the box (a single address
  there means an EDS page).
- Only commas separate values: in Excel, save the list with **File > Save As > CSV (Comma
  delimited)**. Excel files (`.xlsx`, `.xls`) aren't uploaded directly.
- Column names are read in upper or lower case; `Live URL`, `AEM URL` and `URL` work too.
- **EDS addresses must use the aem.live address**, `https://<branch>--<repo>--<org>.aem.live`,
  for example `https://main--mysite--myorg.aem.live/about`. `.aem.page`, other domains and
  `http://` are skipped.
- **Live addresses** can be any full address that starts with `https://` (or `http://`).
- Lines that don't follow these rules are **skipped**, and a warning under the box lists each one
  with its line number (for a file, its row number in the file) and the reason. The valid lines can still run. A page listed twice is
  scored once.
- **Run analysis** stays disabled until there is at least one valid page and Mobile, Desktop or
  both; a note under the button says what's missing.
- **Pages must be public.** Google loads each page itself, so pages behind a sign-in can't be
  scored.
- Addresses must be web pages: `.json` or `.plain.html` addresses fail.

![The (i) next to Pages: how to paste addresses or upload a CSV file, with a sample to download, and the requirements](screenshots/4-help.png)

## Reading the results

**Score colours:** green 90 to 100 (good), orange 50 to 89 (needs work), red 0 to 49 (poor).

**For one list of pages:** four tiles with the average score of the pages, and a table with each
page's scores.

**Timings in the table:** the Core Web Vitals and the other lab timings are always in a page's
details. To also show them as table columns, turn on **Show the Core Web Vitals** in **Settings**:
LCP (when the main content appears), CLS (how much the layout jumps; 0 is best), TBT (how long the
page is too busy to respond; 0 is best), FCP (when anything first appears) and Speed Index.

**For live and EDS pages:** one row per page pair.

- Each tile shows the live average, the EDS average, the change in percent, and how many pages
  got better, worse or stayed the same.
- In the table, each score is one cell: the **EDS score** large, and under it the **live score**
  and the **change** (EDS minus live). Green means the EDS page is better, red worse, grey about
  the same (within 2 points for scores and 5% for timings, which is normal run-to-run noise).
  A page that couldn't be scored shows a dash.
- A page that answers with an error status (for example **404 Not Found**) counts as failed:
  Lighthouse would otherwise score the site's "not found" page, which says nothing about the
  real page.
- When only one page of a pair could be scored, the row is orange and says which one failed and
  why under the page name; selecting it opens the details, with the failed page's error and what
  to do on its tab. When neither could, the row is red and says why in place of the scores;
  selecting it shows the errors.

**Why is SEO lower on `aem.live`?** These Adobe addresses ask Google not to list them in search
results, so Lighthouse takes points off SEO (often down to between 60 and 70). That isn't a fault
in the page, and it doesn't happen on the site's production address. So on these addresses the
tool shows Lighthouse's SEO score, but **colours it by the score without that check**: a 61 that
would be 100 without it is green, not orange. Point at the score to see the value without the
check. In a live and EDS comparison, the SEO **Change** and the SEO tile compare the EDS score
without the check, so the EDS pages aren't marked worse for it; the tile says so. The results note
says when it applies. The Excel report keeps Lighthouse's own scores, with the same note.

**Field data:** when Google has real-visitor data for a page (from the Chrome UX Report), the
Excel report adds it. New or low-traffic sites usually have none.

![Scores for six EDS pages on Mobile: four tiles with the averages, the SEO note, and the table](screenshots/3-scores.png)

![Settings: the API key with Remove key under it, and Show the Core Web Vitals as columns in the results table](screenshots/6-settings.png)

## A page's details

Select a row to open its details in a popup (Esc, **Close** or a click outside closes it). For a
live and EDS pair it shows the **EDS page**, with the live page's score and the change under
each of its scores (for example "Live 25 +7", green when EDS is better, red when worse) and the
live address in the header. If the live page couldn't be scored, its error and what to do show
under the scores. The live page has no details of its own: to keep the run light, the tool asks
Google for just the scores of live pages it compares with EDS (open the live address in
PageSpeed Insights for its full report). Live pages scored on their own get the full details.
When the
run used both devices, a **Mobile / Desktop** switch at the top shows the other device's report
without leaving the popup; it keeps the page and the tab you're on. The popup opens on the
device the results show.

The results table has no links that leave the tool: the page name opens its details, and the
address in the popup's header opens the page itself.

- **Scores** of the four categories, then tabs with the number of issues in each.
- **Performance:**
  - the lab metrics (LCP, CLS, TBT, FCP, Speed Index), coloured by Lighthouse's own rating;
  - the **Largest Contentful Paint element**, with how its time splits (time to first byte,
    load delay, load duration, render delay);
  - the **elements that shifted the layout**, and the **longest main-thread tasks**;
  - **What to improve:** Lighthouse's opportunities and diagnostics, the ones that save most
    time (or bytes) first.
- **Accessibility, Best Practices, SEO:** the failed checks, most important first.
- **Real visitors:** Chrome UX Report values (LCP, INP, CLS, FCP, TTFB) for the page, or the
  whole site's when the page has none; new and aem.live pages usually have none.

Each issue opens in three parts:

- **What it means:** Lighthouse's explanation.
- **Found on this page:** the affected files or elements, in a small table with Lighthouse's own
  column names (for example *URL · Transfer Size · Est Savings*, or *Blocking Directive
  Source*).
- **How to fix:** an **On Edge Delivery Services** next step where one applies (for example: load
  third-party scripts from `scripts/delayed.js`, keep the LCP image in the first section, use the
  fallback-font technique, set the description in the Metadata block), then Lighthouse's guide.

Issues that are **expected** on the page are grey, listed last, left out of the tab's count and
explained instead of fixed: for example *Page is blocked from indexing* on aem.page / aem.live,
which ask search engines not to index them. **Open in PageSpeed Insights** opens Google's full
report for the page.

![A page's details on Desktop for an EDS page compared with its live page: the Mobile / Desktop switch, the four EDS scores with the live score and the change under each, the category tabs with their issue counts, the lab metrics and the Largest Contentful Paint element with an Edge Delivery Services next step (addresses from Lighthouse's own test page)](screenshots/5-details.png)

## The Excel report

The file is named after your list: `<file name>_lighthouse_results.xlsx`.

**For one list of pages:**
- **Dashboard**: pages and requests, successes and failures, average Mobile and Desktop scores,
  how the pages spread over the score bands, why requests failed, and the best and worst
  10 pages.
- **Mobile Results / Desktop Results**: one row per page with its scores, timings and any error.
- **Mobile / Desktop Detailed Metrics**: the Lighthouse version, the page's final address and the
  field data.

**For live and EDS pages:**
- **Dashboard**: pairs scored fully, partly or not at all, the live and EDS averages with the
  improvement, and the 10 biggest gains and declines.
- **Desktop Comparison / Mobile Comparison**: one row per pair with the live and EDS scores.

## Your API key

- The tool asks for the key first and keeps it only in this browser tab (gone when you close
  it); it is sent only to Google. It is shown as dots and can't be copied back out.
- **Settings** (top right) shows the key: change it there, or select **Remove key** (under the
  field) to go back to the first step.
- Like any key used in a browser, it can be seen in the browser's developer tools. So:
  - restrict it to the **PageSpeed Insights API** in Google Cloud (API restriction);
  - where you can, also restrict it to the sites the tool is opened from (website restriction);
  - don't share screenshots of the browser's network requests;
  - delete or rotate it after a demo.
- Google's free quota is 25,000 requests a day per project.

## Privacy

- The tool runs in your browser. Your file is read there and never uploaded anywhere.
- The page addresses and your key go only to Google PageSpeed Insights, which loads each page.
- Nothing is stored, apart from the key and your Settings in this tab until you close it.

## Good to know

- Keep the tab open: a run can't continue after the tab is closed.
- The form uses Experience Workspace's own fields and buttons, so it shows once they have
  loaded (a moment; a few seconds at most on a slow connection). If they can't load, the tool
  shows plain fields that work the same.
- Scores move a little from run to run (that's Lighthouse); compare averages over several pages
  rather than single numbers.
- In a live and EDS comparison, the tool asks Google for only the live pages' scores (and their
  real-visitor data): the answers are smaller, not faster, as Google still runs the full test
  and each page is still one request of your quota. So live pages have **no timings** (LCP, CLS
  and the others show n/a for Live, in the table and in Excel) and no details in the popup. A live page
  that answers with an error status is still marked failed when Google reports it (it usually
  does, with the status code).
- Each page is requested once: Google's answers are slow, so the tool doesn't retry by itself.
  If a page fails, check it (select its row to see what Google got) and run it again.
- The tool doesn't find pages: give it the list. (Browsers can't read another site's
  `query-index.json` or `sitemap.xml`, so it can't list a site's pages by itself.)

## When something goes wrong

| What you see | What to do |
|---|---|
| "No address column found" | The first row is missing or its names differ: use `Source URL` and/or `EDS URL`, as in the sample file. A file saved with semicolons has the same problem: save it as **CSV (Comma delimited)**. |
| "Upload a CSV file" | Excel files can't be uploaded: in Excel, choose **File > Save As > CSV (Comma delimited)**. |
| "EDS address must use .aem.live, not .aem.page" / "must end with .aem.live" / "must be in the form …" | Use the page's aem.live address: `https://<branch>--<repo>--<org>.aem.live/…`. |
| "Only one address" / "Two addresses, but the other lines have one" | Some lines have one address and others two: score them in separate runs, or complete the pairs. |
| "Separate the two addresses with a comma" | Two addresses on a line run together without a separator that the tool recognises: put a comma between them. |
| "A Google API key starts with "AIza"" / "has 39 characters" | The key isn't complete or isn't a Google API key: copy it again from Google Cloud. |
| A red row, "Page status 404 Not Found" | The page doesn't exist at that address (Lighthouse would only have scored the "not found" page, so the tool shows no scores for it). Check the address and that the page is published on aem.live. |
| A red row, "Page status 5xx" | The site returned a server error for the page: open it to check it, then run it again later. |
| A red row, `NOT_HTML` | Google didn't get a normal web page back from the site (often temporary). Open the page in a private window to check it, then run it again. |
| "The API key isn't valid" (the run stops) | Check the key in **Settings**, or create a new one. |
| "The API key doesn't allow this website" | The key's website restriction doesn't include this page: add the site in Google Cloud, or use another key. |
| "The PageSpeed Insights API isn't enabled" | Enable the API for the key's Google Cloud project. |
| "Google's request limit was reached" | The quota is used up or too many requests were sent: wait and run again, or use another key. |
| HTTP 400, "invalid URL" on one page | The address is wrong or not public: open it in a private browser window. |
| "The Excel report could not be created" | The report's library didn't load: check your connection and click **Download Excel** again. |
| Old behaviour after an update | Your browser kept an old copy: reload the page with Ctrl+Shift+R (Cmd+Shift+R on a Mac). |
