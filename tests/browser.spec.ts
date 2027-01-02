import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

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

test('opening a different file preserves existing text unless replacement is confirmed', async ({ page }) => {
  await page.addInitScript(() => {
    window.confirm = () => {
      document.body.dataset.confirmed = 'asked';
      return document.body.dataset.allowReplacement === 'yes';
    };
  });
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.fill('# Current unsaved text');
  const openFile = async () => {
    await page.getByText('文件', { exact: true }).hover();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser', { timeout: 5000 }),
      page.getByText('打开 (Ctrl+O)', { exact: true }).click(),
    ]);
    await chooser.setFiles({
      name: 'replacement.md', mimeType: 'text/markdown', buffer: Buffer.from('# Replacement'),
    });
  };
  await openFile();
  await expect(page.locator('body')).toHaveAttribute('data-confirmed', 'asked');
  await expect(editor).toHaveValue('# Current unsaved text');
  await expect(page.locator('.markdown-content h1')).toHaveText('Current unsaved text');

  await page.evaluate(() => { document.body.dataset.allowReplacement = 'yes'; });
  await editor.focus();
  await openFile();
  await expect(editor).toHaveValue('# Replacement');
  await expect(page.locator('.markdown-content h1')).toHaveText('Replacement');
});

test('a pending file read cannot replace a subsequently created document', async ({ page }) => {
  await page.addInitScript(() => {
    const readAsText = FileReader.prototype.readAsText;
    FileReader.prototype.readAsText = function (blob, encoding) {
      document.body.dataset.readQueued = 'yes';
      this.addEventListener('loadend', () => { document.body.dataset.readFinished = 'yes'; });
      window.addEventListener('release-fixture-read', () => readAsText.call(this, blob, encoding), { once: true });
    };
    window.confirm = () => true;
  });
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.fill('# Existing');
  await page.getByText('文件', { exact: true }).hover();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByText('打开 (Ctrl+O)', { exact: true }).click(),
  ]);
  await chooser.setFiles({ name: 'slow.md', mimeType: 'text/markdown', buffer: Buffer.from('# Old file\r\nOther line') });
  await expect(page.locator('body')).toHaveAttribute('data-read-queued', 'yes');
  await page.getByText('文件', { exact: true }).hover();
  await page.getByText('新建 (Ctrl+N)', { exact: true }).click();
  await editor.fill('# New document\nSecond line');
  await page.evaluate(() => window.dispatchEvent(new Event('release-fixture-read')));
  await expect(page.locator('body')).toHaveAttribute('data-read-finished', 'yes');
  await expect(editor).toHaveValue('# New document\nSecond line');
  await editor.focus();
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  expect(download.suggestedFilename()).toBe('文档.md');
  expect(await readFile(await download.path(), 'utf8')).toBe('# New document\nSecond line');
});

test('native paste shortcut inserts clipboard text and updates the preview', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.goto('/');
  await page.evaluate(() => navigator.clipboard.writeText('# Pasted fixture'));
  const editor = page.locator('textarea.editor');
  await editor.fill('replace this');
  await editor.focus();
  await editor.selectText();
  await page.keyboard.press('Control+v');
  await expect(editor).toHaveValue('# Pasted fixture');
  await expect(page.locator('.markdown-content h1')).toHaveText('Pasted fixture');
});

test('formatting shortcuts and menus invoke the toolbar in the production build', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.fill('bold');
  await editor.selectText();
  await page.keyboard.press('Control+b');
  await expect(editor).toHaveValue('**bold**');
  await expect(page.locator('.markdown-content strong')).toHaveText('bold');

  await editor.fill('italic');
  await editor.selectText();
  await page.keyboard.press('Control+i');
  await expect(editor).toHaveValue('*italic*');
  await expect(page.locator('.markdown-content em')).toHaveText('italic');

  await editor.fill('underline');
  await editor.selectText();
  await page.keyboard.press('Control+u');
  await expect(editor).toHaveValue('<u>underline</u>');
  await expect(page.locator('.markdown-content u')).toHaveText('underline');

  await editor.fill('heading');
  await editor.selectText();
  await page.getByText('段落', { exact: true }).hover();
  await page.getByText('一级标题 (Ctrl+1)', { exact: true }).click();
  await expect(editor).toHaveValue('# heading');
  await expect(page.locator('.markdown-content h1')).toHaveText('heading');

  await editor.fill('strike');
  await editor.selectText();
  await page.getByText('格式', { exact: true }).hover();
  await page.getByText('删除线 (Ctrl+D)', { exact: true }).click();
  await expect(editor).toHaveValue('~~strike~~');
  await expect(page.locator('.markdown-content del')).toHaveText('strike');
});

