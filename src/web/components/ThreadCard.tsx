import React, { useEffect, useRef, useState } from 'react';
import type { AuthUser, CommentThread, TextQuoteAnchor } from '../../shared/types';
import { formatRelativeTime } from '../api';

export interface ComposerDraft {
  anchor: TextQuoteAnchor;
  targetTop: number;
}

function QuoteDisplay({ anchor, orphaned }: { anchor: TextQuoteAnchor; orphaned: boolean }) {
  const exact = anchor.exact.replace(/\s+/g, ' ').trim();

  if (orphaned) {
    const clamped = exact.length > 96 ? `${exact.slice(0, 93)}…` : exact;
    return (
      <div className="quote-box">
        <div className="quote-bar" />
        <div className="quote-text orphaned">{clamped}</div>
      </div>
    );
  }

  // Tiny selection: pad with muted surrounding context so a 1-word quote makes sense at a glance
  if (exact.length < 18 && (anchor.prefix || anchor.suffix)) {
    const pre = anchor.prefix.replace(/\s+/g, ' ').slice(-18).trimStart();
    const suf = anchor.suffix.replace(/\s+/g, ' ').slice(0, 18).trimEnd();
    return (
      <div className="quote-box">
        <div className="quote-bar" />
        <div className="quote-text">
          {pre && <span className="quote-context">…{pre}</span>}
          <span className="quote-exact-bold">{exact}</span>
          {suf && <span className="quote-context">{suf}…</span>}
        </div>
      </div>
    );
  }

  // Large selection: start … end clamp so the quote box stays compact
  if (exact.length > 110) {
    const startPart = exact.slice(0, 48).trimEnd();
    const endPart = exact.slice(-44).trimStart();
    return (
      <div className="quote-box">
        <div className="quote-bar" />
        <div className="quote-text">
          {startPart} … {endPart}
        </div>
      </div>
    );
  }

  return (
    <div className="quote-box">
      <div className="quote-bar" />
      <div className="quote-text">{exact}</div>
    </div>
  );
}

interface ThreadCardProps {
  thread: CommentThread;
  currentUser: AuthUser;
  top: number;
  active: boolean;
  onActivate: () => void;
  onReply: (threadId: string, body: string) => Promise<void>;
  onResolve: (threadId: string) => Promise<void>;
  onMeasure: (id: string, height: number) => void;
}

