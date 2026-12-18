async (page) => {
  page.setDefaultTimeout(15000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const h = () => page.evaluate(() => Math.round(document.querySelector('#lh-paste').getBoundingClientRect().height));
  const sc = () => page.evaluate(() => { const t = document.querySelector('#lh-paste'); return t.scrollHeight > t.clientHeight; });
  const out = {};
  // native field-sizing (Chrome)
  await page.goto('http://localhost:3000/tools/apps/lighthouse/lighthouse.html');
  // start without the results an earlier test kept in this tab
  await page.evaluate(() => sessionStorage.removeItem('lh-results'));
  await page.reload();
  // step 1: the API key (kept for the tab, so it may already be set)
  if (await page.isVisible('#lh-key')) {
    await page.fill('#lh-key', 'AIza' + 'X'.repeat(35));
    await page.click('button:has-text("Save and continue")');
  }
  out.empty = await h();
  out.describedBy = await page.getAttribute('#lh-paste', 'aria-describedby');
  await page.click('#lh-paste');
  for (let i = 1; i <= 6; i += 1) {
    await page.keyboard.type(`https://main--mysite--myorg.aem.live/p${i}`);
    if (i < 6) await page.keyboard.press('Enter');
  }
  out.typed6 = { h: await h(), lines: (await page.inputValue('#lh-paste')).split('\n').length, info: await page.textContent('.info') };
  await page.fill('#lh-paste', Array.from({ length: 20 }, (_, i) => `https://main--mysite--myorg.aem.live/p${i}`).join('\n'));
  out.pasted20 = { h: await h(), scrolls: await sc(), info: await page.textContent('.info') };
  await page.fill('#lh-paste', '');
  out.cleared = await h();
  // fallback: field-sizing off, as in Firefox
  await page.addInitScript(() => {
    const real = CSS.supports.bind(CSS);
    CSS.supports = (a, b) => (String(a).includes('field-sizing') ? false : real(a, b));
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
  await page.addStyleTag({ content: '#lh-paste { field-sizing: fixed !important; }' });
  out.fbEmpty = await h();
  await page.click('#lh-paste');
  for (let i = 1; i <= 7; i += 1) {
    await page.keyboard.type(`https://main--mysite--myorg.aem.live/p${i}`);
    if (i < 7) await page.keyboard.press('Enter');
  }
  out.fbTyped7 = { h: await h(), scrolls: await sc() };
  await page.fill('#lh-paste', Array.from({ length: 20 }, (_, i) => `https://main--mysite--myorg.aem.live/p${i}`).join('\n'));
  await page.dispatchEvent('#lh-paste', 'input');
  out.fbPasted20 = { h: await h(), scrolls: await sc() };
  return out;
}
