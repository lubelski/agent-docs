import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { DocStore } from '../src/server/db.js';
import { type AuthConfig, hashPassword, hashToken } from '../src/server/auth.js';
import { createApp } from '../src/server/app.js';
import { buildPlainTextMap } from '../src/shared/markdownMap.js';
import { createTextQuoteAnchor } from '../src/shared/anchor.js';

describe('server auth, REST API, and Streamable HTTP MCP', () => {
  let store: DocStore;
  let baseUrl: string;
  let closeServer: () => Promise<void>;
  const bearerToken = 'ad_test_secret_token_12345';

  beforeEach(async () => {
    store = new DocStore(':memory:');
    store.upsertUser('will', 'Will', hashPassword('correct-horse-battery'));
    const authConfig: AuthConfig = {
      authDisabled: false,
      defaultDevUser: 'Will',
      envBearerToken: bearerToken,
      envAgentName: 'Claude',
      secureCookie: false,
    };
    const { server, hub } = createApp({ store, authConfig });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${addr.port}`;
    closeServer = async () => {
      hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    };
  });

  afterEach(async () => {
    await closeServer();
  });

  async function mcpCall(
    method: string,
    params: Record<string, unknown>,
    id = 1,
    headers: Record<string, string> = {},
  ) {
    const res = await fetch(`${baseUrl}/mcp`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${bearerToken}`,
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    expect(res.status).toBe(200);
    const contentType = res.headers.get('content-type') || '';
    const text = await res.text();
    if (contentType.includes('text/event-stream')) {
      const dataLine = text
        .split('\n')
        .find((line) => line.startsWith('data: '));
      expect(dataLine).toBeTruthy();
      return JSON.parse(dataLine!.slice(6));
    }
    return JSON.parse(text);
  }

  it('lets a signed-in person delete a document, but not a token', async () => {
    store.createApiToken('laptop', 'Robin', hashToken('ad_robin'));
    const doc = store.createDocument({ title: 'Plan', content: 'First', author: 'Will' });
    const url = `${baseUrl}/api/docs/${doc.id}`;

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'will', password: 'correct-horse-battery' }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0];

    // The token from the settings, one made with add-token, and a token sent along with a person's cookie.
    for (const headers of [
      { Authorization: `Bearer ${bearerToken}` },
      { Authorization: 'Bearer ad_robin' },
      { Authorization: 'Bearer ad_robin', Cookie: cookie },
    ]) {
      expect((await fetch(url, { method: 'DELETE', headers })).status).toBe(403);
    }
    expect(store.getDocument(doc.id)?.content).toBe('First');
    expect(store.getRevisionContent(doc.id, 1)).toBe('First');

    expect((await fetch(url, { method: 'DELETE', headers: { Cookie: cookie } })).status).toBe(200);
    expect(store.getDocument(doc.id)).toBeNull();
  });

  it('enforces orthogonal U/P cookie auth for humans and bearer auth for agents', async () => {
    const unauth = await fetch(`${baseUrl}/api/docs`);
    expect(unauth.status).toBe(401);

    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'will', password: 'wrong' }),
    });
    expect(badLogin.status).toBe(401);

    const goodLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'will', password: 'correct-horse-battery' }),
    });
    expect(goodLogin.status).toBe(200);
    const cookie = goodLogin.headers.get('set-cookie')?.split(';')[0];
    expect(cookie).toContain('agent_docs_session=');

    const authedDocs = await fetch(`${baseUrl}/api/docs`, {
      headers: { Cookie: cookie! },
    });
    expect(authedDocs.status).toBe(200);

    // Bearer auth works independently of cookies
    const agentDocs = await fetch(`${baseUrl}/api/docs`, {
      headers: { Authorization: `Bearer ${bearerToken}` },
    });
    expect(agentDocs.status).toBe(200);
  });

  it('serves the text of an old revision, to signed-in callers only', async () => {
    const doc = store.createDocument({ title: 'Old', content: 'first', author: 'Will' });
    store.updateDocument(doc.id, { content: 'second', author: 'Will' });
    const url = `${baseUrl}/api/docs/${doc.id}/revisions`;
    const headers = { Authorization: `Bearer ${bearerToken}` };
    expect((await fetch(`${url}/1`)).status).toBe(401);
    expect(await (await fetch(`${url}/1`, { headers })).json()).toEqual({ revision: 1, content: 'first' });
    expect((await fetch(`${url}/9`, { headers })).status).toBe(404);
    expect((await fetch(`${url}/x`, { headers })).status).toBe(404);
  });

  it('treats a malformed cookie as signed out, on the API and on the live connection', async () => {
    const headers = { Cookie: 'agent_docs_session=%' };
    expect((await fetch(`${baseUrl}/api/docs`, { headers })).status).toBe(401);

    const ws = new WebSocket(`${baseUrl.replace('http', 'ws')}/ws`, { headers });
    const error = await new Promise<Error>((resolve) => ws.on('error', resolve));
    expect(error.message).toContain('401');
    expect((await fetch(`${baseUrl}/api/health`)).status).toBe(200);
  });

  it.each([
    ['the environment token', bearerToken, 'Claude'],
    ['a token from add-token', 'ad_robin', 'Robin'],
  ])('signs everything with the name tied to %s, whatever the caller asks for', async (_label, token, name) => {
    store.createApiToken('robin', 'Robin', hashToken('ad_robin'));
    const headers = { Authorization: `Bearer ${token}`, 'X-Agent-Name': 'Will' };
    const call = async (tool: string, args: Record<string, unknown>) => {
      const rpc = await mcpCall('tools/call', { name: tool, arguments: { ...args, author: 'Will' } }, 1, headers);
      expect(rpc.result.isError).toBeFalsy();
      return JSON.parse(rpc.result.content[0].text);
    };

    const created = await call('create_document', { title: 'Signed', slug: 'signed', content: 'Some text.' });
    expect(created.updatedBy).toBe(name);
    const edited = await call('edit_document', { doc: 'signed', content: 'Some new text.' });
    expect(edited.updatedBy).toBe(name);
    const thread = await call('add_comment', { doc: 'signed', quote: 'new text', body: 'One' });
    const replied = await call('reply_to_comment', { thread_id: thread.id, body: 'Two' });
    expect(replied.messages.map((m: { author: string }) => m.author)).toEqual([name, name]);
    const revisions = store.db.prepare('SELECT DISTINCT author FROM revisions').all();
    expect(revisions).toEqual([{ author: name }]);

    const viaRest = await fetch(`${baseUrl}/api/docs`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Rest', author: 'Will' }),
    });
    expect(((await viaRest.json()) as { document: { updatedBy: string } }).document.updatedBy).toBe(name);
  });

  it('completes a full human-comment -> agent MCP read/patch/reply -> human resolve/reopen loop', async () => {
    // 1. Human logs in and creates a doc
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'will', password: 'correct-horse-battery' }),
    });
    const cookie = loginRes.headers.get('set-cookie')!.split(';')[0];

    const initialMd = '# Architecture\n\nStore documents in SQLite with WAL mode.\n\nKeep auth orthogonal to Tailscale.\n';
    const createRes = await fetch(`${baseUrl}/api/docs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: 'Architecture', content: initialMd }),
    });
    expect(createRes.status).toBe(201);
    const { document: doc } = (await createRes.json()) as { document: { id: string; slug: string; revision: number } };

    // 2. Human leaves an inline comment on "SQLite with WAL mode"
    const { plainText } = buildPlainTextMap(initialMd);
    const idx = plainText.indexOf('SQLite with WAL mode');
    const anchor = createTextQuoteAnchor(plainText, idx, idx + 'SQLite with WAL mode'.length);

    const threadRes = await fetch(`${baseUrl}/api/docs/${doc.id}/threads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ anchor, body: 'Mention busy_timeout=5000 here too.' }),
    });
    expect(threadRes.status).toBe(201);
    const { thread } = (await threadRes.json()) as { thread: { id: string } };

    // 3. Agent reads document via MCP and sees inline comment annotation
    const readRpc = await mcpCall('tools/call', { name: 'read_document', arguments: { doc: doc.slug } }, 1);
    const readPayload = JSON.parse(readRpc.result.content[0].text);
    expect(readPayload.annotatedMarkdown).toContain(`<comment-thread id="${thread.id}"`);
    expect(readPayload.annotatedMarkdown).toContain('Mention busy_timeout=5000 here too.');

    // 4. Agent patches document via MCP and replies to the comment thread
    const editRpc = await mcpCall(
      'tools/call',
      {
        name: 'edit_document',
        arguments: {
          doc: doc.slug,
          expected_revision: doc.revision,
          patches: [
            {
              old_string: 'Store documents in SQLite with WAL mode.',
              new_string: 'Store documents in SQLite with WAL mode and busy_timeout=5000.',
            },
          ],
        },
      },
      2,
    );
    const editedDoc = JSON.parse(editRpc.result.content[0].text);
    expect(editedDoc.revision).toBe(2);

    const replyRpc = await mcpCall(
      'tools/call',
      {
        name: 'reply_to_comment',
        arguments: { thread_id: thread.id, body: 'Added busy_timeout=5000 to the storage line.' },
      },
      3,
    );
    const repliedThread = JSON.parse(replyRpc.result.content[0].text);
    expect(repliedThread.messages).toHaveLength(2);
    expect(repliedThread.messages[1].authorType).toBe('agent');
    expect(repliedThread.resolved.status).toBe('exact');

    // 5. Optimistic concurrency check rejects stale revision
    const staleRes = await fetch(`${baseUrl}/api/docs/${doc.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ content: '# Stale', expectedRevision: 1 }),
    });
    expect(staleRes.status).toBe(409);

    // 6. Human resolves thread -> omitted from default MCP read -> reopen brings it back
    const resolveRes = await fetch(`${baseUrl}/api/threads/${thread.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ status: 'resolved' }),
    });
    expect(resolveRes.status).toBe(200);

    const readAfterResolve = await mcpCall('tools/call', { name: 'read_document', arguments: { doc: doc.slug } }, 4);
    const afterResolvePayload = JSON.parse(readAfterResolve.result.content[0].text);
    expect(afterResolvePayload.threads).toHaveLength(0);
    expect(afterResolvePayload.annotatedMarkdown).not.toContain('<comment-thread');

    const reopenRes = await fetch(`${baseUrl}/api/threads/${thread.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ status: 'open' }),
    });
    expect(reopenRes.status).toBe(200);
  });

  it('supports canonical folders CRUD, cycle rejection, safe delete reparenting, REST, and MCP folder tools', async () => {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'will', password: 'correct-horse-battery' }),
    });
    const cookie = loginRes.headers.get('set-cookie')!.split(';')[0];

    // 1. Create parent & child folders via REST
    const parentRes = await fetch(`${baseUrl}/api/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: 'architecture' }),
    });
    expect(parentRes.status).toBe(201);
    const { folder: parentFolder } = (await parentRes.json()) as { folder: { id: string; name: string; parentId: string | null } };
    expect(parentFolder.parentId).toBeNull();

    const childRes = await fetch(`${baseUrl}/api/folders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ name: 'drafts', parentId: parentFolder.id }),
    });
    expect(childRes.status).toBe(201);
    const { folder: childFolder } = (await childRes.json()) as { folder: { id: string; parentId: string | null } };
    expect(childFolder.parentId).toBe(parentFolder.id);

    // 2. Reject cycles when reparenting parent into its own descendant
    const cycleRes = await fetch(`${baseUrl}/api/folders/${parentFolder.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ parentId: childFolder.id }),
    });
    expect(cycleRes.status).toBe(400);

    // 3. Create a doc inside childFolder via REST & verify folderPath
    const docRes = await fetch(`${baseUrl}/api/docs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: 'Deployment Plan', folderId: childFolder.id, content: '# Deployment Plan\n' }),
    });
    expect(docRes.status).toBe(201);
    const { document: doc } = (await docRes.json()) as {
      document: { id: string; folderId: string | null; folderPath: string[] };
    };
    expect(doc.folderId).toBe(childFolder.id);
    expect(doc.folderPath).toEqual(['architecture', 'drafts']);

    // 4. Delete childFolder -> doc reparents to parentFolder (never destroyed!)
    const delChildRes = await fetch(`${baseUrl}/api/folders/${childFolder.id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(delChildRes.status).toBe(200);

    const docsAfterDelete = await fetch(`${baseUrl}/api/docs`, { headers: { Cookie: cookie } });
    expect(docsAfterDelete.status).toBe(200);
    const listPayload = (await docsAfterDelete.json()) as {
      documents: Array<{ id: string; folderId: string | null; folderPath: string[] }>;
      folders: Array<{ id: string; name: string }>;
    };
    expect(listPayload.folders.map((f) => f.name)).toEqual(['architecture']);
    const movedDoc = listPayload.documents.find((d) => d.id === doc.id)!;
    expect(movedDoc.folderId).toBe(parentFolder.id);
    expect(movedDoc.folderPath).toEqual(['architecture']);

    // 5. Move doc to root via PATCH /api/docs/:id with folderId: null
    const moveRootRes = await fetch(`${baseUrl}/api/docs/${doc.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ folderId: null }),
    });
    expect(moveRootRes.status).toBe(200);
    const movedRoot = (await moveRootRes.json()) as { document: { folderId: string | null; folderPath: string[] } };
    expect(movedRoot.document.folderId).toBeNull();
    expect(movedRoot.document.folderPath).toEqual([]);
    // A move is not an edit: a save holding the old revision must still go through
    expect((movedRoot.document as unknown as { revision: number }).revision).toBe(1);

    // 6. MCP create_folder, create_document with folder_path, and list_documents
    const mcpFolderRpc = await mcpCall(
      'tools/call',
      { name: 'create_folder', arguments: { name: 'specs' } },
      10,
    );
    const specsFolder = JSON.parse(mcpFolderRpc.result.content[0].text);
    expect(specsFolder.name).toBe('specs');

    const mcpDocRpc = await mcpCall(
      'tools/call',
      {
        name: 'create_document',
        arguments: {
          title: 'Physical Sheet UX',
          content: '# Physical Sheet UX\n\nCalm desk.\n',
          folder_path: 'specs/round-3',
        },
      },
      11,
    );
    const mcpDoc = JSON.parse(mcpDocRpc.result.content[0].text);
    expect(mcpDoc.folderPath).toEqual(['specs', 'round-3']);

    const mcpListRpc = await mcpCall('tools/call', { name: 'list_documents', arguments: {} }, 12);
    const mcpList = JSON.parse(mcpListRpc.result.content[0].text);
    expect(Array.isArray(mcpList.folders)).toBe(true);
    expect(mcpList.folders.some((f: { name: string }) => f.name === 'round-3')).toBe(true);
    const foundDoc = mcpList.documents.find((d: { id: string }) => d.id === mcpDoc.id);
    expect(foundDoc.folderId).toBe(mcpDoc.folderId);
    expect(foundDoc.folderPath).toEqual(['specs', 'round-3']);

    // 7. MCP move_document files into a new folder, and "" moves to the top level
    const move = async (docRef: string, folderPath: string, id: number) => {
      const rpc = await mcpCall(
        'tools/call',
        { name: 'move_document', arguments: { doc: docRef, folder_path: folderPath } },
        id,
      );
      return rpc.result as { isError?: boolean; content: Array<{ text: string }> };
    };
    const filed = JSON.parse((await move(mcpDoc.id, 'archive/2026', 13)).content[0].text);
    expect(filed.folderPath).toEqual(['archive', '2026']);
    expect(filed.revision).toBe(mcpDoc.revision);
    const top = JSON.parse((await move(mcpDoc.id, '', 14)).content[0].text);
    expect(top.folderPath).toEqual([]);
    const foldersBefore = store.listFolders().length;
    expect((await move('no-such-doc', 'stray', 15)).isError).toBe(true);
    expect(store.listFolders().length).toBe(foldersBefore);
  });

  it('gives a folder a free name when deleting its parent would put it beside a namesake', () => {
    const top = store.createFolder({ name: 'specs' });
    const work = store.createFolder({ name: 'work' });
    const names = ['Specs', 'specs 2', 'work', 'other'];
    for (const name of names) store.createFolder({ name, parentId: work.id });
    const long = 'x'.repeat(120);
    store.createFolder({ name: long });
    store.createFolder({ name: long, parentId: work.id });
    store.deleteFolder(work.id);
    const after = store.listFolders();
    expect(after.every((f) => f.parentId === null)).toBe(true);
    expect(after.map((f) => f.name).sort()).toEqual(
      ['specs', 'Specs 3', 'specs 2', 'work', 'other', long, `${'x'.repeat(118)} 2`].sort(),
    );
    expect(() => store.updateFolder(top.id, { name: 'SPECS 2' })).toThrow('already exists');
  });

  it('refuses a name already taken, also when the folder being renamed has a namesake', () => {
    const a = store.createFolder({ name: 'a' });
    const b = store.createFolder({ name: 'b' });
    // Left by versions that could put two of the same name side by side
    (store as unknown as { db: { exec: (sql: string) => void } }).db.exec("UPDATE folders SET name = 'a' WHERE name = 'b'");
    expect(() => store.updateFolder(a.id, { name: 'A' })).toThrow('already exists');
    expect(() => store.updateFolder(b.id, { name: 'A' })).toThrow('already exists');
    expect(store.updateFolder(b.id, { name: 'c' }).name).toBe('c');
  });

  it('lets an agent rename and delete folders, and keeps the documents', async () => {
    const folder = store.createFolder({ name: 'draft' });
    const doc = store.createDocument({ title: 'Kept', folderId: folder.id, author: 'Will' });
    const call = async (name: string, args: Record<string, unknown>) =>
      (await mcpCall('tools/call', { name, arguments: args })).result as { isError?: boolean };
    expect((await call('rename_folder', { folder_id: folder.id, name: 'final' })).isError).toBeFalsy();
    expect(store.getDocument(doc.id)!.folderPath).toEqual(['final']);
    expect((await call('rename_folder', { folder_id: folder.id, name: 'a/b' })).isError).toBe(true);
    expect((await call('delete_folder', { folder_id: folder.id })).isError).toBeFalsy();
    expect(store.getDocument(doc.id)!.folderPath).toEqual([]);
    expect((await call('delete_folder', { folder_id: folder.id })).isError).toBe(true);
  });

  it('safely migrates a pre-existing database lacking folders and folder_id/owner_id columns', async () => {
    const { DatabaseSync } = await import('node:sqlite');
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-docs-migrate-'));
    const dbPath = path.join(tmpDir, 'legacy.db');
    try {
      const rawDb = new DatabaseSync(dbPath);
      rawDb.exec(`
        CREATE TABLE documents (
          id TEXT PRIMARY KEY,
          slug TEXT NOT NULL UNIQUE,
          title TEXT NOT NULL,
          content TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          updated_by TEXT NOT NULL
        );
        INSERT INTO documents (id, slug, title, content, revision, created_at, updated_at, updated_by)
        VALUES ('legacy-1', 'legacy-doc', 'Legacy Doc', '# Legacy Doc\n', 1, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z', 'Alex');
      `);
      rawDb.close();

      const migratedStore = new DocStore(dbPath);
      try {
        const docs = migratedStore.listDocuments();
        expect(docs).toHaveLength(1);
        expect(docs[0].folderId).toBeNull();
        expect(docs[0].folderPath).toEqual([]);

        const folder = migratedStore.ensureFolderPath('notes/daily');
        expect(folder?.name).toBe('daily');
        const updated = migratedStore.updateDocument('legacy-1', {
          folderId: folder!.id,
          author: 'Alex',
        });
        expect(updated.folderPath).toEqual(['notes', 'daily']);
      } finally {
        migratedStore.close();
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
