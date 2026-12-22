import { marked } from 'marked';
import type { Node as PmNode } from '@tiptap/pm/model';

marked.setOptions({ gfm: true, breaks: false });

export function markdownToHtml(md: string): string {
  return marked.parse(md, { async: false }) as string;
}

function serializeInline(node: PmNode): string {
  let out = '';
  node.forEach((child) => {
    if (child.isText) {
      let text = child.text || '';
      const marks = child.marks;
      const hasCode = marks.some((m) => m.type.name === 'code');
      if (hasCode) {
        const fence = text.includes('`') ? '``' : '`';
        out += `${fence}${text}${fence}`;
        return;
      }
      for (const mark of marks) {
        if (mark.type.name === 'bold') text = `**${text}**`;
        else if (mark.type.name === 'italic') text = `*${text}*`;
        else if (mark.type.name === 'strike') text = `~~${text}~~`;
        else if (mark.type.name === 'link') text = `[${text}](${mark.attrs.href || ''})`;
      }
      out += text;
    } else if (child.type.name === 'hardBreak') {
      out += '  \n';
    }
  });
  return out;
}

function serializeList(listNode: PmNode, indent: string, ordered: boolean): string {
  const lines: string[] = [];
  let idx = Number(listNode.attrs?.start || 1);
  listNode.forEach((item) => {
    const bullet = ordered ? `${idx++}. ` : '- ';
    const itemLines: string[] = [];
    item.forEach((child, _off, childIndex) => {
      if (child.type.name === 'paragraph') {
        const text = serializeInline(child);
        itemLines.push(childIndex === 0 ? `${indent}${bullet}${text}` : `${indent}  ${text}`);
      } else if (child.type.name === 'bulletList') {
        itemLines.push(serializeList(child, `${indent}  `, false));
      } else if (child.type.name === 'orderedList') {
        itemLines.push(serializeList(child, `${indent}  `, true));
      } else {
        itemLines.push(`${indent}  ${serializeBlock(child)}`);
      }
    });
    lines.push(itemLines.join('\n'));
  });
  return lines.join('\n');
}

function serializeTable(tableNode: PmNode): string {
  const rows: string[][] = [];
  tableNode.forEach((row) => {
    const cells: string[] = [];
    row.forEach((cell) => {
      const parts: string[] = [];
      cell.forEach((p) => parts.push(serializeInline(p)));
      cells.push(parts.join(' ').replace(/\|/g, '\\|').trim());
    });
    rows.push(cells);
  });
  if (rows.length === 0) return '';
  const colCount = Math.max(...rows.map((r) => r.length));
  const padRow = (r: string[]) => {
    const padded = [...r];
    while (padded.length < colCount) padded.push('');
    return `| ${padded.join(' | ')} |`;
  };
  const header = padRow(rows[0]);
  const sep = `| ${Array(colCount).fill('---').join(' | ')} |`;
  const body = rows.slice(1).map(padRow);
  return [header, sep, ...body].join('\n');
}

function serializeBlock(node: PmNode): string {
  switch (node.type.name) {
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level || 1)));
      return `${'#'.repeat(level)} ${serializeInline(node)}`;
    }
    case 'paragraph':
      return serializeInline(node);
    case 'blockquote': {
      const inner: string[] = [];
      node.forEach((child) => inner.push(serializeBlock(child)));
      return inner
        .join('\n\n')
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n');
    }
    case 'codeBlock': {
      const lang = String(node.attrs?.language || '').trim();
      const text = node.textContent;
      return `\`\`\`${lang}\n${text}\n\`\`\``;
    }
    case 'bulletList':
      return serializeList(node, '', false);
    case 'orderedList':
      return serializeList(node, '', true);
    case 'horizontalRule':
      return '---';
    case 'table':
      return serializeTable(node);
    default:
      return node.textContent;
  }
}

export function prosemirrorToMarkdown(doc: PmNode): string {
  const blocks: string[] = [];
  doc.forEach((node) => {
    blocks.push(serializeBlock(node));
  });
  return `${blocks.join('\n\n')}\n`;
}

/**
 * Extracts plain text from a ProseMirror document along with a 1:1 mapping from
 * each plain-text character index to its exact ProseMirror document position.
 * Used to place zero-reflow Decoration.inline highlights accurately.
 */
export function buildProseMirrorTextIndex(doc: PmNode): { plainText: string; pmPositions: number[] } {
  const chars: string[] = [];
  const positions: number[] = [];

  const pushSep = () => {
    if (chars.length === 0 || chars[chars.length - 1] === '\n') return;
    chars.push('\n');
    positions.push(-1);
  };

  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      for (let i = 0; i < node.text.length; i++) {
        chars.push(node.text[i]);
        positions.push(pos + i);
      }
      return false;
    }
    if (node.type.name === 'hardBreak') {
      pushSep();
      return false;
    }
    if (node.isBlock && node.type.name !== 'doc') {
      pushSep();
    }
    return true;
  });

  while (chars.length > 0 && positions[chars.length - 1] === -1) {
    chars.pop();
    positions.pop();
  }

  return { plainText: chars.join(''), pmPositions: positions };
}
