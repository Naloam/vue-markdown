<template>
  <div :class="['markdown-editor', currentTheme]">
    <div class="menubar">
      <div class="menu-item" v-for="menu in menus" :key="menu.label">
        <span>{{ menu.label }}</span>
        <div class="dropdown" v-if="menu.children && menu.children.length">
          <div v-for="item in menu.children" :key="item.label" class="dropdown-item" @click="item.action && item.action()">
            {{ item.label }}
          </div>
        </div>
      </div>
    </div>
    <div class="toolbar">
      <!-- 保留原有的 FormatToolbar，便于快捷操作 -->
      <FormatToolbar ref="toolbarRef" textareaSelector=".editor" />
    </div>
    <div v-if="showFind" class="find-panel" role="search" aria-label="文档查找与替换">
      <label>查找文本
        <input ref="findInputRef" v-model="findQuery" aria-label="查找文本"
          @keydown.enter.prevent="findMatch($event.shiftKey)" />
      </label>
      <button type="button" :disabled="!matchStarts.length" @click="findMatch(true)">上一处</button>
      <button type="button" :disabled="!matchStarts.length" @click="findMatch()">下一处</button>
      <span role="status" aria-live="polite">{{ matchStarts.length }} 处匹配</span>
      <template v-if="showReplace">
        <label>替换为
          <input v-model="replaceQuery" aria-label="替换为" />
        </label>
        <button type="button" :disabled="!matchStarts.length" @click="replaceCurrent">替换当前</button>
        <button type="button" :disabled="!matchStarts.length" @click="replaceAll">全部替换</button>
      </template>
      <button type="button" @click="closeFind">关闭查找</button>
    </div>
    <div class="editor-container">
      <Sidebar 
        :is-visible="showSidebar"
        :headings="outlineHeadings"
        @navigate-heading="navigateHeading"
        @open-document="handleOpenDocument"
        @open-file="handleOpenFile"
      />
      <div class="editor-preview-wrapper">
        <textarea
          :key="documentRevision"
          v-model="markdownText" 
          class="editor" 
          :placeholder="t.placeholder"
          @scroll="handleEditorScroll"
          ref="editorRef"
        ></textarea>
        <div 
          class="preview" 
          ref="previewRef"
          @scroll="handlePreviewScroll"
        >
          <div ref="previewContentRef" class="markdown-content" v-html="renderedMarkdown"></div>
          <WordCountBadge :count="textStats.charCount" />
        </div>
      </div>
    </div>
    <WordCount 
      :stats="textStats"
      :is-visible="showWordCount"
      @close="showWordCount = false"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, nextTick, onMounted, onUnmounted, watch } from 'vue';
import FormatToolbar from './FormatToolbar.vue';
import { useMarkdownRender } from './useMarkdownRender';
import { useI18n } from './useI18n';
import { useHighlightStyle } from './useHighlightStyle';
import Sidebar from './Sidebar.vue';
import WordCount from './WordCount.vue';
import WordCountBadge from './WordCountBadge.vue';
import { countText } from './textStats';

const markdownText = ref('');
const textStats = computed(() => countText(markdownText.value));
// Textarea values and selection offsets always use LF. Keep the decoded
// original alongside its normalized baseline so native undo can return to
// a clean document without losing the original line-ending convention.
const normalizeLineEndings = (text: string) => text.replace(/\r\n?/g, '\n');
const documentBaseline = ref('');
const defaultFileName = '文档.md';
const documentName = ref(defaultFileName);
// Each accepted document owns an independent native editing history.
const documentRevision = ref(0);
const normalizedBaseline = computed(() => normalizeLineEndings(documentBaseline.value));
// A browser download may be cancelled; clicking Save is not proof of persistence.
const hasChanges = computed(() => markdownText.value !== normalizedBaseline.value);
// Keep the visible identity and download name tied to the accepted document;
// a cancelled or obsolete file read must not rename the current draft.
watch([documentName, hasChanges], ([name, dirty]) => {
  document.title = `${dirty ? '* ' : ''}${name} - Markdown 编辑器`;
}, { immediate: true });

