import React, { useCallback, useEffect, useRef, useState } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Link from '@tiptap/extension-link';
import Table from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableHeader from '@tiptap/extension-table-header';
import TableCell from '@tiptap/extension-table-cell';
import Placeholder from '@tiptap/extension-placeholder';
import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import type { CommentThread, TextQuoteAnchor } from '../../shared/types';
import { createTextQuoteAnchor, resolveAnchor } from '../../shared/anchor';
import { buildProseMirrorTextIndex, markdownToHtml, prosemirrorToMarkdown } from '../markdownCodec';

interface HighlightState {
  threads: CommentThread[];
  activeThreadId: string | null;
}

const highlightPluginKey = new PluginKey<DecorationSet>('commentHighlights');

function createHighlightExtension(stateRef: React.MutableRefObject<HighlightState>, onClickHighlight: (threadId: string) => void) {
  return Extension.create({
    name: 'commentHighlights',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: highlightPluginKey,
          props: {
            decorations(state) {
              const { threads, activeThreadId } = stateRef.current;
              const open = threads.filter((t) => t.status === 'open');
              if (open.length === 0) return DecorationSet.empty;

              const { plainText, pmPositions } = buildProseMirrorTextIndex(state.doc);
              const fakeMap = { plainText, markdownOffsets: pmPositions };
              const decorations: Decoration[] = [];

              for (const thread of open) {
                const res = resolveAnchor(plainText, thread.anchor, fakeMap);
                if (res.status === 'orphaned' || res.plainStart < 0 || res.plainEnd <= res.plainStart) continue;

                // Emit contiguous text runs so Decorations never cross block boundaries awkwardly
                let runStart = -1;
                let runPrevPm = -1;
                const flush = () => {
                  if (runStart >= 0 && runPrevPm >= runStart) {
                    const cls =
                      activeThreadId === thread.id ? 'comment-highlight active' : 'comment-highlight';
                    decorations.push(
                      Decoration.inline(runStart, runPrevPm + 1, {
                        class: cls,
                        'data-comment-id': thread.id,
                      }),
                    );
                  }
                  runStart = -1;
                  runPrevPm = -1;
                };

                for (let i = res.plainStart; i < Math.min(res.plainEnd, pmPositions.length); i++) {
                  const pmPos = pmPositions[i];
                  if (pmPos < 0) {
                    flush();
                    continue;
                  }
                  if (runStart < 0) {
                    runStart = pmPos;
                    runPrevPm = pmPos;
                  } else if (pmPos === runPrevPm + 1) {
                    runPrevPm = pmPos;
                  } else {
                    flush();
                    runStart = pmPos;
                    runPrevPm = pmPos;
                  }
                }
                flush();
              }

              return DecorationSet.create(state.doc, decorations);
            },
            handleClick(_view, _pos, event) {
              const target = event.target as HTMLElement | null;
              const markEl = target?.closest?.('[data-comment-id]') as HTMLElement | null;
              if (markEl?.dataset.commentId) {
                onClickHighlight(markEl.dataset.commentId);
                return false;
              }
              return false;
            },
          },
        }),
      ];
    },
  });
}

interface HoveredBlock {
  pos: number;
  nodeType: string;
  top: number;
  language?: string;
}

interface SelectionPillPos {
  left: number;
  top: number;
  anchor: TextQuoteAnchor;
  targetTop: number;
}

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

const CODE_LANGUAGES = ['text', 'bash', 'typescript', 'javascript', 'json', 'python', 'sql', 'yaml', 'markdown'];

