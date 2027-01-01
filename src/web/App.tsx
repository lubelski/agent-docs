import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AuthUser,
  CommentThread,
  DocumentRecord,
  DocumentSummary,
  FolderRecord,
  ServerEvent,
  TextQuoteAnchor,
} from '../shared/types';
import { api, saveOutlivesPage } from './api';
import { DocumentSaver } from './documentSaver';
import { DraftStore, revisionToBuildOn } from './draftStore';
import { createContentSaver, errorStatus, isTemporaryFailure } from './saveContent';
import { LoginScreen } from './components/LoginScreen';
import { RichEditor } from './components/RichEditor';
import { MarkdownEditor } from './components/MarkdownEditor';
import { CommentGutter } from './components/CommentGutter';
import { CommentsPopover } from './components/CommentsPopover';
import { FileTree } from './components/FileTree';
import { DocumentMenu } from './components/DocumentMenu';
import { MobileCommentsDrawer } from './components/MobileCommentsDrawer';
import { DotsIcon, SidebarIcon } from './components/Icons';
import type { ComposerDraft } from './components/ThreadCard';

const CANONICAL_SHEET_WIDTH = 780;
const SCALE_THRESHOLD_WIDTH = 828;
const MOBILE_BREAKPOINT = 640;

export function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authDisabled, setAuthDisabled] = useState(false);
  const [user, setUser] = useState<AuthUser | null>(null);

  const [docs, setDocs] = useState<DocumentSummary[]>([]);
  const [folders, setFolders] = useState<FolderRecord[]>([]);
  const [activeDoc, setActiveDoc] = useState<DocumentRecord | null>(null);
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [viewMode, setViewMode] = useState<'rich' | 'markdown'>('rich');

  const [viewport, setViewport] = useState(() => ({
    width: typeof window !== 'undefined' ? window.innerWidth : 1440,
    height: typeof window !== 'undefined' ? window.innerHeight : 820,
  }));

  const [filesMode, setFilesMode] = useState<'closed' | 'popover' | 'docked'>(() =>
    typeof window !== 'undefined' && window.innerWidth >= 1320 ? 'docked' : 'closed',
  );
  const [showCards, setShowCards] = useState(true);
  const [commentsPopoverOpen, setCommentsPopoverOpen] = useState(false);
  const [docMenuOpen, setDocMenuOpen] = useState(false);

  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [mobileDrawerView, setMobileDrawerView] = useState<'list' | 'thread' | 'composer'>('list');

  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [composer, setComposer] = useState<ComposerDraft | null>(null);
  const [anchorTops, setAnchorTops] = useState<Record<string, number>>({});
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'failed' | 'conflict'>('saved');

  const [naturalSheetHeight, setNaturalSheetHeight] = useState<number>(0);
  const [commentLayerHeight, setCommentLayerHeight] = useState<number>(0);
  const [commentsCaretRight, setCommentsCaretRight] = useState<number>(72);
  const [filesCaretLeft, setFilesCaretLeft] = useState<number>(24);

  const saverRef = useRef<DocumentSaver<DocumentRecord & { savedThreads: CommentThread[] }> | null>(null);
  const usernameRef = useRef('');
  if (user) usernameRef.current = user.username;
  const draftsRef = useRef<DraftStore | null>(null);
  draftsRef.current ??= new DraftStore({
    unsaved: (docId) => saverRef.current?.unsaved(docId) ?? null,
    username: () => usernameRef.current,
  });
  const loadCountRef = useRef(0);
  const latestRevisionRef = useRef(new Map<string, number>());
  const activeDocRef = useRef<DocumentRecord | null>(null);
  activeDocRef.current = activeDoc;
  const sheetRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const filesBtnRef = useRef<HTMLButtonElement>(null);
  const commentsBtnRef = useRef<HTMLButtonElement>(null);

  const isMobile = viewport.width < MOBILE_BREAKPOINT;
  const sheetScale = useMemo(() => {
    if (isMobile) return 1;
    if (viewport.width < SCALE_THRESHOLD_WIDTH) {
      return Math.max(0.5, (viewport.width - 32) / CANONICAL_SHEET_WIDTH);
    }
    return 1;
  }, [isMobile, viewport.width]);

  // Track viewport size for proportional scaling and mobile breakpoint
  useEffect(() => {
    const onResize = () => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Keep natural sheet height synced with ResizeObserver so scaled height wrapper matches visual height
  useEffect(() => {
    const el = sheetRef.current;
    if (!el) return;
    const update = () => setNaturalSheetHeight(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [activeDoc?.id, viewMode, isMobile]);

  // Measure caret alignment for Files popover & Comments popover
  useEffect(() => {
    if (filesMode === 'popover' && filesBtnRef.current) {
      const rect = filesBtnRef.current.getBoundingClientRect();
      const popoverLeft = isMobile ? 12 : 14;
      setFilesCaretLeft(Math.max(12, Math.round(rect.left + rect.width / 2 - popoverLeft - 8)));
    }
  }, [filesMode, isMobile, viewport.width]);

  useEffect(() => {
    if (commentsPopoverOpen && commentsBtnRef.current) {
      const rect = commentsBtnRef.current.getBoundingClientRect();
      const popoverRight = 14;
      const btnCenterFromRight = viewport.width - (rect.left + rect.width / 2);
      setCommentsCaretRight(Math.max(14, Math.round(btnCenterFromRight - popoverRight - 8)));
    }
  }, [commentsPopoverOpen, viewport.width, threads.length]);

  // Escape closes popovers
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setDocMenuOpen(false);
        setCommentsPopoverOpen(false);
        setFilesMode((m) => (m === 'popover' ? 'closed' : m));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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

  const loadDoc = useCallback(async (id: string) => {
    const load = ++loadCountRef.current;
    // Send what is waiting for this document first, so that what comes back includes it
    await saverRef.current?.flush(id);
    const { document, threads: loadedThreads } = await api.getDoc(id);
    // Another document was opened while this one was on its way
    if (load !== loadCountRef.current) return;
    if (!saverRef.current?.isBusy(id)) {
      const draft = (await draftsRef.current!.leftBehind()).find((d) => d.docId === id);
      if (draft) {
        const revision = await revisionToBuildOn(draft, document, async (n) => (await api.getRevision(id, n)).content);
        // Text typed here in the meantime is newer. The draft then waits for the next time.
        if (!saverRef.current?.isBusy(id)) {
          if (revision !== null) saverRef.current?.restore(id, draft.content, revision);
          draftsRef.current!.remove(draft);
        }
      }
      if (load !== loadCountRef.current) return;
    }
    // Text the server refused, or does not have yet, is still here, so show it
    const unsaved = saverRef.current?.unsaved(id);
    setActiveDoc(unsaved ? { ...document, content: unsaved.content, revision: unsaved.revision } : document);
    setThreads(loadedThreads);
    if (!unsaved) setSaveState('saved');
    else if (unsaved.revision < document.revision) setSaveState('conflict');
    else setSaveState(saverRef.current?.hasFailed(id) ? 'failed' : 'saving');
    setComposer(null);
    setActiveThreadId(null);
    setMobileDrawerOpen(false);
  }, []);

  const handleReloadDoc = (id: string) => {
    saverRef.current?.discard(id);
    void loadDoc(id);
  };

  // Bring in a change made elsewhere, unless there is text here it would replace
  const pullRemoteChange = useCallback(async (docId: string) => {
    const { document, threads: nextThreads } = await api.getDoc(docId);
    const current = activeDocRef.current;
    if (current?.id !== docId || saverRef.current?.isBusy(docId) || document.revision <= current.revision) return;
    setActiveDoc(document);
    setThreads(nextThreads);
  }, []);

  const refreshDocList = useCallback(async () => {
    const { documents, folders: loadedFolders } = await api.listDocs();
    setDocs(documents);
    setFolders(loadedFolders);
    return documents;
  }, []);

  // 2. Load documents once authenticated
  useEffect(() => {
    if (!user) return;
    void refreshDocList().then(async (list) => {
      // Text left unsaved by a crash comes first: it is what was being written
      const waiting = (await draftsRef.current!.leftBehind()).find((draft) => list.some((d) => d.id === draft.docId));
      // Unless a document was picked while this was loading
      if (list.length > 0 && !activeDocRef.current && loadCountRef.current === 0) {
        void loadDoc(waiting?.docId ?? list[0].id);
      }
    });
  }, [user, refreshDocList, loadDoc]);

  // 3. WebSocket live updates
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
            latestRevisionRef.current.set(event.docId, event.revision);
            const current = activeDocRef.current;
            if (
              current?.id === event.docId &&
              event.revision > current.revision &&
              !saverRef.current?.isBusy(event.docId)
            ) {
              void pullRemoteChange(event.docId);
            }
          } else if (event.type === 'threads_updated') {
            if (activeDocRef.current?.id === event.docId) {
              void api.getDoc(event.docId).then(({ threads: nextThreads }) => {
                if (activeDocRef.current?.id === event.docId) setThreads(nextThreads);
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
  }, [user, refreshDocList, pullRemoteChange]);

  // 4. Debounced human edits with optimistic revision check
  const saveContentRef = useRef<ReturnType<typeof createContentSaver<Awaited<ReturnType<typeof api.getDoc>>>> | null>(null);
  saveContentRef.current ??= createContentSaver(api);
  saverRef.current ??= new DocumentSaver({
    delayMs: 650,
    retryMs: 5000,
    shouldRetry: isTemporaryFailure,
    onUnsavedChange: (docId) => draftsRef.current!.noteChange(docId),
    outlivesPage: saveOutlivesPage,
    save: async (docId, content, expectedRevision) => {
      const { document, threads: savedThreads } = await saveContentRef.current!(docId, content, expectedRevision);
      return { ...document, savedThreads };
    },
    onSaved: (docId, { savedThreads, ...document }, hasNewerText) => {
      if (activeDocRef.current?.id === docId) {
        // The text on screen is this text or newer, so it stays
        setActiveDoc((prev) => (prev?.id === docId ? { ...document, content: prev.content } : prev));
        setThreads(savedThreads);
        setSaveState(hasNewerText ? 'saving' : 'saved');
        if (!hasNewerText) {
          if ((latestRevisionRef.current.get(docId) ?? 0) > document.revision) void pullRemoteChange(docId);
        }
      }
      void refreshDocList();
    },
    onError: (docId, err) => {
      if (activeDocRef.current?.id === docId) setSaveState(errorStatus(err) === 409 ? 'conflict' : 'failed');
    },
  });

  const handleEditMarkdown = useCallback((nextMarkdown: string) => {
    const current = activeDocRef.current;
    if (!current || nextMarkdown === current.content) return;
    setActiveDoc((prev) => (prev?.id === current.id ? { ...prev, content: nextMarkdown } : prev));
    // A warning stays until a save goes through
    setSaveState((state) => (state === 'saved' ? 'saving' : state));
    saverRef.current?.edit(current.id, nextMarkdown, current.revision);
  }, []);

  // 5. Send waiting text when the page is left or the network returns
  useEffect(() => {
    const saver = saverRef.current!;
    const sendNow = () => {
      void saver.flushAll();
      void draftsRef.current!.writeNow();
    };
    const onHidden = () => {
      if (document.visibilityState === 'hidden') sendNow();
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      sendNow();
      if (saver.wouldLoseText()) e.preventDefault();
    };
    document.addEventListener('visibilitychange', onHidden);
    window.addEventListener('pagehide', sendNow);
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('online', sendNow);
    return () => {
      document.removeEventListener('visibilitychange', onHidden);
      window.removeEventListener('pagehide', sendNow);
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('online', sendNow);
    };
  }, []);

  const handleNewDoc = async (folderId: string | null) => {
    const { document } = await api.createDoc({
      title: 'Untitled',
      content: '# Untitled\n\n',
      folderId,
    });
    await refreshDocList();
    await loadDoc(document.id);
  };

  const handleNewFolder = async (name: string, parentId: string | null) => {
    await api.createFolder({ name, parentId });
    await refreshDocList();
  };

  const handleRenameFolder = async (id: string, name: string) => {
    await api.updateFolder(id, { name });
    await refreshDocList();
  };

  const handleDeleteFolder = async (folder: FolderRecord) => {
    const isEmpty = !docs.some((d) => d.folderId === folder.id) && !folders.some((f) => f.parentId === folder.id);
    const parent = folders.find((f) => f.id === folder.parentId);
    const question = isEmpty
      ? `Delete the empty folder “${folder.name}”?`
      : `Delete the folder “${folder.name}”? What is in it is kept, and moves to ${parent ? `“${parent.name}”` : 'the top level'}.`;
    if (!window.confirm(question)) return;
    try {
      await api.deleteFolder(folder.id);
    } catch (err) {
      // 404: someone else deleted it first
      if (errorStatus(err) !== 404) window.alert(`The folder was not deleted. ${(err as Error).message}`);
    }
    await refreshDocList();
  };

  const handleMoveDocument = async (folderId: string | null) => {
    if (!activeDoc) return;
    await api.updateDoc(activeDoc.id, { folderId });
    await refreshDocList();
  };

  const handleCopyMarkdown = () => {
    if (!activeDoc) return;
    void navigator.clipboard?.writeText(activeDoc.content);
  };

  const handleExportMarkdown = () => {
    if (!activeDoc) return;
    const blob = new Blob([activeDoc.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeDoc.slug}.md`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleDeleteDocument = async () => {
    if (!activeDoc) return;
    const targetId = activeDoc.id;
    if (!window.confirm(`Delete “${activeDoc.title}” and its comments? This cannot be undone.`)) return;
    // A save still waiting would fail once the document is gone
    saverRef.current?.discard(targetId);
    await api.deleteDoc(targetId);
    const remaining = await refreshDocList();
    if (remaining.length > 0) {
      await loadDoc(remaining[0].id);
    } else {
      setActiveDoc(null);
      setThreads([]);
    }
  };

  const handleCreateThread = async (anchor: TextQuoteAnchor, body: string) => {
    if (!activeDoc) return;
    const { thread } = await api.createThread(activeDoc.id, anchor, body);
    setThreads((prev) => [...prev, thread]);
    setComposer(null);
    setActiveThreadId(thread.id);
    if (isMobile) {
      setMobileDrawerView('thread');
      setMobileDrawerOpen(true);
    }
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
    if (!isMobile) {
      setShowCards(true);
    } else {
      setMobileDrawerView('thread');
      setMobileDrawerOpen(true);
    }
    void refreshDocList();
  };

  const scrollHighlightIntoView = useCallback((threadId: string) => {
    const stage = stageRef.current;
    if (!stage) return;
    const mark = stage.querySelector(`[data-comment-id="${threadId}"]`) as HTMLElement | null;
    if (!mark) return;
    const markRect = mark.getBoundingClientRect();
    const stageRect = stage.getBoundingClientRect();
    const desiredOffset = isMobile ? 96 : 140;
    const nextScrollTop = Math.max(0, stage.scrollTop + (markRect.top - stageRect.top) - desiredOffset);
    stage.scrollTo({ top: nextScrollTop, behavior: 'smooth' });
  }, [isMobile]);

  const handleStartComment = useCallback(
    (anchor: TextQuoteAnchor, targetTop: number) => {
      setActiveThreadId(null);
      setComposer({ anchor, targetTop });
      if (isMobile) {
        setMobileDrawerView('composer');
        setMobileDrawerOpen(true);
      } else {
        setShowCards(true);
      }
    },
    [isMobile],
  );

  const handleSelectThread = useCallback(
    (threadId: string) => {
      setActiveThreadId(threadId);
      if (isMobile) {
        setMobileDrawerView('thread');
        setMobileDrawerOpen(true);
        scrollHighlightIntoView(threadId);
      } else {
        setShowCards(true);
      }
    },
    [isMobile, scrollHighlightIntoView],
  );

  const openThreads = useMemo(() => threads.filter((t) => t.status === 'open'), [threads]);
  const resolvedThreads = useMemo(() => threads.filter((t) => t.status === 'resolved'), [threads]);
  const activeThread = useMemo(
    () => openThreads.find((t) => t.id === activeThreadId) ?? null,
    [openThreads, activeThreadId],
  );

  // The list is refreshed on every move, by anyone, so it knows the folder before activeDoc does
  const activeSummary = docs.find((d) => d.id === activeDoc?.id);
  const activeFolderId = (activeSummary ?? activeDoc)?.folderId ?? null;
  const activeFolderPath = (activeSummary ?? activeDoc)?.folderPath ?? [];

  const closeTransientPopovers = () => {
    setCommentsPopoverOpen(false);
    setDocMenuOpen(false);
    setFilesMode((m) => (m === 'popover' ? 'closed' : m));
  };

  if (!authChecked) {
    return null;
  }

  if (!user) {
    return <LoginScreen onLoggedIn={setUser} />;
  }

  const scaledShellHeight =
    !isMobile && sheetScale < 1 && naturalSheetHeight > 0
      ? Math.ceil(naturalSheetHeight * sheetScale)
      : undefined;

  const minSheetNaturalHeight = !isMobile
    ? Math.max(600, Math.round((viewport.height - 46 - 28) / sheetScale))
    : undefined;

  const deskMinHeight = !isMobile
    ? Math.max(
        viewport.height - 46,
        (scaledShellHeight ?? naturalSheetHeight) + 76,
        showCards ? commentLayerHeight : 0,
      )
    : undefined;

  return (
    <div
      className={`app-shell ${isMobile ? 'is-mobile' : 'is-desktop'}`}
      onClick={closeTransientPopovers}
    >
      {/* Top Bar (46px, #F6F6F3) */}
      <header className="topbar" onClick={(e) => e.stopPropagation()}>
        <div className="topbar-left">
          <button
            ref={filesBtnRef}
            type="button"
            className={`topbar-btn files-btn ${filesMode !== 'closed' ? 'active' : ''}`}
            aria-label="Files"
            aria-expanded={filesMode !== 'closed'}
            onClick={() => {
              setCommentsPopoverOpen(false);
              setDocMenuOpen(false);
              setFilesMode((m) => (m === 'closed' ? 'popover' : 'closed'));
            }}
          >
            <SidebarIcon />
            {!isMobile && <span>Files</span>}
          </button>

          {/* On mobile, filename sits cleanly beside the Files icon button */}
          {isMobile && activeDoc && (
            <div className="doc-breadcrumb mobile-breadcrumb">
              <span className="doc-filename">{activeDoc.slug}.md</span>
              {saveState === 'failed' && (
                <button
                  type="button"
                  className="conflict-pill"
                  onClick={() => void saverRef.current?.flush(activeDoc.id)}
                >
                  Not saved — retry
                </button>
              )}
              {saveState === 'conflict' && (
                <button
                  type="button"
                  className="conflict-pill"
                  onClick={() => handleReloadDoc(activeDoc.id)}
                >
                  Reload
                </button>
              )}
            </div>
          )}
        </div>

        {/* True viewport-centered breadcrumb on desktop (>= 640px) */}
        {!isMobile && activeDoc && (
          <div className="doc-breadcrumb desktop-breadcrumb" data-breadcrumb="true">
            {activeFolderPath.length > 0 && (
              <span className="doc-folder-path">{activeFolderPath.join(' / ')} /</span>
            )}
            <span className="doc-filename">{activeDoc.slug}.md</span>
            {saveState === 'saving' && <span className="save-dot" title="Saving…" />}
            {saveState === 'failed' && (
              <button
                type="button"
                className="conflict-pill"
                onClick={() => void saverRef.current?.flush(activeDoc.id)}
              >
                Not saved — retry
              </button>
            )}
            {saveState === 'conflict' && (
              <button
                type="button"
                className="conflict-pill"
                onClick={() => handleReloadDoc(activeDoc.id)}
              >
                Updated remotely — reload
              </button>
            )}
          </div>
        )}

        <div className="topbar-right">
          <button
            ref={commentsBtnRef}
            type="button"
            className={`topbar-btn comments-menu-btn ${
              (!isMobile && commentsPopoverOpen) || (isMobile && mobileDrawerOpen) ? 'active' : ''
            }`}
            aria-expanded={!isMobile ? commentsPopoverOpen : mobileDrawerOpen}
            onClick={() => {
              setDocMenuOpen(false);
              setFilesMode((m) => (m === 'popover' ? 'closed' : m));
              if (isMobile) {
                setMobileDrawerOpen((open) => {
                  if (!open) {
                    setMobileDrawerView('list');
                    return true;
                  }
                  return false;
                });
              } else {
                setCommentsPopoverOpen((v) => !v);
              }
            }}
          >
            Comments ({openThreads.length})
          </button>

          <button
            type="button"
            className={`topbar-btn dots-btn ${docMenuOpen ? 'active' : ''}`}
            aria-label="Document menu"
            aria-haspopup="menu"
            aria-expanded={docMenuOpen}
            onClick={() => {
              setCommentsPopoverOpen(false);
              setFilesMode((m) => (m === 'popover' ? 'closed' : m));
              setDocMenuOpen((v) => !v);
            }}
          >
            <DotsIcon />
          </button>
        </div>
      </header>

      {/* Transient Popovers (fixed to top bar so they never shift the sheet) */}
      {!isMobile && commentsPopoverOpen && (
        <CommentsPopover
          openThreads={openThreads}
          resolvedThreads={resolvedThreads}
          showCards={showCards}
          caretRight={commentsCaretRight}
          onToggleShowCards={() => setShowCards((v) => !v)}
          onSelectOpen={(id) => {
            setShowCards(true);
            setActiveThreadId(id);
            scrollHighlightIntoView(id);
          }}
          onReopen={handleReopen}
          onClose={() => setCommentsPopoverOpen(false)}
        />
      )}

      {docMenuOpen && (
        <DocumentMenu
          viewMode={viewMode}
          hasDoc={Boolean(activeDoc)}
          authDisabled={authDisabled}
          folders={folders}
          activeFolderId={activeFolderId}
          onSelectViewMode={setViewMode}
          onMoveDocument={(folderId) => void handleMoveDocument(folderId)}
          onCopyMarkdown={handleCopyMarkdown}
          onExportMarkdown={handleExportMarkdown}
          onDeleteDocument={() => void handleDeleteDocument()}
          onSignOut={async () => {
            await saverRef.current?.flushAll();
            await api.logout();
            setUser(null);
          }}
          onClose={() => setDocMenuOpen(false)}
        />
      )}

      <div className="workspace-body">
        {/* Dockable / Popover File Tree (overlaid so paper sheet shifts 0px!) */}
        {filesMode !== 'closed' && (
          <FileTree
            mode={isMobile ? 'popover' : filesMode}
            isMobile={isMobile}
            caretLeft={filesCaretLeft}
            folders={folders}
            docs={docs}
            activeDocId={activeDoc?.id ?? null}
            activeFolderId={activeFolderId}
            onTogglePin={() => setFilesMode((m) => (m === 'docked' ? 'popover' : 'docked'))}
            onSelectDoc={(id) => void loadDoc(id)}
            onCreateDoc={handleNewDoc}
            onCreateFolder={handleNewFolder}
            onRenameFolder={handleRenameFolder}
            onDeleteFolder={(folder) => void handleDeleteFolder(folder)}
            onClosePopover={() => setFilesMode('closed')}
          />
        )}

        {/* Full-Viewport Scroll Stage: Calm Desk + Centered 780px Sheet + Floating 292px Cards */}
        <div ref={stageRef} className="scroll-stage">
          <div className="desk-stage" style={deskMinHeight ? { minHeight: deskMinHeight } : undefined}>
            <div
              className="sheet-scale-shell"
              style={scaledShellHeight !== undefined ? { height: scaledShellHeight } : undefined}
            >
              <main
                ref={sheetRef}
                className="paper-sheet"
                data-paper-sheet="true"
                data-sheet-scale={sheetScale.toFixed(4)}
                style={
                  !isMobile
                    ? {
                        minHeight: minSheetNaturalHeight,
                        ...(sheetScale < 1
                          ? {
                              transform: `scale(${sheetScale})`,
                              transformOrigin: 'top center',
                            }
                          : {}),
                      }
                    : undefined
                }
              >
                <div className="doc-measure" data-doc-measure="true">
                  {activeDoc ? (
                    viewMode === 'rich' ? (
                      <RichEditor
                        docId={activeDoc.id}
                        content={activeDoc.content}
                        revision={activeDoc.revision}
                        sheetScale={sheetScale}
                        openThreads={openThreads}
                        activeThreadId={activeThreadId}
                        onChangeMarkdown={handleEditMarkdown}
                        onStartComment={handleStartComment}
                        onSelectThread={handleSelectThread}
                        onAnchorTopsChange={setAnchorTops}
                      />
                    ) : (
                      <MarkdownEditor
                        docId={activeDoc.id}
                        content={activeDoc.content}
                        revision={activeDoc.revision}
                        sheetScale={sheetScale}
                        openThreads={openThreads}
                        activeThreadId={activeThreadId}
                        onChangeMarkdown={handleEditMarkdown}
                        onStartComment={handleStartComment}
                        onSelectThread={handleSelectThread}
                        onAnchorTopsChange={setAnchorTops}
                      />
                    )
                  ) : (
                    <div className="empty-doc-state">
                      No document selected. Open <strong>Files</strong> and click <strong>+ New</strong> to create one.
                    </div>
                  )}
                </div>
              </main>
            </div>

            {/* Floating 292px Desktop Comment Cards (right: 18px; encroach over sheet when narrow) */}
            {!isMobile && showCards && (
              <CommentGutter
                openThreads={openThreads}
                anchorTops={anchorTops}
                currentUser={user}
                activeThreadId={activeThreadId}
                composer={composer}
                onActivateThread={setActiveThreadId}
                onCreateThread={handleCreateThread}
                onCancelComposer={() => setComposer(null)}
                onReply={handleReply}
                onResolve={handleResolve}
                onMinHeightChange={setCommentLayerHeight}
              />
            )}
          </div>
        </div>

        {/* Mobile Bottom-Half Right Slide-In Drawer (< 640px, NO dark scrim, NO grabber, NO Done) */}
        {isMobile && (
          <MobileCommentsDrawer
            open={mobileDrawerOpen}
            view={mobileDrawerView}
            openThreads={openThreads}
            resolvedThreads={resolvedThreads}
            activeThread={activeThread}
            composer={composer}
            currentUser={user}
            onSelectThread={(id) => {
              setActiveThreadId(id);
              setMobileDrawerView('thread');
              scrollHighlightIntoView(id);
            }}
            onBackToList={() => {
              setActiveThreadId(null);
              setMobileDrawerView('list');
            }}
            onCreateThread={handleCreateThread}
            onCancelComposer={() => setComposer(null)}
            onReply={handleReply}
            onResolve={handleResolve}
            onReopen={handleReopen}
            onClose={() => {
              setMobileDrawerOpen(false);
              setComposer(null);
            }}
          />
        )}
      </div>
    </div>
  );
}
