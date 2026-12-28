import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DocStore } from '../src/server/db.js';
import { backUpDatabase, backUpIfDue, listBackups } from '../src/server/backup.js';

describe('database backups', () => {
  let root: string;
  let dbPath: string;
  let dir: string;
  let store: DocStore;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-docs-backup-'));
    dbPath = path.join(root, 'agent-docs.db');
    dir = path.join(root, 'backups');
    store = new DocStore(dbPath);
  });

  afterEach(() => {
    store.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('copies changes that are still in the WAL file while the store is open', () => {
    store.createDocument({ title: 'Kept', slug: 'kept', content: '# Kept\n\nText.', author: 'Will' });
    expect(fs.statSync(`${dbPath}-wal`).size).toBeGreaterThan(0);

    const file = backUpDatabase(dbPath, dir);
    const restored = new DocStore(file);
    expect(restored.getDocument('kept')?.content).toBe('# Kept\n\nText.');
    restored.close();
  });

  it('keeps only the newest copies and leaves other files alone', () => {
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'mine');
    const files = [1, 2, 3].map((day) =>
      path.basename(backUpDatabase(dbPath, dir, 2, new Date(Date.UTC(2026, 0, day)))),
    );
    expect(listBackups(dir)).toEqual(files.slice(1));
    expect(fs.existsSync(path.join(dir, 'notes.txt'))).toBe(true);
  });

  it('backs up only when the newest copy is a day old', () => {
    expect(backUpIfDue(dbPath, dir)).not.toBeNull();
    expect(backUpIfDue(dbPath, dir)).toBeNull();
    expect(backUpIfDue(dbPath, dir, 14, new Date(Date.now() + 25 * 3600 * 1000))).not.toBeNull();
    expect(listBackups(dir)).toHaveLength(2);
  });

  it('rejects a keep count that would delete every backup', () => {
    expect(() => backUpDatabase(dbPath, dir, 0)).toThrow();
    expect(() => backUpDatabase(dbPath, dir, Number.NaN)).toThrow();
  });
});
