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
});