test('formatting remains in native undo and redo history', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.fill('');
  await editor.focus();
  await page.keyboard.insertText('fixture');
  await editor.selectText();
  await page.keyboard.press('Control+b');
  await expect(editor).toHaveValue('**fixture**');
  await expect(page.locator('.markdown-content strong')).toHaveText('fixture');

  await page.keyboard.press('Control+z');
  await expect(editor).toHaveValue('fixture');
  await expect(page.locator('.markdown-content strong')).toHaveCount(0);

  await page.keyboard.press('Control+y');
  await expect(editor).toHaveValue('**fixture**');
  await expect(page.locator('.markdown-content strong')).toHaveText('fixture');

  await page.keyboard.press('Control+z');
  await expect(editor).toHaveValue('fixture');
  await page.keyboard.press('Control+z');
  await expect(editor).toHaveValue('');

  await page.keyboard.insertText('heading');
  await editor.selectText();
  await page.getByText('段落', { exact: true }).hover();
  await page.getByText('一级标题 (Ctrl+1)', { exact: true }).click();
  await expect(editor).toHaveValue('# heading');
  await page.keyboard.press('Control+z');
  await expect(editor).toHaveValue('heading');
  await expect(page.locator('.markdown-content h1')).toHaveCount(0);
});

test('find is literal, case-sensitive, and wraps through editor matches', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.fill('a.b A.B a.b');
  await editor.focus();
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox', { name: '查找文本' }).fill('a.b');
  await expect(page.getByText('2 处匹配', { exact: true })).toBeVisible();
  const selection = () => editor.evaluate(el => {
    const area = el as HTMLTextAreaElement;
    return [area.selectionStart, area.selectionEnd];
  });
  await page.getByRole('button', { name: '下一处' }).click();
  expect(await selection()).toEqual([0, 3]);
  await page.getByRole('button', { name: '下一处' }).click();
  expect(await selection()).toEqual([8, 11]);
  await page.getByRole('button', { name: '下一处' }).click();
  expect(await selection()).toEqual([0, 3]);
  await page.getByRole('button', { name: '上一处' }).click();
  expect(await selection()).toEqual([8, 11]);
  await page.getByRole('textbox', { name: '查找文本' }).fill('not-found');
  await expect(page.getByText('0 处匹配', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '下一处' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('search')).toHaveCount(0);
});

test('replace current and replace all update preview and preserve native undo', async ({ page }) => {
  await page.goto('/');
  const editor=page.locator('textarea.editor');
  await editor.fill('');
  await editor.focus();
  await page.keyboard.insertText('# cat cat CAT');
  await page.getByText('编辑', { exact: true }).hover();
  await page.getByText('替换 (Ctrl+H)', { exact: true }).click();
  const query=page.getByRole('textbox', { name: '查找文本' });
  const replacement=page.getByRole('textbox', { name: '替换为' });
  await query.fill('cat');
  await replacement.fill('$&');
  await page.getByRole('button',{name:'下一处'}).click();
  await page.getByRole('button',{name:'替换当前'}).click();
  await expect(editor).toHaveValue('# $& cat CAT');
  await page.keyboard.press('Control+z');
  await expect(editor).toHaveValue('# cat cat CAT');
  await page.keyboard.press('Control+y');
  await expect(editor).toHaveValue('# $& cat CAT');
  await replacement.fill('');
  await page.getByRole('button',{name:'全部替换'}).click();
  await expect(editor).toHaveValue('# $&  CAT');
  await expect(page.locator('.markdown-content h1')).toHaveText('$& CAT');
  await page.keyboard.press('Control+z');
  await expect(editor).toHaveValue('# $& cat CAT');
  await page.keyboard.press('Control+y');
  await expect(editor).toHaveValue('# $&  CAT');
});

