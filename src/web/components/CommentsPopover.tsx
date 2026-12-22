import React, { useState } from 'react';
import type { CommentThread } from '../../shared/types';
import { formatRelativeTime } from '../api';

interface Props {
  openThreads: CommentThread[];
  resolvedThreads: CommentThread[];
  onSelectOpen: (threadId: string) => void;
  onReopen: (threadId: string) => Promise<void>;
  onClose: () => void;
}

export function CommentsPopover({
  openThreads,
  resolvedThreads,
  onSelectOpen,
  onReopen,
  onClose,
}: Props) {
  const [tab, setTab] = useState<'open' | 'resolved'>(openThreads.length > 0 ? 'open' : 'resolved');
  const list = tab === 'open' ? openThreads : resolvedThreads;

  return (
    <div className="comments-popover" role="dialog" aria-label="Document comments">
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
            const first = t.messages[0];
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
                    {first?.author || 'Comment'} · {formatRelativeTime(t.updatedAt)}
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
                {first && <div className="popover-item-body">{first.body}</div>}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
