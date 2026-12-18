async (page) => {
  page.setDefaultTimeout(15000);
  // after a run the form is folded into the run bar: Edit pages opens it again
  const openForm = async () => { if (await page.isVisible('.run-bar .edit-btn')) await page.click('.run-bar .edit-btn'); };
  await page.setViewportSize({ width: 1280, height: 900 });
  const KEY = 'AIza' + 'X'.repeat(35);
  await page.addInitScript(() => {
    const real = window.fetch;
    window.__calls = {};
    window.fetch = async (input, init) => {
      const u = String(input);
      if (!u.startsWith('https://www.googleapis.com/pagespeedonline')) return real(input, init);
      const p = new URL(u).searchParams;
      const url = p.get('url');
      window.__calls[url] = (window.__calls[url] || 0) + 1;
      // the slow page takes 3 s, the others 0.3 s
      const delay = url.includes('slow') ? 3000 : 300;
      await new Promise((r, j) => {
        const t = setTimeout(r, delay);
        init?.signal?.addEventListener('abort', () => { clearTimeout(t); j(new DOMException('Aborted', 'AbortError')); });
      });
      if (url.includes('nothtml')) {
        return new Response(JSON.stringify({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Lighthouse returned error: NOT_HTML. The page provided is not HTML (served as MIME type text/plain).', errors: [{ reason: 'badRequest' }] } }), { status: 400, headers: { 'content-type': 'application/json' } });
      }
      const live = url.includes('example.com');
      const body = { lighthouseResult: { lighthouseVersion: '12', finalUrl: url, fetchTime: '', categories: { performance: { score: live ? 0.5 : 0.95 }, accessibility: { score: 0.9 }, 'best-practices': { score: 1 }, seo: { score: live ? 0.92 : 0.69 } }, audits: { 'largest-contentful-paint': { numericValue: live ? 4000 : 1200 }, 'is-crawlable': { score: live ? 1 : 0 } } }, loadingExperience: {} };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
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
  await openForm(); await page.uncheck('.check input[value=desktop]');
  await openForm(); await page.fill('#lh-paste', [
    'https://www.example.com/,https://main--mysite--myorg.aem.live/',
    'https://www.example.com/slow,https://main--mysite--myorg.aem.live/slow',
    'https://www.example.com/a,https://main--mysite--myorg.aem.live/nothtml',
    'https://www.example.com/nothtml-live,https://main--mysite--myorg.aem.live/nothtml-eds',
  ].join('\n'));
  await page.click('button:has-text("Run analysis")');
  // shortly after: rows that finished are shown, one loader in place of the tiles,
  // Download is disabled
  await page.waitForFunction(() => document.querySelectorAll('.output tbody tr').length >= 1, null, { timeout: 10000 });
  out.during = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('.output tbody tr')].map((r) => r.querySelector('.page-cell .row-open, .page-cell strong')?.textContent),
    tiles: document.querySelectorAll('.tiles').length,
    // the run bar is the only spinner and the only live region; the summary placeholder is quiet
    loader: !!document.querySelector('.summary-loader') && !document.querySelector('.summary-loader[role]'),
    barSpin: getComputedStyle(document.querySelector('.run-bar-icon')).animationName,
    spinners: [...document.querySelectorAll('.lhx *')].filter((e) => getComputedStyle(e).animationName === 'lhx-spin').length,
    focus: document.activeElement?.textContent,
    downloadDisabled: document.querySelector('.output .actions button.primary').disabled,
    note: document.querySelector('.run-note')?.textContent,
    running: !document.querySelector('.run-bar-progress').hidden,
  }));
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden, null, { timeout: 20000 });
  out.after = await page.evaluate(() => ({
    rows: [...document.querySelectorAll('.output tbody tr')].map((r) => ({
      path: r.querySelector('.page-cell .row-open, .page-cell strong')?.textContent,
      cls: r.className,
      reason: r.querySelector('.reason-cell, .row-reason')?.textContent || '',
    })),
    tiles: [...document.querySelectorAll('.tiles .tile')].map((t) => t.innerText.replace(/\s+/g, ' ')),
    loadingTiles: document.querySelectorAll('.tiles .tile.loading').length,
    downloadDisabled: document.querySelector('.output .actions button.primary').disabled,
    note: document.querySelector('.run-note')?.textContent,
    seo: !!document.querySelector('.seo-note'),
    rowBg: getComputedStyle(document.querySelector('tr.row-failed')).backgroundColor,
    partialBg: getComputedStyle(document.querySelector('tr.row-partial')).backgroundColor,
    focus: document.activeElement?.textContent,
  }));
  out.calls = await page.evaluate(() => window.__calls);
  // the half-failed pair opens its details: the failed EDS page shows the error and what to do,
  // the Live page its scores
  await page.click('tr.row-partial .row-open');
  out.partialDetails = await page.evaluate(() => {
    const d = document.querySelector('#lh-details');
    const box = d.querySelector('.run-error');
    return { open: d.open, modal: d.matches(':modal'), pageTabs: [...d.querySelectorAll('.lhx-page-tab')].map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}`), title: box?.querySelector('h3').textContent, facts: box?.querySelector('.lhx-facts').innerText.replace(/\s+/g, ' '), advice: box?.querySelector('.lhx-callout li').textContent };
  });
  const pbox = await (await page.$('#lh-details')).boundingBox();
  await page.screenshot({ path: '/tmp/playwright/lh-test/partial-details.png', clip: { x: pbox.x - 8, y: pbox.y - 8, width: pbox.width + 16, height: Math.min(600, pbox.height + 16) } });
  await page.click('#lh-details .lhx-page-tab:has-text("Live page")');
  out.partialLive = await page.evaluate(() => [...document.querySelectorAll('#lh-details .lhx-panel-scores li')].map((li) => li.textContent));
  await page.keyboard.press('Escape');
  out.focusBack = await page.evaluate(() => document.activeElement.classList.contains('row-open'));
  await page.click('tr.row-failed td.reason-cell');
  out.failedPopup = await page.evaluate(() => {
    const d = document.querySelector('#lh-row-error');
    return { title: d.querySelector('h2').textContent, sections: [...d.querySelectorAll('.lhx-section h3')].map((h) => h.textContent) };
  });
  await page.keyboard.press('Escape');
  const box = await (await page.$('.lhx .output')).boundingBox();
  await page.screenshot({ path: '/tmp/playwright/lh-test/stream-done.png', clip: { x: 0, y: box.y - 8, width: 1280, height: Math.min(700, box.height + 16) }, fullPage: true });
  // during a run: screenshot, then Cancel
  await openForm(); await page.fill('#lh-paste', [1, 2, 3].map((n) => `https://main--mysite--myorg.aem.live/x${n}`).concat(['https://main--mysite--myorg.aem.live/slow2', 'https://main--mysite--myorg.aem.live/slow3']).join('\n'));
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelectorAll('.output tbody tr').length >= 2, null, { timeout: 10000 });
  const box2 = await (await page.$('.lhx .output')).boundingBox();
  await page.screenshot({ path: '/tmp/playwright/lh-test/stream-running.png', clip: { x: 0, y: box2.y - 8, width: 1280, height: Math.min(500, box2.height + 16) }, fullPage: true });
  await page.click('button:has-text("Cancel")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden, null, { timeout: 10000 });
  out.cancelled = await page.evaluate(() => ({
    rows: document.querySelectorAll('.output tbody tr').length,
    note: document.querySelector('.run-note')?.textContent,
    downloadEnabled: !document.querySelector('.output .actions button.primary').disabled,
    tiles: document.querySelectorAll('.tiles .tile.loading').length,
    focus: document.activeElement?.textContent,
  }));
  out.errors = errors;
  return out;
}