test('finding a match in a long document reveals its selected position', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  const text = 'begin\n' + 'ordinary line\n'.repeat(120) + 'unique needle\n';
  await editor.fill(text);
  await editor.evaluate(el => {
    const area=el as HTMLTextAreaElement;
    area.setSelectionRange(0,0);
    area.scrollTop=0;
  });
  await page.keyboard.press('Control+f');
  await page.getByRole('textbox',{name:'查找文本'}).fill('unique needle');
  await page.getByRole('button',{name:'下一处'}).click();
  expect(await editor.evaluate(el => (el as HTMLTextAreaElement).selectionStart)).toBe(text.indexOf('unique needle'));
  await expect.poll(() => editor.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
});

test('warns before leaving edited text, including empty edits to an opened file', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  const wouldWarn = () => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(await wouldWarn()).toBe(false);
  await editor.fill('draft');
  expect(await wouldWarn()).toBe(true);
  await editor.fill('');
  expect(await wouldWarn()).toBe(false);
  await editor.focus();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.keyboard.press('Control+o')]);
  await chooser.setFiles({ name: 'loaded.md', mimeType: 'text/markdown', buffer: Buffer.from('loaded') });
  await expect(editor).toHaveValue('loaded');
  expect(await wouldWarn()).toBe(false);
  await editor.fill('');
  expect(await wouldWarn()).toBe(true);
  await editor.fill('loaded');
  expect(await wouldWarn()).toBe(false);
});

test('cancelled reload preserves the draft; confirmed reload clears it', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.click();
  await editor.fill('keep my changes');
  const dismiss = page.waitForEvent('dialog', { timeout: 4000 }).then(async dialog => {
    expect(dialog.type()).toBe('beforeunload');
    await dialog.dismiss();
  });
  await Promise.all([dismiss, page.reload({ timeout: 5000 }).catch(() => {})]);
  await expect(editor).toHaveValue('keep my changes');

  const accept = page.waitForEvent('dialog', { timeout: 4000 }).then(async dialog => {
    expect(dialog.type()).toBe('beforeunload');
    await dialog.accept();
  });
  await Promise.all([accept, page.reload()]);
  await expect(editor).toHaveValue('');
});

test('opening or creating after a clean import needs no confirmation, but deleted text does', async ({ page }) => {
  await page.addInitScript(() => {
    window.confirm = () => {
      document.body.dataset.confirmed = 'yes';
      return false;
    };
  });
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  async function open(text: string) {
    await page.getByText('文件', { exact: true }).hover();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'), page.getByText('打开 (Ctrl+O)', { exact: true }).click(),
    ]);
    await chooser.setFiles({ name: 'fixture.md', mimeType: 'text/markdown', buffer: Buffer.from(text) });
  }
  await open('first');
  await expect(editor).toHaveValue('first');
  await open('second');
  await expect(editor).toHaveValue('second');
  await expect(page.locator('body')).not.toHaveAttribute('data-confirmed', 'yes');
  await editor.fill('');
  await open('third');
  await expect(page.locator('body')).toHaveAttribute('data-confirmed', 'yes');
  await expect(editor).toHaveValue('');
  await editor.fill('second');
  await editor.focus();
  await page.keyboard.press('Control+n');
  await expect(editor).toHaveValue('');
});

