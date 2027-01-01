import assert from 'node:assert/strict';
import { _electron as electron } from 'playwright';

// Keep a failed native smoke test from blocking the hosted runner for 20 minutes.
const watchdog = setTimeout(() => { console.error('Desktop smoke timed out'); process.exit(1); }, 120_000);
const app = await electron.launch({
  args: ['.'],
  env: { ...process.env, NODE_ENV: 'production' },
});
try {
  // Install the synthetic decision before *any* dirty navigation can occur.
  // The application still receives the real will-prevent-unload event.
  await app.evaluate(({ dialog }) => {
    globalThis.testUnloadChoice = 1;
    globalThis.testUnloadChoices = [];
    dialog.showMessageBoxSync = (_win, options) => {
      globalThis.testUnloadChoices.push({ defaultId: options.defaultId, cancelId: options.cancelId });
      return globalThis.testUnloadChoice;
    };
  });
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
  // Search/replace is available in the sandboxed desktop renderer too.
  await editor.fill('cat cat CAT');
  await editor.focus();
  await page.keyboard.press('Control+h');
  await page.getByRole('textbox', { name: '查找文本' }).fill('cat');
  await page.getByRole('textbox', { name: '替换为' }).fill('dog');
  await page.getByRole('button', { name: '全部替换' }).click();
  await page.waitForFunction(() => document.querySelector('textarea.editor')?.value === 'dog dog CAT');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => document.querySelector('textarea.editor')?.value === 'cat cat CAT');
  await page.keyboard.press('Escape');
  await page.getByRole('search').waitFor({ state: 'detached' });

  // Unicode statistics and the advertised shortcut also work in Electron.
  await editor.fill('𠮷 e\u0301 👩‍💻');
  await editor.focus();
  assert.equal(await page.locator('.word-count-badge .count').textContent(), '5');
  await page.keyboard.press('Control+Shift+w');
  await page.locator('.word-count').waitFor({ state: 'visible' });
  assert.equal(await page.locator('.word-count .stat-item .value').first().textContent(), '5');
  await page.keyboard.press('Control+Shift+w');
  await page.locator('.word-count').waitFor({ state: 'hidden' });

  // Real desktop close attempt through BrowserWindow; stub only the native
  // dialog selection so CI can test both decisions without manual interaction.
  await editor.click();
  await editor.fill('Keep this unsaved desktop draft');
  console.log('Testing desktop unload guard');
  const refused = await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    globalThis.testUnloadChoices = [];
    globalThis.testUnloadChoice = 0;
    const veto = new Promise(resolve => {
      const timeout = setTimeout(() => resolve(false), 5000);
      win.webContents.once('will-prevent-unload', () => {
        clearTimeout(timeout);
        resolve(true);
      });
    });
    win.close();
    return await veto;
  });
  assert.equal(refused, true);
  assert.deepEqual(await app.evaluate(() => globalThis.testUnloadChoices), [{ defaultId: 0, cancelId: 0 }]);
  assert.equal(await editor.inputValue(), 'Keep this unsaved desktop draft');

  await app.evaluate(({ BrowserWindow }) => {
    globalThis.testUnloadChoice = 1;
    BrowserWindow.getAllWindows()[0].webContents.reload();
  });
  await page.waitForFunction(() => document.querySelector('textarea.editor')?.value === '');
  assert.equal(await editor.inputValue(), '');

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
  // Tests can fail with intentionally dirty fixture text; avoid a modal stall.
  await app.evaluate(({ dialog }) => { dialog.showMessageBoxSync = () => 1; }).catch(() => {});
  await app.close();
  clearTimeout(watchdog);
}
