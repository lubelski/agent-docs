import React, { useEffect, useRef, useState } from 'react';
import type { AuthUser, CommentThread, TextQuoteAnchor } from '../../shared/types';
import { formatRelativeTime } from '../api';
import { CloseIcon } from './Icons';
import type { ComposerDraft } from './ThreadCard';

interface Props {
  open: boolean;
  view: 'list' | 'thread' | 'composer';
  openThreads: CommentThread[];
  resolvedThreads: CommentThread[];
  activeThread: CommentThread | null;
  composer: ComposerDraft | null;
  currentUser: AuthUser;
  onSelectThread: (threadId: string) => void;
  onBackToList: () => void;
  onCreateThread: (anchor: TextQuoteAnchor, body: string) => Promise<void>;
  onCancelComposer: () => void;
  onReply: (threadId: string, body: string) => Promise<void>;
  onResolve: (threadId: string) => Promise<void>;
  onReopen: (threadId: string) => Promise<void>;
  onClose: () => void;
}

export function MobileCommentsDrawer({
  open,
  view,
  openThreads,
  resolvedThreads,
  activeThread,
  composer,
  currentUser,
  onSelectThread,
  onBackToList,
  onCreateThread,
  onCancelComposer,
  onReply,
  onResolve,
  onReopen,
  onClose,
}: Props) {
  const [tab, setTab] = useState<'open' | 'resolved'>('open');
  const [replyDraft, setReplyDraft] = useState('');
  const [composerDraft, setComposerDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const composerInputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setReplyDraft('');
  }, [activeThread?.id]);

  useEffect(() => {
    if (open && view === 'composer') {
      setComposerDraft('');
      setTimeout(() => composerInputRef.current?.focus({ preventScroll: true }), 120);
    }
  }, [open, view, composer?.anchor.exact]);

  const isSelfMessage = (author: string, authorType: 'human' | 'agent') =>
    authorType === 'human' &&
    (author.toLowerCase() === currentUser.displayName.toLowerCase() ||
      author.toLowerCase() === currentUser.username.toLowerCase());

  const handleSendReply = async () => {
    if (!activeThread || !replyDraft.trim() || busy) return;
    setBusy(true);
    try {
      await onReply(activeThread.id, replyDraft.trim());
      setReplyDraft('');
    } finally {
      setBusy(false);
    }
  };

  const handleResolveThread = async () => {
    if (!activeThread || busy) return;
    setBusy(true);
    try {
      await onResolve(activeThread.id);
      onBackToList();
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async () => {
    if (!composer || !composerDraft.trim() || busy) return;
    setBusy(true);
    try {
      await onCreateThread(composer.anchor, composerDraft.trim());
      setComposerDraft('');
    } finally {
      setBusy(false);
    }
  };

  const list = tab === 'open' ? openThreads : resolvedThreads;

  return (
    <aside
      className={`mobile-drawer ${open ? 'open' : ''}`}
      data-mobile-drawer="true"
      data-mobile-drawer-view={view}
      aria-label="Comments drawer"
      aria-hidden={!open}
      onClick={(e) => e.stopPropagation()}
    >
      {view === 'composer' && composer ? (
        <>
          <div className="mobile-drawer-header">
            <div className="mobile-drawer-header-left">
              <button
                type="button"
                className="mobile-back-btn"
                onClick={() => {
                  onCancelComposer();
                  onBackToList();
                }}
              >
                ← All
              </button>
              <span className="mobile-drawer-meta">New comment</span>
            </div>
            <button
              type="button"
              className="mobile-close-btn"
              aria-label="Close comments"
              onClick={() => {
                onCancelComposer();
                onClose();
              }}
            >
              <CloseIcon />
            </button>
          </div>

          <div className="mobile-drawer-scroll">
            <div className="mobile-quote-line">
              <div className="quote-bar" />
              <div className="quote-text">{composer.anchor.exact.replace(/\s+/g, ' ').trim()}</div>
            </div>
            <textarea
              ref={composerInputRef}
              className="mobile-composer-textarea"
              placeholder="Add a comment…"
              value={composerDraft}
              onChange={(e) => setComposerDraft(e.target.value)}
            />
          </div>

          <div className="mobile-drawer-footer">
            <button
              type="button"
              className="mobile-btn-secondary"
              onClick={() => {
                onCancelComposer();
                onClose();
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              className="mobile-btn-primary"
              disabled={!composerDraft.trim() || busy}
              onClick={() => void handleCreate()}
            >
              Comment
            </button>
          </div>
        </>
      ) : view === 'thread' && activeThread ? (
        <>
          <div className="mobile-drawer-header">
            <div className="mobile-drawer-header-left">
              <button type="button" className="mobile-back-btn" onClick={onBackToList}>
                ← All
              </button>
              <span className="mobile-drawer-meta">
                {activeThread.messages.length}{' '}
                {activeThread.messages.length === 1 ? 'comment' : 'comments'}
              </span>
            </div>
            <button
              type="button"
              className="mobile-close-btn"
              aria-label="Close comments"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>

          <div className="mobile-drawer-scroll">
            <div className="mobile-quote-line">
              <div className="quote-bar" />
              <div
                className={`quote-text ${activeThread.resolved?.status === 'orphaned' ? 'orphaned' : ''}`}
              >
                {activeThread.anchor.exact.replace(/\s+/g, ' ').trim()}
              </div>
            </div>

            <div className="mobile-thread-messages">
              {activeThread.messages.map((msg) => {
                const self = isSelfMessage(msg.author, msg.authorType);
                return self ? (
                  <div key={msg.id} className="msg-box self">
                    <span className="msg-self-ts">{formatRelativeTime(msg.createdAt)}</span>
                    <span className="msg-body">{msg.body}</span>
                  </div>
                ) : (
                  <div key={msg.id} className="msg-box other">
                    <div className="msg-other-header">
                      <span className="msg-other-author">
                        {msg.author}
                        {msg.authorType === 'agent' && <span className="agent-tag">agent</span>}
                      </span>
                      <span className="msg-other-ts">{formatRelativeTime(msg.createdAt)}</span>
                    </div>
                    <div className="msg-body">{msg.body}</div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="mobile-reply-dock">
            <textarea
              className="mobile-reply-textarea"
              placeholder="Reply…"
              value={replyDraft}
              onChange={(e) => setReplyDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleSendReply();
                }
              }}
            />
            <div className="mobile-drawer-footer">
              <button
                type="button"
                className="mobile-btn-secondary"
                disabled={busy}
                onClick={() => void handleResolveThread()}
              >
                Resolve
              </button>
              <button
                type="button"
                className="mobile-btn-primary"
                disabled={!replyDraft.trim() || busy}
                onClick={() => void handleSendReply()}
              >
                Reply
              </button>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="mobile-drawer-header">
            <span className="mobile-drawer-title">Comments</span>
            <button
              type="button"
              className="mobile-close-btn"
              aria-label="Close comments"
              onClick={onClose}
            >
              <CloseIcon />
            </button>
          </div>

          <div className="mobile-drawer-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'open'}
              className={`mobile-drawer-tab ${tab === 'open' ? 'active' : ''}`}
              onClick={() => setTab('open')}
            >
              Open ({openThreads.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'resolved'}
              className={`mobile-drawer-tab ${tab === 'resolved' ? 'active' : ''}`}
              onClick={() => setTab('resolved')}
            >
              Resolved ({resolvedThreads.length})
            </button>
          </div>

          <div className="mobile-drawer-scroll mobile-list-scroll">
            {list.length === 0 ? (
              <div className="popover-empty">
                {tab === 'open' ? 'No open comments.' : 'No resolved comments yet.'}
              </div>
            ) : (
              list.map((t) => {
                const latest = t.messages[t.messages.length - 1];
                const quote =
                  t.anchor.exact.length > 84 ? `${t.anchor.exact.slice(0, 81)}…` : t.anchor.exact;
                return (
                  <div
                    key={t.id}
                    className="mobile-list-card"
                    onClick={() => {
                      if (tab === 'open') onSelectThread(t.id);
                    }}
                  >
                    <div className="mobile-list-quote-row">
                      <div className="mobile-quote-line compact">
                        <div className="quote-bar" />
                        <div
                          className={`quote-text ${tab === 'resolved' || t.resolved?.status === 'orphaned' ? 'orphaned' : ''}`}
                        >
                          {quote}
                        </div>
                      </div>
                      {tab === 'open' ? (
                        <span className="mobile-list-chevron">›</span>
                      ) : (
                        <button
                          type="button"
                          className="btn-subtle"
                          onClick={(e) => {
                            e.stopPropagation();
                            void onReopen(t.id);
                          }}
                        >
                          Reopen
                        </button>
                      )}
                    </div>

                    {latest && (
                      <>
                        <div className="mobile-list-author-row">
                          <span className="msg-other-author">
                            {latest.author}
                            {latest.authorType === 'agent' && <span className="agent-tag">agent</span>}
                          </span>
                          <span className="msg-other-ts">{formatRelativeTime(latest.createdAt)}</span>
                        </div>
                        <div className="mobile-list-body">{latest.body}</div>
                      </>
                    )}

                    <div className="mobile-list-count">
                      {t.messages.length} {t.messages.length === 1 ? 'comment' : 'comments'}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
    </aside>
  );
}