test('download names and window title follow only accepted document changes', async ({ page }) => {
  await page.addInitScript(() => {
    window.confirm = () => document.body.dataset.allowReplacement === 'yes';
  });
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  const open = async (name: string, text: string) => {
    await page.getByText('文件', { exact: true }).hover();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'), page.getByText('打开 (Ctrl+O)', { exact: true }).click(),
    ]);
    await chooser.setFiles({ name, mimeType: 'text/plain', buffer: Buffer.from(text) });
  };
  const save = async (name: string, text: string) => {
    await editor.focus();
    const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
    expect(download.suggestedFilename()).toBe(name);
    expect(await readFile(await download.path(), 'utf8')).toBe(text);
  };
  await expect(page).toHaveTitle('文档.md - Markdown 编辑器');
  await open('会议纪要.markdown', 'original\r\nsecond');
  await expect(editor).toHaveValue('original\nsecond');
  await expect(page).toHaveTitle('会议纪要.markdown - Markdown 编辑器');
  await save('会议纪要.markdown', 'original\r\nsecond');
  await editor.press('Control+End');
  await page.keyboard.type('X');
  await expect(page).toHaveTitle('* 会议纪要.markdown - Markdown 编辑器');
  await save('会议纪要.markdown', 'original\r\nsecondX');
  await expect(page).toHaveTitle('* 会议纪要.markdown - Markdown 编辑器');

  await open('cancelled.md', 'different');
  await expect(editor).toHaveValue('original\nsecondX');
  await expect(page).toHaveTitle('* 会议纪要.markdown - Markdown 编辑器');
  await save('会议纪要.markdown', 'original\r\nsecondX');
  await editor.press('Control+n');
  await expect(editor).toHaveValue('original\nsecondX');
  await expect(page).toHaveTitle('* 会议纪要.markdown - Markdown 编辑器');

  // Same visible content is a legitimate accepted import with a new identity.
  await open('notes.txt', 'original\nsecondX');
  await expect(page).toHaveTitle('notes.txt - Markdown 编辑器');
  await save('notes.txt', 'original\nsecondX');
  await editor.press('Control+End');
  await page.keyboard.type('Y');
  await page.evaluate(() => { document.body.dataset.allowReplacement = 'yes'; });
  await editor.press('Control+n');
  await expect(editor).toHaveValue('');
  await expect(page).toHaveTitle('文档.md - Markdown 编辑器');
  await save('文档.md', '');
});

test('a download request alone does not clear the warning', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.fill('download may be cancelled');
  const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  expect(download.suggestedFilename()).toBe('文档.md');
  expect(await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(true);
});

test('outline tracks actual rendered headings, including setext, inline formatting and edits', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  const outline = page.locator('.outline-item');
  await editor.fill('# **First**\n\n```md\n## Not a heading\n```\n\nSetext title\n------------\n\n### Final ###');
  await expect(outline).toHaveText(['First', 'Setext title', 'Final']);
  await expect(outline.nth(1)).toHaveClass(/level-2/);
  await editor.fill('> ## Quoted title\n\nNew **heading**\n======');
  await expect(outline).toHaveText(['Quoted title', 'New heading']);
  await editor.fill('Plain paragraph');
  await expect(outline).toHaveCount(0);
});

test('outline jumps to the selected rendered occurrence of duplicate headings', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.fill('# Same\n\n' + 'Long paragraph of text.\n\n'.repeat(90) + '# Same\n\n' + 'Tail.\n\n'.repeat(40));
  const outline = page.locator('.outline-item');
  const preview = page.locator('.preview');
  const headings = page.locator('.markdown-content h1');
  await expect(outline).toHaveText(['Same', 'Same']);
  await preview.evaluate(el => { el.scrollTop = 0; });
  await outline.nth(1).click();
  await expect.poll(() => preview.evaluate(el => el.scrollTop)).toBeGreaterThan(1000);
  await expect(headings.nth(1)).toBeInViewport();
  await outline.nth(0).click();
  await expect.poll(() => preview.evaluate(el => el.scrollTop)).toBeLessThan(120);
  await expect(headings.nth(0)).toBeInViewport();
});

test('rapid scroll updates synchronize the final position in both directions', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.fill('# Heading\n\n' + 'A longer paragraph of text.\n\n'.repeat(150));
  await page.waitForTimeout(100);
  const positions = await page.evaluate(async () => {
    const editor = document.querySelector<HTMLElement>('.editor')!;
    const preview = document.querySelector<HTMLElement>('.preview')!;
    const ratio = (el: HTMLElement) => el.scrollTop / (el.scrollHeight - el.clientHeight);
    const scroll = (el: HTMLElement, fraction: number) => {
      el.scrollTop = fraction * (el.scrollHeight - el.clientHeight);
      el.dispatchEvent(new Event('scroll'));
    };
    scroll(editor, 0.2);
    scroll(editor, 0.8);
    await new Promise(resolve => setTimeout(resolve, 100));
    const forward = [ratio(editor), ratio(preview)];
    scroll(preview, 0.6);
    scroll(preview, 0.3);
    await new Promise(resolve => setTimeout(resolve, 100));
    return { forward, reverse: [ratio(preview), ratio(editor)] };
  });
  expect(positions.forward[0]).toBeCloseTo(0.8, 2);
  expect(positions.forward[1]).toBeCloseTo(0.8, 2);
  expect(positions.reverse[0]).toBeCloseTo(0.3, 2);
  expect(positions.reverse[1]).toBeCloseTo(0.3, 2);
});

