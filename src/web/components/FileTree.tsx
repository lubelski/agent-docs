import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { DocumentSummary, FolderRecord } from '../../shared/types';
import { FolderMenu } from './FolderMenu';
import { FolderNameInput } from './FolderNameInput';
import { ChevronDownIcon, ChevronRightIcon, DotsIcon, PinIcon, PopoverCaret } from './Icons';

interface Props {
  mode: 'popover' | 'docked';
  isMobile: boolean;
  caretLeft?: number;
  folders: FolderRecord[];
  docs: DocumentSummary[];
  activeDocId: string | null;
  activeFolderId: string | null;
  onTogglePin: () => void;
  onSelectDoc: (docId: string) => void;
  onCreateDoc: (folderId: string | null) => Promise<void>;
  onCreateFolder: (name: string, parentId: string | null) => Promise<void>;
  onRenameFolder: (folderId: string, name: string) => Promise<void>;
  onDeleteFolder: (folder: FolderRecord) => void;
  onClosePopover: () => void;
}

export function FileTree({
  mode,
  isMobile,
  caretLeft = 24,
  folders,
  docs,
  activeDocId,
  activeFolderId,
  onTogglePin,
  onSelectDoc,
  onCreateDoc,
  onCreateFolder,
  onRenameFolder,
  onDeleteFolder,
  onClosePopover,
}: Props) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [splitMenuOpen, setSplitMenuOpen] = useState(false);
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [folderNameDraft, setFolderNameDraft] = useState('');
  const [folderError, setFolderError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [folderMenu, setFolderMenu] = useState<{ folder: FolderRecord; at: { x: number; y: number } } | null>(null);
  const closeFolderMenu = useCallback(() => setFolderMenu(null), []);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (creatingFolder) {
      folderInputRef.current?.focus();
    }
  }, [creatingFolder]);

  // Index folders by parentId and docs by folderId
  const { childrenByParent, docsByFolder } = useMemo(() => {
    const fMap = new Map<string | null, FolderRecord[]>();
    for (const f of folders) {
      const key = f.parentId ?? null;
      const list = fMap.get(key) ?? [];
      list.push(f);
      fMap.set(key, list);
    }
    for (const list of fMap.values()) {
      list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    }

    const dMap = new Map<string | null, DocumentSummary[]>();
    for (const d of docs) {
      const key = d.folderId ?? null;
      const list = dMap.get(key) ?? [];
      list.push(d);
      dMap.set(key, list);
    }
    for (const list of dMap.values()) {
      list.sort((a, b) => a.slug.localeCompare(b.slug, undefined, { sensitivity: 'base' }));
    }

    return { childrenByParent: fMap, docsByFolder: dMap };
  }, [folders, docs]);

  const toggleFolder = (folderId: string) => {
    setCollapsed((prev) => ({ ...prev, [folderId]: !prev[folderId] }));
  };

  const handleSubmitFolder = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const trimmed = folderNameDraft.trim();
    if (!trimmed || busy) return;
    setBusy(true);
    setFolderError(null);
    try {
      await onCreateFolder(trimmed, null);
      setFolderNameDraft('');
      setCreatingFolder(false);
    } catch (err) {
      setFolderError((err as Error).message || 'Could not create folder');
    } finally {
      setBusy(false);
    }
  };

  const renderFolderNode = (folder: FolderRecord, depth: number): React.ReactNode => {
    const isCollapsed = Boolean(collapsed[folder.id]);
    const childFolders = childrenByParent.get(folder.id) ?? [];
    const childDocs = docsByFolder.get(folder.id) ?? [];
    const chevron = (
      <span className="tree-chevron">
        {isCollapsed ? <ChevronRightIcon size={10} /> : <ChevronDownIcon size={10} />}
      </span>
    );

    return (
      <div key={folder.id} className="tree-branch">
        {renamingId === folder.id ? (
          <div className="tree-folder-line">
            <div className="tree-folder-row renaming" style={{ paddingLeft: 10 + depth * 14 }}>
              {chevron}
              <FolderNameInput
                name={folder.name}
                onSave={(name) => onRenameFolder(folder.id, name)}
                onDone={() => setRenamingId(null)}
              />
            </div>
          </div>
        ) : (
          <div
            className={`tree-folder-line ${folderMenu?.folder.id === folder.id ? 'menu-open' : ''}`}
            onContextMenu={(e) => {
              e.preventDefault();
              setFolderMenu({ folder, at: { x: e.clientX, y: e.clientY } });
            }}
          >
            <button
              type="button"
              className="tree-folder-row"
              style={{ paddingLeft: 10 + depth * 14 }}
              aria-expanded={!isCollapsed}
              onClick={() => toggleFolder(folder.id)}
            >
              {chevron}
              <span className="tree-folder-name">{folder.name}</span>
            </button>
            <button
              type="button"
              className="tree-folder-menu-btn"
              aria-label={`Options for folder ${folder.name}`}
              aria-haspopup="menu"
              onClick={(e) => {
                const { left, bottom } = e.currentTarget.getBoundingClientRect();
                setFolderMenu({ folder, at: { x: left, y: bottom + 2 } });
              }}
            >
              <DotsIcon />
            </button>
          </div>
        )}

        {!isCollapsed && (
          <div className="tree-children">
            {childFolders.map((cf) => renderFolderNode(cf, depth + 1))}
            {childDocs.map((doc) => (
              <button
                key={doc.id}
                type="button"
                className={`tree-doc-row ${activeDocId === doc.id ? 'active' : ''}`}
                style={{ paddingLeft: 26 + depth * 14 }}
                onClick={() => {
                  onSelectDoc(doc.id);
                  if (mode === 'popover') onClosePopover();
                }}
              >
                <span className="tree-doc-name">{doc.slug}.md</span>
                {doc.openCommentCount > 0 && <span className="tree-doc-count">{doc.openCommentCount}</span>}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  };

  const rootFolders = childrenByParent.get(null) ?? [];
  const rootDocs = docsByFolder.get(null) ?? [];
  const isDocked = mode === 'docked' && !isMobile;

  return (
    <aside
      className={`file-tree ${isDocked ? 'docked' : 'popover'}`}
      data-file-tree-mode={isDocked ? 'docked' : 'popover'}
      aria-label="Files"
      onClick={(e) => {
        e.stopPropagation();
        if (splitMenuOpen) setSplitMenuOpen(false);
      }}
    >
      {!isDocked && <PopoverCaret style={{ left: caretLeft }} />}

      {/* 42px header: NO "FILES" title — left pin icon button, right "+ New | ▾" split button */}
      <div className="file-tree-header">
        {!isMobile ? (
          <button
            type="button"
            className={`pin-btn ${isDocked ? 'pinned' : ''}`}
            title={isDocked ? 'Unpin to popover' : 'Dock file tree'}
            aria-label={isDocked ? 'Unpin file tree' : 'Dock file tree'}
            aria-pressed={isDocked}
            onClick={onTogglePin}
          >
            <PinIcon filled={isDocked} />
          </button>
        ) : (
          <div />
        )}

        <div className="split-new-wrap" onClick={(e) => e.stopPropagation()}>
          <div className="split-new-btn">
            <button
              type="button"
              className="split-new-primary"
              disabled={busy}
              onClick={async () => {
                setSplitMenuOpen(false);
                await onCreateDoc(activeFolderId);
                if (mode === 'popover') onClosePopover();
              }}
            >
              + New
            </button>
            <span className="split-new-divider" />
            <button
              type="button"
              className={`split-new-caret ${splitMenuOpen ? 'open' : ''}`}
              aria-label="New options"
              aria-expanded={splitMenuOpen}
              onClick={() => setSplitMenuOpen((v) => !v)}
            >
              <ChevronDownIcon size={9} />
            </button>
          </div>

          {splitMenuOpen && (
            <div className="split-new-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                className="split-new-item"
                onClick={async () => {
                  setSplitMenuOpen(false);
                  await onCreateDoc(activeFolderId);
                  if (mode === 'popover') onClosePopover();
                }}
              >
                New document
              </button>
              <button
                type="button"
                role="menuitem"
                className="split-new-item"
                onClick={() => {
                  setSplitMenuOpen(false);
                  setCreatingFolder(true);
                  setFolderError(null);
                  setFolderNameDraft('');
                }}
              >
                New folder
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Tree body */}
      <div className="file-tree-body">
        {creatingFolder && (
          <form className="new-folder-form" onSubmit={(e) => void handleSubmitFolder(e)}>
            <input
              ref={folderInputRef}
              type="text"
              className="new-folder-input"
              placeholder="Folder name…"
              value={folderNameDraft}
              onChange={(e) => {
                setFolderNameDraft(e.target.value);
                setFolderError(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setCreatingFolder(false);
                  setFolderError(null);
                }
              }}
            />
            <div className="new-folder-actions">
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setCreatingFolder(false);
                  setFolderError(null);
                }}
              >
                Cancel
              </button>
              <button type="submit" className="btn-primary" disabled={!folderNameDraft.trim() || busy}>
                Create
              </button>
            </div>
            {folderError && <div className="new-folder-error">{folderError}</div>}
          </form>
        )}

        {rootFolders.map((folder) => renderFolderNode(folder, 0))}

        {rootDocs.map((doc) => (
          <button
            key={doc.id}
            type="button"
            className={`tree-doc-row root-doc ${activeDocId === doc.id ? 'active' : ''}`}
            onClick={() => {
              onSelectDoc(doc.id);
              if (mode === 'popover') onClosePopover();
            }}
          >
            <span className="tree-doc-name">{doc.slug}.md</span>
            {doc.openCommentCount > 0 && <span className="tree-doc-count">{doc.openCommentCount}</span>}
          </button>
        ))}

        {rootFolders.length === 0 && rootDocs.length === 0 && !creatingFolder && (
          <div className="tree-empty">No documents yet.</div>
        )}
      </div>

      {folderMenu && (
        <FolderMenu
          folderName={folderMenu.folder.name}
          at={folderMenu.at}
          onRename={() => setRenamingId(folderMenu.folder.id)}
          onDelete={() => onDeleteFolder(folderMenu.folder)}
          onClose={closeFolderMenu}
        />
      )}
    </aside>
  );
}
