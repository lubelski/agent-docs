import type {
  AuthUser,
  CommentThread,
  DocumentRecord,
  DocumentSummary,
  FolderRecord,
  TextQuoteAnchor,
} from '../shared/types';

// A browser lets a request outlive its page only while all such requests together stay under
// 64 KB. Half of that leaves room for two documents.
const KEEPALIVE_MAX_BYTES = 30_000;
const SAVE_TIMEOUT_MS = 15_000;

export function saveOutlivesPage(content: string): boolean {
  return new TextEncoder().encode(JSON.stringify(content)).length <= KEEPALIVE_MAX_BYTES;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    ...init,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`) as Error & { status?: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export const api = {
  me: () =>
    request<{ authenticated: boolean; authDisabled: boolean; user: AuthUser | null }>('/api/auth/me'),

  login: (username: string, password: string) =>
    request<{ user: AuthUser }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),

  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  listDocs: () => request<{ documents: DocumentSummary[]; folders: FolderRecord[] }>('/api/docs'),

  listFolders: () => request<{ folders: FolderRecord[] }>('/api/folders'),

  createFolder: (input: { name: string; parentId?: string | null }) =>
    request<{ folder: FolderRecord }>('/api/folders', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  updateFolder: (id: string, input: { name?: string; parentId?: string | null }) =>
    request<{ folder: FolderRecord }>(`/api/folders/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
    }),

  deleteFolder: (id: string) =>
    request<{ ok: boolean }>(`/api/folders/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  createDoc: (input: { title?: string; content?: string; folderId?: string | null }) =>
    request<{ document: DocumentRecord }>('/api/docs', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getDoc: (id: string) =>
    request<{ document: DocumentRecord; threads: CommentThread[] }>(`/api/docs/${encodeURIComponent(id)}`),

  getRevision: (id: string, revision: number) =>
    request<{ revision: number; content: string }>(`/api/docs/${encodeURIComponent(id)}/revisions/${revision}`),

  updateDoc: (id: string, input: { content?: string; title?: string; folderId?: string | null; expectedRevision?: number }) =>
    request<{ document: DocumentRecord; threads: CommentThread[] }>(`/api/docs/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
      keepalive: input.content !== undefined && saveOutlivesPage(input.content),
      signal: AbortSignal.timeout(SAVE_TIMEOUT_MS),
    }),

  deleteDoc: (id: string) =>
    request<{ ok: boolean }>(`/api/docs/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  createThread: (docId: string, anchor: TextQuoteAnchor, body: string) =>
    request<{ thread: CommentThread }>(`/api/docs/${encodeURIComponent(docId)}/threads`, {
      method: 'POST',
      body: JSON.stringify({ anchor, body }),
    }),

  addReply: (threadId: string, body: string) =>
    request<{ thread: CommentThread }>(`/api/threads/${encodeURIComponent(threadId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    }),

  setThreadStatus: (threadId: string, status: 'open' | 'resolved') =>
    request<{ thread: CommentThread }>(`/api/threads/${encodeURIComponent(threadId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
};

export function formatRelativeTime(iso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 45) return 'now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  const days = Math.floor(hr / 24);
  if (days < 30) return `${days}d`;
  return new Date(iso).toLocaleDateString();
}
