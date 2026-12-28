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
    '[link](https://example.com)',
  ].join('\n'));
  const preview = page.locator('.markdown-content');
  await preview.locator('math').waitFor();
  assert.equal(await preview.locator('[onerror]').count(), 0);
  assert.equal(await preview.locator('img').getAttribute('src'), null);

  const originalURL = page.url();
  await preview.getByRole('link', { name: 'link' }).click();
  assert.equal(page.url(), originalURL);
  assert.equal(await page.evaluate(() => window.open('https://example.com') === null), true);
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
