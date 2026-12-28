import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const BACKUP_NAME = /^agent-docs-\d{8}T\d{9}Z\.db$/;

export const DEFAULT_BACKUP_KEEP = 14;

/** Backup file names in a folder, oldest first. The name carries the time, so it sorts by age. */
export function listBackups(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((name) => BACKUP_NAME.test(name)).sort();
}

/**
 * Write one checked copy of the database into `dir`, then delete all but the newest `keep`.
 *
 * Copying the .db file by hand can miss changes still in the -wal file. VACUUM INTO writes a
 * complete, single-file copy while the app keeps running.
 */
export function backUpDatabase(dbPath: string, dir: string, keep = DEFAULT_BACKUP_KEEP, now = new Date()): string {
  if (!Number.isInteger(keep) || keep < 1) throw new Error('The number of backups to keep must be 1 or more');
  if (!fs.existsSync(dbPath)) throw new Error(`Database not found: ${dbPath}`);
  fs.mkdirSync(dir, { recursive: true });

  const target = path.join(dir, `agent-docs-${now.toISOString().replace(/[-:.]/g, '')}.db`);
  const partial = `${target}.partial`;
  fs.rmSync(partial, { force: true });

  try {
    const source = new DatabaseSync(dbPath);
    try {
      source.exec('PRAGMA busy_timeout = 5000');
      source.prepare('VACUUM INTO ?').run(partial);
    } finally {
      source.close();
    }

    const copy = new DatabaseSync(partial, { readOnly: true });
    try {
      const row = copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
      if (row.integrity_check !== 'ok') throw new Error(`Backup failed its check: ${row.integrity_check}`);
    } finally {
      copy.close();
    }
    fs.renameSync(partial, target);
  } catch (err) {
    fs.rmSync(partial, { force: true });
    throw err;
  }

  for (const old of listBackups(dir).slice(0, -keep)) fs.rmSync(path.join(dir, old));
  return target;
}

/** Back up if the newest backup is a day old or there is none. Returns the new file, if any. */
export function backUpIfDue(dbPath: string, dir: string, keep = DEFAULT_BACKUP_KEEP, now = new Date()): string | null {
  if (!fs.existsSync(dbPath)) return null;
  const newest = listBackups(dir).at(-1);
  if (newest && now.getTime() - fs.statSync(path.join(dir, newest)).mtimeMs < DAY_MS) return null;
  return backUpDatabase(dbPath, dir, keep, now);
}

/** Check now and then every hour. A failed backup is logged and never stops the app. */
export function startDailyBackups(dbPath: string, dir: string, keep = DEFAULT_BACKUP_KEEP): () => void {
  const check = () => {
    try {
      const file = backUpIfDue(dbPath, dir, keep);
      if (file) console.log(`Backed up the database to ${file}`);
    } catch (err) {
      console.error('BACKUP FAILED:', err);
    }
  };
  check();
  const timer = setInterval(check, HOUR_MS);
  timer.unref();
  return () => clearInterval(timer);
}
