import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocStore } from './db.js';
import { type AuthConfig, bootstrapAuthFromEnv } from './auth.js';
import { createApp } from './app.js';
import { DEFAULT_BACKUP_KEEP, startDailyBackups } from './backup.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT || 4173);
const host = process.env.HOST || '127.0.0.1';
const dbPath = process.env.AGENT_DOCS_DB || path.resolve(process.cwd(), 'data/agent-docs.db');

const authConfig: AuthConfig = {
  authDisabled: process.env.AUTH_DISABLED === '1' || process.env.AUTH_DISABLED === 'true',
  defaultDevUser: process.env.AGENT_DOCS_DEV_USER || 'Will',
  envBearerToken: process.env.AGENT_DOCS_TOKEN?.trim() || undefined,
  envAgentName: process.env.AGENT_DOCS_AGENT_NAME?.trim() || 'Claude',
  secureCookie: process.env.AGENT_DOCS_SECURE_COOKIE === '1' || process.env.AGENT_DOCS_SECURE_COOKIE === 'true',
};

// Runs before the store opens, so a backup that is due is taken before any schema change.
const backupDir = process.env.AGENT_DOCS_BACKUP_DIR?.trim();
const stopBackups = backupDir
  ? startDailyBackups(dbPath, backupDir, Number(process.env.AGENT_DOCS_BACKUP_KEEP || DEFAULT_BACKUP_KEEP))
  : () => {};

const store = new DocStore(dbPath);
store.seedWelcomeIfEmpty();
bootstrapAuthFromEnv(store);

// Serve built web assets when running compiled server (dist/server/server/index.js -> dist/web)
const staticDir = path.resolve(__dirname, '../../web');
const { server, hub } = createApp({ store, authConfig, staticDir });

server.listen(port, host, () => {
  console.log(`agent-docs listening on http://${host}:${port} (db: ${dbPath})`);
  if (authConfig.authDisabled) {
    console.warn('WARNING: AUTH_DISABLED=1 is active (intended for local dev/tests only)');
  } else if (store.countUsers() === 0) {
    console.warn(
      'No users configured yet. Set AGENT_DOCS_USER/AGENT_DOCS_PASS or run: npm run cli -- add-user <username> <password>',
    );
  }
});

const shutdown = () => {
  stopBackups();
  hub.close();
  server.close(() => {
    store.close();
    process.exit(0);
  });
};

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
