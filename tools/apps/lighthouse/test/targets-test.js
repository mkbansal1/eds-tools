async (page) => {
  // Score targets: marked scores, tiles, the Below target filter, Settings (mocked API).
  page.setDefaultTimeout(15000);
  const openForm = async () => { if (await page.isVisible('.run-bar .edit-btn')) await page.click('.run-bar .edit-btn'); };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    const real = window.fetch;
    // Performance of each page: [live, EDS]
    const PERF = { a: [60, 95], b: [80, 70], c: [85, 88] };
    window.fetch = async (input, init) => {
      const u = String(input);
      if (!u.startsWith('https://www.googleapis.com/pagespeedonline')) return real(input, init);
      const url = new URL(u).searchParams.get('url');
      await new Promise((r) => { setTimeout(r, 50); });
      const live = url.includes('example.com');
      const path = new URL(url).pathname.slice(1) || 'a';
      const perf = (PERF[path] || [70, 70])[live ? 0 : 1] / 100;
      const lh = {
        requestedUrl: url, finalUrl: url, finalDisplayedUrl: url, runWarnings: [], lighthouseVersion: '12',
        categories: { performance: { score: perf }, accessibility: { score: 0.95 }, 'best-practices': { score: 1 }, seo: { score: 0.92 } },
        audits: { 'is-crawlable': { score: 1 }, 'http-status-code': { score: 1 } },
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
  const view = () => page.evaluate(() => ({
    heads: [...document.querySelectorAll('.output thead .target-head')].map((s) => s.textContent),
    misses: [...document.querySelectorAll('.output tbody .lhx-badge.miss')].map((b) => `${b.closest('tr').querySelector('.row-open').textContent}:${b.textContent}:${b.title}`),
    targetLines: [...document.querySelectorAll('.tiles .tile-target')].map((t) => `${t.textContent}${t.classList.contains('short') ? '!' : ''}`),
    chip: document.querySelector('.filter-chip[data-filter="below"]')?.textContent,
    chipTip: document.querySelector('.filter-chip[data-filter="below"]')?.title,
    ring: (() => { const b = document.querySelector('.output tbody .lhx-badge.miss'); return b ? getComputedStyle(b).boxShadow : ''; })(),
  }));

  // 1. EDS pages with the default targets (90)
  const base = 'https://main--mysite--myorg.aem.live';
  await openForm();
  await page.fill('#lh-paste', ['a', 'b', 'c'].map((p) => `${base}/${p}`).join('\n'));
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden && document.querySelector('.tiles'), null, { timeout: 20000 });
  out.defaults = await view();

  // 2. Settings: the targets, a wrong value refused, then Performance 80
  await page.click('.settings-btn');
  out.settings = await page.evaluate(() => ({
    sections: [...document.querySelectorAll('#lh-settings .lhx-section h3')].map((h) => h.textContent),
    fields: [...document.querySelectorAll('#lh-settings .target-field')].map((f) => `${f.querySelector('.target-name').textContent}=${f.querySelector('input').value}`),
  }));
  await page.fill('#lh-target-performance', '120');
  await page.click('#lh-settings .lhx-dialog-foot button:has-text("Save")');
  out.bad = await page.evaluate(() => ({
    open: document.querySelector('#lh-settings').open,
    msg: document.querySelector('#lh-target-msg').textContent,
    invalid: document.querySelector('#lh-target-performance').getAttribute('aria-invalid'),
    focus: document.activeElement.id,
  }));
  const sbox = await (await page.$('#lh-settings')).boundingBox();
  await page.screenshot({ path: '/tmp/playwright/lh-test/targets-settings.png', clip: { x: sbox.x - 12, y: sbox.y - 12, width: sbox.width + 24, height: sbox.height + 24 } });
  await page.fill('#lh-target-performance', '80');
  await page.click('#lh-settings .lhx-dialog-foot button:has-text("Save")');
  out.saved = { open: await page.evaluate(() => document.querySelector('#lh-settings').open), stored: await page.evaluate(() => JSON.parse(sessionStorage.getItem('lh-settings')).targets) };
  out.performance80 = await view();
  await page.click('.filter-chip[data-filter="below"]');
  out.belowRows = await page.evaluate(() => [...document.querySelectorAll('.output tbody .row-open')].map((b) => b.textContent));
  await page.click('.filter-chip[data-filter="all"]');

  // 3. "Use 90 for all" puts the defaults back in the fields
  await page.click('.settings-btn');
  await page.click('#lh-settings button:has-text("Use 90 for all")');
  out.reset = await page.$$eval('#lh-settings .target-input', (i) => i.map((x) => x.value));
  await page.keyboard.press('Escape');

  // 4. kept after a reload; a pairs run shows how many EDS pages meet the target
  await page.reload();
  out.afterReload = await view();
  await openForm();
  await page.fill('#lh-paste', ['a', 'b', 'c'].map((p) => `https://www.example.com/${p},${base}/${p}`).join('\n'));
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden && document.querySelector('.cmp-table'), null, { timeout: 20000 });
  out.pairs = await view();
  const box = await (await page.$('.lhx .output')).boundingBox();
  await page.screenshot({ path: '/tmp/playwright/lh-test/targets-pairs.png', clip: { x: 0, y: box.y - 8, width: 1280, height: Math.min(640, box.height + 16) }, fullPage: true });
  out.errors = errors;
  return out;
}
