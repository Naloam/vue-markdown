import { computed, type Ref } from 'vue';
import { Marked } from 'marked';
import hljs from 'highlight.js';
import markedKatex from 'marked-katex-extension';
import DOMPurify from 'dompurify';

// Parse math as Markdown tokens rather than replacing dollar signs in the
// rendered HTML. Code spans/fences and escaped dollar signs stay literal.
const markdown = new Marked({ gfm: true, breaks: false });
markdown.use(markedKatex({
  throwOnError: false,
  trust: false,
  maxExpand: 1000,
  maxSize: 20,
  // Native MathML works in the application's Chromium renderer without
  // accepting arbitrary inline CSS or SVG from an untrusted document.
  output: 'mathml',
  nonStandard: true,
}));

markdown.use({
  renderer: {
    code({ text, lang }) {
      const candidate = (lang || '').trim().split(/\s+/, 1)[0] || '';
      const language = /^[\w+-]+$/.test(candidate) && hljs.getLanguage(candidate)
        ? candidate : 'plaintext';
      const highlighted = hljs.highlight(text, { language }).value;
      const numberedLines = highlighted.split('\n')
        .map(line => `<span class="hljs-line">${line}</span>`).join('\n');
      return `<pre data-lang="${language}" class="hljs-line-numbers"><code class="hljs language-${language}">${numberedLines}</code></pre>\n`;
    },
  },
});

// Keep formatting and disabled GFM task checkboxes; remove active controls,
// arbitrary CSS, SVG, and potentially local-file or executable URLs.
DOMPurify.addHook('afterSanitizeAttributes', node => {
  if (node.nodeName === 'INPUT') {
    if (node.getAttribute('type') !== 'checkbox' || !node.hasAttribute('disabled')) {
      node.remove();
    }
  }
  if (node.nodeName === 'IMG') {
    const src = node.getAttribute('src');
    if (src && !/^https?:\/\//i.test(src) &&
        !/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(src)) {
      node.removeAttribute('src');
    }
  }
});

export function renderMarkdown(source: string): string {
  try {
    const rendered = markdown.parse(source, { async: false })
      .replace(/<!--table-style:(normal|striped|borderless)-->\s*<table>/g,
        '<table class="md-$1">');

    // The single sanitization boundary is shared by preview and print.
    return DOMPurify.sanitize(rendered, {
      USE_PROFILES: { html: true, mathMl: true },
      FORBID_TAGS: ['style', 'form', 'button', 'select', 'textarea', 'iframe',
        'object', 'embed', 'base', 'meta', 'link', 'audio', 'video', 'source',
        'track', 'template'],
      FORBID_ATTR: ['style', 'srcset', 'ping', 'autofocus', 'contenteditable',
        'form', 'formaction', 'xlink:href'],
      ALLOW_DATA_ATTR: false,
      ADD_ATTR: ['data-lang'],
    });
  } catch (error) {
    console.error('Markdown render error:', error);
    return '<p>Markdown 渲染出错</p>';
  }
}

export function useMarkdownRender(markdownText: Ref<string>) {
  return computed(() => renderMarkdown(markdownText.value));
}
