import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';

const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, NODE_ENV: 'production' },
});
try {
  const page = await app.firstWindow();
  await page.locator('textarea.editor').waitFor({ timeout: 30_000 });
  const prefs = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences());
  assert.equal(prefs.nodeIntegration, false);
  assert.equal(prefs.contextIsolation, true);
  assert.equal(prefs.sandbox, true);
  assert.equal(prefs.webSecurity, true);
  assert.equal(prefs.webviewTag, false);
  assert.deepEqual(await page.evaluate(() => [typeof window.require, typeof window.process]),
    ['undefined', 'undefined']);

  await page.locator('textarea.editor').fill([
    '# Desktop',
    '',
    'A formula $x^2$.',
    '',
    '<img src="file:///preview.png" onerror="window.fixtureMarker = true">',
    '',
    '[link](https://example.invalid)',
  ].join('\n'));
  const preview = page.locator('.markdown-content');
  await preview.locator('math').waitFor();
  assert.equal(await preview.locator('[onerror]').count(), 0);
  assert.equal(await preview.locator('img').getAttribute('src'), null);

  // Only the hosted test runner's synthetic clipboard is used.
  await app.evaluate(({ clipboard }) => clipboard.writeText('# Desktop pasted fixture'));
  const editor = page.locator('textarea.editor');
  const originalText = await editor.inputValue();
  await editor.focus();
  await editor.selectText();
  await page.keyboard.press('Control+v');
  await page.waitForFunction(() => document.querySelector('textarea.editor')?.value === '# Desktop pasted fixture');
  await preview.getByRole('heading', { name: 'Desktop pasted fixture' }).waitFor();
  await editor.selectText();
  await page.keyboard.press('Control+b');
  await page.waitForFunction(() => document.querySelector('textarea.editor')?.value === '**# Desktop pasted fixture**');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.querySelector('textarea.editor')?.value === '# Desktop pasted fixture');
  await page.keyboard.press('Control+y');
  await page.waitForFunction(() => document.querySelector('textarea.editor')?.value === '**# Desktop pasted fixture**');
  // Restore the navigation fixture before checking renderer isolation.
  await editor.fill(originalText);

  const originalURL = page.url();
  // Observe Electron's cancelled navigation directly. Playwright's click
  // navigation auto-wait otherwise waits for a navigation that cannot finish.
  await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0].webContents;
    globalThis.testNavigation = new Promise((resolve) => {
      const timeout = setTimeout(() => resolve(false), 5000);
      contents.once('will-navigate', event => {
        clearTimeout(timeout);
        resolve(event.defaultPrevented);
      });
    });
  });
  await preview.getByRole('link', { name: 'link' }).evaluate(link => link.click());
  assert.equal(await app.evaluate(() => globalThis.testNavigation), true);
  assert.equal(page.url(), originalURL);
  assert.equal(await page.evaluate(() => window.open('https://example.invalid') === null), true);
  assert.equal(app.windows().length, 1);

  await page.evaluate(() => {
    window.print = () => { document.body.dataset.printed = 'yes'; };
  });
  await page.keyboard.press('Control+p');
  assert.equal(await page.locator('body').getAttribute('data-printed'), 'yes');
  const pdf = await app.evaluate(async ({ BrowserWindow }) => {
    const buffer = await BrowserWindow.getAllWindows()[0].webContents.printToPDF({});
    return { header: buffer.subarray(0, 5).toString(), size: buffer.length };
  });
  assert.equal(pdf.header, '%PDF-');
  assert.ok(pdf.size > 1000);
  console.log('Electron isolation, navigation, preview, and PDF smoke passed');
} finally {
  await app.close();
}
