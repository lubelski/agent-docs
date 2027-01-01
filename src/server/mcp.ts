import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { DocStore } from './db.js';
import type { LiveHub } from './ws.js';
import { buildPlainTextMap } from '../shared/markdownMap.js';
import { createTextQuoteAnchor, renderAnnotatedMarkdown } from '../shared/anchor.js';

/** Everything written through this server is signed with `author`, which the caller cannot change. */
export function createMcpServer(store: DocStore, hub: LiveHub, author: string): McpServer {
  const server = new McpServer({
    name: 'agent-docs',
    version: '0.1.0',
  });

  server.tool(
    'list_documents',
    'List all Markdown documents (with folderId, folderPath, revision, and open comment counts) and folders.',
    {},
    async () => {
      const documents = store.listDocuments();
      const folders = store.listFolders();
      return {
        content: [{ type: 'text', text: JSON.stringify({ documents, folders }, null, 2) }],
      };
    },
  );

  server.tool(
    'create_folder',
    'Create a folder (optionally nested inside a parent folder) for organizing documents.',
    {
      name: z.string().describe('Folder name'),
      parent_id: z.string().nullable().optional().describe('Optional parent folder ID'),
    },
    async ({ name, parent_id }) => {
      try {
        const folder = store.createFolder({
          name,
          parentId: parent_id ?? null,
        });
        hub.broadcast({ type: 'doc_list_updated' });
        return { content: [{ type: 'text', text: JSON.stringify(folder, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true };
      }
    },
  );

  server.tool(
    'rename_folder',
    'Rename a folder. The documents and folders in it stay in it.',
    {
      folder_id: z.string().describe('Folder ID, from list_documents'),
      name: z.string().describe('New folder name'),
    },
    async ({ folder_id, name }) => {
      try {
        const folder = store.updateFolder(folder_id, { name });
        hub.broadcast({ type: 'doc_list_updated' });
        return { content: [{ type: 'text', text: JSON.stringify(folder, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true };
      }
    },
  );

  server.tool(
    'delete_folder',
    'Delete a folder. No document is deleted: what is in the folder moves up one level. A subfolder whose name is taken there gets a number, such as "drafts 2".',
    {
      folder_id: z.string().describe('Folder ID, from list_documents'),
    },
    async ({ folder_id }) => {
      try {
        store.deleteFolder(folder_id);
        hub.broadcast({ type: 'doc_list_updated' });
        return { content: [{ type: 'text', text: `Deleted folder ${folder_id}` }] };
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true };
      }
    },
  );

  server.tool(
    'read_document',
    'Read a document by ID or slug. Returns clean Markdown plus an annotated view with open inline comment threads injected right at their anchored text.',
    {
      doc: z.string().describe('Document ID or slug'),
      include_resolved: z.boolean().optional().describe('Include resolved threads in the threads list (default false)'),
    },
    async ({ doc, include_resolved }) => {
      const record = store.getDocument(doc);
      if (!record) {
        return { content: [{ type: 'text', text: `Document not found: ${doc}` }], isError: true };
      }
      const threads = store.listThreads(record.id, include_resolved ? undefined : 'open');
      const annotated = renderAnnotatedMarkdown(record.content, threads);
      return {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                id: record.id,
                slug: record.slug,
                title: record.title,
                folderId: record.folderId,
                folderPath: record.folderPath,
                revision: record.revision,
                updatedAt: record.updatedAt,
                updatedBy: record.updatedBy,
                annotatedMarkdown: annotated,
                rawMarkdown: record.content,
                threads: threads.map((t) => ({
                  id: t.id,
                  status: t.status,
                  quote: t.anchor.exact,
                  anchorStatus: t.resolved?.status ?? 'orphaned',
                  messages: t.messages,
                })),
              },
              null,
              2,
            ),
          },
        ],
      };
    },
  );

  server.tool(
    'create_document',
    'Create a new Markdown document, optionally inside a folder by folder_id or folder_path (e.g. "architecture" or "specs/mobile").',
    {
      title: z.string().describe('Document title'),
      content: z.string().describe('Initial Markdown content'),
      slug: z.string().optional().describe('Optional URL slug'),
      folder_id: z.string().nullable().optional().describe('Optional parent folder ID'),
      folder_path: z.string().optional().describe('Optional slash-separated folder path to create/reuse (e.g. "architecture/drafts")'),
    },
    async ({ title, content, slug, folder_id, folder_path }) => {
      try {
        let resolvedFolderId: string | null = folder_id ?? null;
        if (!resolvedFolderId && folder_path) {
          resolvedFolderId = store.ensureFolderPath(folder_path)?.id ?? null;
        }
        const created = store.createDocument({
          title,
          content,
          slug,
          folderId: resolvedFolderId,
          author,
        });
        hub.broadcast({ type: 'doc_list_updated' });
        return { content: [{ type: 'text', text: JSON.stringify(created, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true };
      }
    },
  );

  server.tool(
    'edit_document',
    'Edit an existing Markdown document using targeted search/replace patches (preferred to preserve anchors) or full content replacement.',
    {
      doc: z.string().describe('Document ID or slug'),
      patches: z
        .array(
          z.object({
            old_string: z.string().describe('Exact substring to replace'),
            new_string: z.string().describe('Replacement text'),
          }),
        )
        .optional()
        .describe('Targeted search/replace patches'),
      content: z.string().optional().describe('Full replacement Markdown content (use only if rewriting most of the doc)'),
      expected_revision: z.number().int().optional().describe('Optional optimistic concurrency revision check'),
    },
    async ({ doc, patches, content, expected_revision }) => {
      try {
        const updated = store.updateDocument(doc, {
          patches,
          content,
          expectedRevision: expected_revision,
          author,
        });
        hub.broadcast({ type: 'doc_updated', docId: updated.id, revision: updated.revision, updatedBy: updated.updatedBy });
        hub.broadcast({ type: 'threads_updated', docId: updated.id });
        hub.broadcast({ type: 'doc_list_updated' });
        return { content: [{ type: 'text', text: JSON.stringify(updated, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true };
      }
    },
  );

  server.tool(
    'move_document',
    'Move a document into a folder, creating the folder if needed. Its text, revision and comments do not change.',
    {
      doc: z.string().describe('Document ID or slug'),
      folder_path: z
        .string()
        .describe('Slash-separated folder path (e.g. "architecture/drafts"), or "" for the top level'),
    },
    async ({ doc, folder_path }) => {
      try {
        if (!store.getDocument(doc)) throw new Error(`Document not found: ${doc}`);
        const folderId = store.ensureFolderPath(folder_path)?.id ?? null;
        const moved = store.updateDocument(doc, { folderId, author });
        hub.broadcast({ type: 'doc_list_updated' });
        const { id, slug, title, folderPath, revision } = moved;
        return {
          content: [{ type: 'text', text: JSON.stringify({ id, slug, title, folderId, folderPath, revision }, null, 2) }],
        };
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true };
      }
    },
  );

  server.tool(
    'add_comment',
    'Start a new inline comment thread anchored to a quote in the document.',
    {
      doc: z.string().describe('Document ID or slug'),
      quote: z.string().describe('Exact text snippet from the rendered document to anchor onto'),
      body: z.string().describe('Comment message'),
    },
    async ({ doc, quote, body }) => {
      const record = store.getDocument(doc);
      if (!record) return { content: [{ type: 'text', text: `Document not found: ${doc}` }], isError: true };
      const { plainText } = buildPlainTextMap(record.content);
      const idx = plainText.indexOf(quote);
      const anchor =
        idx >= 0
          ? createTextQuoteAnchor(plainText, idx, idx + quote.length)
          : { exact: quote, prefix: '', suffix: '', hintOffset: 0 };
      const thread = store.createThread(record.id, {
        anchor,
        body,
        author,
        authorType: 'agent',
      });
      hub.broadcast({ type: 'threads_updated', docId: record.id });
      hub.broadcast({ type: 'doc_list_updated' });
      return { content: [{ type: 'text', text: JSON.stringify(thread, null, 2) }] };
    },
  );

  server.tool(
    'reply_to_comment',
    'Reply to an existing comment thread.',
    {
      thread_id: z.string().describe('Thread ID (e.g. c_abc123)'),
      body: z.string().describe('Reply message'),
    },
    async ({ thread_id, body }) => {
      try {
        const updated = store.addMessage(thread_id, {
          author,
          authorType: 'agent',
          body,
        });
        hub.broadcast({ type: 'threads_updated', docId: updated.docId });
        return { content: [{ type: 'text', text: JSON.stringify(updated, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true };
      }
    },
  );

  server.tool(
    'resolve_comment',
    'Mark an open comment thread as resolved.',
    { thread_id: z.string().describe('Thread ID to resolve') },
    async ({ thread_id }) => {
      try {
        const updated = store.setThreadStatus(thread_id, 'resolved');
        hub.broadcast({ type: 'threads_updated', docId: updated.docId });
        hub.broadcast({ type: 'doc_list_updated' });
        return { content: [{ type: 'text', text: JSON.stringify(updated, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true };
      }
    },
  );

  server.tool(
    'reopen_comment',
    'Reopen a previously resolved comment thread.',
    { thread_id: z.string().describe('Thread ID to reopen') },
    async ({ thread_id }) => {
      try {
        const updated = store.setThreadStatus(thread_id, 'open');
        hub.broadcast({ type: 'threads_updated', docId: updated.docId });
        hub.broadcast({ type: 'doc_list_updated' });
        return { content: [{ type: 'text', text: JSON.stringify(updated, null, 2) }] };
      } catch (err) {
        return { content: [{ type: 'text', text: (err as Error).message }], isError: true };
      }
    },
  );

  return server;
}

/**
 * Stateless Streamable HTTP MCP handler mounted at POST /mcp.
 */
export function createMcpExpressHandler(store: DocStore, hub: LiveHub) {
  return async (req: Request, res: Response) => {
    const author = req.authUser?.displayName || 'Claude';
    const server = createMcpServer(store, hub, author);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  };
}
