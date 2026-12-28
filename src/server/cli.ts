import path from 'node:path';
import { DocStore } from './db.js';
import { backUpDatabase, DEFAULT_BACKUP_KEEP } from './backup.js';
import { generateRandomToken, hashPassword, hashToken } from './auth.js';

const dbPath = process.env.AGENT_DOCS_DB || path.resolve(process.cwd(), 'data/agent-docs.db');
const [, , cmd, ...args] = process.argv;

function usage() {
  console.log(`agent-docs CLI

Usage:
  npm run cli -- add-user <username> <password> [displayName]
  npm run cli -- add-token <label> [agentAuthorName]
  npm run cli -- list-tokens
  npm run cli -- backup [folder]
`);
}

if (!cmd || cmd === '-h' || cmd === '--help') {
  usage();
  process.exit(0);
}

if (cmd === 'backup') {
  // Handled before the store opens, so a backup never changes the database it copies.
  const dir = args[0] || process.env.AGENT_DOCS_BACKUP_DIR?.trim() || path.resolve(process.cwd(), 'backups');
  try {
    const keep = Number(process.env.AGENT_DOCS_BACKUP_KEEP || DEFAULT_BACKUP_KEEP);
    console.log(`Backed up the database to ${backUpDatabase(dbPath, dir, keep)}`);
    process.exit(0);
  } catch (err) {
    console.error(`Error: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

const store = new DocStore(dbPath);

try {
  if (cmd === 'add-user') {
    const [username, password, displayName] = args;
    if (!username || !password) {
      console.error('Error: username and password are required');
      process.exit(1);
    }
    const user = store.upsertUser(username, displayName || username, hashPassword(password));
    console.log(`Saved user "${user.username}" (display name: "${user.displayName}")`);
  } else if (cmd === 'add-token') {
    const [name, authorName] = args;
    if (!name) {
      console.error('Error: token label is required');
      process.exit(1);
    }
    const raw = generateRandomToken('ad_');
    const row = store.createApiToken(name, authorName || 'Claude', hashToken(raw));
    console.log(`Created API token "${row.name}" (author: "${row.authorName}")`);
    console.log(`Bearer token (shown once): ${raw}`);
  } else if (cmd === 'list-tokens') {
    const tokens = store.listApiTokens();
    if (tokens.length === 0) {
      console.log('No API tokens configured.');
    } else {
      for (const t of tokens) {
        console.log(`${t.id}  ${t.name}  author=${t.authorName}  created=${t.createdAt}`);
      }
    }
  } else {
    console.error(`Unknown command: ${cmd}`);
    usage();
    process.exit(1);
  }
} finally {
  store.close();
}
