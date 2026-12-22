import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AuthUser,
  CommentThread,
  DocumentRecord,
  DocumentSummary,
  ServerEvent,
  TextQuoteAnchor,
} from '../shared/types';
import { api, formatRelativeTime } from './api';
import { LoginScreen } from './components/LoginScreen';
import { RichEditor } from './components/RichEditor';
import { MarkdownEditor } from './components/MarkdownEditor';
import { CommentGutter } from './components/CommentGutter';
import { CommentsPopover } from './components/CommentsPopover';
import type { ComposerDraft } from './components/ThreadCard';

export function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authDisabled, setAuthDisabled] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);

  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [activeDoc, setActiveDoc] = useState<DocumentRecord | null>(null);
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [viewMode, setViewMode] = useState<'rich' | 'markdown'>('rich');
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [popoverOpen, setPopoverOpen] = useState(false);

  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [composer, setComposer] = useState<ComposerDraft | null>(null);
  const [anchorTops, setAnchorTops] = useState<Record<string, number>>({});
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'conflict'>('saved');

  const saveTimerRef = useRef<number | null>(null);
  const activeDocRef = useRef<DocumentRecord | null>(null);
  activeDocRef.current = activeDoc;

  // 1. Check auth on mount
  useEffect(() => {
    api
      .me()
      .then((res) => {
        setAuthDisabled(res.authDisabled);
        setUser(res.authenticated ? res.user : null);
      })
      .finally(() => setAuthChecked(true));
  }, []);

  const loadDoc = useCallback(async (idOrSlug: string) => {
    const { document, threads: loadedThreads } = await api.getDoc(idOrSlug);
    setActiveDoc(document);
    setThreads(loadedThreads);
    setSaveState('saved');
    setComposer(null);
    setActiveThreadId(null);
  }, []);

  const refreshDocList = useCallback(async () => {
    const { documents } = await api.listDocs();
    setDocs(documents);
    return documents;
  }, []);

  // 2. Load documents once authenticated
  useEffect(() => {
    if (!user) return;
    void refreshDocList().then((list) => {
      if (list.length > 0 && !activeDocRef.current) {
        void loadDoc(list[0].id);
      }
    });
  }, [user, refreshDocList, loadDoc]);

  // 3. WebSocket live updates (agent edits, replies, resolves appear live!)
  useEffect(() => {
    if (!user) return;
    let ws: WebSocket | null = null;
    let closed = false;
    let reconnectTimer: number | null = null;

    const connect = () => {
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}/ws`);
      ws.onmessage = (ev) => {
        try {
          const event = JSON.parse(ev.data) as ServerEvent;
          if (event.type === 'doc_list_updated') {
            void refreshDocList();
          } else if (event.type === 'doc_updated') {
            if (activeDocRef.current?.id === event.docId && event.revision > activeDocRef.current.revision) {
              void api.getDoc(event.docId).then(({ document, threads: nextThreads }) => {
                setActiveDoc(document);
                setThreads(nextThreads);
              });
            }
          } else if (event.type === 'threads_updated') {
            if (activeDocRef.current?.id === event.docId) {
              void api.getDoc(event.docId).then(({ threads: nextThreads }) => {
                setThreads(nextThreads);
              });
            }
          }
        } catch {
          // ignore malformed event
        }
      };
      ws.onclose = () => {
        if (!closed) {
          reconnectTimer = window.setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [user, refreshDocList]);

  // 4. Debounced human edits with optimistic revision check
  const handleEditMarkdown = useCallback(
    (nextMarkdown: string) => {
      const current = activeDocRef.current;
      if (!current || nextMarkdown === current.content) return;

      setActiveDoc((prev) => (prev ? { ...prev, content: nextMarkdown } : prev));
      setSaveState('saving');

      if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
      const targetId = current.id;
      const expectedRev = current.revision;

      saveTimerRef.current = window.setTimeout(async () => {
        try {
          const { document, threads: updatedThreads } = await api.updateDoc(targetId, {
            content: nextMarkdown,
            expectedRevision: expectedRev,
          });
          setActiveDoc(document);
          setThreads(updatedThreads);
          setSaveState('saved');
          void refreshDocList();
        } catch (err) {
          const status = (err as Error & { status?: number }).status;
          if (status === 409) {
            setSaveState('conflict');
          }
        }
      }, 650);
    },
    [refreshDocList],
  );

  const handleNewDoc = async () => {
    const { document } = await api.createDoc({ title: 'Untitled', content: '# Untitled\n\n' });
    await refreshDocList();
    await loadDoc(document.id);
  };

  const handleCreateThread = async (anchor: TextQuoteAnchor, body: string) => {
    if (!activeDoc) return;
    const { thread } = await api.createThread(activeDoc.id, anchor, body);
    setThreads((prev) => [...prev, thread]);
    setComposer(null);
    setActiveThreadId(thread.id);
    void refreshDocList();
  };

  const handleReply = async (threadId: string, body: string) => {
    const { thread } = await api.addReply(threadId, body);
    setThreads((prev) => prev.map((t) => (t.id === thread.id ? thread : t)));
  };

  const handleResolve = async (threadId: string) => {
    const { thread } = await api.setThreadStatus(threadId, 'resolved');
    setThreads((prev) => prev.map((t) => (t.id === thread.id ? thread : t)));
    if (activeThreadId === threadId) setActiveThreadId(null);
    void refreshDocList();
  };

  const handleReopen = async (threadId: string) => {
    const { thread } = await api.setThreadStatus(threadId, 'open');
    setThreads((prev) => prev.map((t) => (t.id === thread.id ? thread : t)));
    setActiveThreadId(thread.id);
    void refreshDocList();
  };

  const handleStartComment = useCallback((anchor: TextQuoteAnchor, targetTop: number) => {
    setActiveThreadId(null);
    setComposer({ anchor, targetTop });
    setDrawerOpen(true);
  }, []);

  const openThreads = useMemo(() => threads.filter((t) => t.status === 'open'), [threads]);
  const resolvedThreads = useMemo(() => threads.filter((t) => t.status === 'resolved'), [threads]);

  if (!authChecked) {
    return null;
  }

  if (!user) {
    return <LoginScreen onLoggedIn={setUser} />;
  }

  return (
    <div className="app-shell" onClick={() => setPopoverOpen(false)}>
      {/* Minimal quiet top bar */}
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-group">
            <span className="brand-name">agent-docs</span>
            <button
              type="button"
              className="icon-btn"
              title={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
              onClick={() => setSidebarOpen((v) => !v)}
            >
              ◧
            </button>
          </div>
          {activeDoc && (
            <div className="doc-breadcrumb">
              <span className="doc-slug">docs / {activeDoc.slug}.md</span>
              <span className="doc-status">
                {saveState === 'saving'
                  ? 'Saving…'
                  : saveState === 'conflict'
                    ? 'Updated remotely — reload'
                    : `Saved · ${formatRelativeTime(activeDoc.updatedAt)}`}
              </span>
            </div>
          )}
        </div>

        <div className="topbar-right" onClick={(e) => e.stopPropagation()}>
          <div className="segmented" role="tablist" aria-label="View mode">
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'rich'}
              className={viewMode === 'rich' ? 'active' : ''}
              onClick={() => setViewMode('rich')}
            >
              Rich
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewMode === 'markdown'}
              className={viewMode === 'markdown' ? 'active' : ''}
              onClick={() => setViewMode('markdown')}
            >
              Markdown
            </button>
          </div>

          <button
            type="button"
            className={`comments-menu-btn ${popoverOpen ? 'open' : ''}`}
            onClick={() => {
              setPopoverOpen((v) => !v);
              setDrawerOpen((v) => !v);
            }}
          >
            {openThreads.length} open ▾
          </button>

          {!authDisabled && (
            <button
              type="button"
              className="btn-ghost"
              onClick={async () => {
                await api.logout();
                setUser(null);
              }}
            >
              Sign out
            </button>
          )}

          {popoverOpen && (
            <CommentsPopover
              openThreads={openThreads}
              resolvedThreads={resolvedThreads}
              onSelectOpen={(id) => {
                setActiveThreadId(id);
                setDrawerOpen(true);
              }}
              onReopen={handleReopen}
              onClose={() => setPopoverOpen(false)}
            />
          )}
        </div>
      </header>

      <div className="workspace-body">
        {/* Left Sidebar */}
        <nav className={`sidebar ${sidebarOpen ? '' : 'collapsed'}`} aria-label="Documents">
          <div className="sidebar-header">
            <span className="sidebar-label">DOCUMENTS</span>
            <button type="button" className="sidebar-new-btn" onClick={() => void handleNewDoc()}>
              + New
            </button>
          </div>
          <div className="doc-list">
            {docs.map((d) => (
              <button
                key={d.id}
                type="button"
                className={`doc-item ${activeDoc?.id === d.id ? 'active' : ''}`}
                onClick={() => void loadDoc(d.id)}
              >
                <span className="doc-item-name">{d.slug}.md</span>
                {d.openCommentCount > 0 && <span className="doc-item-count">{d.openCommentCount}</span>}
              </button>
            ))}
          </div>
        </nav>

        {/* Synchronized Document + Permanently Reserved Comment Gutter */}
        <div className="scroll-stage">
          <main className="doc-column-outer">
            <div className="doc-measure" data-doc-measure="true">
              {activeDoc ? (
                viewMode === 'rich' ? (
                  <RichEditor
                    docId={activeDoc.id}
                    content={activeDoc.content}
                    revision={activeDoc.revision}
                    openThreads={openThreads}
                    activeThreadId={activeThreadId}
                    onChangeMarkdown={handleEditMarkdown}
                    onStartComment={handleStartComment}
                    onSelectThread={(id) => {
                      setActiveThreadId(id);
                      setDrawerOpen(true);
                    }}
                    onAnchorTopsChange={setAnchorTops}
                  />
                ) : (
                  <MarkdownEditor
                    docId={activeDoc.id}
                    content={activeDoc.content}
                    revision={activeDoc.revision}
                    openThreads={openThreads}
                    activeThreadId={activeThreadId}
                    onChangeMarkdown={handleEditMarkdown}
                    onStartComment={handleStartComment}
                    onSelectThread={(id) => {
                      setActiveThreadId(id);
                      setDrawerOpen(true);
                    }}
                    onAnchorTopsChange={setAnchorTops}
                  />
                )
              ) : (
                <div style={{ color: 'var(--text-muted)', paddingTop: 48 }}>
                  No document selected. Click <strong>+ New</strong> to create one.
                </div>
              )}
            </div>
          </main>

          <CommentGutter
            openThreads={openThreads}
            anchorTops={anchorTops}
            currentUser={user}
            activeThreadId={activeThreadId}
            composer={composer}
            drawerOpen={drawerOpen}
            onActivateThread={setActiveThreadId}
            onCreateThread={handleCreateThread}
            onCancelComposer={() => setComposer(null)}
            onReply={handleReply}
            onResolve={handleResolve}
          />
        </div>
      </div>
    </div>
  );
}
