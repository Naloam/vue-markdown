/// <reference lib="es2022.intl" />
// Count visible Unicode grapheme clusters when available (emoji modifiers,
// combining accents, and supplementary Han characters each count once).
// Older browsers fall back to Unicode code points rather than UTF-16 units.
const segmenter = typeof Intl.Segmenter === 'function'
  ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  : undefined;

export function countText(content: string) {
  // A textarea displays all CRLF/CR line endings as LF. Count what the
  // editor displays without changing the source string or saved file.
  const text = content.replace(/\r\n?/g, '\n');
  let charCount = 0;
  let charCountNoSpace = 0;
  if (/^[\x00-\x7f]*$/.test(text)) {
    charCount = text.length;
    charCountNoSpace = text.replace(/\s/g, '').length;
  } else {
    const segments = segmenter ? segmenter.segment(text) : text;
    for (const item of segments) {
      const value = typeof item === 'string' ? item : item.segment;
      charCount++;
      if (!/^\s+$/u.test(value)) charCountNoSpace++;
    }
  }
  return {
    charCount,
    charCountNoSpace,
    // Preserve the existing English-style word count.
    wordCount: text.match(/\b\w+\b/g)?.length ?? 0,
    lineCount: text.split('\n').length,
    paragraphCount: text.split(/\n\s*\n/).filter(p => p.trim().length > 0).length,
  };
}

export type TextStats = ReturnType<typeof countText>;
