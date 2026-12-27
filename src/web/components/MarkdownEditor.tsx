import React, { useCallback, useEffect, useRef, useState } from 'react';
import { EditorState, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import { Decoration, type DecorationSet, EditorView, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
import { markdown } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags } from '@lezer/highlight';
import type { CommentThread, TextQuoteAnchor } from '../../shared/types';
import { buildPlainTextMap, markdownRangeToPlainRange } from '../../shared/markdownMap';
import { createTextQuoteAnchor, resolveAnchor } from '../../shared/anchor';

const calmMarkdownHighlight = HighlightStyle.define([
  { tag: tags.heading, fontWeight: '700', color: '#1c1c1a' },
  { tag: tags.processingInstruction, color: '#8a8a82' },
  { tag: tags.strong, fontWeight: '700', color: '#1c1c1a' },
  { tag: tags.emphasis, fontStyle: 'italic', color: '#1c1c1a' },
  { tag: tags.monospace, color: '#6d28d9' },
  { tag: tags.link, color: '#1d4ed8' },
  { tag: tags.url, color: '#8a8a82' },
  { tag: tags.quote, color: '#575752' },
  { tag: tags.meta, color: '#8a8a82' },
]);

const setHighlightsEffect = StateEffect.define<DecorationSet>();

const highlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const eff of tr.effects) {
      if (eff.is(setHighlightsEffect)) next = eff.value;
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

interface Props {
  docId: string;
  content: string;
  revision: number;
  sheetScale?: number;
  openThreads: CommentThread[];
  activeThreadId: string | null;
  onChangeMarkdown: (nextMarkdown: string) => void;
  onStartComment: (anchor: TextQuoteAnchor, targetTop: number) => void;
  onSelectThread: (threadId: string) => void;
  onAnchorTopsChange: (tops: Record<string, number>) => void;
}

export function MarkdownEditor({
  docId,
  content,
  revision,
  sheetScale = 1,
  openThreads,
  activeThreadId,
  onChangeMarkdown,
  onStartComment,
  onSelectThread,
  onAnchorTopsChange,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lastExternalKey = useRef(`${docId}:${revision}`);
  const applyingExternal = useRef(false);
  const onChangeRef = useRef(onChangeMarkdown);
  onChangeRef.current = onChangeMarkdown;
  const onSelectRef = useRef(onSelectThread);
  onSelectRef.current = onSelectThread;

  const [pill, setPill] = useState<{ left: number; top: number; anchor: TextQuoteAnchor; targetTop: number } | null>(null);

  const buildSelectionFromView = useCallback((view: EditorView) => {
    const sel = view.state.selection.main;
    if (sel.empty || !hostRef.current) return null;
    const raw = view.state.doc.toString();
    const map = buildPlainTextMap(raw);
    const plainRange = markdownRangeToPlainRange(map, sel.from, sel.to);
    if (plainRange.end <= plainRange.start) return null;
    const anchor = createTextQuoteAnchor(map.plainText, plainRange.start, plainRange.end);
    if (!anchor.exact.trim()) return null;

    const coords = view.coordsAtPos(sel.from);
    if (!coords) return null;
    const hostEl = hostRef.current;
    const hostRect = hostEl.getBoundingClientRect();
    const localScale = hostEl.offsetWidth > 0 ? hostRect.width / hostEl.offsetWidth : 1;
    const stage = hostEl.closest('.scroll-stage');
    const stageRect = stage?.getBoundingClientRect();
    const stageScroll = stage?.scrollTop ?? 0;

    return {
      left: Math.max(0, Math.min(hostEl.offsetWidth - 150, (coords.left - hostRect.left) / localScale)),
      top: Math.max(24, (coords.top - hostRect.top) / localScale),
      anchor,
      targetTop: stageRect ? Math.max(28, Math.round(coords.top - stageRect.top + stageScroll - 16)) : 40,
    };
  }, []);

  useEffect(() => {
    if (!hostRef.current) return;
    const state = EditorState.create({
      doc: content,
      extensions: [
        lineNumbers(),
        history(),
        keymap.of([...defaultKeymap, ...historyKeymap]),
        markdown(),
        syntaxHighlighting(calmMarkdownHighlight),
        EditorView.lineWrapping,
        highlightField,
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !applyingExternal.current) {
            onChangeRef.current(update.state.doc.toString());
          }
          if (update.selectionSet) {
            setPill(buildSelectionFromView(update.view));
          }
        }),
        EditorView.domEventHandlers({
          click(event) {
            const target = event.target as HTMLElement | null;
            const mark = target?.closest?.('[data-comment-id]') as HTMLElement | null;
            if (mark?.dataset.commentId) {
              onSelectRef.current(mark.dataset.commentId);
            }
            return false;
          },
        }),
      ],
    });

    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Mount once per docId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docId]);

  // Sync external updates (e.g. agent MCP edit while in Markdown mode)
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const key = `${docId}:${revision}`;
    if (key === lastExternalKey.current) return;
    lastExternalKey.current = key;
    const current = view.state.doc.toString();
    if (current !== content) {
      applyingExternal.current = true;
      view.dispatch({ changes: { from: 0, to: current.length, insert: content } });
      applyingExternal.current = false;
    }
  }, [docId, revision, content]);

  // Highlight anchored comments directly in raw Markdown via AST source map
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const raw = view.state.doc.toString();
    const map = buildPlainTextMap(raw);
    const ranges: Array<{ from: number; to: number; id: string; active: boolean }> = [];

    for (const thread of openThreads) {
      const res = resolveAnchor(raw, thread.anchor, map);
      if (res.status === 'orphaned' || res.markdownEnd <= res.markdownStart) continue;
      ranges.push({
        from: Math.max(0, Math.min(res.markdownStart, raw.length)),
        to: Math.max(0, Math.min(res.markdownEnd, raw.length)),
        id: thread.id,
        active: activeThreadId === thread.id,
      });
    }

    ranges.sort((a, b) => a.from - b.from || a.to - b.to);
    const builder = new RangeSetBuilder<Decoration>();
    for (const r of ranges) {
      if (r.to > r.from) {
        builder.add(
          r.from,
          r.to,
          Decoration.mark({
            class: r.active ? 'cm-comment-highlight active' : 'cm-comment-highlight',
            attributes: { 'data-comment-id': r.id },
          }),
        );
      }
    }
    view.dispatch({ effects: setHighlightsEffect.of(builder.finish()) });

    // Measure vertical Y positions for gutter alignment
    requestAnimationFrame(() => {
      const host = hostRef.current;
      const stage = host?.closest('.scroll-stage');
      if (!host || !stage) return;
      const stageRect = stage.getBoundingClientRect();
      const scrollTop = stage.scrollTop;
      const tops: Record<string, number> = {};
      for (const r of ranges) {
        const coords = view.coordsAtPos(r.from);
        if (coords) {
          tops[r.id] = Math.max(28, Math.round(coords.top - stageRect.top + scrollTop - 16));
        }
      }
      onAnchorTopsChange(tops);
    });
  }, [openThreads, activeThreadId, content, sheetScale, onAnchorTopsChange]);

  // Cmd+Option+M / Ctrl+Alt+M shortcut in Markdown mode
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.key.toLowerCase() === 'm') {
        const view = viewRef.current;
        if (!view) return;
        const sel = buildSelectionFromView(view);
        if (sel) {
          e.preventDefault();
          setPill(null);
          onStartComment(sel.anchor, sel.targetTop);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [buildSelectionFromView, onStartComment]);

  return (
    <div className="markdown-editor-wrap" ref={hostRef}>
      {pill && (
        <div
          className="selection-pill"
          style={{ left: pill.left, top: pill.top }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            onClick={() => {
              const s = pill;
              setPill(null);
              onStartComment(s.anchor, s.targetTop);
            }}
          >
            Comment <kbd>⌘⌥M</kbd>
          </button>
        </div>
      )}
    </div>
  );
}
