import React, { useState } from 'react';
import type { FolderRecord } from '../../shared/types';
import { CheckIcon, ChevronRightIcon, PopoverCaret } from './Icons';

interface Props {
  viewMode: 'rich' | 'markdown';
  hasDoc: boolean;
  authDisabled: boolean;
  folders: FolderRecord[];
  activeFolderId: string | null;
  onSelectViewMode: (mode: 'rich' | 'markdown') => void;
  onMoveDocument: (folderId: string | null) => void;
  onCopyMarkdown: () => void;
  onExportMarkdown: () => void;
  onDeleteDocument: () => void;
  onSignOut: () => void;
  onClose: () => void;
}

// Every folder with its full path, parents before their children
function folderRows(folders: FolderRecord[]): Array<{ id: string; path: string }> {
  const byId = new Map(folders.map((f) => [f.id, f]));
  const pathOf = (f: FolderRecord): string => {
    const parent = f.parentId ? byId.get(f.parentId) : undefined;
    return parent ? `${pathOf(parent)} / ${f.name}` : f.name;
  };
  return folders
    .map((f) => ({ id: f.id, path: pathOf(f) }))
    .sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }));
}

function CheckRow({ label, checked, onSelect }: { label: string; checked: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={checked}
      className={`macos-menu-row ${checked ? 'selected' : ''}`}
      onClick={onSelect}
    >
      <span className="macos-check-slot">{checked ? <CheckIcon /> : null}</span>
      <span className="macos-row-label" title={label}>{label}</span>
    </button>
  );
}

function Submenu({
  label,
  open,
  onOpenChange,
  children,
}: {
  label: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <div
      className="macos-submenu-anchor"
      onMouseEnter={() => onOpenChange(true)}
      onMouseLeave={() => onOpenChange(false)}
    >
      {/* A tap sends mouseenter and then click, so a click opens and never toggles */}
      <button
        type="button"
        role="menuitem"
        aria-haspopup="menu"
        aria-expanded={open}
        className={`macos-menu-row ${open ? 'active' : ''}`}
        onClick={() => onOpenChange(true)}
      >
        <span>{label}</span>
        <span className="macos-menu-chevron">
          <ChevronRightIcon size={10} />
        </span>
      </button>
      {open && (
        <div className="macos-submenu-wrap">
          <div className="macos-submenu" role="menu" aria-label={label}>
            {children}
          </div>
        </div>
      )}
    </div>
  );
}

export function DocumentMenu({
  viewMode,
  hasDoc,
  authDisabled,
  folders,
  activeFolderId,
  onSelectViewMode,
  onMoveDocument,
  onCopyMarkdown,
  onExportMarkdown,
  onDeleteDocument,
  onSignOut,
  onClose,
}: Props) {
  const [openSubmenu, setOpenSubmenu] = useState<'view' | 'move' | null>(null);

  return (
    <div
      className="macos-menu"
      role="menu"
      aria-label="Document menu"
      onClick={(e) => e.stopPropagation()}
    >
      <PopoverCaret style={{ right: 6 }} />

      <Submenu label="View" open={openSubmenu === 'view'} onOpenChange={(open) => setOpenSubmenu(open ? 'view' : null)}>
        <CheckRow label="Rich" checked={viewMode === 'rich'} onSelect={() => { onSelectViewMode('rich'); onClose(); }} />
        <CheckRow label="Markdown" checked={viewMode === 'markdown'} onSelect={() => { onSelectViewMode('markdown'); onClose(); }} />
      </Submenu>

      {hasDoc && folders.length > 0 && (
        <Submenu label="Move to" open={openSubmenu === 'move'} onOpenChange={(open) => setOpenSubmenu(open ? 'move' : null)}>
          <CheckRow label="Top level" checked={activeFolderId === null} onSelect={() => { onMoveDocument(null); onClose(); }} />
          {folderRows(folders).map(({ id, path }) => (
            <CheckRow key={id} label={path} checked={activeFolderId === id} onSelect={() => { onMoveDocument(id); onClose(); }} />
          ))}
        </Submenu>
      )}

      <div className="macos-menu-divider" />

      <button
        type="button"
        role="menuitem"
        className="macos-menu-row"
        disabled={!hasDoc}
        onClick={() => {
          onCopyMarkdown();
          onClose();
        }}
      >
        Copy Markdown
      </button>

      <button
        type="button"
        role="menuitem"
        className="macos-menu-row"
        disabled={!hasDoc}
        onClick={() => {
          onExportMarkdown();
          onClose();
        }}
      >
        Export .md
      </button>

      <div className="macos-menu-divider" />

      <button
        type="button"
        role="menuitem"
        className="macos-menu-row danger"
        disabled={!hasDoc}
        onClick={() => {
          onDeleteDocument();
          onClose();
        }}
      >
        Delete document…
      </button>

      {!authDisabled && (
        <>
          <div className="macos-menu-divider" />
          <button
            type="button"
            role="menuitem"
            className="macos-menu-row muted"
            onClick={() => {
              onSignOut();
              onClose();
            }}
          >
            Sign out
          </button>
        </>
      )}
    </div>
  );
}