export function RichEditor({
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
  const wrapRef = useRef<HTMLDivElement>(null);
  const lastExternalKey = useRef(`${docId}:${revision}`);
  const isApplyingExternal = useRef(false);
  const lastTyped = useRef<string | null>(null);
  const highlightStateRef = useRef<HighlightState>({ threads: openThreads, activeThreadId });
  highlightStateRef.current = { threads: openThreads, activeThreadId };

  const onSelectThreadRef = useRef(onSelectThread);
  onSelectThreadRef.current = onSelectThread;

  const [selectionPill, setSelectionPill] = useState<SelectionPillPos | null>(null);
  const [hoveredBlock, setHoveredBlock] = useState<HoveredBlock | null>(null);
  const [blockMenuOpen, setBlockMenuOpen] = useState(false);

  const highlightExtRef = useRef(
    createHighlightExtension(highlightStateRef, (id) => onSelectThreadRef.current(id)),
  );

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Link.configure({ openOnClick: false }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Placeholder.configure({ placeholder: 'Write in Markdown or paste a draft…' }),
      highlightExtRef.current,
    ],
    content: markdownToHtml(content),
    editorProps: {
      attributes: {
        class: 'tiptap-prose',
      },
    },
    onUpdate({ editor: ed }) {
      if (isApplyingExternal.current) return;
      const md = prosemirrorToMarkdown(ed.state.doc);
      lastTyped.current = md;
      onChangeMarkdown(md);
    },
  });

  // Sync external document updates (switching docs or agent MCP edits) without clobbering active typing
  useEffect(() => {
    if (!editor) return;
    const key = `${docId}:${revision}`;
    if (key === lastExternalKey.current) return;
    lastExternalKey.current = key;
    // A save of what is already here changes only the revision. Setting the text again
    // would move the cursor and drop a space just typed at the end of a line.
    if (content === lastTyped.current) return;
    lastTyped.current = null;
    isApplyingExternal.current = true;
    editor.commands.setContent(markdownToHtml(content), false);
    isApplyingExternal.current = false;
  }, [editor, docId, revision, content]);

  // Force ProseMirror decoration refresh when threads or activeThreadId change (zero doc mutation!)
  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.view.dispatch(editor.state.tr.setMeta('commentHighlightsRefresh', true));
  }, [editor, openThreads, activeThreadId]);

  // Measure vertical Y positions of highlighted spans relative to .doc-column-outer top
  const measureAnchorTops = useCallback(() => {
    const wrap = wrapRef.current;
    if (!wrap) return;
    const outer = wrap.closest('.scroll-stage');
    if (!outer) return;
    const outerRect = outer.getBoundingClientRect();
    const scrollTop = outer.scrollTop;

    const tops: Record<string, number> = {};
    for (const thread of openThreads) {
      const el = wrap.querySelector(`[data-comment-id="${thread.id}"]`) as HTMLElement | null;
      if (el) {
        const rect = el.getBoundingClientRect();
        tops[thread.id] = Math.max(16, Math.round(rect.top - outerRect.top + scrollTop - 16));
      }
    }
    onAnchorTopsChange(tops);
  }, [openThreads, onAnchorTopsChange]);

  useEffect(() => {
    const id = requestAnimationFrame(measureAnchorTops);
    window.addEventListener('resize', measureAnchorTops);
    return () => {
      cancelAnimationFrame(id);
      window.removeEventListener('resize', measureAnchorTops);
    };
  }, [measureAnchorTops, content, activeThreadId, sheetScale]);

  // Build TextQuoteAnchor from current TipTap selection
  const buildSelectionAnchor = useCallback((): SelectionPillPos | null => {
    if (!editor || !wrapRef.current) return null;
    const { from, to, empty } = editor.state.selection;
    if (empty || to <= from) return null;

    const { plainText, pmPositions } = buildProseMirrorTextIndex(editor.state.doc);
    let plainStart = -1;
    let plainEnd = -1;
    for (let i = 0; i < pmPositions.length; i++) {
      const p = pmPositions[i];
      if (p < 0) continue;
      if (p >= from && p < to) {
        if (plainStart < 0) plainStart = i;
        plainEnd = i + 1;
      }
    }
    if (plainStart < 0 || plainEnd <= plainStart) return null;
    const anchor = createTextQuoteAnchor(plainText, plainStart, plainEnd);
    if (!anchor.exact.trim()) return null;

    const startCoords = editor.view.coordsAtPos(from);
    const wrapEl = wrapRef.current;
    const wrapRect = wrapEl.getBoundingClientRect();
    const localScale = wrapEl.offsetWidth > 0 ? wrapRect.width / wrapEl.offsetWidth : 1;
    const stage = wrapEl.closest('.scroll-stage');
    const stageRect = stage?.getBoundingClientRect();
    const stageScroll = stage?.scrollTop ?? 0;

    return {
      left: Math.max(44, Math.min(wrapEl.offsetWidth - 150, (startCoords.left - wrapRect.left) / localScale)),
      top: Math.max(24, (startCoords.top - wrapRect.top) / localScale),
      anchor,
      targetTop: stageRect ? Math.max(28, Math.round(startCoords.top - stageRect.top + stageScroll - 16)) : 40,
    };
  }, [editor]);

  useEffect(() => {
    if (!editor) return;
    const onSelectionUpdate = () => {
      setSelectionPill(buildSelectionAnchor());
    };
    editor.on('selectionUpdate', onSelectionUpdate);
    return () => {
      editor.off('selectionUpdate', onSelectionUpdate);
    };
  }, [editor, buildSelectionAnchor]);

  // Keyboard shortcut: Cmd+Option+M / Ctrl+Alt+M to start commenting immediately
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.altKey && e.key.toLowerCase() === 'm') {
        const sel = buildSelectionAnchor();
        if (sel) {
          e.preventDefault();
          setSelectionPill(null);
          onStartComment(sel.anchor, sel.targetTop);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [buildSelectionAnchor, onStartComment]);

  // Subtle hover detection for the single buried `⋮⋮` block handle (Row 9B)
  const handleMouseMove = (e: React.MouseEvent) => {
    if (blockMenuOpen || !editor || !wrapRef.current) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest?.('.block-handle-btn, .block-menu-popover')) return;

    const proseEl = wrapRef.current.querySelector('.tiptap-prose');
    if (!proseEl) return;

    const wrapEl = wrapRef.current;
    const wrapRect = wrapEl.getBoundingClientRect();
    const localScale = wrapEl.offsetWidth > 0 ? wrapRect.width / wrapEl.offsetWidth : 1;
    const mouseY = e.clientY;
    const children = Array.from(proseEl.children) as HTMLElement[];
    for (const child of children) {
      const r = child.getBoundingClientRect();
      if (mouseY >= r.top - 6 && mouseY <= r.bottom + 6) {
        const pos = editor.view.posAtDOM(child, 0);
        const $pos = editor.state.doc.resolve(Math.max(1, Math.min(pos, editor.state.doc.content.size)));
        const topPos = $pos.depth >= 1 ? $pos.before(1) : 0;
        const node = editor.state.doc.nodeAt(topPos);
        if (node) {
          setHoveredBlock({
            pos: topPos,
            nodeType: node.type.name,
            top: Math.round((r.top - wrapRect.top) / localScale + 2),
            language: typeof node.attrs?.language === 'string' ? node.attrs.language : 'text',
          });
        }
        return;
      }
    }
  };

  const runBlockAction = (action: () => void) => {
    if (!editor || !hoveredBlock) return;
    editor.chain().focus().setTextSelection(hoveredBlock.pos + 1).run();
    action();
    setBlockMenuOpen(false);
  };

  const deleteHoveredBlock = () => {
    if (!editor || !hoveredBlock) return;
    const node = editor.state.doc.nodeAt(hoveredBlock.pos);
    if (!node) return;
    editor
      .chain()
      .focus()
      .deleteRange({ from: hoveredBlock.pos, to: hoveredBlock.pos + node.nodeSize })
      .run();
    setBlockMenuOpen(false);
    setHoveredBlock(null);
  };

  const duplicateHoveredBlock = () => {
    if (!editor || !hoveredBlock) return;
    const node = editor.state.doc.nodeAt(hoveredBlock.pos);
    if (!node) return;
    const insertAt = hoveredBlock.pos + node.nodeSize;
    editor.chain().focus().insertContentAt(insertAt, node.toJSON()).run();
    setBlockMenuOpen(false);
  };

  const copyCodeBlock = () => {
    if (!editor || !hoveredBlock) return;
    const node = editor.state.doc.nodeAt(hoveredBlock.pos);
    if (node) {
      void navigator.clipboard?.writeText(node.textContent);
    }
    setBlockMenuOpen(false);
  };

  return (
    <div
      ref={wrapRef}
      className="rich-editor-wrap"
      onMouseMove={handleMouseMove}
      onMouseLeave={() => {
        if (!blockMenuOpen) setHoveredBlock(null);
      }}
    >
      {/* Floating Selection Pill */}
      {selectionPill && (
        <div
          className="selection-pill"
          style={{ left: selectionPill.left, top: selectionPill.top }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            onClick={() => {
              const sel = selectionPill;
              setSelectionPill(null);
              onStartComment(sel.anchor, sel.targetTop);
            }}
          >
            Comment <kbd>⌘⌥M</kbd>
          </button>
        </div>
      )}

      {/* Single buried block handle in existing left margin (zero layout shift!) */}
      {hoveredBlock && (
        <button
          type="button"
          className={`block-handle-btn ${blockMenuOpen ? 'open' : ''}`}
          style={{ top: hoveredBlock.top }}
          aria-label="Block actions"
          onClick={(e) => {
            e.stopPropagation();
            setBlockMenuOpen((o) => !o);
          }}
        >
          ⋮⋮
        </button>
      )}

      {/* Contextual block popover (only visible when explicitly clicked) */}
      {hoveredBlock && blockMenuOpen && (
        <div
          className="block-menu-popover"
          style={{ top: hoveredBlock.top + 28 }}
          onClick={(e) => e.stopPropagation()}
        >
          {hoveredBlock.nodeType === 'table' ? (
            <>
              <div className="block-menu-section">Table</div>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().addRowAfter().run())}
              >
                Add row below
              </button>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().addColumnAfter().run())}
              >
                Add column right
              </button>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().deleteRow().run())}
              >
                Delete row
              </button>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().deleteColumn().run())}
              >
                Delete column
              </button>
              <div className="block-menu-divider" />
              <button type="button" className="block-menu-item danger" onClick={deleteHoveredBlock}>
                Delete table <span>⌫</span>
              </button>
            </>
          ) : hoveredBlock.nodeType === 'codeBlock' ? (
            <>
              <div className="block-menu-section">Code block</div>
              <div className="block-menu-item">
                <span>Language</span>
                <select
                  value={hoveredBlock.language || 'text'}
                  onChange={(e) => {
                    const lang = e.target.value;
                    runBlockAction(() =>
                      editor?.chain().updateAttributes('codeBlock', { language: lang === 'text' ? null : lang }).run(),
                    );
                  }}
                >
                  {CODE_LANGUAGES.map((lang) => (
                    <option key={lang} value={lang}>
                      {lang}
                    </option>
                  ))}
                </select>
              </div>
              <button type="button" className="block-menu-item" onClick={copyCodeBlock}>
                Copy code
              </button>
              <div className="block-menu-divider" />
              <button type="button" className="block-menu-item danger" onClick={deleteHoveredBlock}>
                Delete block <span>⌫</span>
              </button>
            </>
          ) : (
            <>
              <div className="block-menu-section">Turn into</div>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().setParagraph().run())}
              >
                Paragraph
              </button>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().toggleHeading({ level: 1 }).run())}
              >
                Heading 1
              </button>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().toggleHeading({ level: 2 }).run())}
              >
                Heading 2
              </button>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().toggleHeading({ level: 3 }).run())}
              >
                Heading 3
              </button>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().toggleBulletList().run())}
              >
                Bullet list
              </button>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().toggleOrderedList().run())}
              >
                Numbered list
              </button>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().toggleBlockquote().run())}
              >
                Blockquote
              </button>
              <button
                type="button"
                className="block-menu-item"
                onClick={() => runBlockAction(() => editor?.chain().toggleCodeBlock().run())}
              >
                Code block
              </button>
              <div className="block-menu-divider" />
              <button type="button" className="block-menu-item" onClick={duplicateHoveredBlock}>
                Duplicate
              </button>
              <button type="button" className="block-menu-item danger" onClick={deleteHoveredBlock}>
                Delete block <span>⌫</span>
              </button>
            </>
          )}
        </div>
      )}

      <EditorContent editor={editor} onClick={() => setBlockMenuOpen(false)} />
    </div>
  );
}