test('non-scrollable preview does not reset a long source document', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.fill('A short paragraph\n' + '\n'.repeat(200));
  await page.waitForTimeout(100);
  const positions = await page.evaluate(async () => {
    const editor = document.querySelector<HTMLElement>('.editor')!;
    const preview = document.querySelector<HTMLElement>('.preview')!;
    editor.scrollTop = editor.scrollHeight;
    await new Promise(resolve => setTimeout(resolve, 100));
    const before = editor.scrollTop;
    preview.dispatchEvent(new Event('scroll'));
    await new Promise(resolve => setTimeout(resolve, 100));
    return { before, after: editor.scrollTop, previewRange: preview.scrollHeight - preview.clientHeight };
  });
  expect(positions.previewRange).toBe(0);
  expect(positions.before).toBeGreaterThan(0);
  expect(positions.after).toBe(positions.before);
});

test.describe('custom table input', () => {
  async function invoke(page: import('@playwright/test').Page, answers: Array<string | null>) {
    await page.evaluate(values => {
      const queue = [...values];
      document.body.dataset.tableAlerts = '';
      document.body.dataset.tablePrompts = '0';
      window.prompt = () => {
        document.body.dataset.tablePrompts = String(Number(document.body.dataset.tablePrompts) + 1);
        return queue.shift() ?? null;
      };
      window.alert = message => { document.body.dataset.tableAlerts = String(message); };
    }, answers);
    await page.getByRole('button', { name: 'T+' }).click();
  }
  test('cancel at any prompt preserves selected document text', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('textarea.editor');
    for (const answers of [[null], ['2', null], ['2', '2', null]]) {
      await editor.fill('preserve this');
      await editor.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(0, 8));
      await invoke(page, answers);
      await expect(editor).toHaveValue('preserve this');
      expect(await editor.evaluate(el => [(el as HTMLTextAreaElement).selectionStart, (el as HTMLTextAreaElement).selectionEnd])).toEqual([0, 8]);
      await expect(page.locator('body')).toHaveAttribute('data-table-prompts', String(answers.length));
      await expect(page.locator('body')).toHaveAttribute('data-table-alerts', '');
    }
  });
  test('rejects noninteger, partial and empty dimensions without editing', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('textarea.editor');
    for (const raw of ['2.5', '2junk', '', '0', '-1', '1e2', '0x10']) {
      await editor.fill('keep');
      await invoke(page, [raw, '2', 'normal']);
      await expect(editor).toHaveValue('keep');
      await expect(page.locator('body')).toHaveAttribute('data-table-alerts', /.+/);
    }
  });
  test('rejects unknown style instead of injecting arbitrary comment content', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('textarea.editor');
    await editor.fill('keep');
    await invoke(page, ['2', '2', 'normal-->\n# unexpected\n<!--']);
    await expect(editor).toHaveValue('keep');
    await expect(page.locator('body')).toHaveAttribute('data-table-alerts', /.+/);
  });
  test('valid table retains existing style, dimensions and selects first header', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('textarea.editor');
    await editor.fill('');
    await invoke(page, [' 2 ', '2', ' striped ']);
    await expect(editor).toHaveValue('\n<!--table-style:striped-->\n| 表头1 | 表头2 |\n| --- | --- |\n| 内容 | 内容 |\n| 内容 | 内容 |\n');
    await expect(page.locator('.markdown-content table.md-striped tbody tr')).toHaveCount(2);
    expect(await editor.evaluate(el => {
      const area = el as HTMLTextAreaElement;
      return area.value.slice(area.selectionStart, area.selectionEnd);
    })).toBe('表头1');
  });
  test('bounds dimensions and cell count before generating any table', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('textarea.editor');
    for (const answers of [['101'], ['1', '31'], ['100', '11'], ['9'.repeat(400)], ['2', '9007199254740993']]) {
      await editor.fill('untouched');
      await invoke(page, answers);
      await expect(editor).toHaveValue('untouched');
      await expect(page.locator('body')).toHaveAttribute('data-table-alerts', /.+/);
    }
    await editor.fill('');
    await invoke(page, ['100', '10', 'normal']);
    const preview = page.locator('.markdown-content table');
    await expect(preview.locator('thead th')).toHaveCount(10);
    await expect(preview.locator('tbody tr')).toHaveCount(100);
    await expect(preview.locator('tbody td')).toHaveCount(1000);
  });
  test('valid table replacement selects header at nonzero offset and undo restores text', async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('textarea.editor');
    await editor.fill('prefix\nreplace\nsuffix');
    await editor.evaluate(el => (el as HTMLTextAreaElement).setSelectionRange(7, 14));
    await invoke(page, ['1', '1', 'borderless']);
    const value = await editor.inputValue();
    expect(value.startsWith('prefix\n\n<!--table-style:borderless-->')).toBe(true);
    expect(value.endsWith('\nsuffix')).toBe(true);
    expect(await editor.evaluate(el => {
      const area = el as HTMLTextAreaElement;
      return area.value.slice(area.selectionStart, area.selectionEnd);
    })).toBe('表头1');
    await page.keyboard.press('Control+z');
    await expect(editor).toHaveValue('prefix\nreplace\nsuffix');
  });

});

