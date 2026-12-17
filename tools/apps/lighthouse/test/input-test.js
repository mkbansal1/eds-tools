async (page) => {
  page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('http://localhost:3000/tools/apps/lighthouse/lighthouse.html');
  await page.evaluate(() => sessionStorage.clear());
  await page.reload();
  const out = {};
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // the help popups
  const dlg = async (label, id, scope = '') => {
    const r = {};
    const btn = `${scope} button[aria-label="${label}"]`;
    await page.click(btn);
    r.open = await page.evaluate((i) => document.getElementById(i).open, id);
    r.modal = await page.evaluate((i) => document.getElementById(i).matches(':modal'), id);
    r.title = await page.textContent(`#${id} h2`);
    r.focusInside = await page.evaluate((i) => document.getElementById(i).contains(document.activeElement), id);
    await page.keyboard.press('Escape');
    r.closedByEsc = await page.evaluate((i) => !document.getElementById(i).open, id);
    r.focusBack = await page.evaluate((l) => document.activeElement?.getAttribute('aria-label') === l, label);
    await page.click(btn);
    await page.mouse.click(5, 5);
    r.closedByBackdrop = await page.evaluate((i) => !document.getElementById(i).open, id);
    await page.click(btn);
    await page.click(`#${id} .lhx-dialog-x`);
    r.closedByButton = await page.evaluate((i) => !document.getElementById(i).open, id);
    r.text = await page.evaluate((i) => document.getElementById(i).innerText.replace(/\s+/g, ' ').slice(0, 120), id);
    return r;
  };
  // step 1: the key, with its help popup
  out.keyDialog = await dlg('About the API key', 'lh-key-help', '.setup');
  await page.fill('#lh-key', 'AIza' + 'X'.repeat(35));
  await page.click('button:has-text("Save and continue")');
  const info = async (text) => {
    await page.fill('#lh-paste', text);
    return page.textContent('.info');
  };
  // pasting: commas only
  out.pastePairs = await info('https://www.example.com/a,https://main--mysite--myorg.aem.live/a\nhttps://www.example.com/b, https://main--mysite--myorg.aem.live/b');
  out.pasteHeader = await info('Source URL,EDS URL\nhttps://www.example.com/a,https://main--mysite--myorg.aem.live/a');
  out.pasteSingles = await info('https://main--mysite--myorg.aem.live/a\n\nhttps://main--mysite--myorg.aem.live/b\nnot an address');
  out.pasteMixed = await info('https://main--mysite--myorg.aem.live/a\nhttps://www.example.com/b,https://main--mysite--myorg.aem.live/b');
  out.pasteSpace = await info('https://www.example.com/a https://main--mysite--myorg.aem.live/a');
  out.pasteTab = await info('https://www.example.com/a\thttps://main--mysite--myorg.aem.live/a');
  out.runEnabledAfterTab = await page.isEnabled('button:has-text("Run analysis")');

  // the sample: download it, check it, upload it back
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('.field-head .sample-link')]);
  out.sampleName = dl.suggestedFilename();
  out.sample = await page.evaluate(() => fetch(document.querySelector('.field-head .sample-link').href).then((r) => r.text()));
  await page.setInputFiles('#lh-file', { name: 'lighthouse-scores-sample.csv', mimeType: 'text/csv', buffer: Buffer.from(out.sample) });
  await page.waitForFunction(() => document.querySelector('.info').textContent.includes('ready to compare'), null, { timeout: 5000 });
  out.sampleUpload = await page.textContent('.info');
  out.fileName = await page.textContent('.file-name');
  out.pasteCleared = await page.inputValue('#lh-paste');
  // other uploads
  const up = async (name, text) => {
    await page.setInputFiles('#lh-file', { name, mimeType: 'text/plain', buffer: Buffer.from(text) });
    await page.waitForTimeout(300);
    return page.textContent('.info');
  };
  out.upXlsx = await up('list.xlsx', 'PK...');
  out.upSemicolon = await up('list.csv', 'Source URL;EDS URL\nhttps://www.example.com/;https://main--mysite--myorg.aem.live/\n');
  out.upEdsOnly = await up('eds.csv', 'EDS URL\nhttps://main--mysite--myorg.aem.live/\nhttps://main--mysite--myorg.aem.live/x\nbad\n');
  out.upQuoted = await up('q.csv', '"Source URL","EDS URL"\r\n"https://www.example.com/","https://main--mysite--myorg.aem.live/"\r\n');
  out.accept = await page.getAttribute('#lh-file', 'accept');

  out.tone = await page.evaluate(() => document.querySelector('.info').dataset.tone);
  out.noGrammarly = await page.getAttribute('#lh-paste', 'data-gramm');
  // the help popups
  out.pagesDialog = await dlg('Adding pages', 'lh-pages-help');
  // the sample link inside the popup works too
  await page.click('button[aria-label="Adding pages"]');
  const [dl2] = await Promise.all([page.waitForEvent('download'), page.click('#lh-pages-help a[download]')]);
  out.popupSample = dl2.suggestedFilename();
  await page.keyboard.press('Escape');
  out.errors = errors;
  return out;
}
