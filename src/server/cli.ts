import path from 'node:path';
import { parseArgs } from 'node:util';
import { DocStore } from './db.js';
import { backUpDatabase, DEFAULT_BACKUP_KEEP } from './backup.js';
import { generateRandomToken, hashPassword, hashToken } from './auth.js';

const dbPath = process.env.AGENT_DOCS_DB || path.resolve(process.cwd(), 'data/agent-docs.db');
const [, , cmd, ...args] = process.argv;

function usage() {
  console.log(`agent-docs CLI

Usage:
  npm run cli -- add-user <username> <password> [displayName]
  npm run cli -- add-token <label> [agentAuthorName] [--expires-in-days <days>]
  npm run cli -- list-tokens
  npm run cli -- revoke-token <id>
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

/** Reads the add-token arguments, or explains what is wrong with them and exits. */
function readTokenArgs() {
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { 'expires-in-days': { type: 'string' } },
    });
    const [name, authorName] = positionals;
    if (!name) throw new Error('token label is required');
    const days = values['expires-in-days'];
    if (days === undefined) return { name, authorName, expiresAt: null };
    if (!/^[1-9]\d{0,4}$/.test(days)) throw new Error('--expires-in-days must be a whole number from 1 to 99999');
    return { name, authorName, expiresAt: new Date(Date.now() + Number(days) * 86400 * 1000).toISOString() };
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
    const { name, authorName, expiresAt } = readTokenArgs();
    const raw = generateRandomToken('ad_');
    const row = store.createApiToken(name, authorName || 'Claude', hashToken(raw), expiresAt);
    console.log(`Created API token "${row.name}" (author: "${row.authorName}", expires: ${row.expiresAt ?? 'never'})`);
    console.log(`ID, for revoking it: ${row.id}`);
    console.log(`Bearer token (shown once): ${raw}`);
  } else if (cmd === 'list-tokens') {
    const tokens = store.listApiTokens();
    if (tokens.length === 0) {
      console.log('No API tokens configured.');
    } else {
      for (const t of tokens) {
        const expired = t.expiresAt !== null && t.expiresAt <= new Date().toISOString();
        console.log(
          `${t.id}  ${t.name}  author=${t.authorName}  created=${t.createdAt}  expires=${t.expiresAt ?? 'never'}${expired ? ' (expired)' : ''}`,
        );
      }
    }
  } else if (cmd === 'revoke-token') {
    const [id] = args;
    if (!id || !store.revokeApiToken(id)) {
      console.error(id ? `Error: no token has the ID ${id}. See list-tokens.` : 'Error: token ID is required');
      process.exit(1);
    }
    console.log(`Revoked token ${id}. It no longer works.`);
  } else {
    console.error(`Unknown command: ${cmd}`);
    usage();
    process.exit(1);
  }
} finally {
  store.close();
}