test('character statistics count Unicode graphemes rather than UTF-16 units', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.fill('汉𠮷 e\u0301 👨‍👩‍👧‍👦\nA');
  await expect(page.locator('.word-count-badge .count')).toHaveText('8');
  await page.locator('.menubar .menu-item').filter({ hasText: '视图' }).hover();
  await page.getByText('字数统计窗口 (Ctrl+Shift+W)', { exact: true }).click();
  const panel = page.locator('.word-count');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.stat-item .value')).toHaveText(['8', '5', '2', '2', '1']);
  await editor.fill('🙂🙂');
  await expect(page.locator('.word-count-badge .count')).toHaveText('2');
  await expect(panel.locator('.stat-item .value').first()).toHaveText('2');
});

test('loaded CRLF and CR line endings match visible editor statistics', async ({ page }) => {
  await page.goto('/');
  await page.locator('.menubar .menu-item').filter({ hasText: '文件' }).hover();
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByText('打开 (Ctrl+O)', { exact: true }).click(),
  ]);
  await chooser.setFiles({
    name: 'line-endings.md', mimeType: 'text/markdown', buffer: Buffer.from('甲\r\n乙\r丙\r\n\r\n丁'),
  });
  await expect(page.locator('textarea.editor')).toHaveValue('甲\n乙\n丙\n\n丁');
  await expect(page.locator('.word-count-badge .count')).toHaveText('8');
  await page.locator('.menubar .menu-item').filter({ hasText: '视图' }).hover();
  await page.getByText('字数统计窗口 (Ctrl+Shift+W)', { exact: true }).click();
  await expect(page.locator('.word-count .stat-item .value')).toHaveText(['8', '4', '0', '5', '2']);
});

test('advertised Ctrl/Cmd Shift W opens and closes character statistics', async ({ page }) => {
  await page.goto('/');
  await page.locator('textarea.editor').fill('abc');
  await page.keyboard.press('Control+Shift+w');
  await expect(page.locator('.word-count')).toBeVisible({ timeout: 1000 });
  await page.keyboard.press('Meta+Shift+w');
  await expect(page.locator('.word-count')).toBeHidden();
  await page.keyboard.press('Control+w');
  await expect(page.locator('.word-count')).toBeHidden();
  await expect(page.locator('textarea.editor')).toHaveValue('abc');
});