function textForDownload(): string {
  // Preserve the exact decoded original (even mixed endings) until changed,
  // including when the user undoes edits back to the visible baseline.
  if (!hasChanges.value) return documentBaseline.value;
  const original = documentBaseline.value;
  const text = markdownText.value;
  if (original.includes('\r\n') && !/[\r\n]/.test(original.replace(/\r\n/g, ''))) {
    return text.replace(/\n/g, '\r\n');
  }
  if (original.includes('\r') && !original.includes('\n')) {
    return text.replace(/\n/g, '\r');
  }
  // Mixed, LF or new documents use LF for edited content.
  return text;
}
const confirmBeforeUnload = (event: BeforeUnloadEvent) => {
  if (!hasChanges.value) return;
  event.preventDefault();
  event.returnValue = '修改可能尚未保存';
};
watch(hasChanges, dirty => {
  if (dirty) window.addEventListener('beforeunload', confirmBeforeUnload);
  else window.removeEventListener('beforeunload', confirmBeforeUnload);
}, { flush: 'sync' });
const currentTheme = ref('light');
const editorRef = ref<HTMLTextAreaElement | null>(null);
const toolbarRef = ref<InstanceType<typeof FormatToolbar> | null>(null);
const previewRef = ref<HTMLElement | null>(null);
const syncedScrollPositions = new WeakMap<HTMLElement, number>();

// 多语言
const { t } = useI18n();

// markdown 渲染
const renderedMarkdown = useMarkdownRender(markdownText);
const previewContentRef = ref<HTMLElement | null>(null);
const headingSelector = 'h1,h2,h3,h4,h5,h6';
const outlineHeadings = ref<Array<{ index: number; level: number; text: string }>>([]);

// Derive the outline from the current sanitized preview, not from source-line
// regexes: Setext, nested headings and inline formatting then agree with the
// renderer, while fenced code does not produce phantom entries.
watch([renderedMarkdown, previewContentRef], () => {
  const elements = previewContentRef.value?.querySelectorAll<HTMLElement>(headingSelector);
  outlineHeadings.value = Array.from(elements ?? [], (element, index) => ({
    index,
    level: Number(element.tagName.slice(1)),
    text: element.textContent?.trim() || '(空标题)',
  }));
}, { flush: 'post', immediate: true });

function navigateHeading(index: number) {
  const preview = previewRef.value;
  const heading = previewContentRef.value?.querySelectorAll<HTMLElement>(headingSelector)[index];
  if (!preview || !heading) return;
  // Scope navigation to the current preview and target the exact occurrence
  // rather than trusting author-supplied IDs or duplicate heading text.
  preview.scrollTop += heading.getBoundingClientRect().top -
    preview.getBoundingClientRect().top - 12;
}

// 动态加载代码高亮样式
const { setStyle } = useHighlightStyle();
setStyle('github');

// Ignore only the scroll position we set on the other pane. A timer-based
// global lock drops genuine scroll events during fast wheel/trackpad input.
function syncScroll(source: HTMLElement, target: HTMLElement | null) {
  if (syncedScrollPositions.get(source) === source.scrollTop) return;
  syncedScrollPositions.delete(source);
  if (!target) return;

  const sourceRange = source.scrollHeight - source.clientHeight;
  const targetRange = target.scrollHeight - target.clientHeight;
  // A non-scrollable pane has no meaningful scroll ratio.
  if (sourceRange <= 0 || targetRange <= 0) return;

  const ratio = Math.max(0, Math.min(1, source.scrollTop / sourceRange));
  const previous = target.scrollTop;
  target.scrollTop = ratio * targetRange;
  if (target.scrollTop !== previous) {
    // Record the actual browser-clamped/rounded position, not our request.
    syncedScrollPositions.set(target, target.scrollTop);
  }
}

const handleEditorScroll = (e: Event) => {
  syncScroll(e.target as HTMLTextAreaElement, previewRef.value);
};

const handlePreviewScroll = (e: Event) => {
  syncScroll(e.target as HTMLElement, editorRef.value);
};

// 工具栏格式化统一调用
function handleToolbarFormat(type: string) {
  toolbarRef.value?.handleFormat(type);
}

// Literal, case-sensitive search in the editable Markdown source.
const showFind = ref(false);
const showReplace = ref(false);
const findQuery = ref('');
const replaceQuery = ref('');
const findInputRef = ref<HTMLInputElement | null>(null);
const matchStarts = computed(() => {
  const query = findQuery.value;
  if (!query) return [];
  // Textareas normalize line endings; their selection offsets refer to this text.
  const text = markdownText.value.replace(/\r\n?/g, '\n');
  const starts: number[] = [];
  for (let pos = text.indexOf(query); pos !== -1; pos = text.indexOf(query, pos + query.length)) {
    starts.push(pos);
  }
  return starts;
});

