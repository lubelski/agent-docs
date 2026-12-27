import React, { useState } from 'react';
import type { CommentThread } from '../../shared/types';
import { formatRelativeTime } from '../api';
import { PopoverCaret } from './Icons';

interface Props {
  openThreads: CommentThread[];
  resolvedThreads: CommentThread[];
  showCards: boolean;
  caretRight?: number;
  onToggleShowCards: () => void;
  onSelectOpen: (threadId: string) => void;
  onReopen: (threadId: string) => Promise<void>;
  onClose: () => void;
}

export function CommentsPopover({
  openThreads,
  resolvedThreads,
  showCards,
  caretRight = 72,
  onToggleShowCards,
  onSelectOpen,
  onReopen,
  onClose,
}: Props) {
  const [tab, setTab] = useState<'open' | 'resolved'>(openThreads.length > 0 ? 'open' : 'resolved');
  const list = tab === 'open' ? openThreads : resolvedThreads;

  return (
    <div
      className="comments-popover"
      role="dialog"
      aria-label="Document comments"
      onClick={(e) => e.stopPropagation()}
    >
      <PopoverCaret style={{ right: caretRight }} />

      {/* Top toggle: Show cards */}
      <div className="popover-toggle-row">
        <span className="popover-toggle-label">Show cards</span>
        <button
          type="button"
          role="switch"
          aria-checked={showCards}
          aria-label="Show cards"
          className={`toggle-switch ${showCards ? 'on' : ''}`}
          onClick={onToggleShowCards}
        >
          <span className="toggle-thumb" />
        </button>
      </div>

      <div className="popover-tabs">
        <button
          type="button"
          className={`popover-tab ${tab === 'open' ? 'active' : ''}`}
          onClick={() => setTab('open')}
        >
          Open ({openThreads.length})
        </button>
        <button
          type="button"
          className={`popover-tab ${tab === 'resolved' ? 'active' : ''}`}
          onClick={() => setTab('resolved')}
        >
          Resolved ({resolvedThreads.length})
        </button>
      </div>

      <div className="popover-list">
        {list.length === 0 ? (
          <div className="popover-empty">
            {tab === 'open' ? 'No open comments.' : 'No resolved comments yet.'}
          </div>
        ) : (
          list.map((t) => {
            const latest = t.messages[t.messages.length - 1];
            const count = t.messages.length;
            const quote =
              t.anchor.exact.length > 76 ? `${t.anchor.exact.slice(0, 73)}…` : t.anchor.exact;
            return (
              <div
                key={t.id}
                className="popover-item"
                onClick={() => {
                  if (tab === 'open') {
                    onSelectOpen(t.id);
                    onClose();
                  }
                }}
              >
                <div className="popover-item-header">
                  <span>
                    {count} {count === 1 ? 'comment' : 'comments'} · {formatRelativeTime(t.updatedAt)}
                  </span>
                  {tab === 'resolved' && (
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
                <div className="quote-box">
                  <div className="quote-bar" />
                  <div className={`quote-text ${tab === 'resolved' || t.resolved?.status === 'orphaned' ? 'orphaned' : ''}`}>
                    {quote}
                  </div>
                </div>
                {latest && (
                  <div className="popover-item-body">
                    {latest.authorType === 'agent' ? `${latest.author}: ${latest.body}` : latest.body}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
