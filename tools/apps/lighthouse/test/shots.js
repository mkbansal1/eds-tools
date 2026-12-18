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
        'document-title': { score: 1 },
        'meta-description': { score: live ? 0 : 1 },
        'link-text': { score: 1 },
        'crawlable-anchors': { score: 1 },
        'image-alt': { score: live ? 0 : 1 },
      };
      // Lighthouse's SEO weights: the noindex check weighs 4 of 9 here
      const seoRefs = ['is-crawlable', 'document-title', 'meta-description', 'link-text', 'crawlable-anchors', 'image-alt']
        .map((id) => ({ id, weight: id === 'is-crawlable' ? 4 : 1 }));
      const body = {
        lighthouseResult: {
          lighthouseVersion: '12.0.0',
          finalUrl: url,
          finalDisplayedUrl: url,
          fetchTime: new Date().toISOString(),
          categories: {
            performance: { score: Math.min(1, perf - mob) },
            accessibility: { score: live ? 0.84 : 0.96 },
            'best-practices': { score: live ? 0.78 : 1 },
            seo: { score: url.includes('aem.live') ? 0.56 : 0.78, auditRefs: seoRefs },
          },
          audits,
        },
        loadingExperience: {},
      };
      return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    };
  });

  // written to a temporary folder; copy them into tools/apps/lighthouse/screenshots/
  const dir = '/tmp/playwright/lh-shots';
  await page.goto('http://localhost:3000/tools/apps/lighthouse/lighthouse.html');
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  await page.evaluate(() => document.fonts.ready);
  // step 1: the API key
  const sb = await (await page.$('.lhx .setup')).boundingBox();
  await page.screenshot({ path: `${dir}/0-setup.png`, clip: { x: 0, y: 0, width: 1280, height: Math.ceil(sb.y + sb.height + 32) } });
  await page.fill('#lh-key', 'AIza' + 'X'.repeat(35));
  await page.click('button:has-text("Save and continue")');
  const pairs = [
    'https://www.example.com/,https://main--mysite--myorg.aem.live/',
    'https://www.example.com/products,https://main--mysite--myorg.aem.live/products',
    'https://www.example.com/about,https://main--mysite--myorg.aem.live/about',
    'https://www.example.com/blog,https://main--mysite--myorg.aem.live/blog',
    'https://www.example.com/contact,https://main--mysite--myorg.aem.live/contact',
  ].join('\n');
  await openForm(); await page.fill('#lh-paste', pairs);
  await page.evaluate(() => document.activeElement.blur());
  const form = await page.$('.lhx .form');
  const fb = await form.boundingBox();
  await page.screenshot({ path: `${dir}/1-form.png`, clip: { x: 0, y: 0, width: 1280, height: Math.ceil(fb.y + fb.height + 32) } });
  // both devices: the results have a Mobile / Desktop switch
  await openForm(); await page.check('.check input[value=desktop]');
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.output .tiles') && document.querySelector('.run-bar-progress').hidden, null, { timeout: 20000 });
  // from the run bar (the folded form) to the end of the results
  const clipOut = async () => {
    const bar = await (await page.$('.lhx .run-bar')).boundingBox();
    const b = await (await page.$('.lhx .output')).boundingBox();
    const y = Math.max(0, bar.y - 16);
    return { x: 0, y, width: 1280, height: Math.ceil(b.y + b.height + 16 - y) };
  };
  await page.screenshot({ path: `${dir}/2-compare.png`, clip: await clipOut(), fullPage: true });
  // one device: no switch; the results are headed "Mobile results"
  await openForm(); await page.uncheck('.check input[value=desktop]');
  await openForm(); await page.fill('#lh-paste', ['', 'products', 'about', 'blog', 'contact', 'news'].map((p) => `https://main--mysite--myorg.aem.live/${p}`).join('\n'));
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.tile-label')?.textContent.startsWith('Avg') && document.querySelector('.run-bar-progress').hidden, null, { timeout: 20000 });
  await page.screenshot({ path: `${dir}/3-scores.png`, clip: await clipOut(), fullPage: true });
  // Settings: the API key and the Core Web Vitals columns
  await page.click('.settings-btn');
  await page.waitForTimeout(300);
  const db = await (await page.$('#lh-settings')).boundingBox();
  await page.screenshot({ path: `${dir}/6-settings.png`, clip: { x: db.x - 16, y: db.y - 16, width: db.width + 32, height: db.height + 32 } });
  await page.keyboard.press('Escape');
  return 'ok';
}
