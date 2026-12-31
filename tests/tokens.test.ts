import { execFile } from 'node:child_process';
import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/server/app.js';
import { hashToken } from '../src/server/auth.js';
import { DocStore } from '../src/server/db.js';

describe('API tokens', () => {
  let root: string;
  let dbPath: string;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-docs-tokens-'));
    dbPath = path.join(root, 'agent-docs.db');
  });

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  function cli(...args: string[]): Promise<{ code: number; output: string }> {
    return new Promise((resolve) => {
      execFile(
        process.execPath,
        ['--import', 'tsx', 'src/server/cli.ts', ...args],
        { env: { ...process.env, AGENT_DOCS_DB: dbPath } },
        (err, stdout, stderr) => resolve({ code: err ? Number(err.code) : 0, output: stdout + stderr }),
      );
    });
  }

  it('stops accepting a token when it expires', () => {
    const store = new DocStore(dbPath);
    store.createApiToken('past', 'Past', 'hash-past', new Date(Date.now() - 1000).toISOString());
    store.createApiToken('future', 'Future', 'hash-future', new Date(Date.now() + 60_000).toISOString());
    store.createApiToken('forever', 'Forever', 'hash-forever');

    expect(store.findApiToken('hash-past')).toBeNull();
    expect(store.findApiToken('hash-future')?.authorName).toBe('Future');
    expect(store.findApiToken('hash-forever')?.expiresAt).toBeNull();
    expect(store.listApiTokens()).toHaveLength(3);
    store.close();
  });

  it('keeps tokens from a database made before tokens could expire', () => {
    const old = new DatabaseSync(dbPath);
    old.exec(`
      CREATE TABLE api_tokens (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, author_name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL
      );
      INSERT INTO api_tokens VALUES ('t1', 'old', 'Claude', 'hash-old', '2026-01-01T00:00:00.000Z');
    `);
    old.close();

    // Opened twice: the second start must not try to add the column again.
    for (let i = 0; i < 2; i++) {
      const store = new DocStore(dbPath);
      expect(store.findApiToken('hash-old')).toMatchObject({ authorName: 'Claude', expiresAt: null });
      store.close();
    }
  });

  it('revokes a token from the command line while the server is running', async () => {
    const store = new DocStore(dbPath);
    const { server, hub } = createApp({
      store,
      authConfig: { authDisabled: false, defaultDevUser: 'Will', envAgentName: 'Claude', secureCookie: false },
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/docs`;
    try {
      const added = await cli('add-token', 'laptop', 'Robin', '--expires-in-days', '30');
      expect(added.code).toBe(0);
      const raw = added.output.match(/ad_\S+/)![0];
      const row = store.findApiToken(hashToken(raw))!;
      expect(row).toMatchObject({ name: 'laptop', authorName: 'Robin' });
      expect((Date.parse(row.expiresAt!) - Date.now()) / 86_400_000).toBeCloseTo(30, 1);

      const headers = { Authorization: `Bearer ${raw}` };
      expect((await fetch(url, { headers })).status).toBe(200);
      expect((await cli('revoke-token', row.id)).code).toBe(0);
      expect((await fetch(url, { headers })).status).toBe(401);
    } finally {
      hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      store.close();
    }
  });

  it('refuses a bad expiry or an unknown ID', async () => {
    const results = await Promise.all([
      cli('add-token', 'x', '--expires-in-days', '0'),
      cli('add-token', 'x', '--expires-in-days', 'soon'),
      cli('add-token', 'x', '--expires', '3'),
      cli('revoke-token', 'nope'),
    ]);
    expect(results.map((r) => r.code)).toEqual([1, 1, 1, 1]);
    const store = new DocStore(dbPath);
    expect(store.listApiTokens()).toHaveLength(0);
    store.close();
  });
});
