async (page) => {
  page.setDefaultTimeout(15000);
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

  // written to a temporary folder; copy them into tools/apps/lighthouse/screenshots/
  const dir = '/tmp/playwright/lh-shots';
  await page.goto('http://localhost:3000/tools/apps/lighthouse/lighthouse.html');
  await page.evaluate(() => document.fonts.ready);
  const pairs = [
    'https://www.example.com/,https://main--mysite--myorg.aem.live/',
    'https://www.example.com/products,https://main--mysite--myorg.aem.live/products',
    'https://www.example.com/about,https://main--mysite--myorg.aem.live/about',
    'https://www.example.com/blog,https://main--mysite--myorg.aem.live/blog',
    'https://www.example.com/contact,https://main--mysite--myorg.aem.live/contact',
  ].join('\n');
  await page.fill('#lh-paste', pairs);
  await page.fill('#lh-key', 'AIzaXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX');
  await page.evaluate(() => document.activeElement.blur());
  const form = await page.$('.lhx .form');
  const fb = await form.boundingBox();
  await page.screenshot({ path: `${dir}/1-form.png`, clip: { x: 0, y: 0, width: 1280, height: Math.ceil(fb.y + fb.height + 32) } });
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.output .tiles') && document.querySelector('.form progress').hidden, null, { timeout: 20000 });
  const clipOut = async () => {
    const b = await (await page.$('.lhx .output')).boundingBox();
    return { x: 0, y: Math.max(0, b.y - 16), width: 1280, height: Math.ceil(b.height + 32) };
  };
  await page.screenshot({ path: `${dir}/2-compare.png`, clip: await clipOut(), fullPage: true });
  await page.fill('#lh-paste', ['', 'products', 'about', 'blog', 'contact', 'news'].map((p) => `https://main--mysite--myorg.aem.live/${p}`).join('\n'));
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.tile-label')?.textContent.startsWith('Avg') && document.querySelector('.form progress').hidden, null, { timeout: 20000 });
  await page.screenshot({ path: `${dir}/3-scores.png`, clip: await clipOut(), fullPage: true });
  return 'ok';
}
