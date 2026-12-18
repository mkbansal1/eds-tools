async (page) => {
  page.setDefaultTimeout(15000);
  // after a run the form is folded into the run bar: Edit pages opens it again
  const openForm = async () => { if (await page.isVisible('.run-bar .edit-btn')) await page.click('.run-bar .edit-btn'); };
  await page.setViewportSize({ width: 1280, height: 900 });
  // Google's answers: Lighthouse's own sample report (core/test/results/sample_v2.json from the
  // Lighthouse repository), served by the local preview from a scratch folder
  await page.addInitScript(() => {
    const real = window.fetch;
    let sample = null;
    window.fetch = async (input, init) => {
      const u = String(input);
      if (!u.startsWith('https://www.googleapis.com/pagespeedonline')) return real(input, init);
      const url = new URL(u).searchParams.get('url');
      sample = sample || await real('/migration-work/lighthouse-fixtures/lhr-sample.json').then((r) => r.json());
      const lh = JSON.parse(JSON.stringify(sample));
      lh.requestedUrl = url;
      lh.finalUrl = url;
      lh.finalDisplayedUrl = url;
      if (url.includes('.aem.live')) {
        // as on aem.live: the page asks search engines not to index it
        lh.audits['is-crawlable'] = {
          id: 'is-crawlable',
          title: 'Page is blocked from indexing',
          description: 'Search engines are unable to include your pages in search results if they don\'t have permission to crawl them. [Learn more about crawler directives](https://developer.chrome.com/docs/lighthouse/seo/is-crawlable/).',
          score: 0,
          scoreDisplayMode: 'binary',
          details: {
            type: 'table',
            headings: [{ key: 'source', valueType: 'code', label: 'Blocking Directive Source' }],
            items: [
              { source: 'x-robots-tag: noindex, nofollow' },
              { source: { type: 'source-location', url: `${new URL(url).origin}/robots.txt`, line: 25, column: 0, urlProvider: 'network' } },
            ],
          },
        };
      }
      if (url.includes('example.com')) {
        // a slightly better live page, so the comparison has numbers
        lh.categories.performance.score = 0.25;
      }
      const metric = (p, c) => ({ percentile: p, category: c });
      let loadingExperience = {};
      let originLoadingExperience = {};
      if (url.endsWith('/with-field')) {
        loadingExperience = {
          overall_category: 'AVERAGE',
          metrics: {
            LARGEST_CONTENTFUL_PAINT_MS: metric(2900, 'AVERAGE'),
            INTERACTION_TO_NEXT_PAINT: metric(180, 'FAST'),
            CUMULATIVE_LAYOUT_SHIFT_SCORE: metric(4, 'FAST'),
            FIRST_CONTENTFUL_PAINT_MS: metric(1500, 'FAST'),
            EXPERIMENTAL_TIME_TO_FIRST_BYTE: metric(900, 'AVERAGE'),
          },
        };
      }
      if (url.endsWith('/origin-only')) {
        loadingExperience = { origin_fallback: true };
        originLoadingExperience = { overall_category: 'SLOW', metrics: { LARGEST_CONTENTFUL_PAINT_MS: metric(4600, 'SLOW') } };
      }
      await new Promise((r) => { setTimeout(r, 100); });
      return new Response(JSON.stringify({ lighthouseResult: lh, loadingExperience, originLoadingExperience }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
  });
  await page.goto('http://localhost:3000/tools/apps/lighthouse/lighthouse.html');
  // start without the results an earlier test kept in this tab
  await page.evaluate(() => sessionStorage.removeItem('lh-results'));
  await page.reload();
  // step 1: the API key (kept for the tab, so it may already be set)
  if (await page.isVisible('#lh-key')) {
    await page.fill('#lh-key', 'AIza' + 'X'.repeat(35));
    await page.click('button:has-text("Save and continue")');
  }
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const out = {};
  out.defaultDevices = await page.evaluate(() => [...document.querySelectorAll('.check input')].map((c) => `${c.value}:${c.checked}`));
  const panel = () => page.evaluate(() => {
    const d = document.querySelector('#lh-details');
    if (!d) return null;
    return {
      open: d.open,
      modal: d.matches(':modal'),
      title: d.querySelector('h2')?.textContent,
      sub: d.querySelector('.lhx-panel-heading p')?.textContent,
      pageTabs: [...d.querySelectorAll('.lhx-page-tab')].map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`),
      scores: [...d.querySelectorAll('.lhx-panel-scores li')].map((li) => `${li.className}:${li.textContent}`),
      tabs: [...d.querySelectorAll('.lhx-panel-tab')].map((b) => `${b.textContent}${b.getAttribute('aria-selected') === 'true' ? '*' : ''}`),
      blocks: [...d.querySelectorAll('.lhx-block h3')].map((h) => h.textContent),
      lab: [...d.querySelectorAll('.lhx-lab dt')].map((dt) => `${dt.textContent}=${dt.nextElementSibling.textContent}/${dt.nextElementSibling.className}`),
      phases: [...d.querySelectorAll('.lhx-phases li')].map((li) => li.textContent),
      issues: [...d.querySelectorAll('.lhx-issue')].map((i) => `${i.className.replace('lhx-issue ', '')}|${i.querySelector('.title').textContent}|${i.querySelector('.saving')?.textContent || ''}`),
      none: d.querySelector('.lhx-none')?.textContent || '',
      scope: d.querySelector('.lhx-scope')?.textContent || '',
      footer: [...d.querySelectorAll('.lhx-dialog-foot a, .lhx-dialog-foot button')].map((x) => x.textContent + (x.href ? ` ${x.href}` : '')),
    };
  });

  // 1. EDS pages: one with field data, one with the site's only, one without
  const base = 'https://main--mysite--myorg.aem.live';
  await openForm(); await page.fill('#lh-paste', [`${base}/with-field`, `${base}/origin-only`, `${base}/no-field`].join('\n'));
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden, null, { timeout: 20000 });
  out.rowsClickable = await page.$$eval('.output tbody tr', (rs) => rs.map((r) => r.classList.contains('clickable')));
  await page.click('.output tbody tr:nth-child(1) .row-open');
  out.performance = await panel();
  // open the first issue: its explanation, EDS tip and rows
  await page.click('#lh-details .lhx-issue summary');
  out.firstIssue = await page.evaluate(() => {
    const i = document.querySelector('#lh-details .lhx-issue[open]');
    return {
      desc: i.querySelector('.lhx-desc')?.textContent.slice(0, 120),
      descLinks: [...i.querySelectorAll('.lhx-desc a')].map((a) => a.href),
      tip: i.querySelector('.lhx-tip')?.textContent.slice(0, 120) || '',
      rows: [...i.querySelectorAll('.lhx-rows li')].map((li) => li.textContent.slice(0, 80)),
      checks: [...i.querySelectorAll('.lhx-checks li')].map((li) => li.textContent),
    };
  });
  out.firstIssueParts = await page.evaluate(() => {
    const i = document.querySelector('#lh-details .lhx-issue[open]');
    return {
      parts: [...i.querySelectorAll('.lhx-part h4')].map((h) => h.textContent),
      columns: [...i.querySelectorAll('.lhx-found th')].map((th) => th.textContent),
      guide: i.querySelector('.lhx-guide')?.textContent || '',
    };
  });
  await page.screenshot({ path: '/tmp/playwright/lh-test/details-performance.png' });
  await page.click('#lh-details .lhx-panel-tab:has-text("Accessibility")');
  out.accessibility = await panel();
  await page.click('#lh-details .lhx-issue summary');
  out.a11yIssue = await page.evaluate(() => {
    const i = document.querySelector('#lh-details .lhx-issue[open]');
    return { titleCode: i.querySelector('.title code')?.textContent || '', title: i.querySelector('.title').textContent, tip: i.querySelector('.lhx-tip')?.textContent.slice(0, 100) || '', rows: i.querySelectorAll('.lhx-rows li').length, code: i.querySelector('.lhx-rows code')?.textContent.slice(0, 60) };
  });
  await page.screenshot({ path: '/tmp/playwright/lh-test/details-a11y.png' });
  await page.click('#lh-details .lhx-panel-tab:has-text("SEO")');
  out.seo = (await panel()).issues;
  out.seoTab = (await panel()).tabs.find((t) => t.startsWith('SEO'));
  // the expected issue: last, grey, explained, with its rows under Lighthouse's column name
  await page.click('#lh-details .lhx-issue.expected summary');
  out.expected = await page.evaluate(() => {
    const i = document.querySelector('#lh-details .lhx-issue.expected');
    return {
      last: i === [...document.querySelectorAll('#lh-details .lhx-issue')].pop(),
      badge: i.querySelector('.expected-badge')?.textContent,
      parts: [...i.querySelectorAll('.lhx-part h4')].map((h) => h.textContent),
      columns: [...i.querySelectorAll('.lhx-found th')].map((th) => th.textContent),
      rows: [...i.querySelectorAll('.lhx-found tbody tr')].map((tr) => tr.textContent),
      why: i.querySelector('.lhx-expected')?.textContent.slice(0, 80),
      meaning: i.querySelector('.lhx-desc')?.textContent,
    };
  });
  const box = await (await page.$('#lh-details .lhx-issue.expected')).boundingBox();
  await page.screenshot({ path: '/tmp/playwright/lh-test/details-expected.png', clip: { x: box.x - 8, y: box.y - 8, width: box.width + 16, height: box.height + 16 } });
  await page.click('#lh-details .lhx-panel-tab:has-text("Best Practices")');
  out.bp = (await panel()).issues;
  await page.click('#lh-details .lhx-panel-tab:has-text("Real visitors")');
  out.fieldPage = await panel();
  await page.keyboard.press('Escape');
  out.closed = await page.evaluate(() => !document.querySelector('#lh-details').open);
  out.focusBack = await page.evaluate(() => document.activeElement?.classList.contains('row-open'));
  // a click on an empty part of the row opens it too
  await page.click('.output tbody tr:nth-child(2) td:nth-child(5)');
  out.rowClick = (await panel()).title;
  await page.click('#lh-details .lhx-panel-tab:has-text("Real visitors")');
  out.fieldOrigin = await panel();
  await page.keyboard.press('Escape');
  await page.click('.output tbody tr:nth-child(3) .row-open');
  await page.click('#lh-details .lhx-panel-tab:has-text("Real visitors")');
  out.fieldNone = (await panel()).none;
  await page.keyboard.press('Escape');

  // 2. a pair: EDS first, Live on a tab
  await openForm(); await page.fill('#lh-paste', `https://www.example.com/about,${base}/about`);
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden && document.querySelector('.cmp-table'), null, { timeout: 20000 });
  await page.click('.output tbody tr:nth-child(1) .row-open');
  out.pairEds = await panel();
  await page.click('#lh-details .lhx-page-tab:has-text("Live page")');
  out.pairLive = await panel();
  await page.screenshot({ path: '/tmp/playwright/lh-test/details-pair.png' });
  await page.keyboard.press('Escape');

  // 3. both devices: the popup has a Mobile / Desktop switch; switching keeps the page and tab
  await openForm(); await page.check('.check input[value=desktop]');
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden && document.querySelector('.cmp-table'), null, { timeout: 20000 });
  await page.click('.output tbody tr:nth-child(1) .row-open');
  const switches = () => page.evaluate(() => {
    const d = document.querySelector('#lh-details');
    const group = (sel) => [...d.querySelectorAll(`${sel} .lhx-page-tab`)].map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`);
    return {
      devices: group('.lhx-panel-devices'),
      pages: group('.lhx-panel-pages:not(.lhx-panel-devices)'),
      sub: d.querySelector('.lhx-panel-heading p')?.textContent,
      tab: d.querySelector('.lhx-panel-tab[aria-selected="true"]')?.textContent,
      psi: d.querySelector('.lhx-dialog-foot a')?.href,
      activeBg: getComputedStyle(d.querySelector('.lhx-panel-devices .lhx-page-tab[aria-pressed="true"]')).backgroundColor,
    };
  });
  out.bothOpen = await switches();
  await page.click('#lh-details .lhx-panel-pages:not(.lhx-panel-devices) .lhx-page-tab:has-text("Live page")');
  await page.click('#lh-details .lhx-panel-tab:has-text("SEO")');
  await page.click('#lh-details .lhx-panel-devices .lhx-page-tab:has-text("Desktop")');
  out.bothDesktop = await switches();
  // the README's 5-details: Desktop, Live page, Performance, the first issue open
  await page.click('#lh-details .lhx-panel-tab:has-text("Performance")');
  await page.click('#lh-details .lhx-issue summary');
  await page.waitForTimeout(300);
  const dbox = await (await page.$('#lh-details')).boundingBox();
  await page.screenshot({ path: '/tmp/playwright/lh-test/details-devices.png', clip: { x: dbox.x - 8, y: dbox.y - 8, width: dbox.width + 16, height: dbox.height + 16 } });
  await page.keyboard.press('Escape');
  // in the results, the page cell is a path with no ↗ link
  out.noOpenLink = await page.evaluate(() => !document.querySelector('.output a[target=_blank]'));
  await openForm(); await page.uncheck('.check input[value=desktop]');

  // 4. phone width
  await page.setViewportSize({ width: 375, height: 800 });
  await page.click('.output tbody tr:nth-child(1) .row-open');
  await page.waitForTimeout(400);
  out.phone = await page.evaluate(() => { const d = document.querySelector('#lh-details'); const r = d.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), docW: document.documentElement.scrollWidth }; });
  await page.screenshot({ path: '/tmp/playwright/lh-test/details-phone.png' });
  await page.keyboard.press('Escape');
  out.errors = errors;
  return out;
}
