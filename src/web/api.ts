import type {
  AuthUser,
  CommentThread,
  DocumentRecord,
  DocumentSummary,
  TextQuoteAnchor,
} from '../shared/types';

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

  listDocs: () => request<{ documents: DocumentSummary[] }>('/api/docs'),

  createDoc: (input: { title?: string; content?: string }) =>
    request<{ document: DocumentRecord }>('/api/docs', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getDoc: (id: string) =>
    request<{ document: DocumentRecord; threads: CommentThread[] }>(`/api/docs/${encodeURIComponent(id)}`),

  updateDoc: (id: string, input: { content: string; expectedRevision?: number }) =>
    request<{ document: DocumentRecord; threads: CommentThread[] }>(`/api/docs/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(input),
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
  if (diffSec < 45) return 'just now';
  const min = Math.floor(diffSec / 60);
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  const days = Math.floor(hr / 24);
  if (days < 30) return `${days}d ago`;
  return new Date(iso).toLocaleDateString();
}
