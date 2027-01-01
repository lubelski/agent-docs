import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import express, { type Request, type Response, type NextFunction } from 'express';
import {
  type AuthConfig,
  clearSessionCookie,
  generateRandomToken,
  hashPassword,
  hashToken,
  parseCookies,
  requireAuth,
  resolveRequestUser,
  SESSION_COOKIE_NAME,
  setSessionCookie,
  verifyPassword,
} from './auth.js';
import { ConflictError, type DocStore, NotFoundError, ValidationError } from './db.js';
import { SignInLimiter } from './signInLimit.js';
import { LiveHub } from './ws.js';
import { createMcpExpressHandler } from './mcp.js';
import { renderAnnotatedMarkdown } from '../shared/anchor.js';

export interface AppOptions {
  store: DocStore;
  authConfig: AuthConfig;
  staticDir?: string;
}

export function createApp({ store, authConfig, staticDir }: AppOptions) {
  const app = express();
  const server = http.createServer(app);
  const hub = new LiveHub(server, store, authConfig);

  app.use(express.json({ limit: '5mb' }));

  // Health check (unauthenticated, no secrets leaked)
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // ---- Auth endpoints ----
  const signInLimiter = new SignInLimiter();
  // Checked when the username is unknown, so the time taken does not reveal which usernames exist.
  const unknownUserHash = hashPassword(generateRandomToken());

  app.get('/api/auth/me', (req, res) => {
    const user = resolveRequestUser(req, store, authConfig);
    res.json({
      authenticated: Boolean(user),
      authDisabled: authConfig.authDisabled,
      user,
    });
  });

  app.post('/api/auth/login', async (req, res) => {
    if (authConfig.authDisabled) {
      res.json({
        user: {
          username: authConfig.defaultDevUser.toLowerCase(),
          displayName: authConfig.defaultDevUser,
          authorType: 'human',
        },
      });
      return;
    }

    const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!username || !password) {
      res.status(400).json({ error: 'Username and password are required' });
      return;
    }

    const attempt = signInLimiter.start(username);
    if (!attempt.allowed) {
      const { reason, retryAfterSeconds } = attempt;
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({
        error:
          reason === 'busy'
            ? 'Too many sign-ins at once. Try again in a moment.'
            : `Too many failed sign-ins. Try again in ${retryAfterSeconds} seconds.`,
      });
      return;
    }

    const user = store.getUserByUsername(username);
    let passwordMatches = false;
    try {
      passwordMatches = await verifyPassword(password, user?.passwordHash ?? unknownUserHash);
    } finally {
      attempt.finish(Boolean(user) && passwordMatches);
    }
    if (!user || !passwordMatches) {
      res.status(401).json({ error: 'Invalid username or password' });
      return;
    }

    const rawSession = generateRandomToken('sess_');
    store.createSession(user.id, hashToken(rawSession));
    setSessionCookie(res, rawSession, authConfig.secureCookie);
    res.json({
      user: {
        username: user.username,
        displayName: user.displayName,
        authorType: 'human',
      },
    });
  });

  app.post('/api/auth/logout', (req, res) => {
    const cookies = parseCookies(req.header('cookie'));
    const rawSession = cookies[SESSION_COOKIE_NAME];
    if (rawSession) {
      store.deleteSession(hashToken(rawSession));
    }
    clearSessionCookie(res, authConfig.secureCookie);
    res.json({ ok: true });
  });

  // ---- Protected API ----
  const authGuard = requireAuth(store, authConfig);

  // ---- Folders ----
  app.get('/api/folders', authGuard, (_req, res) => {
    res.json({ folders: store.listFolders() });
  });

  app.post('/api/folders', authGuard, (req, res, next) => {
    try {
      const { name, parentId } = req.body ?? {};
      if (typeof name !== 'string') {
        throw new ValidationError('name is required');
      }
      const folder = store.createFolder({
        name,
        parentId: typeof parentId === 'string' ? parentId : null,
        ownerId: req.authUser?.username ?? null,
      });
      hub.broadcast({ type: 'doc_list_updated' });
      res.status(201).json({ folder });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/folders/:id', authGuard, (req, res, next) => {
    try {
      const body = req.body ?? {};
      const folder = store.updateFolder(String(req.params.id), {
        name: typeof body.name === 'string' ? body.name : undefined,
        parentId: 'parentId' in body ? (typeof body.parentId === 'string' ? body.parentId : null) : undefined,
      });
      hub.broadcast({ type: 'doc_list_updated' });
      res.json({ folder });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/folders/:id', authGuard, (req, res, next) => {
    try {
      store.deleteFolder(String(req.params.id));
      hub.broadcast({ type: 'doc_list_updated' });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // ---- Documents ----
  app.get('/api/docs', authGuard, (_req, res) => {
    res.json({ documents: store.listDocuments(), folders: store.listFolders() });
  });

  app.post('/api/docs', authGuard, (req, res, next) => {
    try {
      const { title, slug, content, folderId } = req.body ?? {};
      const doc = store.createDocument({
        title: typeof title === 'string' ? title : undefined,
        slug: typeof slug === 'string' ? slug : undefined,
        content: typeof content === 'string' ? content : undefined,
        folderId: typeof folderId === 'string' ? folderId : null,
        ownerId: req.authUser?.username ?? null,
        author: req.authUser!.displayName,
      });
      hub.broadcast({ type: 'doc_list_updated' });
      res.status(201).json({ document: doc });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/docs/:id', authGuard, (req, res) => {
    const doc = store.getDocument(String(req.params.id));
    if (!doc) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }
    const threads = store.listThreads(doc.id);
    const includeAnnotated = req.query.annotated === '1' || req.query.annotated === 'true';
    res.json({
      document: doc,
      threads,
      ...(includeAnnotated ? { annotatedMarkdown: renderAnnotatedMarkdown(doc.content, threads) } : {}),
    });
  });

  app.get('/api/docs/:id/revisions/:revision', authGuard, (req, res) => {
    const revision = Number(req.params.revision);
    const content = Number.isSafeInteger(revision) ? store.getRevisionContent(String(req.params.id), revision) : null;
    if (content === null) {
      res.status(404).json({ error: 'Revision not found' });
      return;
    }
    res.json({ revision, content });
  });

  app.patch('/api/docs/:id', authGuard, (req, res, next) => {
    try {
      const body = req.body ?? {};
      const { content, patches, title, expectedRevision } = body;
      const updated = store.updateDocument(String(req.params.id), {
        content: typeof content === 'string' ? content : undefined,
        patches: Array.isArray(patches) ? patches : undefined,
        title: typeof title === 'string' ? title : undefined,
        folderId: 'folderId' in body ? (typeof body.folderId === 'string' ? body.folderId : null) : undefined,
        expectedRevision: typeof expectedRevision === 'number' ? expectedRevision : undefined,
        author: req.authUser!.displayName,
      });
      hub.broadcast({
        type: 'doc_updated',
        docId: updated.id,
        revision: updated.revision,
        updatedBy: updated.updatedBy,
      });
      hub.broadcast({ type: 'threads_updated', docId: updated.id });
      hub.broadcast({ type: 'doc_list_updated' });
      res.json({ document: updated, threads: store.listThreads(updated.id) });
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/docs/:id', authGuard, (req, res, next) => {
    // Deleting a document also deletes its revisions, so only a backup could undo it.
    if (req.authUser!.authorType !== 'human') {
      res.status(403).json({ error: 'Only a signed-in person can delete a document' });
      return;
    }
    try {
      store.deleteDocument(String(req.params.id));
      hub.broadcast({ type: 'doc_list_updated' });
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // ---- Comment Threads ----
  app.get('/api/docs/:id/threads', authGuard, (req, res, next) => {
    try {
      const status =
        req.query.status === 'open' || req.query.status === 'resolved' ? req.query.status : undefined;
      const threads = store.listThreads(String(req.params.id), status);
      res.json({ threads });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/docs/:id/threads', authGuard, (req, res, next) => {
    try {
      const { anchor, body } = req.body ?? {};
      if (!anchor || typeof anchor.exact !== 'string') {
        throw new ValidationError('anchor.exact is required');
      }
      if (typeof body !== 'string' || !body.trim()) {
        throw new ValidationError('body is required');
      }
      const thread = store.createThread(String(req.params.id), {
        anchor: {
          exact: anchor.exact,
          prefix: typeof anchor.prefix === 'string' ? anchor.prefix : '',
          suffix: typeof anchor.suffix === 'string' ? anchor.suffix : '',
          hintOffset: typeof anchor.hintOffset === 'number' ? anchor.hintOffset : 0,
        },
        body,
        author: req.authUser!.displayName,
        authorType: req.authUser!.authorType,
      });
      hub.broadcast({ type: 'threads_updated', docId: thread.docId });
      hub.broadcast({ type: 'doc_list_updated' });
      res.status(201).json({ thread });
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/threads/:threadId/messages', authGuard, (req, res, next) => {
    try {
      const body = typeof req.body?.body === 'string' ? req.body.body : '';
      const thread = store.addMessage(String(req.params.threadId), {
        author: req.authUser!.displayName,
        authorType: req.authUser!.authorType,
        body,
      });
      hub.broadcast({ type: 'threads_updated', docId: thread.docId });
      res.status(201).json({ thread });
    } catch (err) {
      next(err);
    }
  });

  app.patch('/api/threads/:threadId', authGuard, (req, res, next) => {
    try {
      const status = req.body?.status;
      if (status !== 'open' && status !== 'resolved') {
        throw new ValidationError('status must be "open" or "resolved"');
      }
      const thread = store.setThreadStatus(String(req.params.threadId), status);
      hub.broadcast({ type: 'threads_updated', docId: thread.docId });
      hub.broadcast({ type: 'doc_list_updated' });
      res.json({ thread });
    } catch (err) {
      next(err);
    }
  });

  // ---- Streamable HTTP MCP Endpoint ----
  const mcpHandler = createMcpExpressHandler(store, hub);
  app.post('/mcp', authGuard, (req, res, next) => {
    mcpHandler(req, res).catch(next);
  });

  // ---- Production Static Frontend ----
  if (staticDir && fs.existsSync(staticDir)) {
    app.use(express.static(staticDir));
    app.get('/{*splat}', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path === '/mcp' || req.path === '/ws') {
        next();
        return;
      }
      res.sendFile('index.html', { root: staticDir });
    });
  }

  // ---- Error handler ----
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof NotFoundError) {
      res.status(404).json({ error: err.message });
      return;
    }
    if (err instanceof ConflictError) {
      res.status(409).json({ error: err.message, currentRevision: err.currentRevision });
      return;
    }
    if (err instanceof ValidationError) {
      res.status(400).json({ error: err.message });
      return;
    }
    console.error('[agent-docs] Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return { app, server, hub };
}
