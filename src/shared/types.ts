export interface TextQuoteAnchor {
  exact: string;
  prefix: string;
  suffix: string;
  hintOffset: number;
}

export interface ResolvedAnchor {
  status: 'exact' | 'fuzzy' | 'orphaned';
  plainStart: number;
  plainEnd: number;
  markdownStart: number;
  markdownEnd: number;
  matchedText: string;
}

export interface CommentMessage {
  id: string;
  threadId: string;
  author: string;
  authorType: 'human' | 'agent';
  body: string;
  createdAt: string;
}

export interface CommentThread {
  id: string;
  docId: string;
  status: 'open' | 'resolved';
  anchor: TextQuoteAnchor;
  resolved?: ResolvedAnchor;
  createdAt: string;
  updatedAt: string;
  messages: CommentMessage[];
}

export interface FolderRecord {
  id: string;
  name: string;
  parentId: string | null;
  ownerId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentSummary {
  id: string;
  slug: string;
  title: string;
  folderId: string | null;
  folderPath: string[];
  revision: number;
  updatedAt: string;
  updatedBy: string;
  openCommentCount: number;
}

export interface DocumentRecord {
  id: string;
  slug: string;
  title: string;
  content: string;
  folderId: string | null;
  folderPath: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

export interface AuthUser {
  username: string;
  displayName: string;
  authorType: 'human' | 'agent';
}

export type ServerEvent =
  | { type: 'doc_updated'; docId: string; revision: number; updatedBy: string }
  | { type: 'threads_updated'; docId: string }
  | { type: 'doc_list_updated' };
