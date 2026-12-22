import React, { useCallback, useMemo, useState } from 'react';
import type { AuthUser, CommentThread, TextQuoteAnchor } from '../../shared/types';
import { type ComposerDraft, NewCommentCard, ThreadCard } from './ThreadCard';

interface Props {
  openThreads: CommentThread[];
  anchorTops: Record<string, number>;
  currentUser: AuthUser;
  activeThreadId: string | null;
  composer: ComposerDraft | null;
  drawerOpen: boolean;
  onActivateThread: (id: string) => void;
  onCreateThread: (anchor: TextQuoteAnchor, body: string) => Promise<void>;
  onCancelComposer: () => void;
  onReply: (threadId: string, body: string) => Promise<void>;
  onResolve: (threadId: string) => Promise<void>;
}

const CARD_GAP = 12;
const DEFAULT_CARD_HEIGHT = 176;
const MIN_TOP = 16;

export function CommentGutter({
  openThreads,
  anchorTops,
  currentUser,
  activeThreadId,
  composer,
  drawerOpen,
  onActivateThread,
  onCreateThread,
  onCancelComposer,
  onReply,
  onResolve,
}: Props) {
  const [heights, setHeights] = useState<Record<string, number>>({});

  const handleMeasure = useCallback((id: string, height: number) => {
    setHeights((prev) => (prev[id] === height ? prev : { ...prev, [id]: height }));
  }, []);

  // Compute collision-avoided Y positions for open threads + optional active composer
  const { positions, minGutterHeight } = useMemo(() => {
    type Item = { id: string; desiredTop: number; isOrphan: boolean };
    const items: Item[] = openThreads.map((t) => {
      const isOrphan = t.resolved?.status === 'orphaned';
      const measured = anchorTops[t.id];
      return {
        id: t.id,
        desiredTop: isOrphan ? 999999 : Math.max(MIN_TOP, measured ?? MIN_TOP),
        isOrphan,
      };
    });

    if (composer) {
      items.push({
        id: '__composer__',
        desiredTop: Math.max(MIN_TOP, composer.targetTop),
        isOrphan: false,
      });
    }

    items.sort((a, b) => a.desiredTop - b.desiredTop);

    const pos: Record<string, number> = {};
    let cursor = MIN_TOP;
    for (const item of items) {
      const top = item.isOrphan ? Math.max(cursor, MIN_TOP) : Math.max(cursor, item.desiredTop);
      pos[item.id] = top;
      cursor = top + (heights[item.id] ?? DEFAULT_CARD_HEIGHT) + CARD_GAP;
    }

    return { positions: pos, minGutterHeight: Math.max(600, cursor + 80) };
  }, [openThreads, anchorTops, composer, heights]);

  return (
    <aside
      className={`comment-gutter ${drawerOpen ? 'drawer-open' : ''}`}
      style={{ minHeight: minGutterHeight }}
      aria-label="Comments"
    >
      {openThreads.length === 0 && !composer && (
        <div className="gutter-empty-hint">Select text to comment (⌘⌥M)</div>
      )}

      {composer && (
        <NewCommentCard
          draft={composer}
          top={positions.__composer__ ?? Math.max(MIN_TOP, composer.targetTop)}
          onSubmit={onCreateThread}
          onCancel={onCancelComposer}
          onMeasure={handleMeasure}
        />
      )}

      {openThreads.map((thread) => (
        <ThreadCard
          key={thread.id}
          thread={thread}
          currentUser={currentUser}
          top={positions[thread.id] ?? MIN_TOP}
          active={activeThreadId === thread.id}
          onActivate={() => onActivateThread(thread.id)}
          onReply={onReply}
          onResolve={onResolve}
          onMeasure={handleMeasure}
        />
      ))}
    </aside>
  );
}
