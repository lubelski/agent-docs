import { describe, expect, it } from 'vitest';
import { buildPlainTextMap, markdownRangeToPlainRange, plainRangeToMarkdownRange } from '../src/shared/markdownMap.js';
import { createTextQuoteAnchor, renderAnnotatedMarkdown, resolveAnchor, shiftHintOffset } from '../src/shared/anchor.js';
import type { CommentThread } from '../src/shared/types.js';

describe('markdownMap & text-quote anchoring', () => {
  const sampleMd = [
    '# Deployment Plan',
    '',
    'Use **SQLite** in WAL mode (see [SQLite docs](https://sqlite.org)) for portable storage.',
    '',
    'We also test SQLite with concurrent agent writes.',
    '',
    '```bash',
    'tailscale serve --bg http://127.0.0.1:4173',
    '```',
  ].join('\n');

  it('maps rendered plain text back to raw Markdown offsets across bold and links', () => {
    const map = buildPlainTextMap(sampleMd);
    expect(map.plainText).toContain('Use SQLite in WAL mode (see SQLite docs)');

    const idx = map.plainText.indexOf('SQLite in WAL mode');
    const mdRange = plainRangeToMarkdownRange(map, idx, idx + 'SQLite in WAL mode'.length, sampleMd.length);
    expect(sampleMd.slice(mdRange.start, mdRange.end)).toBe('SQLite** in WAL mode');

    // Round-trip back from Markdown selection to plain range
    const plainBack = markdownRangeToPlainRange(map, mdRange.start, mdRange.end);
    expect(map.plainText.slice(plainBack.start, plainBack.end)).toBe('SQLite in WAL mode');
  });

  it('disambiguates repeated occurrences using prefix/suffix context', () => {
    const map = buildPlainTextMap(sampleMd);
    const first = map.plainText.indexOf('SQLite');
    const third = map.plainText.lastIndexOf('SQLite');
    expect(third).toBeGreaterThan(first);

    const anchorThird = createTextQuoteAnchor(map.plainText, third, third + 'SQLite'.length);
    const resolved = resolveAnchor(sampleMd, anchorThird, map);
    expect(resolved.status).toBe('exact');
    expect(resolved.plainStart).toBe(third);
    expect(resolved.matchedText).toBe('SQLite');
  });

  it('survives edits above the anchor and formatting changes around it', () => {
    const map = buildPlainTextMap(sampleMd);
    const idx = map.plainText.indexOf('concurrent agent writes');
    const anchor = createTextQuoteAnchor(map.plainText, idx, idx + 'concurrent agent writes'.length);

    const editedMd = `# Intro\n\nA brand new opening paragraph pushed everything down.\n\n${sampleMd.replace(
      'concurrent agent writes',
      '**concurrent agent writes**',
    )}`;
    const newPlain = buildPlainTextMap(editedMd).plainText;
    const shiftedAnchor = { ...anchor, hintOffset: shiftHintOffset(map.plainText, newPlain, anchor.hintOffset) };
    const resolved = resolveAnchor(editedMd, shiftedAnchor);
    expect(resolved.status).toBe('exact');
    expect(resolved.matchedText).toBe('concurrent agent writes');
  });

  it('falls back to fuzzy match on minor edits inside the quoted phrase and orphaned when deleted', () => {
    const map = buildPlainTextMap(sampleMd);
    const idx = map.plainText.indexOf('portable storage');
    const anchor = createTextQuoteAnchor(map.plainText, idx, idx + 'portable storage'.length);

    const minorEdit = sampleMd.replace('portable storage', 'portable local storage');
    const fuzzy = resolveAnchor(minorEdit, anchor);
    expect(fuzzy.status).toBe('fuzzy');
    expect(fuzzy.plainStart).toBeGreaterThan(0);

    const deleted = sampleMd.replace('Use **SQLite** in WAL mode (see [SQLite docs](https://sqlite.org)) for portable storage.', '');
    const orphan = resolveAnchor(deleted, anchor);
    expect(orphan.status).toBe('orphaned');
  });

  it('injects inline XML comment threads into annotated Markdown for agents', () => {
    const map = buildPlainTextMap(sampleMd);
    const idx = map.plainText.indexOf('WAL mode');
    const anchor = createTextQuoteAnchor(map.plainText, idx, idx + 'WAL mode'.length);

    const thread: CommentThread = {
      id: 'c_test1',
      docId: 'd1',
      status: 'open',
      anchor,
      createdAt: '2026-12-21T00:00:00Z',
      updatedAt: '2026-12-21T00:00:00Z',
      messages: [
        {
          id: 'm1',
          threadId: 'c_test1',
          author: 'Will',
          authorType: 'human',
          body: 'Also set busy_timeout=5000.',
          createdAt: '2026-12-21T00:00:00Z',
        },
      ],
    };

    const annotated = renderAnnotatedMarkdown(sampleMd, [thread]);
    expect(annotated).toContain('Use **SQLite** in WAL mode\n<comment-thread id="c_test1" quote="WAL mode">');
    expect(annotated).toContain('Also set busy_timeout=5000.');
  });
});
