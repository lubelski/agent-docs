import { describe, expect, it } from 'vitest';
import { createContentSaver, errorStatus } from '../src/web/saveContent.js';

/** A server that keeps one document and can lose its reply. */
function fakeServer() {
  const doc = { content: 'start', revision: 1 };
  const server = {
    doc,
    loseReply: false,
    updateDoc: async (_id: string, input: { content: string; expectedRevision: number }) => {
      if (input.expectedRevision !== doc.revision) throw Object.assign(new Error('conflict'), { status: 409 });
      doc.content = input.content;
      doc.revision += 1;
      if (server.loseReply) throw new TypeError('Failed to fetch');
      return { document: { ...doc } };
    },
    getDoc: async () => ({ document: { ...doc } }),
  };
  return server;
}

describe('createContentSaver', () => {
  it('takes a save whose reply was lost as done when it is sent again', async () => {
    const server = fakeServer();
    const save = createContentSaver(server);
    server.loseReply = true;
    await expect(save('a', 'one', 1)).rejects.toThrow('Failed to fetch');
    server.loseReply = false;
    expect((await save('a', 'one', 1)).document).toEqual({ content: 'one', revision: 2 });
  });

  it('builds newer text on a save whose reply was lost', async () => {
    const server = fakeServer();
    const save = createContentSaver(server);
    server.loseReply = true;
    await expect(save('a', 'one', 1)).rejects.toThrow();
    server.loseReply = false;
    expect((await save('a', 'one two', 1)).document).toEqual({ content: 'one two', revision: 3 });
  });

  it("still refuses to write over someone else's change", async () => {
    const server = fakeServer();
    const save = createContentSaver(server);
    server.loseReply = true;
    await expect(save('a', 'one', 1)).rejects.toThrow();
    server.loseReply = false;
    await server.updateDoc('a', { content: 'theirs', expectedRevision: 2 });
    const error = await save('a', 'one two', 1).catch((e: unknown) => e);
    expect(errorStatus(error)).toBe(409);
    expect(server.doc.content).toBe('theirs');
  });
});
