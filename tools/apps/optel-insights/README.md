# OpTel Insights

Analyze site telemetry, surface key insights, grow conversion.

OpTel Insights reads a site's Operational Telemetry (the sampled, privacy-first data every Edge
Delivery Services site collects from real visits) and turns it into one briefing: what hurts
visitors, what to fix first, and what each fix is worth.

![OpTel Insights: the site's key numbers, the share of visits with a problem, what fixing them is worth, and where fixing helps most](screenshots/2-overview.png)

## Watch the demo

A 2½-minute walkthrough: from what OpTel Explorer shows today to a ranked list of fixes, what each
is worth, and the prompt that fixes it.

https://github.com/user-attachments/assets/4550db05-f1c1-4223-9b83-11f4a9527edd

## Open it

In Experience Workspace: **https://da.live/app/mkbansal1/optel-insights/tools/apps/optel-insights/optel-insights**

Or on its own: https://main--optel-insights--mkbansal1.aem.live/tools/apps/optel-insights/optel-insights.html

You need:
- the site's **production domain** (the one visitors use, e.g. `www.example.com`; not the
  `aem.page` / `aem.live` address);
- its **domain key**: the same one you use in [OpTel Explorer](https://www.aem.live/docs/optel-explorer)
  (ask your site's admin if you don't have one);
- a **period**: the last week, 15 days, month or 3 months (longer periods take longer to load).

Try it with `emigrationbrewing.com` and the key `open`: that site's data is open to everyone.

Its companion, [OpTel Explorer](https://www.aem.live/docs/optel-explorer), lets you explore the same
data yourself: traffic, Core Web Vitals and engagement over time, with filters and views you can
share. **Open in OpTel Explorer** (top right) opens it on the domain, period and key you entered.

## What it shows

- **The site:** page views, pages, samples and the three Core Web Vitals (loading, layout shift,
  interaction).
- **The problem and the gains:** how many visits run into a problem ("6 in 10 visits"), what
  fixing them is worth (visits a month, hours of visitor waiting saved, an engagement estimate),
  and the same for each impact area: speed, errors, 404 pages, failing files, redirects, clicks
  and reach.
- **What to fix:** one row per root cause, by priority, with filters (impact area, priority,
  device, page type, locale, thin data) and a quick search.
- **The details of each issue:** where it happens, the likely cause, how to fix it, what the fix is
  worth, when it was last seen, views per day, and the pages, sources or blocks behind it.
- **Next steps:** a fix prompt for a coding agent, or an **Ask Coworker** prompt for authors
  (e.g. to find the page a missing address should redirect to), copied for you to paste.

## Screenshots

All on the open demo data of `emigrationbrewing.com`, the last 3 months.

**The form:** the domain, its domain key and a period.

![The form: Domain, Domain key, Period and Find opportunities](screenshots/1-form.png)

**What to fix:** one row per root cause, by priority, with the filters on the left and a quick
search.

![What to fix: the filters panel and the list of issues with their impact area, priority and visits affected](screenshots/3-what-to-fix.png)

**The details of an issue:** where, what it means, the likely cause, how to fix it, what the fix
is worth and the views over time, with a fix prompt for a coding agent or **Ask Coworker**. For an
error with no file or line, the clues to find it.

| An error, with the clues to find it | A form few visitors reach |
| --- | --- |
| ![The popup of a script error: where, views, last seen, what it means, likely cause, how to fix, the value of the fix, clues to find it, browsers and views per week](screenshots/4-popup-error.png) | ![The popup of a signup form few visitors reach: where, views, what it means, likely cause, how to fix, the value of the fix and views per week](screenshots/5-popup-reach.png) |

## Privacy and data

- The data is read in your browser with the domain key you type. The key is never stored, not
  even in the page's address.
- Nothing is written to the site or to Experience Workspace, and nothing is read from the site
  itself (no query index, sitemap or redirects sheet).
- Page-type rules you edit last for the session only.

## Good to know

- Operational Telemetry is **sampled**: each sample stands for about 100 visits, so small pages need
  a longer period, and items with few samples are marked "thin data".
- iPhones before iOS 26 don't report Core Web Vitals.
- Some errors (a promise that fails with nothing to catch it) come with no file or line. For those,
  the details show **clues to find it** instead: when in the visit it happens, files that failed in
  the same visits, and blocks those visits had more often than others.
- The engagement estimate compares visits with and without a problem; it is a hint, not proof, and
  is hidden where no fair comparison exists.
- It doesn't suggest where a missing page should redirect; **Ask Coworker** can look through the
  site's pages for that.