for (const { name, original, edited } of [
  { name: 'CRLF', original: 'first\r\nsecond', edited: 'first\r\nsecondX\r\nthird' },
  { name: 'CR', original: 'first\rsecond', edited: 'first\rsecondX\rthird' },
  { name: 'mixed', original: 'first\r\nsecond\rthird', edited: 'first\nsecond\nthirdX\nfourth' },
  { name: 'LF', original: 'first\nsecond', edited: 'first\nsecondX\nthird' },
]) {
  test(`file line endings and native undo remain consistent: ${name}`, async ({ page }) => {
    await page.goto('/');
    const editor = page.locator('textarea.editor');
    await page.getByText('文件', { exact: true }).hover();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'), page.getByText('打开 (Ctrl+O)', { exact: true }).click(),
    ]);
    await chooser.setFiles({ name: 'fixture.md', mimeType: 'text/markdown', buffer: Buffer.from(original) });
    const normalized = original.replace(/\r\n?/g, '\n');
    await expect(editor).toHaveValue(normalized);
    const wouldWarn = () => page.evaluate(() => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    });
    const downloadedText = async () => {
      const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
      return readFile(await download.path(), 'utf8');
    };
    await editor.focus();
    expect(await wouldWarn()).toBe(false);
    expect(await downloadedText()).toBe(original);
    await editor.press('Control+End');
    await page.keyboard.type('X');
    await expect(editor).toHaveValue(normalized + 'X');
    expect(await wouldWarn()).toBe(true);
    await page.keyboard.press('Control+z');
    await expect(editor).toHaveValue(normalized);
    expect(await wouldWarn()).toBe(false);
    expect(await downloadedText()).toBe(original);
    await editor.press('Control+End');
    await page.keyboard.type('X');
    await page.keyboard.press('Enter');
    await page.keyboard.type(name === 'mixed' ? 'fourth' : 'third');
    expect(await downloadedText()).toBe(edited);
    expect(await wouldWarn()).toBe(true);
  });
}

test('committed opens and new files change newline convention, cancelled opens do not', async ({ page }) => {
  await page.addInitScript(() => {
    window.confirm = () => {
      document.body.dataset.confirmCount = String(Number(document.body.dataset.confirmCount || 0) + 1);
      return document.body.dataset.allowReplace === 'yes';
    };
  });
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  const open = async (text: string) => {
    await page.getByText('文件', { exact: true }).hover();
    const [chooser] = await Promise.all([
      page.waitForEvent('filechooser'), page.getByText('打开 (Ctrl+O)', { exact: true }).click(),
    ]);
    await chooser.setFiles({ name: 'fixture.md', mimeType: 'text/markdown', buffer: Buffer.from(text) });
  };
  const save = async () => {
    await editor.focus();
    const [download] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
    return readFile(await download.path(), 'utf8');
  };
  await open('x\r\ny');
  await expect(editor).toHaveValue('x\ny');
  await editor.press('Control+End');
  await page.keyboard.type('X');
  await open('different\rcontent');
  await expect(page.locator('body')).toHaveAttribute('data-confirm-count', '1');
  await expect(editor).toHaveValue('x\nyX');
  expect(await save()).toBe('x\r\nyX');

  // Same visible text (not just the original baseline) is already persisted
  // by the selected file, and requires no replacement confirmation.
  await open('x\nyX');
  await expect.poll(() => page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  })).toBe(false);
  expect(await save()).toBe('x\nyX');
  await expect(page.locator('body')).toHaveAttribute('data-confirm-count', '1');
  await editor.press('Control+End');
  await page.keyboard.type('Z');
  expect(await save()).toBe('x\nyXZ');

  await page.evaluate(() => { document.body.dataset.allowReplace = 'yes'; });
  await editor.press('Control+n');
  await expect(editor).toHaveValue('');
  await page.keyboard.type('new');
  await page.keyboard.press('Enter');
  await page.keyboard.type('file');
  expect(await save()).toBe('new\nfile');
});

test('accepted same-text document open starts a new native undo history', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.focus();
  await page.keyboard.insertText('old');
  await editor.selectText();
  await page.keyboard.insertText('same');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'), editor.press('Control+o'),
  ]);
  await chooser.setFiles({ name: 'new.md', mimeType: 'text/plain', buffer: Buffer.from('same') });
  await expect(page).toHaveTitle('new.md - Markdown 编辑器');
  await expect(editor).toBeFocused();
  await editor.press('Control+z');
  await editor.press('Control+y');
  await editor.press('Control+Shift+z');
  await expect(editor).toHaveValue('same');
  await expect(page).toHaveTitle('new.md - Markdown 编辑器');
  await editor.press('Control+End');
  await page.keyboard.insertText('X');
  await editor.press('Control+z');
  await expect(editor).toHaveValue('same');
  await editor.selectText();
  await editor.press('Control+b');
  await expect(editor).toHaveValue('**same**');
  await expect(page.locator('.markdown-content strong')).toHaveText('same');
  await editor.press('Control+z');
  await expect(editor).toHaveValue('same');
  const [download] = await Promise.all([page.waitForEvent('download'), editor.press('Control+s')]);
  expect(download.suggestedFilename()).toBe('new.md');
  expect(await readFile(await download.path(), 'utf8')).toBe('same');
});

