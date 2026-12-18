async (page) => {
  page.setDefaultTimeout(15000);
  // after a run the form is folded into the run bar: Edit pages opens it again
  const openForm = async () => { if (await page.isVisible('.run-bar .edit-btn')) await page.click('.run-bar .edit-btn'); };
  await page.setViewportSize({ width: 1280, height: 900 });
  const KEY = 'AIza' + 'X'.repeat(35);
  await page.addInitScript(() => {
    const real = window.fetch;
    window.__calls = 0;
    window.__mode = 'ok';
    window.fetch = async (input, init) => {
      const u = String(input);
      if (!u.startsWith('https://www.googleapis.com/pagespeedonline')) return real(input, init);
      window.__calls += 1;
      await new Promise((r) => { setTimeout(r, 80); });
      const err = (code, status, message, reason) => new Response(JSON.stringify({ error: { code, status, message, errors: [{ reason: 'x' }], details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason }] } }), { status: code, headers: { 'content-type': 'application/json' } });
      if (window.__mode === 'badkey') return err(400, 'INVALID_ARGUMENT', 'API key not valid. Please pass a valid API key.', 'API_KEY_INVALID');
      if (window.__mode === 'referrer') return err(403, 'PERMISSION_DENIED', 'Requests from referer https://x are blocked.', 'API_KEY_HTTP_REFERRER_BLOCKED');
      if (window.__mode === 'disabled') return err(403, 'PERMISSION_DENIED', 'PageSpeed Insights API has not been used in project 1 before or it is disabled.', 'SERVICE_DISABLED');
      const body = { lighthouseResult: { lighthouseVersion: '12', finalUrl: '', fetchTime: '', categories: { performance: { score: 0.9 }, accessibility: { score: 0.9 }, 'best-practices': { score: 1 }, seo: { score: 0.69 } }, audits: { 'is-crawlable': { score: 0 } } }, loadingExperience: {} };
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
  const out = {};
  const state = () => page.evaluate(() => ({
    info: document.querySelector('.info').textContent,
    tone: document.querySelector('.info').dataset.tone || '',
    issues: [...document.querySelectorAll('.issues li')].map((l) => l.textContent),
    issuesTitle: document.querySelector('.issues-title')?.textContent || '',
    run: !document.querySelector('.form button.primary').disabled,
    hint: document.querySelector('.run-hint').textContent,
    keyMsg: document.querySelector('.field-msg').textContent,
  }));
  const paste = async (t) => { await openForm(); await page.fill('#lh-paste', t); return state(); };
  out.initial = await state();
  out.pasteEds = await paste([
    'https://main--mysite--myorg.aem.live/',
    'https://feature-x--my-site--my-org.aem.live/about',
    'https://main--mysite--myorg.aem.page/',
    'https://www.example.com/',
    'http://main--mysite--myorg.aem.live/',
    'https://main--mysite.aem.live/',
    'https://main--my--site--org.aem.live/',
    'https://main--mysite--myorg.aem.live/a https://main--mysite--myorg.aem.live/b',
  ].join('\n'));
  out.pastePairsMajority = await paste([
    'Source URL,EDS URL',
    'https://www.example.com/,https://main--mysite--myorg.aem.live/',
    'https://www.example.com/a,https://main--mysite--myorg.aem.live/a',
    'https://main--mysite--myorg.aem.live/b',
    'https://www.example.com/c,https://main--mysite--myorg.aem.live/c,https://x.example.com/',
    'www.example.com/d,https://main--mysite--myorg.aem.live/d',
    'https://www.example.com/e,https://www.example.com/e',
  ].join('\n'));
  out.pasteNothingValid = await paste('https://www.example.com/\nhttps://main--mysite--myorg.aem.page/');
  await openForm(); await page.fill('#lh-paste', 'https://main--mysite--myorg.aem.live/');
  out.keyOk = await state();
  await openForm(); await page.uncheck('.check input[value=mobile]');
  await openForm(); await page.uncheck('.check input[value=desktop]');
  out.noDevice = await state();
  await openForm(); await page.check('.check input[value=desktop]');
  out.oneDevice = await state();
  // CSV with blank lines and invalid rows: line numbers
  const up = async (name, text) => {
    await page.setInputFiles('#lh-file', { name, mimeType: 'text/csv', buffer: Buffer.from(text) });
    await page.waitForTimeout(300);
    return state();
  };
  out.csvPairs = await up('pairs.csv', 'Source URL,EDS URL\n\nhttps://www.example.com/,https://main--mysite--myorg.aem.live/\nhttps://www.example.com/a,https://main--mysite--myorg.aem.page/a\n\n,https://main--mysite--myorg.aem.live/b\n');
  out.csvLive = await up('live.csv', 'Source URL\nhttps://www.example.com/\nhttps://www.example.com/about\nnot a url\n');
  out.csvNoCol = await up('x.csv', 'Address\nhttps://www.example.com/\n');
  // fatal run errors
  const run = async (mode, list) => {
    await page.evaluate((m) => { window.__mode = m; window.__calls = 0; }, mode);
    await openForm(); await page.fill('#lh-paste', list);
    await page.click('button:has-text("Run analysis")');
    await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden, null, { timeout: 30000 });
    return page.evaluate(() => ({
      calls: window.__calls,
      error: document.querySelector('.run-error')?.innerText.replace(/\s+/g, ' ') || '',
      table: !!document.querySelector('.output table'),
      status: document.querySelector('.status').textContent,
    }));
  };
  const six = [1, 2, 3, 4, 5, 6].map((n) => `https://main--mysite--myorg.aem.live/p${n}`).join('\n');
  out.badKey = await run('badkey', six);
  out.referrer = await run('referrer', six);
  out.disabled = await run('disabled', six);
  out.okAfter = await run('ok', six);
  return out;
}
