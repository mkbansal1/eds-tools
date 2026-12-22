# Lighthouse Scores

Score a list of pages with Lighthouse on Mobile and Desktop, compare live pages with their Edge
Delivery Services (EDS) versions, and share the results as an Excel report.

![Lighthouse Scores comparing five live pages with their EDS versions: the run bar, the Mobile / Desktop switch, four score tiles with the change, the filters, and one row per page with the EDS score, the live score and the change](screenshots/2-compare.png)

## Open it

- In Experience Workspace: **https://da.live/app/mkbansal1/eds-tools/tools/apps/lighthouse/lighthouse**
- On its own: https://main--eds-tools--mkbansal1.aem.live/tools/apps/lighthouse/lighthouse.html

You need a **list of pages** and a free **Google PageSpeed Insights API key**
([get one here](https://developers.google.com/speed/docs/insights/v5/get-started)).

## How to use it

[![Lighthouse Scores in 1 minute: a narrated walkthrough (1:02)](screenshots/video-poster.jpg)](https://main--eds-tools--mkbansal1.aem.live/tools/apps/lighthouse/screenshots/lighthouse-scores.mp4)

<details>
<summary>Transcript</summary>

Lighthouse Scores runs Google Lighthouse on a whole list of pages, on mobile and desktop, and compares your live site with its Edge Delivery Services version. First, paste your free PageSpeed Insights API key. It stays in this browser tab, and is sent only to Google. Then add your pages. One address per line, or a live and an EDS address on the same line, to compare them. You can also upload a CSV file. Pick mobile, desktop, or both, and select Run analysis. Each row appears as soon as its pages are scored. Each cell shows the EDS score, with the live score and the change below it. Green is better, red is worse. Sort and filter to find the pages that need work. Select a row to see what to fix, with next steps for Edge Delivery Services. When the run ends, download the Excel report to share the results. That's Lighthouse Scores.
</details>

![Lighthouse Scores in 5 steps. 1, Add your API key: a free Google PageSpeed Insights key, asked once per tab, changed in Settings (Save and continue). 2, Add the pages: one address per line, or live,EDS on a line to compare, or upload a CSV. 3, Pick the devices: Mobile, Desktop or both; both doubles the requests and the time. 4, Run analysis: about 13 seconds per page and device, two at a time; rows appear as they finish (Cancel stops). 5, Read and share: sort and filter, select a row for what to fix, Download Excel. Tips: keep the tab open while it runs (30 pages on both devices take about 8 minutes); EDS pages use their aem.live address and every page must be public; the last run comes back after a reload, and Edit pages starts the next.](screenshots/how-to-use.png)

## Your list

**Paste** one address per line to score pages, or a live and an EDS address on one line,
separated by a comma, to compare them:

```
https://www.example.com/about,https://main--mysite--myorg.aem.live/about
```

Cells copied from Excel or Google Sheets work too: the tab between them becomes a comma.

**Or upload a CSV file** whose first row names the columns (**Download sample** gives one):

| To | Columns |
|---|---|
| Compare live and EDS pages | `Source URL`, `EDS URL` |
| Score EDS pages | `EDS URL` |
| Score live pages | `Source URL` |

Rules:
- **EDS addresses use aem.live:** `https://<branch>--<repo>--<org>.aem.live/…` (not `.aem.page`).
- **Pages must be public web pages:** Google loads them itself, so no sign-in, `.json` or
  `.plain.html`.
- Use the same layout on every line. Lines that don't fit are skipped, with the reason under the
  box; a page listed twice is scored once.

## Reading the results

- **Colours:** green 90–100, orange 50–89, red 0–49.
- **Comparisons:** each cell shows the EDS score, with the live score and the change under it
  (green: EDS is better, red: worse, grey: within 2 points of noise).
- **A row that couldn't be scored** says why (for example "404 · Page not found"): select it for
  what to do.
- **Select a row** for the page's details: the timings, the largest element and what to improve,
  with an Edge Delivery Services next step where one applies.
- **Lower SEO on aem.live is expected:** those addresses ask Google not to list them. The tool
  colours and compares SEO without that check; point at a score to see it.
- **Core Web Vitals as columns:** turn them on in **Settings**.

![A page's details on Desktop: the EDS scores with the live score and the change under each, the category tabs, the lab metrics and the Largest Contentful Paint element with an Edge Delivery Services next step](screenshots/5-details.png)

**Download Excel** (when the run ends) gives every page: a dashboard, then the scores and
timings per device, or the live and EDS comparison.

## Good to know

- **Your key and data:** the key stays in this browser tab and goes only to Google, as do the
  page addresses. Your file is read in the browser, never uploaded. Restrict the key to the
  PageSpeed Insights API in Google Cloud, as it can be seen in the browser's developer tools.
- **Quota:** 25,000 requests a day per Google Cloud project; each page and device is one request.
- **Scores vary** a little between runs: compare averages over several pages.
- **Live pages in a comparison get scores only** (no timings or details), to keep the run light.
- **No automatic retries:** if a page fails, check it and run it again.

## When something goes wrong

| What you see | What to do |
|---|---|
| "No address column found" | Name the first row's columns `Source URL` and/or `EDS URL`, and save as **CSV (Comma delimited)**. |
| "Upload a CSV file" | Excel files can't be uploaded: save the sheet as **CSV (Comma delimited)**. |
| "EDS address must use .aem.live…" | Use the page's `https://<branch>--<repo>--<org>.aem.live/…` address. |
| "Only one address" / "Two addresses, but the other lines have one" | Mixed layouts: complete the pairs, or score them in separate runs. |
| A red row, "404" or "5xx" | The page is missing or the site failed: check the address and that it's published, then run again. |
| A red row, `NOT_HTML` | Google didn't get a web page (often temporary): open it in a private window, then run again. |
| "The API key isn't valid" / "doesn't allow this website" / "isn't enabled" | Check the key in **Settings**, its website restriction, and that the PageSpeed Insights API is enabled. |
| "Google's request limit was reached" | Wait and run again, or use another key. |
| Old behaviour after an update | Reload with Ctrl+Shift+R (Cmd+Shift+R on a Mac). |
