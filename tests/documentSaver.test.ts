import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentSaver, type SavedDocument } from '../src/web/documentSaver.js';

interface Call {
  docId: string;
  content: string;
  expectedRevision: number;
  succeed: () => void;
  fail: (error: unknown) => void;
}

describe('DocumentSaver', () => {
  let calls: Call[];
  let saved: Array<{ docId: string; revision: number; hasNewerText: boolean }>;
  let errors: string[];
  let saver: DocumentSaver<SavedDocument>;

  beforeEach(() => {
    vi.useFakeTimers();
    calls = [];
    saved = [];
    errors = [];
    saver = new DocumentSaver<SavedDocument>({
      delayMs: 650,
      retryMs: 5000,
      shouldRetry: (error) => (error as Error).message === 'offline',
      outlivesPage: (content) => content.length < 100,
      save: (docId, content, expectedRevision) =>
        new Promise((resolve, reject) => {
          calls.push({
            docId,
            content,
            expectedRevision,
            succeed: () => resolve({ id: docId, revision: expectedRevision + 1 }),
            fail: reject,
          });
        }),
      onSaved: (docId, doc, hasNewerText) => saved.push({ docId, revision: doc.revision, hasNewerText }),
      onError: (docId) => errors.push(docId),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it('saves once, after typing stops', async () => {
    saver.edit('a', 'o', 1);
    await pass(600);
    saver.edit('a', 'one', 1);
    await pass(600);
    expect(calls).toHaveLength(0);
    await pass(50);
    expect(calls).toMatchObject([{ docId: 'a', content: 'one', expectedRevision: 1 }]);
  });

  it('still saves one document when typing moves to another', async () => {
    saver.edit('a', 'text a', 1);
    saver.edit('b', 'text b', 5);
    await pass(650);
    expect(calls.map((c) => [c.docId, c.content, c.expectedRevision])).toEqual([
      ['a', 'text a', 1],
      ['b', 'text b', 5],
    ]);
  });

  it('sends text typed during a save afterwards, on the revision that save made', async () => {
    saver.edit('a', 'one', 1);
    await pass(650);
    saver.edit('a', 'one two', 1);
    await pass(650);
    expect(calls).toHaveLength(1);
    expect(saver.unsaved('a')?.content).toBe('one two');

    calls[0].succeed();
    await pass(0);
    expect(saved).toEqual([{ docId: 'a', revision: 2, hasNewerText: true }]);
    expect(calls[1]).toMatchObject({ content: 'one two', expectedRevision: 2 });

    calls[1].succeed();
    await pass(0);
    expect(saved[1]).toEqual({ docId: 'a', revision: 3, hasNewerText: false });
    expect(saver.isBusy('a')).toBe(false);
  });

  it('keeps text the server refused, and does not move it to a newer revision', async () => {
    saver.edit('a', 'mine', 1);
    await pass(650);
    calls[0].fail(new Error('conflict'));
    await pass(0);
    expect(errors).toEqual(['a']);
    expect(saver.unsaved('a')).toEqual({ content: 'mine', revision: 1, sent: 'mine' });

    saver.edit('a', 'mine too', 2);
    await pass(650);
    expect(calls[1]).toMatchObject({ content: 'mine too', expectedRevision: 1 });
  });

  it('sends text again by itself after a failure worth retrying, and only then', async () => {
    saver.edit('a', 'one', 1);
    await pass(650);
    calls[0].fail(new Error('offline'));
    await pass(4999);
    expect(saver.hasFailed('a')).toBe(true);
    expect(calls).toHaveLength(1);
    await pass(1);
    expect(calls[1]).toMatchObject({ content: 'one', expectedRevision: 1 });
    calls[1].fail(new Error('conflict'));
    await pass(20_000);
    expect(calls).toHaveLength(2);
  });

  it('knows when closing the page would lose text', async () => {
    expect(saver.wouldLoseText()).toBe(false);
    saver.edit('a', 'short', 1);
    void saver.flushAll();
    expect(calls).toHaveLength(1);
    expect(saver.wouldLoseText()).toBe(false);
    saver.edit('a', 'typed during the save', 1);
    void saver.flushAll();
    expect(saver.wouldLoseText()).toBe(true);
    calls[0].succeed();
    await pass(0);
    expect(saver.wouldLoseText()).toBe(false);
    calls[1].fail(new Error('conflict'));
    await pass(0);
    void saver.flushAll();
    expect(saver.wouldLoseText()).toBe(true);
    saver.discard('a');
    saver.edit('b', 'x'.repeat(100), 1);
    void saver.flushAll();
    expect(saver.wouldLoseText()).toBe(true);
  });

  it('forgets discarded text and stays quiet about its save', async () => {
    saver.edit('a', 'one', 1);
    await pass(650);
    saver.edit('a', 'two', 1);
    saver.discard('a');
    calls[0].succeed();
    await pass(1000);
    expect(calls).toHaveLength(1);
    expect(saved).toEqual([]);
    expect(saver.unsaved('a')).toBeNull();
  });

  it('puts restored text on the revision it was written on, even after later saves here', async () => {
    saver.edit('a', 'one', 5);
    await pass(650);
    calls[0].succeed();
    await pass(0);
    saver.restore('a', 'from before the crash', 3);
    await pass(650);
    expect(calls[1]).toMatchObject({ content: 'from before the crash', expectedRevision: 3 });
  });

  it('remembers text sent without an answer, until a save goes through', async () => {
    saver.edit('a', 'one', 1);
    await pass(650);
    calls[0].fail(new Error('offline'));
    await pass(0);
    saver.edit('a', 'one two', 1);
    expect(saver.unsaved('a')).toEqual({ content: 'one two', revision: 1, sent: 'one' });
    await pass(650);
    calls[1].succeed();
    await pass(0);
    expect(saver.unsaved('a')).toBeNull();
  });
});
