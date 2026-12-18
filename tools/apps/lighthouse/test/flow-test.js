async (page) => {
  page.setDefaultTimeout(15000);
  // after a run the form is folded into the run bar: Edit pages opens it again
  const openForm = async () => { if (await page.isVisible('.run-bar .edit-btn')) await page.click('.run-bar .edit-btn'); };
  await page.setViewportSize({ width: 1280, height: 900 });
  const KEY = 'AIza' + 'X'.repeat(35);
  await page.addInitScript(() => {
    const real = window.fetch;
    window.__delay = 150;
    window.fetch = async (input, init) => {
      const u = String(input);
      if (!u.startsWith('https://www.googleapis.com/pagespeedonline')) return real(input, init);
      const p = new URL(u).searchParams;
      const url = p.get('url');
      await new Promise((r) => { setTimeout(r, window.__delay); });
      const doc = (status) => ({ url, statusCode: status, resourceType: 'Document' });
      const aem = url.includes('.aem.live');
      const missing = url.endsWith('/missing');
      // SEO: on aem.live the noindex check fails (weight 4 of 7), the others pass → 43; without it, 100
      const lh = {
        requestedUrl: url, finalUrl: url, finalDisplayedUrl: url, runWarnings: [],
        categories: {
          performance: { score: aem ? 0.96 : 0.55 },
          accessibility: { score: 0.95 },
          'best-practices': { score: 1 },
          seo: { score: aem ? 0.43 : 0.92, auditRefs: [{ id: 'is-crawlable', weight: 4 }, { id: 'meta-description', weight: 1 }, { id: 'document-title', weight: 1 }, { id: 'link-text', weight: 1 }] },
        },
        audits: {
          'largest-contentful-paint': { numericValue: 1200, displayValue: '1.2 s', score: 0.95 },
          'cumulative-layout-shift': { numericValue: 0.01, score: 1 },
          'total-blocking-time': { numericValue: 20, score: 1 },
          'first-contentful-paint': { numericValue: 800, score: 1 },
          'speed-index': { numericValue: 1300, score: 1 },
          'is-crawlable': { score: aem ? 0 : 1 },
          'meta-description': { score: 1 },
          'document-title': { score: 1 },
          'link-text': { score: 1 },
          'http-status-code': { score: missing ? 0 : 1 },
          'network-requests': { details: { items: [doc(missing ? 404 : 200)] } },
        },
      };
      return new Response(JSON.stringify({ lighthouseResult: lh, loadingExperience: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
    };
  });
  await page.goto('http://localhost:3000/tools/apps/lighthouse/lighthouse.html');
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const out = {};
  const vis = (sel) => page.isVisible(sel);

  // 1. step 1: the key
  out.start = { setup: await vis('.setup'), form: await vis('.lhx .form'), settingsBtn: await vis('.settings-btn'), step: await page.textContent('.setup .step') };
  await page.click('button:has-text("Save and continue")');
  out.emptyKey = await page.textContent('#lh-key-msg');
  await page.fill('#lh-key', 'abc');
  out.badKey = await page.textContent('#lh-key-msg');
  await page.fill('#lh-key', KEY);
  await page.press('#lh-key', 'Enter');
  out.afterSave = { setup: await vis('.setup'), form: await vis('.lhx .form'), settingsBtn: await vis('.settings-btn'), stored: await page.evaluate(() => sessionStorage.getItem('lh-key') === 'AIza' + 'X'.repeat(35)), focus: await page.evaluate(() => document.activeElement.id) };
  // a reload keeps the key for this tab
  await page.reload();
  out.afterReload = { setup: await vis('.setup'), form: await vis('.lhx .form') };

  // 2. one device: a label, no switch; one loader while running; tiles without a bar
  const base = 'https://main--mysite--myorg.aem.live';
  await openForm(); await page.fill('#lh-paste', [`${base}/`, `${base}/slow`, `${base}/missing`].join('\n'));
  await page.evaluate(() => { window.__delay = 900; });
  await page.click('button:has-text("Run analysis")');
  await page.waitForSelector('.summary-loader', { timeout: 5000 });
  out.running = await page.evaluate(() => ({
    loader: document.querySelector('.summary-loader')?.innerText.replace(/\s+/g, ' '),
    tiles: document.querySelectorAll('.tiles').length,
    deviceHeading: document.querySelector('.device-heading')?.textContent,
    switch: document.querySelectorAll('.device-tab').length,
  }));
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden, null, { timeout: 20000 });
  out.done = await page.evaluate(() => {
    const tile = document.querySelector('.tiles .tile');
    const cs = getComputedStyle(tile);
    return {
      loader: document.querySelectorAll('.summary-loader').length,
      tiles: [...document.querySelectorAll('.tiles .tile')].map((t) => `${t.className}|${t.innerText.replace(/\s+/g, ' ')}|${t.querySelector('.tile-value').title}`),
      borderTop: cs.borderTopWidth,
      headers: [...document.querySelectorAll('.output thead th')].map((th) => th.textContent),
      rows: [...document.querySelectorAll('.output tbody tr')].map((r) => `${r.className}|${r.innerText.replace(/\s+/g, ' ')}`),
      seoBadge: (() => { const b = document.querySelector('.output tbody tr:first-child td:nth-child(5) .lhx-badge'); return `${b.className}|${b.textContent}|${b.title.slice(0, 40)}`; })(),
      infoIcons: document.querySelectorAll('.row-error-btn').length,
      note: document.querySelector('.run-note')?.textContent,
    };
  });
  // a failed row: its reason in the row; a click opens the error
  await page.click('.output tbody tr.row-failed td.reason-cell');
  out.failedClick = await page.evaluate(() => { const d = document.querySelector('#lh-row-error'); return d?.open ? d.querySelector('.lhx-facts').innerText.replace(/\s+/g, ' ').slice(0, 120) : 'closed'; });
  await page.keyboard.press('Escape');
  await page.screenshot({ path: '/tmp/playwright/lh-test/flow-results.png', fullPage: true });

  // 3. Settings: shows the key, turns the Core Web Vitals columns on
  await page.click('.settings-btn');
  out.settings = await page.evaluate(() => {
    const d = document.querySelector('#lh-settings');
    return { open: d.open, title: d.querySelector('h2').textContent, keyFilled: d.querySelector('#lh-settings-key').value.length, vitals: d.querySelector('#lh-settings-vitals').checked, sections: [...d.querySelectorAll('.lhx-section h3')].map((h) => h.textContent) };
  });
  const sbox = await (await page.$('#lh-settings')).boundingBox();
  await page.screenshot({ path: '/tmp/playwright/lh-test/flow-settings.png', clip: { x: sbox.x - 12, y: sbox.y - 12, width: sbox.width + 24, height: sbox.height + 24 } });
  await page.check('#lh-settings-vitals');
  await page.click('#lh-settings .lhx-dialog-foot button:has-text("Save")');
  out.vitalsOn = await page.evaluate(() => ({ closed: !document.querySelector('#lh-settings').open, headers: [...document.querySelectorAll('.output thead th')].map((th) => th.textContent), status: document.querySelector('.status').textContent, stored: sessionStorage.getItem('lh-settings') }));
  // an invalid key isn't saved
  await page.click('.settings-btn');
  await page.fill('#lh-settings-key', 'AIzaShort');
  await page.click('#lh-settings .lhx-dialog-foot button:has-text("Save")');
  out.badSettingsKey = { open: await page.evaluate(() => document.querySelector('#lh-settings').open), msg: await page.textContent('#lh-settings-key-msg') };
  await page.keyboard.press('Escape');

  // 4. both devices: a switch with icons
  await page.evaluate(() => { window.__delay = 50; });
  await openForm(); await page.check('.check input[value=desktop]');
  await openForm(); await page.fill('#lh-paste', `https://www.example.com/,${base}/\nhttps://www.example.com/x,${base}/missing`);
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden && document.querySelector('.cmp-table'), null, { timeout: 20000 });
  out.pairs = await page.evaluate(() => ({
    switch: [...document.querySelectorAll('.device-tab')].map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}:${!!b.querySelector('svg')}`),
    headers: [...document.querySelectorAll('.cmp-table thead th')].map((th) => th.textContent),
    rows: [...document.querySelectorAll('.cmp-table tbody tr')].map((r) => `${r.className}|${r.innerText.replace(/\s+/g, ' ').slice(0, 90)}`),
    edsSeo: (() => { const b = document.querySelector('.cmp-table tbody tr:first-child td:nth-child(5) .lhx-badge'); return b ? `${b.className}|${b.textContent}` : ''; })(),
    // one cell per score: the EDS score, then "Live N" and the change
    seoCell: document.querySelector('.cmp-table tbody tr:first-child td:nth-child(5)')?.innerText.replace(/\s+/g, ' '),
    partialCells: [...document.querySelectorAll('.cmp-table tbody tr.row-partial td.score-cell')].map((td) => td.innerText.replace(/\s+/g, ' ')),
    view: document.querySelector('.device-view')?.className,
    // SEO 92 → 43, compared without the noindex check: 92 → 100, +8, not red
    seoChange: (() => { const c = document.querySelector('.cmp-table tbody tr:first-child td:nth-child(5) .chip'); return c ? `${c.className}|${c.textContent}|${c.title.slice(0, 50)}` : ''; })(),
    seoTile: [...document.querySelectorAll('.tiles .tile')].pop()?.innerText.replace(/\s+/g, ' '),
  }));
  await page.click('.device-tab:has-text("Desktop")');
  out.switched = await page.evaluate(() => ({
    tabs: [...document.querySelectorAll('.device-tab')].map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}:${getComputedStyle(b).backgroundColor}`),
    heading: document.querySelector('.device-heading').textContent,
    headingBg: getComputedStyle(document.querySelector('.device-heading')).backgroundColor,
    view: document.querySelector('.device-view').className,
    fade: getComputedStyle(document.querySelector('.device-view')).animationName,
  }));
  await page.waitForTimeout(400);
  out.afterFade = await page.evaluate(() => getComputedStyle(document.querySelector('.device-view')).opacity);
  await page.screenshot({ path: '/tmp/playwright/lh-test/flow-pairs.png', fullPage: true });

  // 5. Settings: no × in its key field; Remove key is a link under it. Remove the key: step 1
  await page.click('.settings-btn');
  out.settingsKeyField = await page.evaluate(() => {
    const d = document.querySelector('#lh-settings');
    const rm = [...d.querySelectorAll('button')].find((b) => b.textContent === 'Remove key');
    return { clear: d.querySelectorAll('.key-clear').length, remove: rm?.className, foot: d.querySelector('.field-foot')?.innerText.replace(/\s+/g, ' ') };
  });
  await page.click('#lh-settings button:has-text("Remove key")');
  out.removed = { setup: await vis('.setup'), form: await vis('.lhx .form'), settingsBtn: await vis('.settings-btn'), stored: await page.evaluate(() => sessionStorage.getItem('lh-key')) };
  out.errors = errors;
  return out;
}
