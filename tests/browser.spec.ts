import { test, expect } from '@playwright/test';

test('renders ordinary Markdown, math, literal code and table styles', async ({ page }) => {
  await page.goto('/');
  await page.locator('textarea.editor').fill([
    '# Demo',
    '',
    '**bold** <u>underline</u> <mark>highlight</mark>',
    '',
    'Inline $x^2$ and literal `$x^2$`.',
    '',
    '$$',
    '\\frac{1}{2}',
    '$$',
    '',
    '```js',
    'const price = "$3";',
    '```',
    '',
    '- [x] done',
    '',
    '<!--table-style:striped-->',
    '| A | B |',
    '| --- | --- |',
    '| 1 | 2 |',
  ].join('\n'));
  const preview = page.locator('.markdown-content');
  await expect(preview.locator('h1')).toHaveText('Demo');
  await expect(preview.locator('strong')).toHaveText('bold');
  await expect(preview.locator('u')).toHaveText('underline');
  await expect(preview.locator('mark')).toHaveText('highlight');
  await expect(preview.locator('math')).toHaveCount(2);
  await expect(preview.locator('code').first()).toHaveText('$x^2$');
  await expect(preview.locator('pre code')).toContainText('const price = "$3";');
  await expect(preview.locator('pre .hljs-line')).toHaveCount(1);
  await expect(preview.locator('input[type=checkbox]')).toBeDisabled();
  await expect(preview.locator('input[type=checkbox]')).toBeChecked();
  await expect(preview.locator('table.md-striped')).toHaveCount(1);
  await expect(preview.locator('table')).toHaveCount(1);
});

test('loaded documents cannot insert active elements or dangerous attributes', async ({ page }) => {
  await page.goto('/');
  await page.locator('textarea.editor').focus();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.keyboard.press('Control+o'),
  ]);
  await chooser.setFiles({
    name: 'untrusted.md', mimeType: 'text/markdown', buffer: Buffer.from([
      '# Safe content',
      '',
      '<script>window.fixtureMarker = true</script>',
      '<img src="file:///preview.png" onerror="window.fixtureMarker = true">',
      '<a href="javascript:void(0)" onclick="window.fixtureMarker = true">unsafe link</a>',
      '<iframe srcdoc="<p>hidden</p>"></iframe>',
      '<style>body { display:none }</style>',
      '<span style="position:fixed">span</span>',
      '<svg><circle r="2"/></svg>',
      '<input autofocus>',
      '',
      '[safe link](https://example.com)',
    ].join('\n')),
  });
  const preview = page.locator('.markdown-content');
  await expect(preview.locator('h1')).toHaveText('Safe content');
  await expect(preview.locator('script, iframe, style, svg, input, [onerror], [onclick], [autofocus], [style]')).toHaveCount(0);
  await expect(preview.locator('img')).not.toHaveAttribute('src', /.+/);
  await expect(preview.getByText('unsafe link')).not.toHaveAttribute('href', /.+/);
  await expect(preview.getByText('safe link', { exact: true })).toHaveAttribute('href', 'https://example.com');
  expect(await page.evaluate(() => Reflect.has(window, 'fixtureMarker'))).toBe(false);
});

test('PDF export prints the sanitized preview, not the editor or another window', async ({ page }) => {
  await page.addInitScript(() => {
    window.print = () => { document.body.dataset.printed = 'yes'; };
  });
  await page.goto('/');
  await page.locator('textarea.editor').fill('# Print title\n\nA formula $x^2$.');
  await page.keyboard.press('Control+p');
  await expect(page.locator('body')).toHaveAttribute('data-printed', 'yes');
  expect(page.context().pages()).toHaveLength(1);
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('.markdown-content h1')).toBeVisible();
  await expect(page.locator('.markdown-content math')).toBeVisible();
  await expect(page.locator('textarea.editor')).toBeHidden();
  await expect(page.locator('.menubar')).toBeHidden();
  const pdf = await page.pdf();
  expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
  expect(pdf.length).toBeGreaterThan(1000);
});
