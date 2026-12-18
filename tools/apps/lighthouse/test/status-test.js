async (page) => {
  page.setDefaultTimeout(15000);
  // after a run the form is folded into the run bar: Edit pages opens it again
  const openForm = async () => { if (await page.isVisible('.run-bar .edit-btn')) await page.click('.run-bar .edit-btn'); };
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.addInitScript(() => {
    const real = window.fetch;
    window.fetch = async (input, init) => {
      const u = String(input);
      if (!u.startsWith('https://www.googleapis.com/pagespeedonline')) return real(input, init);
      const url = new URL(u).searchParams.get('url');
      await new Promise((r) => { setTimeout(r, 120); });
      const doc = (status, at = url) => ({ url: at, statusCode: status, resourceType: 'Document' });
      const lh = {
        lighthouseVersion: '12.2.0',
        requestedUrl: url,
        finalUrl: url,
        finalDisplayedUrl: url,
        fetchTime: '',
        runWarnings: [],
        categories: { performance: { score: 0.98 }, accessibility: { score: 0.95 }, 'best-practices': { score: 1 }, seo: { score: 0.6 } },
        audits: {
          'largest-contentful-paint': { numericValue: 900 },
          'is-crawlable': { score: 0 },
          'http-status-code': { score: 1 },
          'network-requests': { details: { items: [doc(200)] } },
        },
      };
      if (url.endsWith('/missing')) {
        lh.audits['http-status-code'] = { score: 0, title: 'Page has unsuccessful HTTP status code' };
        lh.audits['network-requests'].details.items = [doc(404)];
      }
      if (url.endsWith('/warned')) {
        delete lh.audits['http-status-code'];
        lh.audits['network-requests'].details.items = [];
        lh.runWarnings = ['Lighthouse was unable to reliably load the page you requested. Make sure you are testing the correct URL and that the server is properly responding to all requests. (Status code: 404)'];
      }
      if (url.endsWith('/broken')) {
        lh.runtimeError = { code: 'ERRORED_DOCUMENT_REQUEST', message: 'Lighthouse was unable to reliably load the page you requested. (Status code: 500)' };
      }
      if (url.endsWith('/down')) {
        lh.audits['http-status-code'] = { score: 0 };
        lh.audits['network-requests'].details.items = [doc(503)];
      }
      if (url.endsWith('/moved')) {
        const to = url.replace('/moved', '/new-home');
        lh.finalUrl = to;
        lh.finalDisplayedUrl = to;
        lh.audits['network-requests'].details.items = [doc(301), doc(200, to)];
      }
      return new Response(JSON.stringify({ lighthouseResult: lh, loadingExperience: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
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
  await openForm(); await page.uncheck('.check input[value=desktop]');
  const base = 'https://main--mysite--myorg.aem.live';
  await openForm(); await page.fill('#lh-paste', ['/', '/missing', '/warned', '/broken', '/down', '/moved'].map((p) => base + p).join('\n'));
  await page.click('button:has-text("Run analysis")');
  await page.waitForFunction(() => document.querySelector('.run-bar-progress').hidden, null, { timeout: 20000 });
  const out = {};
  out.rows = await page.evaluate(() => [...document.querySelectorAll('.output tbody tr')].map((r) => ({
    url: r.querySelector('.page-cell .row-open, .page-cell strong')?.textContent,
    cls: r.className,
    perf: r.children[1].textContent,
    reason: r.querySelector('.reason-cell')?.textContent || '',
  })));
  out.tiles = await page.evaluate(() => [...document.querySelectorAll('.tiles .tile')].map((t) => t.innerText.replace(/\s+/g, ' ')));
  out.note = await page.textContent('.run-note');
  const popup = async (i) => {
    await page.click(`.output tbody tr:nth-child(${i}) .row-open`);
    const r = await page.evaluate(() => {
      const d = document.querySelector('#lh-row-error');
      return { title: d.querySelector('h2').textContent, summary: d.querySelector('.lhx-dialog-heading p').textContent, facts: d.querySelector('.lhx-facts').innerText.replace(/\s+/g, ' '), advice: d.querySelector('.lhx-callout li').textContent };
    });
    await page.keyboard.press('Escape');
    return r;
  };
  out.missing = await popup(2);
  out.warned = await popup(3);
  out.broken = await popup(4);
  out.down = await popup(5);
  await page.click('.output tbody tr:nth-child(2) .row-open');
  const box = await (await page.$('#lh-row-error')).boundingBox();
  await page.screenshot({ path: '/tmp/playwright/lh-test/404-popup.png', clip: { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 32 } });
  await page.keyboard.press('Escape');
  out.errors = errors;
  return out;
}
