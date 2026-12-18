async (page) => {
  page.setDefaultTimeout(15000);
  // after a run the form is folded into the run bar: Edit pages opens it again
  const openForm = async () => { if (await page.isVisible('.run-bar .edit-btn')) await page.click('.run-bar .edit-btn'); };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    const real = window.fetch;
    window.__calls = [];
    window.__delay = 50;
    window.fetch = async (input, init) => {
      const u = String(input);
      if (!u.startsWith('https://www.googleapis.com/pagespeedonline')) return real(input, init);
      const p = new URL(u).searchParams;
      const url = p.get('url');
      const strategy = p.get('strategy');
      window.__calls.push(`${strategy} ${url} key=${p.get('key')}`);
      await new Promise((r, j) => {
        const t = setTimeout(r, window.__delay);
        init?.signal?.addEventListener('abort', () => { clearTimeout(t); j(new DOMException('Aborted', 'AbortError')); });
      });
      if (url.includes('bad')) {
        return new Response(JSON.stringify({ error: { code: 400, message: 'Lighthouse returned error: Something went wrong.', status: 'INVALID_ARGUMENT' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      const live = url.includes('example.com');
      const h = [...url].reduce((a, c) => a + c.charCodeAt(0), 0) % 10;
      const perf = live ? 0.42 + h / 50 : 0.9 + h / 120;
      const mob = strategy === 'mobile' ? 0.08 : 0;
      const audits = {
        'largest-contentful-paint': { numericValue: live ? 3800 + h * 120 : 1100 + h * 40, displayValue: '' },
        'cumulative-layout-shift': { numericValue: live ? 0.12 : 0.004 },
        'total-blocking-time': { numericValue: live ? 520 + h * 30 : 10 + h },
        'first-contentful-paint': { numericValue: live ? 1900 : 800 },
        'speed-index': { numericValue: live ? 4100 : 1300 },
        interactive: { numericValue: 2000 },
        'max-potential-fid': { numericValue: 50 },
        'is-crawlable': { score: url.includes('aem.live') ? 0 : 1 },
      };
      const body = {
        lighthouseResult: {
          lighthouseVersion: '12.0.0',
          finalUrl: url,
          fetchTime: new Date().toISOString(),
          categories: {
            performance: { score: Math.min(1, perf - mob) },
            accessibility: { score: live ? 0.84 : 0.96 },
            'best-practices': { score: live ? 0.78 : 1 },
            seo: { score: url.includes('aem.live') ? 0.69 : 0.92 },
          },
          audits,
        },
        loadingExperience: {},
      };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
  });
  const out = {};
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
  out.defaultDevices = await page.evaluate(() => [...document.querySelectorAll('.check input')].map((c) => `${c.value}:${c.checked}`));
  out.inFrameTop = await page.evaluate(() => document.documentElement.classList.contains('in-frame'));
  out.font = await page.evaluate(() => getComputedStyle(document.querySelector('h1')).fontFamily);
  out.runBtnBg = await page.evaluate(() => getComputedStyle(document.querySelector('.form button.primary')).backgroundColor);

  // 1. Live vs EDS run with one failing live page
  await openForm(); await page.fill('#lh-paste', [
    'https://www.example.com/,https://main--mysite--myorg.aem.live/',
    'https://www.example.com/products,https://main--mysite--myorg.aem.live/products',
    'https://www.example.com/about,https://main--mysite--myorg.aem.live/about',
    'https://www.example.com/bad,https://main--mysite--myorg.aem.live/contact',
  ].join('\n'));
  // Mobile is ticked by default; these runs use both devices
  await openForm(); await page.check('.check input[value=desktop]');
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.output .tiles') && document.querySelector('.run-bar-progress').hidden, null, { timeout: 20000 });
  out.pairCalls = await page.evaluate(() => window.__calls.length);
  out.pairButtons = await page.$$eval('.output .actions button', (b) => b.map((x) => x.textContent));
  out.pairCallsPerUrl = await page.evaluate(() => { const c = {}; window.__calls.forEach((x) => { const u = x.split(' ')[1]; c[u] = (c[u] || 0) + 1; }); return Math.max(...Object.values(c)); });
  out.seoNoteFair = await page.$eval('.seo-note', (n) => n.textContent.includes('production address'));

  // 2. Excel download, with its busy state
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.click('text=Download Excel'),
  ]);
  out.download = dl.suggestedFilename();
  out.dlLabelAfter = await page.textContent('.output .actions button.primary');

  // 3. A failing Excel build shows a message
  await page.evaluate(() => { window.ExcelJS = { Workbook: function Broken() { throw new Error('test failure'); } }; });
  await page.click('text=Download Excel');
  await page.waitForSelector('.output .error:not([hidden])', { timeout: 10000 });
  out.dlError = await page.textContent('.output .error');
  out.dlEnabledAfterError = await page.isEnabled('text=Download Excel');
  await page.evaluate(() => { delete window.ExcelJS; });

  // 4. Cancel mid-run; Retry must cover failed and skipped requests
  await page.evaluate(() => { window.__delay = 1500; window.__calls = []; });
  await openForm(); await page.fill('#lh-paste', [1, 2, 3, 4, 5, 6].map((n) => `https://main--mysite--myorg.aem.live/p${n}`).join('\n'));
  await page.click('button:has-text("Run analysis")');
  await page.waitForTimeout(500);
  // during a run the form is folded into the run bar, so the list can't change
  out.duringRun = await page.evaluate(() => ({ formHidden: document.querySelector('.lhx .form').hidden, bar: document.querySelector('.run-bar').innerText.replace(/\s+/g, ' ') }));
  await page.waitForTimeout(1500);
  await page.click('button:has-text("Cancel")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden, null, { timeout: 20000 });
  out.cancelRows = await page.$$eval('.output tbody tr td:last-child', (c) => c.map((x) => x.textContent));
  out.cancelNote = await page.textContent('.run-note');
  out.afterRunBar = await page.evaluate(() => document.querySelector('.run-bar').innerText.replace(/\s+/g, ' '));
  await page.click('.run-bar .edit-btn');
  out.runEnabledAfterRun = await page.isEnabled('button:has-text("Run analysis")');

  // 5. no retry button any more
  out.retryButtons = await page.$$eval('.output .actions button:not(.primary)', (b) => b.length);
  out.docWidth = await page.evaluate(() => document.documentElement.scrollWidth);
  out.errors = errors;
  return out;
}
