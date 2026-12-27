import React, { useState } from 'react';
import { CheckIcon, ChevronRightIcon, PopoverCaret } from './Icons';

interface Props {
  viewMode: 'rich' | 'markdown';
  hasDoc: boolean;
  authDisabled: boolean;
  onSelectViewMode: (mode: 'rich' | 'markdown') => void;
  onCopyMarkdown: () => void;
  onExportMarkdown: () => void;
  onDeleteDocument: () => void;
  onSignOut: () => void;
  onClose: () => void;
}

export function DocumentMenu({
  viewMode,
  hasDoc,
  authDisabled,
  onSelectViewMode,
  onCopyMarkdown,
  onExportMarkdown,
  onDeleteDocument,
  onSignOut,
  onClose,
}: Props) {
  const [viewSubmenuOpen, setViewSubmenuOpen] = useState(false);

  return (
    <div
      className="macos-menu"
      role="menu"
      aria-label="Document menu"
      onClick={(e) => e.stopPropagation()}
    >
      <PopoverCaret style={{ right: 6 }} />

      {/* View ▸ row with left-opening submenu */}
      <div
        className="macos-submenu-anchor"
        onMouseEnter={() => setViewSubmenuOpen(true)}
        onMouseLeave={() => setViewSubmenuOpen(false)}
      >
        <button
          type="button"
          role="menuitem"
          aria-haspopup="menu"
          aria-expanded={viewSubmenuOpen}
          className={`macos-menu-row ${viewSubmenuOpen ? 'active' : ''}`}
          onClick={() => setViewSubmenuOpen((v) => !v)}
        >
          <span>View</span>
          <span className="macos-menu-chevron">
            <ChevronRightIcon size={10} />
          </span>
        </button>

        {viewSubmenuOpen && (
          <div className="macos-submenu-wrap">
            <div className="macos-submenu" role="menu" aria-label="View mode">
              <button
                type="button"
                role="menuitemradio"
                aria-checked={viewMode === 'rich'}
                className={`macos-menu-row ${viewMode === 'rich' ? 'selected' : ''}`}
                onClick={() => {
                  onSelectViewMode('rich');
                  onClose();
                }}
              >
                <span className="macos-check-slot">{viewMode === 'rich' ? <CheckIcon /> : null}</span>
                <span className="macos-row-label">Rich</span>
              </button>
              <button
                type="button"
                role="menuitemradio"
                aria-checked={viewMode === 'markdown'}
                className={`macos-menu-row ${viewMode === 'markdown' ? 'selected' : ''}`}
                onClick={() => {
                  onSelectViewMode('markdown');
                  onClose();
                }}
              >
                <span className="macos-check-slot">{viewMode === 'markdown' ? <CheckIcon /> : null}</span>
                <span className="macos-row-label">Markdown</span>
                <span className="macos-shortcut">⌘M</span>
              </button>
            </div>
          </div>
        )}
      </div>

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
        Delete document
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
