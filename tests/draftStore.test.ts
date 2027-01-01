import { describe, expect, it } from 'vitest';
import { revisionToBuildOn } from '../src/web/draftStore.js';

describe('revisionToBuildOn', () => {
  const revisions: Record<number, string> = { 1: 'start', 2: 'one', 3: 'theirs' };
  const now = { content: 'theirs', revision: 3 };
  const read = async (n: number) => {
    if (!(n in revisions)) throw new Error('not found');
    return revisions[n];
  };

  it('keeps the revision when nothing was written since', async () => {
    expect(await revisionToBuildOn({ content: 'mine', revision: 3, sent: null }, now, read)).toBe(3);
  });

  it('drops text the document already has', async () => {
    expect(await revisionToBuildOn({ content: 'theirs', revision: 2, sent: null }, now, read)).toBeNull();
  });

  it('drops text that was saved before someone else wrote more', async () => {
    expect(await revisionToBuildOn({ content: 'one', revision: 1, sent: 'one' }, now, read)).toBeNull();
  });

  it('builds on its own save whose answer never arrived', async () => {
    const saved = { content: 'one', revision: 2 };
    expect(await revisionToBuildOn({ content: 'one two', revision: 1, sent: 'one' }, saved, read)).toBe(2);
  });

  it("stays on the old revision, so that saving conflicts, when someone else's change is in between", async () => {
    expect(await revisionToBuildOn({ content: 'mine', revision: 2, sent: 'mine' }, now, read)).toBe(2);
    expect(await revisionToBuildOn({ content: 'mine', revision: 1, sent: null }, now, read)).toBe(1);
  });

  it('keeps the text when the old revision cannot be read', async () => {
    const fail = async () => Promise.reject(new Error('offline'));
    expect(await revisionToBuildOn({ content: 'mine', revision: 1, sent: 'mine' }, now, fail)).toBe(1);
  });
});