export function ThreadCard({
  thread,
  currentUser,
  top,
  active,
  onActivate,
  onReply,
  onResolve,
  onMeasure,
}: ThreadCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [replyOpen, setReplyOpen] = useState(false);
  const [expandedAll, setExpandedAll] = useState(false);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const report = () => onMeasure(thread.id, el.offsetHeight);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [thread.id, onMeasure]);

  useEffect(() => {
    if (replyOpen) {
      textareaRef.current?.focus({ preventScroll: true });
    }
  }, [replyOpen]);

  const orphaned = thread.resolved?.status === 'orphaned';
  const count = thread.messages.length;
  const latestTs = thread.messages[count - 1]?.createdAt || thread.updatedAt;
  const shouldCollapse = !active && !replyOpen && !expandedAll && count >= 4;

  const visibleMessages = shouldCollapse
    ? [thread.messages[0], thread.messages[count - 1]]
    : thread.messages;

  const isSelfMessage = (author: string, authorType: 'human' | 'agent') =>
    authorType === 'human' &&
    (author.toLowerCase() === currentUser.displayName.toLowerCase() ||
      author.toLowerCase() === currentUser.username.toLowerCase());

  const handleSend = async () => {
    const trimmed = draft.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onReply(thread.id, trimmed);
      setDraft('');
      setReplyOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const handleResolve = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (busy) return;
    setBusy(true);
    try {
      await onResolve(thread.id);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      ref={cardRef}
      className={`thread-card ${active ? 'active' : ''}`}
      style={{ top }}
      data-thread-id={thread.id}
      onClick={onActivate}
    >
      {/* Slim top bar */}
      <div className="thread-topbar">
        <span className="thread-topbar-count">
          {count} {count === 1 ? 'comment' : 'comments'}
        </span>
        <span className="thread-topbar-ts">{formatRelativeTime(latestTs)}</span>
      </div>

      {/* Uniform-width chat message stream (Row 14 locked bones) */}
      <div className="thread-stream">
        <QuoteDisplay anchor={thread.anchor} orphaned={orphaned} />

        {visibleMessages.map((msg, idx) => {
          const self = isSelfMessage(msg.author, msg.authorType);
          return (
            <React.Fragment key={msg.id}>
              {shouldCollapse && idx === 1 && (
                <button
                  type="button"
                  className="collapsed-replies-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedAll(true);
                    onActivate();
                  }}
                >
                  {count - 2} earlier replies
                </button>
              )}
              {self ? (
                <div className="msg-box self">
                  <span className="msg-self-ts">{formatRelativeTime(msg.createdAt)}</span>
                  <span className="msg-body">{msg.body}</span>
                </div>
              ) : (
                <div className="msg-box other">
                  <div className="msg-other-header">
                    <span className="msg-other-author">
                      {msg.author}
                      {msg.authorType === 'agent' && <span className="agent-tag">agent</span>}
                    </span>
                    <span className="msg-other-ts">{formatRelativeTime(msg.createdAt)}</span>
                  </div>
                  <div className="msg-body">{msg.body}</div>
                </div>
              )}
            </React.Fragment>
          );
        })}
      </div>

      {/* Full-bleed reply input + bottom action bar */}
      {replyOpen ? (
        <>
          <div className="thread-input-wrap" onClick={(e) => e.stopPropagation()}>
            <textarea
              ref={textareaRef}
              className="thread-textarea"
              placeholder="Write a reply…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void handleSend();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setReplyOpen(false);
                }
              }}
            />
          </div>
          <div className="thread-footer" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="btn-subtle" disabled={busy} onClick={handleResolve}>
              Resolve
            </button>
            <div className="thread-footer-actions">
              <button type="button" className="btn-ghost" onClick={() => setReplyOpen(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn-primary"
                disabled={!draft.trim() || busy}
                onClick={() => void handleSend()}
              >
                Reply
              </button>
            </div>
          </div>
        </>
      ) : (
        <div className="thread-footer" onClick={(e) => e.stopPropagation()}>
          <button
            type="button"
            className="reply-trigger"
            onClick={() => {
              onActivate();
              setReplyOpen(true);
            }}
          >
            Reply…
          </button>
          <button type="button" className="btn-subtle" disabled={busy} onClick={handleResolve}>
            Resolve
          </button>
        </div>
      )}
    </div>
  );
}

interface NewCommentCardProps {
  draft: ComposerDraft;
  top: number;
  onSubmit: (anchor: TextQuoteAnchor, body: string) => Promise<void>;
  onCancel: () => void;
  onMeasure: (id: string, height: number) => void;
}

export function NewCommentCard({ draft, top, onSubmit, onCancel, onMeasure }: NewCommentCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    textareaRef.current?.focus({ preventScroll: true });
  }, [draft.anchor.exact]);

  useEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const report = () => onMeasure('__composer__', el.offsetHeight);
    report();
    const ro = new ResizeObserver(report);
    ro.observe(el);
    return () => ro.disconnect();
  }, [onMeasure]);

  const handleSubmit = async () => {
    const trimmed = body.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    try {
      await onSubmit(draft.anchor, trimmed);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div ref={cardRef} className="thread-card active" style={{ top }} data-composer="true">
      <div className="thread-topbar">
        <span className="thread-topbar-count">New comment</span>
        <span className="thread-topbar-ts">now</span>
      </div>
      <div className="thread-stream">
        <QuoteDisplay anchor={draft.anchor} orphaned={false} />
      </div>
      <div className="thread-input-wrap">
        <textarea
          ref={textareaRef}
          className="thread-textarea"
          placeholder="Add a comment…"
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
              e.preventDefault();
              void handleSubmit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              onCancel();
            }
          }}
        />
      </div>
      <div className="thread-footer">
        <span className="kbd-hint">⌘↵ to post</span>
        <div className="thread-footer-actions">
          <button type="button" className="btn-ghost" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className="btn-primary"
            disabled={!body.trim() || busy}
            onClick={() => void handleSubmit()}
          >
            Comment
          </button>
        </div>
      </div>
    </div>
  );
}