test('new empty document discards old undo and redo even when already empty', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.focus();
  await page.keyboard.insertText('previous draft');
  await editor.press('Control+z');
  await expect(editor).toHaveValue('');
  await editor.press('Control+n');
  await expect(editor).toBeFocused();
  await editor.press('Control+y');
  await expect(editor).toHaveValue('');
  await page.keyboard.insertText('fresh');
  await editor.press('Control+z');
  await expect(editor).toHaveValue('');
  await editor.press('Control+y');
  await expect(editor).toHaveValue('fresh');
});

test('cancelled replacement preserves the active native undo history', async ({ page }) => {
  await page.addInitScript(() => { window.confirm = () => { document.body.dataset.confirmCount = String(Number(document.body.dataset.confirmCount || 0) + 1); return false; }; });
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  await editor.focus();
  await page.keyboard.insertText('earlier');
  await editor.selectText();
  await page.keyboard.insertText('draft');
  await editor.press('Control+n');
  await expect(editor).toHaveValue('draft');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), editor.press('Control+o')]);
  await chooser.setFiles({ name: 'cancel.md', mimeType: 'text/plain', buffer: Buffer.from('other') });
  await expect(page.locator('body')).toHaveAttribute('data-confirm-count', '2');
  await expect(editor).toHaveValue('draft');
  await editor.focus();
  await editor.press('Control+z');
  await expect(editor).toHaveValue('earlier');
  await editor.press('Control+y');
  await expect(editor).toHaveValue('draft');
});

test('obsolete file load does not reset the new draft or its undo history', async ({ page }) => {
  await page.addInitScript(() => {
    const NativeReader = window.FileReader;
    window.FileReader = class extends NativeReader {
      override readAsText(blob: Blob, encoding?: string) {
        const self = this;
        (window as any).finishOldRead = () => {
          self.addEventListener('loadend', () => { document.body.dataset.readFinished = 'yes'; }, { once: true });
          NativeReader.prototype.readAsText.call(self, blob, encoding);
        };
      }
    };
  });
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), editor.press('Control+o')]);
  await chooser.setFiles({ name: 'old.md', mimeType: 'text/plain', buffer: Buffer.from('old file') });
  await page.waitForFunction(() => typeof (window as any).finishOldRead === 'function');
  await editor.press('Control+n');
  await expect(editor).toBeFocused();
  await page.keyboard.insertText('new draft');
  await page.evaluate(() => (window as any).finishOldRead());
  await expect(page.locator('body')).toHaveAttribute('data-read-finished', 'yes');
  await expect(page).toHaveTitle('* 文档.md - Markdown 编辑器');
  await expect(editor).toHaveValue('new draft');
  await editor.press('Control+z');
  await expect(editor).toHaveValue('');
  await editor.press('Control+y');
  await expect(editor).toHaveValue('new draft');
});

test('accepted same-text document resets scroll and caret in both panes', async ({ page }) => {
  await page.goto('/');
  const editor = page.locator('textarea.editor');
  const preview = page.locator('.preview');
  const text = Array.from({ length: 130 }, (_, i) => 'Paragraph ' + i + '\n\n').join('');
  await editor.fill(text);
  await editor.focus();
  await editor.press('Control+End');
  await expect.poll(() => editor.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  await expect.poll(() => preview.evaluate(el => el.scrollTop)).toBeGreaterThan(100);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), editor.press('Control+o')]);
  await chooser.setFiles({ name: 'new.md', mimeType: 'text/plain', buffer: Buffer.from(text) });
  await expect(page).toHaveTitle('new.md - Markdown 编辑器');
  await expect(editor).toBeFocused();
  await expect.poll(() => editor.evaluate(el => [(el as HTMLTextAreaElement).selectionStart, el.scrollTop])).toEqual([0, 0]);
  await expect.poll(() => preview.evaluate(el => el.scrollTop)).toBe(0);
});
