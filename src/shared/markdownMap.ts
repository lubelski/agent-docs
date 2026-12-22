import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';

export interface PlainTextMap {
  plainText: string;
  /** For each character index i in plainText, markdownOffsets[i] is its character offset in rawMarkdown (or -1 for synthetic separator). */
  markdownOffsets: number[];
}

interface AstNode {
  type: string;
  value?: string;
  children?: AstNode[];
  position?: {
    start?: { offset?: number };
    end?: { offset?: number };
  };
}

const BLOCK_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'code',
  'listItem',
  'tableRow',
  'thematicBreak',
]);

const parser = unified().use(remarkParse).use(remarkGfm);

/**
 * Projects raw Markdown into a rendered plain-text stream with a 1:1 character
 * source map back to raw Markdown offsets. Keeps comments anchored cleanly even
 * when inline syntax (**bold**, [link](url), `code`) changes.
 */
export function buildPlainTextMap(rawMarkdown: string): PlainTextMap {
  const tree = parser.parse(rawMarkdown) as unknown as AstNode;
  const chars: string[] = [];
  const offsets: number[] = [];

  const pushSeparator = (sep: string) => {
    if (chars.length === 0) return;
    if (chars[chars.length - 1] === '\n') return;
    for (let i = 0; i < sep.length; i++) {
      chars.push(sep[i]);
      offsets.push(-1);
    }
  };

  const pushRawSlice = (text: string, startOffset: number) => {
    for (let i = 0; i < text.length; i++) {
      chars.push(text[i]);
      offsets.push(startOffset >= 0 ? startOffset + i : -1);
    }
  };

  function walk(node: AstNode) {
    if (node.type === 'text' && typeof node.value === 'string') {
      const start = node.position?.start?.offset ?? -1;
      const end = node.position?.end?.offset ?? -1;
      // Fast path when raw slice matches value verbatim (most text nodes)
      if (start >= 0 && end >= start && rawMarkdown.slice(start, end) === node.value) {
        pushRawSlice(node.value, start);
      } else if (start >= 0 && end >= start) {
        // Escaped chars or entities: map proportionally within the raw span
        const span = Math.max(1, end - start);
        for (let i = 0; i < node.value.length; i++) {
          chars.push(node.value[i]);
          offsets.push(start + Math.min(span - 1, Math.floor((i * span) / node.value.length)));
        }
      } else {
        pushRawSlice(node.value, -1);
      }
      return;
    }

    if (node.type === 'inlineCode' && typeof node.value === 'string') {
      const start = node.position?.start?.offset ?? -1;
      const end = node.position?.end?.offset ?? -1;
      if (start >= 0 && end >= start) {
        const raw = rawMarkdown.slice(start, end);
        const idx = raw.indexOf(node.value);
        pushRawSlice(node.value, idx >= 0 ? start + idx : start);
      } else {
        pushRawSlice(node.value, -1);
      }
      return;
    }

    if (node.type === 'code' && typeof node.value === 'string') {
      pushSeparator('\n');
      const start = node.position?.start?.offset ?? -1;
      const end = node.position?.end?.offset ?? -1;
      if (start >= 0 && end >= start) {
        const raw = rawMarkdown.slice(start, end);
        const idx = raw.indexOf(node.value);
        pushRawSlice(node.value, idx >= 0 ? start + idx : start);
      } else {
        pushRawSlice(node.value, -1);
      }
      pushSeparator('\n');
      return;
    }

    if (node.type === 'break') {
      pushSeparator('\n');
      return;
    }

    if (node.type === 'tableCell' && node.children) {
      for (const child of node.children) walk(child);
      chars.push(' ');
      offsets.push(-1);
      return;
    }

    if (node.children) {
      const isBlock = BLOCK_TYPES.has(node.type);
      if (isBlock) pushSeparator('\n');
      for (const child of node.children) walk(child);
      if (isBlock) pushSeparator('\n');
    }
  }

  walk(tree);

  // Trim trailing synthetic newline
  while (chars.length > 0 && offsets[chars.length - 1] === -1 && (chars[chars.length - 1] === '\n' || chars[chars.length - 1] === ' ')) {
    chars.pop();
    offsets.pop();
  }

  return {
    plainText: chars.join(''),
    markdownOffsets: offsets,
  };
}

/**
 * Converts a [plainStart, plainEnd) span in plainText into a [mdStart, mdEnd)
 * character range in rawMarkdown.
 */
export function plainRangeToMarkdownRange(
  map: PlainTextMap,
  plainStart: number,
  plainEnd: number,
  rawLength: number,
): { start: number; end: number } {
  const clampedStart = Math.max(0, Math.min(plainStart, map.markdownOffsets.length));
  const clampedEnd = Math.max(clampedStart, Math.min(plainEnd, map.markdownOffsets.length));

  let mdStart = -1;
  for (let i = clampedStart; i < clampedEnd; i++) {
    if (map.markdownOffsets[i] >= 0) {
      mdStart = map.markdownOffsets[i];
      break;
    }
  }

  let mdEnd = -1;
  for (let i = clampedEnd - 1; i >= clampedStart; i--) {
    if (map.markdownOffsets[i] >= 0) {
      mdEnd = map.markdownOffsets[i] + 1;
      break;
    }
  }

  if (mdStart < 0 || mdEnd < 0) {
    // Fallback to nearest valid offset
    for (let i = clampedStart; i < map.markdownOffsets.length; i++) {
      if (map.markdownOffsets[i] >= 0) {
        mdStart = map.markdownOffsets[i];
        mdEnd = Math.min(rawLength, mdStart + 1);
        break;
      }
    }
  }

  if (mdStart < 0) return { start: 0, end: 0 };
  return {
    start: Math.max(0, Math.min(mdStart, rawLength)),
    end: Math.max(mdStart, Math.min(mdEnd, rawLength)),
  };
}

/**
 * Converts a raw Markdown selection [mdStart, mdEnd) into a [plainStart, plainEnd)
 * span in plainText so selections made in raw Markdown mode anchor identically.
 */
export function markdownRangeToPlainRange(
  map: PlainTextMap,
  mdStart: number,
  mdEnd: number,
): { start: number; end: number } {
  let plainStart = -1;
  let plainEnd = -1;
  for (let i = 0; i < map.markdownOffsets.length; i++) {
    const off = map.markdownOffsets[i];
    if (off < 0) continue;
    if (off >= mdStart && off < mdEnd) {
      if (plainStart < 0) plainStart = i;
      plainEnd = i + 1;
    }
  }
  if (plainStart < 0) {
    // Find nearest character at or after mdStart
    for (let i = 0; i < map.markdownOffsets.length; i++) {
      if (map.markdownOffsets[i] >= mdStart) {
        plainStart = i;
        plainEnd = Math.min(map.plainText.length, i + 1);
        break;
      }
    }
  }
  if (plainStart < 0) return { start: 0, end: 0 };
  return { start: plainStart, end: Math.max(plainStart, plainEnd) };
}