function openFind(replace = false) {
  showFind.value = true;
  showReplace.value = replace;
  void nextTick(() => {
    findInputRef.value?.focus();
    findInputRef.value?.select();
  });
}

function closeFind() {
  showFind.value = false;
  showReplace.value = false;
  editorRef.value?.focus();
}

// setSelectionRange does not scroll a textarea to its selected text in Chromium.
// Measure the matching line with an invisible, text-only mirror of its wrapping.
function revealMatch(editor: HTMLTextAreaElement, start: number, end: number) {
  const mirror = document.createElement('div');
  const style = getComputedStyle(editor);
  Object.assign(mirror.style, {
    position: 'fixed', left: '-100000px', top: '0', visibility: 'hidden',
    pointerEvents: 'none', width: `${editor.clientWidth}px`, boxSizing: 'border-box',
    whiteSpace: 'pre-wrap', overflowWrap: 'break-word', padding: style.padding,
    font: style.font, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
    wordSpacing: style.wordSpacing, tabSize: style.tabSize, direction: style.direction,
  });
  mirror.setAttribute('aria-hidden', 'true');
  const marker = document.createElement('span');
  marker.textContent = editor.value.slice(start, end);
  mirror.append(document.createTextNode(editor.value.slice(0, start)), marker,
    document.createTextNode(editor.value.slice(end)));
  document.body.append(mirror);
  try {
    const offset = marker.getBoundingClientRect().top - mirror.getBoundingClientRect().top;
    if (offset < editor.scrollTop || offset + marker.getBoundingClientRect().height > editor.scrollTop + editor.clientHeight) {
      editor.scrollTop = Math.max(0, offset - editor.clientHeight / 2);
    }
  } finally {
    mirror.remove();
  }
}

function findMatch(previous = false) {
  const editor = editorRef.value;
  const starts = matchStarts.value;
  if (!editor || !starts.length) return;
  const start = previous
    ? [...starts].reverse().find(pos => pos < editor.selectionStart) ?? starts[starts.length - 1]!
    : starts.find(pos => pos >= editor.selectionEnd) ?? starts[0]!;
  editor.focus();
  editor.setSelectionRange(start, start + findQuery.value.length);
  revealMatch(editor, start, start + findQuery.value.length);
}

function editSelection(editor: HTMLTextAreaElement, start: number, end: number, replacement: string) {
  const original = editor.value;
  const expected = original.slice(0, start) + replacement + original.slice(end);
  if (original === expected) return;
  editor.focus();
  editor.setSelectionRange(start, end);
  // A native edit transaction preserves Ctrl+Z/redo in supported renderers.
  if (replacement) document.execCommand('insertText', false, replacement);
  else document.execCommand('delete');
  if (editor.value === original) {
    editor.setRangeText(replacement, start, end, 'end');
  }
  markdownText.value = editor.value;
  editor.setSelectionRange(start + replacement.length, start + replacement.length);
}

function replaceCurrent() {
  const editor = editorRef.value;
  if (!editor || !findQuery.value) return;
  if (!matchStarts.value.includes(editor.selectionStart) ||
      editor.value.slice(editor.selectionStart, editor.selectionEnd) !== findQuery.value) {
    findMatch();
    return;
  }
  editSelection(editor, editor.selectionStart, editor.selectionEnd, replaceQuery.value);
}

function replaceAll() {
  const editor = editorRef.value;
  if (!editor || !findQuery.value || !matchStarts.value.length) return;
  // Split/join is literal: '$&' and other replacement tokens remain text.
  const replacement = editor.value.split(findQuery.value).join(replaceQuery.value);
  editSelection(editor, 0, editor.value.length, replacement);
}

// 文件操作相关函数
let fileReadSequence = 0;
function acceptDocument(name: string, content: string) {
  documentBaseline.value = content;
  documentName.value = name;
  markdownText.value = normalizeLineEndings(content);
  const revision = ++documentRevision.value;
  void nextTick(() => {
    if (documentRevision.value !== revision) return;
    const preview = previewRef.value;
    if (preview) {
      preview.scrollTop = 0;
      syncedScrollPositions.delete(preview);
    }
    // Replacing the textarea clears native undo even for identical visible
    // content; keep subsequent keyboard operations in the new editor.
    const editor = editorRef.value;
    if (editor) {
      editor.focus({ preventScroll: true });
      editor.setSelectionRange(0, 0);
      editor.scrollTop = 0;
    }
  });
}
const handleNewFile = () => {
  if (hasChanges.value && !confirm('当前文档有修改，可能尚未保存。是否确定新建？')) {
    return;
  }
  fileReadSequence++;
  acceptDocument(defaultFileName, '');
};

