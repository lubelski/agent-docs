import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type {
  CommentMessage,
  CommentThread,
  DocumentRecord,
  DocumentSummary,
  FolderRecord,
  TextQuoteAnchor,
} from '../shared/types.js';
import { buildPlainTextMap } from '../shared/markdownMap.js';
import { resolveAnchor, shiftHintOffset } from '../shared/anchor.js';

export interface UserRow {
  id: string;
  username: string;
  displayName: string;
  passwordHash: string;
  createdAt: string;
}

export interface ApiTokenRow {
  id: string;
  name: string;
  authorName: string;
  tokenHash: string;
  createdAt: string;
  /** Null means it never expires. */
  expiresAt: string | null;
}

export interface PatchOp {
  old_string: string;
  new_string: string;
}

export class ConflictError extends Error {
  readonly currentRevision: number;
  constructor(message: string, currentRevision: number) {
    super(message);
    this.name = 'ConflictError';
    this.currentRevision = currentRevision;
  }
}

export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotFoundError';
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

const MAX_FOLDER_NAME = 120;

function nowIso(): string {
  return new Date().toISOString();
}

function slugify(input: string): string {
  const s = input
    .toLowerCase()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || 'untitled';
}

function titleFromMarkdown(content: string, fallback: string): string {
  const match = content.match(/^#\s+(.+)$/m);
  if (match && match[1].trim()) return match[1].trim();
  return fallback;
}

export const WELCOME_DOC_CONTENT = `# Welcome to agent-docs

agent-docs is a calm, self-hosted Markdown workspace built for human–agent writing and inline commenting loops.

## How it works

Select any phrase in this document and press **⌘⌥M** (or click **Comment**) to leave an inline note. The document column stays fixed to the pixel while threads sit in the reserved right margin.

Agents connect over **MCP** (\`/mcp\`) or the HTTP API to read the document with open comments injected inline, apply targeted Markdown patches, reply to threads, and resolve them.

## Editing modes

- **Rich mode** keeps reading first: hover a block's left margin to reveal the \`⋮⋮\` block menu for turning blocks into headings, lists, quotes, code blocks, or tables.
- **Markdown mode** switches the same column to syntax-highlighted monospaced Markdown while keeping comments highlighted in place.

\`\`\`bash
# Run behind Tailscale Serve (transport only; app auth is orthogonal)
docker compose up -d
tailscale serve --bg http://127.0.0.1:4173
\`\`\`

| Surface | Primary use | Auth |
| --- | --- | --- |
| Browser UI | Reading, inline commenting, light editing | Username & password session cookie |
| MCP / HTTP API | Agent drafts, targeted patches, thread replies | Scoped Bearer token |
`;

export class DocStore {
  readonly db: DatabaseSync;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
    `);
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        parent_id TEXT REFERENCES folders(id) ON DELETE CASCADE,
        owner_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_folders_parent ON folders(parent_id, name);

      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL,
        owner_id TEXT,
        revision INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS revisions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        revision INTEGER NOT NULL,
        content TEXT NOT NULL,
        author TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_revisions_doc ON revisions(doc_id, revision);

      CREATE TABLE IF NOT EXISTS comment_threads (
        id TEXT PRIMARY KEY,
        doc_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'resolved')),
        anchor_exact TEXT NOT NULL,
        anchor_prefix TEXT NOT NULL,
        anchor_suffix TEXT NOT NULL,
        anchor_hint_offset INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_threads_doc ON comment_threads(doc_id, status);

      CREATE TABLE IF NOT EXISTS comment_messages (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL REFERENCES comment_threads(id) ON DELETE CASCADE,
        author TEXT NOT NULL,
        author_type TEXT NOT NULL CHECK(author_type IN ('human', 'agent')),
        body TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_messages_thread ON comment_messages(thread_id, created_at);

      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS api_tokens (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        author_name TEXT NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT
      );
    `);

    // Databases made before tokens could expire. Their tokens keep working and never expire.
    const tokenColumns = this.db.prepare('PRAGMA table_info(api_tokens)').all() as Array<{ name: string }>;
    if (!tokenColumns.some((c) => c.name === 'expires_at')) {
      this.db.exec('ALTER TABLE api_tokens ADD COLUMN expires_at TEXT');
    }

    // Safe additive column migrations for pre-existing SQLite databases
    const docCols = (
      this.db.prepare(`PRAGMA table_info(documents)`).all() as Array<{ name: string }>
    ).map((c) => c.name);
    if (!docCols.includes('folder_id')) {
      this.db.exec(`ALTER TABLE documents ADD COLUMN folder_id TEXT REFERENCES folders(id) ON DELETE SET NULL;`);
    }
    if (!docCols.includes('owner_id')) {
      this.db.exec(`ALTER TABLE documents ADD COLUMN owner_id TEXT;`);
    }
    this.db.exec(`CREATE INDEX IF NOT EXISTS idx_documents_folder ON documents(folder_id);`);
  }

  seedWelcomeIfEmpty(): void {
    const row = this.db.prepare('SELECT COUNT(*) as count FROM documents').get() as { count: number };
    if (row.count === 0) {
      this.createDocument({
        title: 'Welcome to agent-docs',
        slug: 'welcome',
        content: WELCOME_DOC_CONTENT,
        author: 'system',
      });
    }
  }

  close(): void {
    this.db.close();
  }

  // ---- Folders ----

  private buildFolderPathMap(): Map<string, string[]> {
    const folders = this.listFolders();
    const byId = new Map<string, FolderRecord>();
    for (const f of folders) byId.set(f.id, f);

    const cache = new Map<string, string[]>();
    const resolvePath = (id: string): string[] => {
      const cached = cache.get(id);
      if (cached) return cached;
      const parts: string[] = [];
      const seen = new Set<string>();
      let cur: FolderRecord | undefined = byId.get(id);
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        parts.unshift(cur.name);
        cur = cur.parentId ? byId.get(cur.parentId) : undefined;
      }
      cache.set(id, parts);
      return parts;
    };

    for (const f of folders) resolvePath(f.id);
    return cache;
  }

  private validateFolderName(raw: string): string {
    const trimmed = raw.trim();
    if (!trimmed) throw new ValidationError('Folder name must be non-empty');
    if (trimmed.length > MAX_FOLDER_NAME) throw new ValidationError('Folder name is too long');
    if (trimmed.includes('/') || trimmed.includes('\\')) {
      throw new ValidationError('Folder name cannot contain path separators');
    }
    if (trimmed === '.' || trimmed === '..') {
      throw new ValidationError('Invalid folder name');
    }
    return trimmed;
  }

  private findSiblingFolder(name: string, parentId: string | null, excludeId?: string): FolderRecord | null {
    const row = (
      parentId === null
        ? this.db
            .prepare(`SELECT * FROM folders WHERE parent_id IS NULL AND LOWER(name) = LOWER(?) AND id IS NOT ? LIMIT 1`)
            .get(name, excludeId ?? null)
        : this.db
            .prepare(`SELECT * FROM folders WHERE parent_id = ? AND LOWER(name) = LOWER(?) AND id IS NOT ? LIMIT 1`)
            .get(parentId, name, excludeId ?? null)
    ) as
      | {
          id: string;
          name: string;
          parent_id: string | null;
          owner_id: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      parentId: row.parent_id,
      ownerId: row.owner_id,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  listFolders(): FolderRecord[] {
    const rows = this.db
      .prepare(`SELECT id, name, parent_id, owner_id, created_at, updated_at FROM folders ORDER BY name COLLATE NOCASE ASC, created_at ASC`)
      .all() as Array<{
      id: string;
      name: string;
      parent_id: string | null;
      owner_id: string | null;
      created_at: string;
      updated_at: string;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      parentId: r.parent_id,
      ownerId: r.owner_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    }));
  }

  getFolder(id: string): FolderRecord | null {
    const r = this.db
      .prepare(`SELECT id, name, parent_id, owner_id, created_at, updated_at FROM folders WHERE id = ? LIMIT 1`)
      .get(id) as
      | {
          id: string;
          name: string;
          parent_id: string | null;
          owner_id: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      parentId: r.parent_id,
      ownerId: r.owner_id,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  createFolder(input: { name: string; parentId?: string | null; ownerId?: string | null }): FolderRecord {
    const name = this.validateFolderName(input.name);
    const parentId = input.parentId ?? null;
    if (parentId !== null && !this.getFolder(parentId)) {
      throw new NotFoundError(`Parent folder not found: ${parentId}`);
    }
    if (this.findSiblingFolder(name, parentId)) {
      throw new ValidationError(`A folder named "${name}" already exists here`);
    }

    const id = `fld_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();
    const ownerId = input.ownerId ?? null;
    this.db
      .prepare(
        `INSERT INTO folders (id, name, parent_id, owner_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(id, name, parentId, ownerId, ts, ts);

    return { id, name, parentId, ownerId, createdAt: ts, updatedAt: ts };
  }

  updateFolder(id: string, input: { name?: string; parentId?: string | null }): FolderRecord {
    const existing = this.getFolder(id);
    if (!existing) throw new NotFoundError(`Folder not found: ${id}`);

    const nextName = input.name !== undefined ? this.validateFolderName(input.name) : existing.name;
    const nextParentId = input.parentId !== undefined ? input.parentId : existing.parentId;

    if (nextParentId !== null) {
      if (nextParentId === id) {
        throw new ValidationError('Folder cannot be its own parent');
      }
      const targetParent = this.getFolder(nextParentId);
      if (!targetParent) {
        throw new NotFoundError(`Parent folder not found: ${nextParentId}`);
      }
      // Walk up ancestors of targetParent to reject cycles
      let cur: FolderRecord | null = targetParent;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        if (cur.id === id) {
          throw new ValidationError('Cannot move a folder into one of its descendants');
        }
        seen.add(cur.id);
        cur = cur.parentId ? this.getFolder(cur.parentId) : null;
      }
    }

    if (this.findSiblingFolder(nextName, nextParentId, id)) {
      throw new ValidationError(`A folder named "${nextName}" already exists here`);
    }

    const ts = nowIso();
    this.db
      .prepare(`UPDATE folders SET name = ?, parent_id = ?, updated_at = ? WHERE id = ?`)
      .run(nextName, nextParentId, ts, id);

    return {
      ...existing,
      name: nextName,
      parentId: nextParentId,
      updatedAt: ts,
    };
  }

  /** The name a folder gets when its parent is deleted: its own, or "name 2" if that is taken there. */
  private freeNameOneLevelUp(child: FolderRecord, parent: FolderRecord): string {
    const takenAbove = (name: string) => this.findSiblingFolder(name, parent.parentId, parent.id) !== null;
    if (!takenAbove(child.name)) return child.name;
    for (let n = 2; ; n++) {
      const suffix = ` ${n}`;
      const name = child.name.slice(0, MAX_FOLDER_NAME - suffix.length) + suffix;
      // A folder that is still to move up keeps its name if it can
      if (!takenAbove(name) && !this.findSiblingFolder(name, parent.id, child.id)) return name;
    }
  }

  /** Deletes a folder. What is in it moves up one level. */
  deleteFolder(id: string): void {
    const existing = this.getFolder(id);
    if (!existing) throw new NotFoundError(`Folder not found: ${id}`);
    const ts = nowIso();

    this.db.exec('BEGIN');
    try {
      // Reparent child folders and documents to parent_id before deleting so nothing is destroyed
      const moveUp = this.db.prepare(`UPDATE folders SET parent_id = ?, name = ?, updated_at = ? WHERE id = ?`);
      for (const child of this.listFolders().filter((f) => f.parentId === id)) {
        moveUp.run(existing.parentId, this.freeNameOneLevelUp(child, existing), ts, child.id);
      }
      this.db
        .prepare(`UPDATE documents SET folder_id = ? WHERE folder_id = ?`)
        .run(existing.parentId, id);
      this.db.prepare(`DELETE FROM folders WHERE id = ?`).run(id);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  ensureFolderPath(pathString: string, ownerId?: string | null): FolderRecord | null {
    const segments = pathString
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) return null;

    let parentId: string | null = null;
    let current: FolderRecord | null = null;
    for (const seg of segments) {
      const valid = this.validateFolderName(seg);
      const existing = this.findSiblingFolder(valid, parentId);
      current = existing ?? this.createFolder({ name: valid, parentId, ownerId });
      parentId = current.id;
    }
    return current;
  }

  // ---- Documents ----

  listDocuments(): DocumentSummary[] {
    const pathMap = this.buildFolderPathMap();
    const rows = this.db
      .prepare(
        `SELECT d.id, d.slug, d.title, d.folder_id, d.revision, d.updated_at, d.updated_by,
                (SELECT COUNT(*) FROM comment_threads t WHERE t.doc_id = d.id AND t.status = 'open') AS open_comment_count
         FROM documents d
         ORDER BY d.updated_at DESC`,
      )
      .all() as Array<{
        id: string;
        slug: string;
        title: string;
        folder_id: string | null;
        revision: number;
        updated_at: string;
        updated_by: string;
        open_comment_count: number;
      }>;

    return rows.map((r) => ({
      id: r.id,
      slug: r.slug,
      title: r.title,
      folderId: r.folder_id ?? null,
      folderPath: r.folder_id ? (pathMap.get(r.folder_id) ?? []) : [],
      revision: r.revision,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
      openCommentCount: Number(r.open_comment_count),
    }));
  }

  getDocument(idOrSlug: string): DocumentRecord | null {
    const r = this.db
      .prepare('SELECT * FROM documents WHERE id = ? OR slug = ? LIMIT 1')
      .get(idOrSlug, idOrSlug) as
      | {
          id: string;
          slug: string;
          title: string;
          content: string;
          folder_id: string | null;
          revision: number;
          created_at: string;
          updated_at: string;
          updated_by: string;
        }
      | undefined;

    if (!r) return null;
    const folderId = r.folder_id ?? null;
    const folderPath = folderId ? (this.buildFolderPathMap().get(folderId) ?? []) : [];
    return {
      id: r.id,
      slug: r.slug,
      title: r.title,
      content: r.content,
      folderId,
      folderPath,
      revision: r.revision,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      updatedBy: r.updated_by,
    };
  }

  private uniqueSlug(base: string): string {
    const clean = slugify(base);
    let candidate = clean;
    let n = 2;
    while (this.db.prepare('SELECT 1 FROM documents WHERE slug = ?').get(candidate)) {
      candidate = `${clean}-${n++}`;
    }
    return candidate;
  }

  createDocument(input: {
    title?: string;
    slug?: string;
    content?: string;
    folderId?: string | null;
    ownerId?: string | null;
    author: string;
  }): DocumentRecord {
    const folderId = input.folderId ?? null;
    if (folderId !== null && !this.getFolder(folderId)) {
      throw new NotFoundError(`Folder not found: ${folderId}`);
    }

    const id = crypto.randomUUID();
    const content = input.content ?? `# ${input.title || 'Untitled'}\n\n`;
    const title = (input.title?.trim() || titleFromMarkdown(content, 'Untitled')).slice(0, 200);
    const slug = this.uniqueSlug(input.slug?.trim() || title);
    const ownerId = input.ownerId ?? null;
    const ts = nowIso();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO documents (id, slug, title, content, folder_id, owner_id, revision, created_at, updated_at, updated_by)
           VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .run(id, slug, title, content, folderId, ownerId, ts, ts, input.author);

      this.db
        .prepare(
          `INSERT INTO revisions (doc_id, revision, content, author, created_at)
           VALUES (?, 1, ?, ?, ?)`,
        )
        .run(id, content, input.author, ts);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const folderPath = folderId ? (this.buildFolderPathMap().get(folderId) ?? []) : [];
    return {
      id,
      slug,
      title,
      content,
      folderId,
      folderPath,
      revision: 1,
      createdAt: ts,
      updatedAt: ts,
      updatedBy: input.author,
    };
  }

  /** The text of a document as of one revision, or null if there is no such revision. */
  getRevisionContent(docId: string, revision: number): string | null {
    const row = this.db
      .prepare('SELECT content FROM revisions WHERE doc_id = ? AND revision = ?')
      .get(docId, revision) as { content: string } | undefined;
    return row?.content ?? null;
  }

  updateDocument(
    idOrSlug: string,
    input: {
      content?: string;
      patches?: PatchOp[];
      title?: string;
      folderId?: string | null;
      expectedRevision?: number;
      author: string;
    },
  ): DocumentRecord {
    const existing = this.getDocument(idOrSlug);
    if (!existing) throw new NotFoundError(`Document not found: ${idOrSlug}`);

    if (input.expectedRevision !== undefined && input.expectedRevision !== existing.revision) {
      throw new ConflictError(
        `Revision conflict: expected ${input.expectedRevision}, current is ${existing.revision}`,
        existing.revision,
      );
    }

    const nextFolderId = input.folderId !== undefined ? input.folderId : existing.folderId;
    if (nextFolderId !== null && !this.getFolder(nextFolderId)) {
      throw new NotFoundError(`Folder not found: ${nextFolderId}`);
    }

    // Moving a document changes where it is filed, not what it says, so the revision stays.
    // Otherwise a move would make a save in progress elsewhere fail as a conflict.
    if (input.folderId !== undefined && !input.patches?.length && input.content === undefined && input.title === undefined) {
      this.db.prepare('UPDATE documents SET folder_id = ? WHERE id = ?').run(nextFolderId, existing.id);
      return this.getDocument(existing.id)!;
    }

    let nextContent = existing.content;
    if (input.patches && input.patches.length > 0) {
      for (const patch of input.patches) {
        const idx = nextContent.indexOf(patch.old_string);
        if (idx < 0) {
          throw new ValidationError(`Patch target not found: ${JSON.stringify(patch.old_string.slice(0, 80))}`);
        }
        const secondIdx = nextContent.indexOf(patch.old_string, idx + 1);
        if (secondIdx >= 0) {
          throw new ValidationError(
            `Patch target matches multiple places; include more surrounding context: ${JSON.stringify(patch.old_string.slice(0, 80))}`,
          );
        }
        nextContent =
          nextContent.slice(0, idx) + patch.new_string + nextContent.slice(idx + patch.old_string.length);
      }
    } else if (input.content !== undefined) {
      nextContent = input.content;
    }

    const nextTitle = (input.title?.trim() || titleFromMarkdown(nextContent, existing.title)).slice(0, 200);
    const nextRevision = existing.revision + 1;
    const ts = nowIso();

    // Deterministically shift open comment hint offsets through the plain-text diff
    const oldPlain = buildPlainTextMap(existing.content).plainText;
    const newPlain = buildPlainTextMap(nextContent).plainText;

    const openThreads = this.db
      .prepare(`SELECT id, anchor_hint_offset FROM comment_threads WHERE doc_id = ?`)
      .all(existing.id) as Array<{ id: string; anchor_hint_offset: number }>;

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `UPDATE documents SET title = ?, content = ?, folder_id = ?, revision = ?, updated_at = ?, updated_by = ?
           WHERE id = ?`,
        )
        .run(nextTitle, nextContent, nextFolderId, nextRevision, ts, input.author, existing.id);

      this.db
        .prepare(
          `INSERT INTO revisions (doc_id, revision, content, author, created_at)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .run(existing.id, nextRevision, nextContent, input.author, ts);

      const updateHint = this.db.prepare(`UPDATE comment_threads SET anchor_hint_offset = ? WHERE id = ?`);
      for (const t of openThreads) {
        const shifted = shiftHintOffset(oldPlain, newPlain, t.anchor_hint_offset);
        if (shifted !== t.anchor_hint_offset) {
          updateHint.run(shifted, t.id);
        }
      }

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    const folderPath = nextFolderId ? (this.buildFolderPathMap().get(nextFolderId) ?? []) : [];
    return {
      ...existing,
      title: nextTitle,
      content: nextContent,
      folderId: nextFolderId,
      folderPath,
      revision: nextRevision,
      updatedAt: ts,
      updatedBy: input.author,
    };
  }

  deleteDocument(idOrSlug: string): void {
    const existing = this.getDocument(idOrSlug);
    if (!existing) throw new NotFoundError(`Document not found: ${idOrSlug}`);
    this.db.prepare('DELETE FROM documents WHERE id = ?').run(existing.id);
  }

  // ---- Comment Threads & Messages ----

  listThreads(idOrSlug: string, status?: 'open' | 'resolved'): CommentThread[] {
    const doc = this.getDocument(idOrSlug);
    if (!doc) throw new NotFoundError(`Document not found: ${idOrSlug}`);

    const map = buildPlainTextMap(doc.content);
    const threadRows = (
      status
        ? this.db
            .prepare('SELECT * FROM comment_threads WHERE doc_id = ? AND status = ? ORDER BY anchor_hint_offset ASC, created_at ASC')
            .all(doc.id, status)
        : this.db
            .prepare('SELECT * FROM comment_threads WHERE doc_id = ? ORDER BY anchor_hint_offset ASC, created_at ASC')
            .all(doc.id)
    ) as Array<{
      id: string;
      doc_id: string;
      status: 'open' | 'resolved';
      anchor_exact: string;
      anchor_prefix: string;
      anchor_suffix: string;
      anchor_hint_offset: number;
      created_at: string;
      updated_at: string;
    }>;

    const msgStmt = this.db.prepare('SELECT * FROM comment_messages WHERE thread_id = ? ORDER BY created_at ASC');

    return threadRows.map((t) => {
      const anchor: TextQuoteAnchor = {
        exact: t.anchor_exact,
        prefix: t.anchor_prefix,
        suffix: t.anchor_suffix,
        hintOffset: t.anchor_hint_offset,
      };
      const msgs = (msgStmt.all(t.id) as Array<{
        id: string;
        thread_id: string;
        author: string;
        author_type: 'human' | 'agent';
        body: string;
        created_at: string;
      }>).map<CommentMessage>((m) => ({
        id: m.id,
        threadId: m.thread_id,
        author: m.author,
        authorType: m.author_type,
        body: m.body,
        createdAt: m.created_at,
      }));

      return {
        id: t.id,
        docId: t.doc_id,
        status: t.status,
        anchor,
        resolved: resolveAnchor(doc.content, anchor, map),
        createdAt: t.created_at,
        updatedAt: t.updated_at,
        messages: msgs,
      };
    });
  }

  getThread(threadId: string): CommentThread | null {
    const t = this.db.prepare('SELECT * FROM comment_threads WHERE id = ?').get(threadId) as
      | {
          id: string;
          doc_id: string;
          status: 'open' | 'resolved';
          anchor_exact: string;
          anchor_prefix: string;
          anchor_suffix: string;
          anchor_hint_offset: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;

    if (!t) return null;
    const doc = this.getDocument(t.doc_id);
    const anchor: TextQuoteAnchor = {
      exact: t.anchor_exact,
      prefix: t.anchor_prefix,
      suffix: t.anchor_suffix,
      hintOffset: t.anchor_hint_offset,
    };

    const msgs = (
      this.db
        .prepare('SELECT * FROM comment_messages WHERE thread_id = ? ORDER BY created_at ASC')
        .all(t.id) as Array<{
        id: string;
        thread_id: string;
        author: string;
        author_type: 'human' | 'agent';
        body: string;
        created_at: string;
      }>
    ).map<CommentMessage>((m) => ({
      id: m.id,
      threadId: m.thread_id,
      author: m.author,
      authorType: m.author_type,
      body: m.body,
      createdAt: m.created_at,
    }));

    return {
      id: t.id,
      docId: t.doc_id,
      status: t.status,
      anchor,
      resolved: doc ? resolveAnchor(doc.content, anchor) : undefined,
      createdAt: t.created_at,
      updatedAt: t.updated_at,
      messages: msgs,
    };
  }

  createThread(
    idOrSlug: string,
    input: {
      anchor: TextQuoteAnchor;
      body: string;
      author: string;
      authorType: 'human' | 'agent';
    },
  ): CommentThread {
    const doc = this.getDocument(idOrSlug);
    if (!doc) throw new NotFoundError(`Document not found: ${idOrSlug}`);
    if (!input.anchor.exact.trim()) throw new ValidationError('Anchor exact quote must be non-empty');
    if (!input.body.trim()) throw new ValidationError('Comment body must be non-empty');

    const threadId = `c_${crypto.randomBytes(6).toString('hex')}`;
    const msgId = `m_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO comment_threads
           (id, doc_id, status, anchor_exact, anchor_prefix, anchor_suffix, anchor_hint_offset, created_at, updated_at)
           VALUES (?, ?, 'open', ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          threadId,
          doc.id,
          input.anchor.exact,
          input.anchor.prefix ?? '',
          input.anchor.suffix ?? '',
          input.anchor.hintOffset ?? 0,
          ts,
          ts,
        );

      this.db
        .prepare(
          `INSERT INTO comment_messages (id, thread_id, author, author_type, body, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(msgId, threadId, input.author, input.authorType, input.body.trim(), ts);

      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return this.getThread(threadId)!;
  }

  addMessage(
    threadId: string,
    input: { author: string; authorType: 'human' | 'agent'; body: string },
  ): CommentThread {
    const existing = this.getThread(threadId);
    if (!existing) throw new NotFoundError(`Thread not found: ${threadId}`);
    if (!input.body.trim()) throw new ValidationError('Reply body must be non-empty');

    const msgId = `m_${crypto.randomBytes(6).toString('hex')}`;
    const ts = nowIso();

    this.db.exec('BEGIN');
    try {
      this.db
        .prepare(
          `INSERT INTO comment_messages (id, thread_id, author, author_type, body, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(msgId, threadId, input.author, input.authorType, input.body.trim(), ts);

      this.db.prepare('UPDATE comment_threads SET updated_at = ? WHERE id = ?').run(ts, threadId);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return this.getThread(threadId)!;
  }

  setThreadStatus(threadId: string, status: 'open' | 'resolved'): CommentThread {
    const existing = this.getThread(threadId);
    if (!existing) throw new NotFoundError(`Thread not found: ${threadId}`);
    const ts = nowIso();
    this.db.prepare('UPDATE comment_threads SET status = ?, updated_at = ? WHERE id = ?').run(status, ts, threadId);
    return this.getThread(threadId)!;
  }

  // ---- Users, Sessions, API Tokens ----

  countUsers(): number {
    const r = this.db.prepare('SELECT COUNT(*) as count FROM users').get() as { count: number };
    return Number(r.count);
  }

  upsertUser(username: string, displayName: string, passwordHash: string): UserRow {
    const existing = this.getUserByUsername(username);
    const ts = nowIso();
    if (existing) {
      this.db
        .prepare('UPDATE users SET display_name = ?, password_hash = ? WHERE id = ?')
        .run(displayName, passwordHash, existing.id);
      return { ...existing, displayName, passwordHash };
    }
    const id = crypto.randomUUID();
    this.db
      .prepare('INSERT INTO users (id, username, display_name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, username, displayName, passwordHash, ts);
    return { id, username, displayName, passwordHash, createdAt: ts };
  }

  getUserByUsername(username: string): UserRow | null {
    const r = this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as
      | { id: string; username: string; display_name: string; password_hash: string; created_at: string }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      passwordHash: r.password_hash,
      createdAt: r.created_at,
    };
  }

  createSession(userId: string, tokenHash: string, ttlDays = 30): void {
    const ts = nowIso();
    const expires = new Date(Date.now() + ttlDays * 86400 * 1000).toISOString();
    this.db
      .prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, userId, expires, ts);
  }

  getSessionUser(tokenHash: string): UserRow | null {
    const r = this.db
      .prepare(
        `SELECT u.id, u.username, u.display_name, u.password_hash, u.created_at, s.expires_at
         FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?`,
      )
      .get(tokenHash) as
      | {
          id: string;
          username: string;
          display_name: string;
          password_hash: string;
          created_at: string;
          expires_at: string;
        }
      | undefined;

    if (!r) return null;
    if (r.expires_at < nowIso()) {
      this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
      return null;
    }
    return {
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      passwordHash: r.password_hash,
      createdAt: r.created_at,
    };
  }

  deleteSession(tokenHash: string): void {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
  }

  createApiToken(name: string, authorName: string, tokenHash: string, expiresAt: string | null = null): ApiTokenRow {
    const id = crypto.randomUUID();
    const ts = nowIso();
    this.db
      .prepare(
        'INSERT INTO api_tokens (id, name, author_name, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, name, authorName, tokenHash, ts, expiresAt);
    return { id, name, authorName, tokenHash, createdAt: ts, expiresAt };
  }

  /** Finds a token that is still valid. */
  findApiToken(tokenHash: string): ApiTokenRow | null {
    const r = this.db
      .prepare('SELECT * FROM api_tokens WHERE token_hash = ? AND (expires_at IS NULL OR expires_at > ?)')
      .get(tokenHash, nowIso()) as
      | {
          id: string;
          name: string;
          author_name: string;
          token_hash: string;
          created_at: string;
          expires_at: string | null;
        }
      | undefined;
    if (!r) return null;
    return {
      id: r.id,
      name: r.name,
      authorName: r.author_name,
      tokenHash: r.token_hash,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
    };
  }

  /** Lists every token that has not been revoked, expired ones included. */
  listApiTokens(): Array<Omit<ApiTokenRow, 'tokenHash'>> {
    const rows = this.db
      .prepare('SELECT id, name, author_name, created_at, expires_at FROM api_tokens ORDER BY created_at DESC')
      .all() as Array<{
        id: string;
        name: string;
        author_name: string;
        created_at: string;
        expires_at: string | null;
      }>;
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      authorName: r.author_name,
      createdAt: r.created_at,
      expiresAt: r.expires_at,
    }));
  }

  /** Returns false when there is no such token. */
  revokeApiToken(id: string): boolean {
    return this.db.prepare('DELETE FROM api_tokens WHERE id = ?').run(id).changes > 0;
  }
}
