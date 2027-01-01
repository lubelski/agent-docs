import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';

interface Props {
  folderName: string;
  /** Where the pointer was, or the corner of the button that opened it. */
  at: { x: number; y: number };
  onRename: () => void;
  onDelete: () => void;
  onClose: () => void;
}

const EDGE = 8;

export function FolderMenu({ folderName, at, onRename, onDelete, onClose }: Props) {
  const menuRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState(at);

  // Keep the whole menu on screen
  useLayoutEffect(() => {
    const { width, height } = menuRef.current!.getBoundingClientRect();
    setPosition({
      x: Math.max(EDGE, Math.min(at.x, window.innerWidth - width - EDGE)),
      y: Math.max(EDGE, Math.min(at.y, window.innerHeight - height - EDGE)),
    });
  }, [at]);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) onClose();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // Closes this menu only, not the file tree under it
      e.stopImmediatePropagation();
      onClose();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('scroll', onClose, true);
    window.addEventListener('resize', onClose);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('scroll', onClose, true);
      window.removeEventListener('resize', onClose);
    };
  }, [onClose]);

  return (
    <div
      ref={menuRef}
      className="folder-menu"
      role="menu"
      aria-label={`Folder ${folderName}`}
      style={{ left: position.x, top: position.y }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <button type="button" role="menuitem" className="macos-menu-row" onClick={() => { onClose(); onRename(); }}>
        Rename
      </button>
      <div className="macos-menu-divider" />
      <button type="button" role="menuitem" className="macos-menu-row danger" onClick={() => { onClose(); onDelete(); }}>
        Delete folder…
      </button>
    </div>
  );
}