const handleOpenFile = () => {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = '.md,.markdown,.txt';
  
  input.onchange = (e) => {
    const file = (e.target as HTMLInputElement).files?.[0];
    if (!file) return;
    
    const readSequence = ++fileReadSequence;
    const reader = new FileReader();
    reader.onload = (e) => {
      if (readSequence !== fileReadSequence) return;
      const content = e.target?.result;
      if (typeof content !== 'string') return;
      const normalized = normalizeLineEndings(content);
      if (hasChanges.value && markdownText.value !== normalized &&
          !confirm('当前文档有修改，可能尚未保存。是否确定打开新文件并替换？')) return;
      acceptDocument(file.name || defaultFileName, content);
    };
    reader.readAsText(file);
  };
  
  input.click();
};

const handleSaveFile = () => {
  const blob = new Blob([textForDownload()], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = documentName.value;
  a.click();
  URL.revokeObjectURL(url);
};

// Print the existing sanitized preview, not a new document built from HTML.
const handleExportPDF = () => {
  window.print();
};

// 侧边栏控制
const showSidebar = ref(true);

// 处理文档打开
const handleOpenDocument = (doc: any) => {
  // TODO: 实现文档打开逻辑
  console.log('Opening document:', doc);
};

// 字数统计控制
const showWordCount = ref(false);

// 添加键盘事件处理函数
const handleKeyDown = (e: KeyboardEvent) => {
  if (e.key === 'Escape' && showFind.value) {
    e.preventDefault();
    closeFind();
    return;
  }
  // Leave normal text input shortcuts alone while editing a search field.
  if (e.target instanceof HTMLElement && e.target.closest('.find-panel') &&
      !((e.ctrlKey || e.metaKey) && ['f', 'h'].includes(e.key.toLowerCase()))) return;
  // 检查是否按下了 Ctrl/Cmd 键
  const isCtrl = e.ctrlKey || e.metaKey;
  
  if (isCtrl) {
    switch (e.key.toLowerCase()) {
      // 文件操作
      case 'n':
        e.preventDefault();
        handleNewFile();
        break;
      case 'o':
        e.preventDefault();
        handleOpenFile();
        break;
      case 's':
        e.preventDefault();
        handleSaveFile();
        break;
      case 'p':
        e.preventDefault();
        handleExportPDF();
        break;
      
      // 编辑操作
      case 'z':
        e.preventDefault();
        if (e.shiftKey) {
          document.execCommand('redo');
        } else {
          document.execCommand('undo');
        }
        break;
      case 'y':
        e.preventDefault();
        document.execCommand('redo');
        break;
      case 'x':
        e.preventDefault();
        document.execCommand('cut');
        break;
      case 'c':
        e.preventDefault();
        document.execCommand('copy');
        break;
      case 'v':
        // Clipboard paste is a native user gesture. Programmatic execCommand
        // paste is blocked in ordinary browsers and sandboxed renderers.
        break;
      case 'f':
        e.preventDefault();
        openFind();
        break;
      case 'h':
        e.preventDefault();
        openFind(true);
        break;
      
      case 'w':
        if (e.shiftKey) {
          e.preventDefault();
          showWordCount.value = !showWordCount.value;
        }
        break;
      // 格式操作
      case 'b':
        e.preventDefault();
        handleToolbarFormat('bold');
        break;
      case 'i':
        e.preventDefault();
        handleToolbarFormat('italic');
        break;
      case 'u':
        e.preventDefault();
        handleToolbarFormat('underline');
        break;
    }
  }
};

// 组件挂载时添加事件监听
onMounted(() => {
  document.addEventListener('keydown', handleKeyDown);
});

// 组件卸载时移除事件监听
onUnmounted(() => {
  document.removeEventListener('keydown', handleKeyDown);
  window.removeEventListener('beforeunload', confirmBeforeUnload);
});

// 更新快捷键说明的文本
const shortcutHelpText = `常用快捷键：
文件操作：
Ctrl+N - 新建
Ctrl+O - 打开
Ctrl+S - 保存
Ctrl+P - 导出PDF

编辑操作：
Ctrl+Z - 撤销
Ctrl+Y - 重做
Ctrl+X - 剪切
Ctrl+C - 复制
Ctrl+V - 粘贴
Ctrl+F - 查找
Ctrl+H - 替换

格式操作：
Ctrl+B - 加粗
Ctrl+I - 斜体
Ctrl+U - 下划线
Ctrl+1/2/3 - 标题
Ctrl+Q - 引用
Ctrl+L - 链接
Ctrl+反引号 - 行内代码
Ctrl+Shift+反引号 - 代码块

视图操作：
Ctrl+Shift+S - 显示/隐藏侧边栏
Ctrl+Shift+W - 字数统计
Ctrl+Shift+M - 分栏模式

主题切换：
Ctrl+Shift+L - 明亮主题
Ctrl+Shift+D - 暗黑主题
Ctrl+Shift+B - 蓝色主题`;

// 更新菜单栏结构
const menus = [
  {
    label: '文件',
    children: [
      { label: '新建 (Ctrl+N)', action: handleNewFile },
      { label: '打开 (Ctrl+O)', action: handleOpenFile },
      { label: '保存 (Ctrl+S)', action: handleSaveFile },
      { label: '导出PDF (Ctrl+P)', action: handleExportPDF },
    ]
  },
  {
    label: '编辑',
    children: [
      { label: '撤销 (Ctrl+Z)', action: () => document.execCommand('undo') },
      { label: '重做 (Ctrl+Y)', action: () => document.execCommand('redo') },
      { label: '剪切 (Ctrl+X)', action: () => document.execCommand('cut') },
      { label: '复制 (Ctrl+C)', action: () => document.execCommand('copy') },
      { label: '粘贴 (Ctrl+V)', action: () => document.execCommand('paste') },
      { label: '查找 (Ctrl+F)', action: () => openFind() },
      { label: '替换 (Ctrl+H)', action: () => openFind(true) },
    ]
  },
  {
    label: '段落',
    children: [
      { label: '一级标题 (Ctrl+1)', action: () => handleToolbarFormat('h1') },
      { label: '二级标题 (Ctrl+2)', action: () => handleToolbarFormat('h2') },
      { label: '三级标题 (Ctrl+3)', action: () => handleToolbarFormat('h3') },
      { label: '引用 (Ctrl+Q)', action: () => handleToolbarFormat('quote') },
      { label: '无序列表 (Ctrl+U)', action: () => handleToolbarFormat('ul') },
      { label: '有序列表 (Ctrl+O)', action: () => handleToolbarFormat('ol') },
      { label: '表格 (Ctrl+T)', action: () => handleToolbarFormat('table') },
      { label: '自定义表格 (Ctrl+Shift+T)', action: () => handleToolbarFormat('table-adv') },
      { label: '分组/分块 (Ctrl+G)', action: () => handleToolbarFormat('group') }
    ]
  },
  {
    label: '格式',
    children: [
      { label: '加粗 (Ctrl+B)', action: () => handleToolbarFormat('bold') },
      { label: '斜体 (Ctrl+I)', action: () => handleToolbarFormat('italic') },
      { label: '下划线 (Ctrl+U)', action: () => handleToolbarFormat('underline') },
      { label: '高亮', action: () => handleToolbarFormat('highlight') },
      { label: '删除线 (Ctrl+D)', action: () => handleToolbarFormat('strikethrough') },
      { label: '上标 (Ctrl+Shift+U)', action: () => handleToolbarFormat('sup') },
      { label: '下标 (Ctrl+Shift+D)', action: () => handleToolbarFormat('sub') },
      { label: '注释 (Ctrl+Shift+C)', action: () => handleToolbarFormat('comment') },
      { label: '行内代码 (Ctrl+`', action: () => handleToolbarFormat('inline-code') },
      { label: '代码块 (Ctrl+Shift+`', action: () => handleToolbarFormat('code-block') },
      { label: '公式 (Ctrl+M)', action: () => handleToolbarFormat('math') },
      { label: '链接 (Ctrl+L)', action: () => handleToolbarFormat('link') },
      { label: '图片 (Ctrl+Shift+I)', action: () => handleToolbarFormat('image') },
    ]
  },
  {
    label: '视图',
    children: [
      { label: '显示/隐藏侧边栏 (Ctrl+Shift+S)', action: () => { showSidebar.value = !showSidebar.value; } },
      { label: '字数统计窗口 (Ctrl+Shift+W)', action: () => { showWordCount.value = !showWordCount.value; } },
      { label: '同步滚动 (Ctrl+Shift+Y)', action: () => { alert('同步滚动已自动启用'); } },
      { label: '实时预览 (Ctrl+Shift+P)', action: () => { alert('实时预览已自动启用'); } },
      { label: '分栏模式 (Ctrl+Shift+M)', action: () => { alert('分栏模式已启用'); } },
    ]
  },
  {
    label: '主题',
    children: [
      { label: '明亮 (Ctrl+Shift+L)', action: () => { currentTheme.value = 'light'; } },
      { label: '暗黑 (Ctrl+Shift+D)', action: () => { currentTheme.value = 'dark'; } },
      { label: '蓝色 (Ctrl+Shift+B)', action: () => { currentTheme.value = 'blue'; } },
      { label: '自定义 (Ctrl+Shift+C)', action: () => { alert('请用右上角调色盘自定义主题'); } },
      { label: '代码高亮风格 (Ctrl+Shift+H)', action: () => showStylePanel() },
      { label: '多语言 (Ctrl+Shift+N)', action: () => showLangPanel() },
    ]
  },
  {
    label: '帮助',
    children: [
      { label: '快捷键说明 (F1)', action: () => { alert(shortcutHelpText); } },
      { label: '关于', action: () => { alert('Markdown 编辑器\nvue练手\n作者：che1sy'); } },
    ]
  },
];

// 菜单栏相关弹窗控制
const showStylePanel = () => {
  // 触发 MarkdownStyleSwitcher 面板弹出
  const el = document.querySelector('.md-style-switcher .icon') as HTMLElement;
  if (el) el.click();
};
const showLangPanel = () => {
  const el = document.querySelector('.lang-switcher .icon') as HTMLElement;
  if (el) el.click();
};
</script>

<style scoped>
.menubar {
  display: flex;
  align-items: center;
  height: 38px;
  background: var(--toolbar-bg, #f5f5f5);
  border-bottom: 1px solid var(--border-color, #e0e0e0);
  user-select: none;
  z-index: 200;
}
.menu-item {
  position: relative;
  padding: 0 18px;
  font-size: 15px;
  line-height: 38px;
  cursor: pointer;
  color: var(--menu-text, #333);
}
.menu-item:hover {
  background: var(--menu-hover, #f0f0f0);
}
.menu-item:hover .dropdown {
  display: block;
}
.dropdown {
  display: none;
  position: absolute;
  top: 38px;
  left: 0;
  min-width: 120px;
  background: var(--dropdown-bg, #fff);
  border: 1px solid var(--border-color, #e0e0e0);
  border-radius: 6px;
  box-shadow: 0 2px 8px rgba(0,0,0,0.08);
  z-index: 210;
}
.dropdown-item {
  padding: 8px 18px;
  font-size: 14px;
  color: var(--dropdown-text, #333);
  cursor: pointer;
  transition: background 0.2s;
}
.dropdown-item:hover {
  background: var(--dropdown-hover, #f0f0f0);
}
.markdown-editor {
  display: flex;
  flex-direction: column;
  height: 80vh;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
  overflow: hidden;
  background: var(--bg);
  color: var(--text);
  transition: background 0.3s, color 0.3s;
  position: relative;
}
.toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 16px;
  background: var(--toolbar-bg, #f5f5f5);
  border-bottom: 1px solid var(--border-color, #e0e0e0);
  position: sticky;
  top: 0;
  z-index: 100;
}
.find-panel {
  flex: none;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  padding: 8px 16px;
  background: var(--toolbar-bg, #f5f5f5);
  color: var(--menu-text, #333);
  border-bottom: 1px solid var(--border-color, #e0e0e0);
}
.find-panel + .editor-container { flex: 1; min-height: 0; }
.find-panel label { display: flex; align-items: center; gap: 6px; }
.find-panel input, .find-panel button {
  border: 1px solid var(--border-color, #bdbdbd);
  border-radius: 4px;
  padding: 5px 8px;
  color: inherit;
  background: var(--dropdown-bg, #fff);
}
.find-panel input { max-width: 160px; min-width: 80px; }
.find-panel button:disabled { opacity: 0.5; cursor: not-allowed; }
.toolbar-icons {
  display: flex;
  align-items: center;
  gap: 12px;
}
.color-icon {
  cursor: pointer;
  font-size: 20px;
  margin: 0 8px;
}
.color-panel {
  position: absolute;
  top: 40px;
  left: 0;
  background: #fff;
  border: 1px solid #e0e0e0;
  border-radius: 8px;
  box-shadow: 0 2px 8px rgba(0,0,0,0.08);
  padding: 16px;
  z-index: 110;
  min-width: 220px;
}
.color-row {
  display: flex;
  align-items: center;
  margin-bottom: 8px;
  gap: 8px;
}
.color-row label {
  width: 90px;
  font-size: 14px;
}
.color-panel button {
  margin-top: 8px;
  width: 100%;
  padding: 6px 0;
  background: #646cff;
  color: #fff;
  border: none;
  border-radius: 4px;
  cursor: pointer;
}
.editor-preview-wrapper {
  display: flex;
  flex: 1;
  height: calc(100% - 48px);
  min-width: 800px;
}
.markdown-editor .editor {
  width: 50%;
  min-width: 320px;
  height: 100%;
  padding: 16px;
  border: none;
  outline: none;
  font-size: 16px;
  font-family: 'Fira Mono', 'Consolas', monospace;
  resize: none;
  background: var(--editor-bg);
  color: var(--editor-text);
  transition: background 0.3s, color 0.3s;
  overflow-y: auto;
  box-sizing: border-box;
}
.markdown-editor .preview {
  flex: 1;
  padding: 20px;
  overflow-y: auto;
  background: var(--preview-bg, #fff);
  color: var(--preview-color, #333);
  position: relative;
}
.markdown-editor .preview pre {
  background: #23272e;
  color: #f8f8f2;
  border-radius: 8px;
  padding: 1.1em 1.4em;
  overflow-x: auto;
  margin: 1.5em 0;
  font-size: 1em;
  font-family: 'Fira Mono', 'Consolas', 'Menlo', monospace;
  position: relative;
  box-shadow: 0 4px 16px rgba(0,0,0,0.10);
  border: 2px solid #353f6f;
}
.markdown-editor .preview pre code {
  background: none;
  color: inherit;
  padding: 0;
  font-size: 1em;
  font-family: inherit;
  /* highlight.js 代码高亮样式会自动覆盖这里的颜色 */
}
.markdown-editor .preview code {
  background: #f6f8fa;
  color: #e96900;
  font-size: 0.97em;
  border-radius: 4px;
  padding: 0.1em 0.4em;
  font-family: 'Fira Mono', 'Consolas', 'Menlo', monospace;
}
/* 明亮主题 */
.light {
  --bg: #fafbfc;
  --text: #222;
  --toolbar-bg: #f5f5f5;
  --editor-bg: #fff;
  --editor-text: #222;
  --preview-bg: #fafbfc;
  --preview-text: #222;
  --menu-text: #333;
  --menu-hover: #f0f0f0;
  --dropdown-bg: #fff;
  --dropdown-text: #333;
  --dropdown-hover: #f0f0f0;
  --border-color: #e0e0e0;
}
/* 暗黑主题 */
.dark {
  --bg: #23272e;
  --text: #f5f5f5;
  --toolbar-bg: #1a1a1a;
  --editor-bg: #181a1b;
  --editor-text: #f5f5f5;
  --preview-bg: #23272e;
  --preview-text: #f5f5f5;
  --menu-text: #ffffff;
  --menu-hover: #2a2a2a;
  --dropdown-bg: #2a2a2a;
  --dropdown-text: #ffffff;
  --dropdown-hover: #3a3a3a;
  --border-color: #333;
  --preview-bg: #1a1a1a;
  --preview-color: #e0e0e0;
}
/* 蓝色主题 */
.blue {
  --bg: #e3f0ff;
  --text: #1a237e;
  --toolbar-bg: #bbdefb;
  --editor-bg: #e3f2fd;
  --editor-text: #1a237e;
  --preview-bg: #e3f0ff;
  --preview-text: #1a237e;
  --menu-text: #1a237e;
  --menu-hover: #e3f2fd;
  --dropdown-bg: #e3f2fd;
  --dropdown-text: #1a237e;
  --dropdown-hover: #bbdefb;
  --border-color: #90caf9;
}
</style>
