import DiffMatchPatch from 'diff-match-patch';
import type { CommentThread, ResolvedAnchor, TextQuoteAnchor } from './types.js';
import { buildPlainTextMap, plainRangeToMarkdownRange, type PlainTextMap } from './markdownMap.js';

const CONTEXT_LEN = 32;
const dmp = new DiffMatchPatch();
dmp.Match_Threshold = 0.35;
dmp.Match_Distance = 1200;

export function createTextQuoteAnchor(plainText: string, start: number, end: number): TextQuoteAnchor {
  const s = Math.max(0, Math.min(start, plainText.length));
  const e = Math.max(s, Math.min(end, plainText.length));
  const exact = plainText.slice(s, e);
  const prefix = plainText.slice(Math.max(0, s - CONTEXT_LEN), s);
  const suffix = plainText.slice(e, Math.min(plainText.length, e + CONTEXT_LEN));
  return { exact, prefix, suffix, hintOffset: s };
}

function commonSuffixScore(a: string, b: string): number {
  let i = 0;
  const max = Math.min(a.length, b.length);
  while (i < max && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
  return i;
}

function commonPrefixScore(a: string, b: string): number {
  let i = 0;
  const max = Math.min(a.length, b.length);
  while (i < max && a[i] === b[i]) i++;
  return i;
}

/**
 * Resolves a W3C text-quote anchor against the document's plain-text projection:
 * 1. Exact check at hintOffset
 * 2. Exact match disambiguated by prefix/suffix context and distance to hintOffset
 * 3. Fuzzy Bitap match via diff-match-patch near hintOffset
 * 4. Orphaned fallback preserving the original quote
 */
export function resolveAnchor(rawMarkdown: string, anchor: TextQuoteAnchor, precomputedMap?: PlainTextMap): ResolvedAnchor {
  const map = precomputedMap ?? buildPlainTextMap(rawMarkdown);
  const { plainText } = map;
  const { exact, prefix, suffix, hintOffset } = anchor;

  if (!exact) {
    return { status: 'orphaned', plainStart: -1, plainEnd: -1, markdownStart: -1, markdownEnd: -1, matchedText: '' };
  }

  // 1. Collect all exact occurrences
  const occurrences: number[] = [];
  let searchFrom = 0;
  while (searchFrom <= plainText.length - exact.length) {
    const idx = plainText.indexOf(exact, searchFrom);
    if (idx < 0) break;
    occurrences.push(idx);
    searchFrom = idx + 1;
  }

  if (occurrences.length > 0) {
    let bestIdx = occurrences[0];
    let bestScore = -Infinity;
    for (const idx of occurrences) {
      const actualPrefix = plainText.slice(Math.max(0, idx - CONTEXT_LEN), idx);
      const actualSuffix = plainText.slice(idx + exact.length, Math.min(plainText.length, idx + exact.length + CONTEXT_LEN));
      const pScore = commonSuffixScore(actualPrefix, prefix);
      const sScore = commonPrefixScore(actualSuffix, suffix);
      const distPenalty = Math.abs(idx - hintOffset) / 500;
      const score = pScore * 2 + sScore * 2 - distPenalty;
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    }
    const plainStart = bestIdx;
    const plainEnd = bestIdx + exact.length;
    const md = plainRangeToMarkdownRange(map, plainStart, plainEnd, rawMarkdown.length);
    return {
      status: 'exact',
      plainStart,
      plainEnd,
      markdownStart: md.start,
      markdownEnd: md.end,
      matchedText: exact,
    };
  }

  // 2. Fuzzy match for edited spans (Bitap pattern max length in dmp is 32 chars)
  const clampedHint = Math.max(0, Math.min(hintOffset, Math.max(0, plainText.length - 1)));
  if (exact.length <= 32 && plainText.length > 0) {
    const matchIdx = dmp.match_main(plainText, exact, clampedHint);
    if (matchIdx >= 0) {
      const plainStart = matchIdx;
      const plainEnd = Math.min(plainText.length, matchIdx + exact.length);
      const md = plainRangeToMarkdownRange(map, plainStart, plainEnd, rawMarkdown.length);
      return {
        status: 'fuzzy',
        plainStart,
        plainEnd,
        markdownStart: md.start,
        markdownEnd: md.end,
        matchedText: plainText.slice(plainStart, plainEnd),
      };
    }
  } else if (exact.length > 32 && plainText.length > 0) {
    // Match start & end 28-char probes for longer edited spans
    const startProbe = exact.slice(0, 28);
    const endProbe = exact.slice(-28);
    const startIdx = dmp.match_main(plainText, startProbe, clampedHint);
    if (startIdx >= 0) {
      const expectedEnd = Math.min(plainText.length - 1, startIdx + exact.length - 28);
      const endIdx = dmp.match_main(plainText, endProbe, Math.max(startIdx, expectedEnd));
      if (endIdx >= startIdx && endIdx - startIdx <= exact.length * 1.6 + 64) {
        const plainStart = startIdx;
        const plainEnd = Math.min(plainText.length, endIdx + endProbe.length);
        const md = plainRangeToMarkdownRange(map, plainStart, plainEnd, rawMarkdown.length);
        return {
          status: 'fuzzy',
          plainStart,
          plainEnd,
          markdownStart: md.start,
          markdownEnd: md.end,
          matchedText: plainText.slice(plainStart, plainEnd),
        };
      }
    }
  }

  // 3. Orphaned fallback — preserve original quote
  return {
    status: 'orphaned',
    plainStart: -1,
    plainEnd: -1,
    markdownStart: -1,
    markdownEnd: -1,
    matchedText: '',
  };
}

/**
 * Deterministically shifts an anchor's hintOffset through a plain-text diff
 * after an edit so disambiguation stays accurate even after major rewrites.
 */
export function shiftHintOffset(oldPlain: string, newPlain: string, oldOffset: number): number {
  if (oldPlain === newPlain) return oldOffset;
  const diffs = dmp.diff_main(oldPlain, newPlain);
  let oldPos = 0;
  let newPos = 0;
  for (const [op, text] of diffs) {
    const len = text.length;
    if (op === 0) {
      if (oldOffset >= oldPos && oldOffset <= oldPos + len) {
        return newPos + (oldOffset - oldPos);
      }
      oldPos += len;
      newPos += len;
    } else if (op === -1) {
      if (oldOffset >= oldPos && oldOffset <= oldPos + len) {
        return newPos;
      }
      oldPos += len;
    } else if (op === 1) {
      newPos += len;
    }
  }
  return Math.max(0, Math.min(newPos, newPlain.length));
}

/**
 * Produces an agent-friendly annotated Markdown view with open comment threads
 * injected inline right after their anchored text (zero offset math for agents).
 */
export function renderAnnotatedMarkdown(rawMarkdown: string, threads: CommentThread[]): string {
  const openThreads = threads.filter((t) => t.status === 'open');
  if (openThreads.length === 0) return rawMarkdown;

  const map = buildPlainTextMap(rawMarkdown);
  const anchored: Array<{ pos: number; thread: CommentThread }> = [];
  const orphaned: CommentThread[] = [];

  for (const thread of openThreads) {
    const res = thread.resolved ?? resolveAnchor(rawMarkdown, thread.anchor, map);
    if (res.status === 'orphaned' || res.markdownEnd < 0) {
      orphaned.push(thread);
    } else {
      anchored.push({ pos: res.markdownEnd, thread });
    }
  }

  const formatThreadXml = (t: CommentThread, isOrphan: boolean): string => {
    const msgs = t.messages
      .map((m) => `  <msg author="${m.author}" type="${m.authorType}" at="${m.createdAt}">${m.body}</msg>`)
      .join('\n');
    const attrs = `id="${t.id}" quote=${JSON.stringify(t.anchor.exact)}${isOrphan ? ' orphaned="true"' : ''}`;
    return `\n<comment-thread ${attrs}>\n${msgs}\n</comment-thread>\n`;
  };

  // Insert from back to front so earlier offsets stay valid
  anchored.sort((a, b) => b.pos - a.pos);
  let out = rawMarkdown;
  for (const item of anchored) {
    out = out.slice(0, item.pos) + formatThreadXml(item.thread, false) + out.slice(item.pos);
  }

  if (orphaned.length > 0) {
    out += '\n\n<!-- Open comments whose original quoted text was removed -->\n';
    for (const t of orphaned) {
      out += formatThreadXml(t, true);
    }
  }

  return out;
}
