async (page) => {
  // Sorting and filtering the results, and keeping them across a reload (mocked API).
  page.setDefaultTimeout(15000);
  const openForm = async () => { if (await page.isVisible('.run-bar .edit-btn')) await page.click('.run-bar .edit-btn'); };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    const real = window.fetch;
    // Performance of each page: [live, EDS]; /bad fails on EDS
    const PERF = { a: [60, 95], b: [80, 70], c: [85, 88], bad: [50, 0], e: [50, 99] };
    window.fetch = async (input, init) => {
      const u = String(input);
      if (!u.startsWith('https://www.googleapis.com/pagespeedonline')) return real(input, init);
      const url = new URL(u).searchParams.get('url');
      const delay = Number(sessionStorage.getItem('test-delay') || 60);
      await new Promise((r, j) => {
        const t = setTimeout(r, delay);
        init?.signal?.addEventListener('abort', () => { clearTimeout(t); j(new DOMException('Aborted', 'AbortError')); });
      });
      const live = url.includes('example.com');
      const path = new URL(url).pathname.slice(1) || 'a';
      if (!live && path === 'bad') {
        return new Response(JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Lighthouse returned error: NOT_HTML.' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      const perf = (PERF[path] || [70, 70])[live ? 0 : 1] / 100;
      const lh = {
        requestedUrl: url, finalUrl: url, finalDisplayedUrl: url, runWarnings: [], lighthouseVersion: '12',
        categories: { performance: { score: perf }, accessibility: { score: 0.95 }, 'best-practices': { score: 1 }, seo: { score: 0.92 } },
        audits: {
          'largest-contentful-paint': { numericValue: 4000 - perf * 3000, score: perf },
          'is-crawlable': { score: 1 },
          'http-status-code': { score: 1 },
          'network-requests': { details: { items: [{ url, statusCode: 200, resourceType: 'Document' }] } },
          'render-blocking-resources': { id: 'render-blocking-resources', title: 'Eliminate render-blocking resources', score: 0.3, scoreDisplayMode: 'metricSavings', details: { type: 'opportunity', overallSavingsMs: 500, items: [] } },
        },
      };
      return new Response(JSON.stringify({ lighthouseResult: lh, loadingExperience: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
  });
  await page.goto('http://localhost:3000/tools/apps/lighthouse/lighthouse.html');
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await page.fill('#lh-key', 'AIza' + 'X'.repeat(35));
  await page.click('button:has-text("Save and continue")');
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const out = {};
  const table = () => page.evaluate(() => ({
    rows: [...document.querySelectorAll('.output tbody tr .row-open')].map((b) => b.textContent),
    chips: [...document.querySelectorAll('.filter-chip')].map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? '*' : ''}`),
    count: document.querySelector('.filter-count')?.textContent,
    sorted: [...document.querySelectorAll('.output th[aria-sort]')].map((th) => `${th.textContent.replace(/\s+/g, ' ').trim()}:${th.getAttribute('aria-sort')}`),
    empty: document.querySelector('.table-wrap .waiting')?.textContent || '',
  }));

  // 1. a Live vs EDS run on both devices
  const base = 'https://main--mysite--myorg.aem.live';
  await openForm();
  await page.fill('#lh-paste', ['a', 'b', 'c', 'bad', 'e'].map((p) => `https://www.example.com/${p},${base}/${p}`).join('\n'));
  await page.check('.check input[value=desktop]');
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden && document.querySelector('.cmp-table'), null, { timeout: 20000 });
  out.initial = await table();
  out.note = await page.textContent('.run-note');

  // 2. sort by Performance: worst first, best first, back to the list's order
  await page.click('.cmp-table .sort-btn:has-text("Performance")');
  out.perfWorst = await table();
  out.focusOnSort = await page.evaluate(() => document.activeElement?.dataset.focusKey);
  await page.click('.cmp-table .sort-btn:has-text("Performance")');
  out.perfBest = await table();
  out.sortTitle = await page.getAttribute('.cmp-table .sort-btn:has-text("Performance")', 'title');
  await page.click('.cmp-table .sort-btn:has-text("Performance")');
  out.perfOff = await table();
  await page.click('.cmp-table .sort-btn:has-text("Page")');
  await page.click('.cmp-table .sort-btn:has-text("Page")');
  out.pageZA = (await table()).rows;
  await page.click('.cmp-table .sort-btn:has-text("Page")');

  // 3. filters: below target, EDS worse than Live, not fully scored (and the note's shortcut)
  await page.click('.filter-chip[data-filter="below"]');
  out.below = await table();
  await page.click('.filter-chip[data-filter="worse"]');
  out.worse = await table();
  await page.click('.filter-chip[data-filter="all"]');
  await page.click('.run-note .inline-link');
  out.failedViaNote = await table();
  // 4. the filter box, and no match
  await page.click('.filter-chip[data-filter="all"]');
  await page.fill('.filter-search', '/c');
  out.search = await table();
  await page.fill('.filter-search', 'nothing-here');
  out.noMatch = await table();
  await page.click('.table-wrap .inline-link');
  out.showAll = await table();
  out.searchCleared = await page.inputValue('.filter-search');

  // 5. a view to keep: Desktop, worst Performance first, below target
  await page.click('.device-tab:has-text("Desktop")');
  await page.click('.cmp-table .sort-btn:has-text("Performance")');
  await page.click('.filter-chip[data-filter="below"]');
  out.beforeReload = await table();
  out.stored = await page.evaluate(() => {
    const s = JSON.parse(sessionStorage.getItem('lh-results'));
    return { v: s.v, phase: s.phase, results: Object.keys(s.results).length, view: s.view, active: s.active };
  });
  await page.waitForTimeout(1200);

  // 6. reload: the same results, view, run bar and form
  await page.reload();
  out.afterReload = await table();
  out.restored = await page.evaluate(() => ({
    bar: document.querySelector('.run-bar').innerText.replace(/\s+/g, ' '),
    formHidden: document.querySelector('.lhx .form').hidden,
    device: document.querySelector('.device-tab[aria-pressed="true"]')?.textContent,
    heading: document.querySelector('.device-heading')?.textContent,
    tiles: document.querySelectorAll('.tiles .tile').length,
    downloadEnabled: !document.querySelector('.output .actions button.primary').disabled,
  }));
  // the details still open, with their issues
  await page.click('.output tbody tr:first-child .row-open');
  out.detailsAfterReload = await page.evaluate(() => {
    const d = document.querySelector('#lh-details');
    return { open: d.open, sub: d.querySelector('.lhx-panel-heading p').textContent, tabs: d.querySelectorAll('.lhx-panel-tab').length, none: d.querySelector('.lhx-none')?.textContent || '' };
  });
  await page.keyboard.press('Escape');
  // Edit pages: the run's list and devices are in the form
  await page.click('.run-bar .edit-btn');
  out.form = await page.evaluate(() => ({
    lines: document.querySelector('#lh-paste').value.split('\n').length,
    first: document.querySelector('#lh-paste').value.split('\n')[0],
    info: document.querySelector('.info').textContent,
    devices: [...document.querySelectorAll('.check input')].map((c) => `${c.value}:${c.checked}`),
    run: !document.querySelector('.form button.primary').disabled,
  }));
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), page.click('text=Download Excel')]);
  out.excelAfterReload = dl.suggestedFilename();

  // 7. too big to keep the details: the scores are kept, the popup says why
  await page.evaluate(() => {
    const real = Storage.prototype.setItem;
    Storage.prototype.setItem = function setItem(k, v) {
      if (k === 'lh-results' && v.includes('"details":{')) throw new DOMException('full', 'QuotaExceededError');
      return real.call(this, k, v);
    };
  });
  await page.uncheck('.check input[value=desktop]');
  await page.fill('#lh-paste', `${base}/a\n${base}/c`);
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden && document.querySelector('.tiles'), null, { timeout: 20000 });
  out.lite = await page.evaluate(() => {
    const s = JSON.parse(sessionStorage.getItem('lh-results'));
    return Object.values(s.results).map((r) => `${r.status}:${r.details}:${r.detailsDropped}`);
  });
  await page.reload();
  out.liteRows = (await table()).rows;
  await page.click('.output tbody tr:first-child .row-open');
  out.liteDetails = await page.evaluate(() => {
    const d = document.querySelector('#lh-details');
    return { scores: [...d.querySelectorAll('.lhx-panel-scores li')].map((li) => li.textContent), none: d.querySelector('.lhx-none')?.textContent.slice(0, 80) };
  });
  await page.keyboard.press('Escape');

  // 8. a reload during a run: what had finished, marked as interrupted
  await page.evaluate(() => sessionStorage.setItem('test-delay', '1500'));
  await openForm();
  await page.fill('#lh-paste', ['p1', 'p2', 'p3', 'p4', 'p5', 'p6'].map((p) => `${base}/${p}`).join('\n'));
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelectorAll('.output tbody tr').length >= 2, null, { timeout: 10000 });
  await page.waitForTimeout(1100);
  await page.reload();
  out.interrupted = await page.evaluate(() => ({
    bar: document.querySelector('.run-bar').innerText.replace(/\s+/g, ' '),
    stage: document.querySelector('.run-bar').dataset.stage,
    note: document.querySelector('.run-note')?.textContent,
    rows: document.querySelectorAll('.output tbody tr').length,
    tiles: document.querySelectorAll('.tiles .tile').length,
  }));
  await page.evaluate(() => sessionStorage.removeItem('test-delay'));
  await page.screenshot({ path: '/tmp/playwright/lh-test/sort-interrupted.png', clip: { x: 0, y: 0, width: 1280, height: 640 } });
  out.docWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  out.errors = errors;
  return out;
}
