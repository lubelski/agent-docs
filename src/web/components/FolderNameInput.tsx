import React, { useRef, useState } from 'react';

interface Props {
  name: string;
  /** Rejects with the reason when the name is refused. */
  onSave: (name: string) => Promise<void>;
  onDone: () => void;
}

/** Edits a folder's name in its row. Enter or clicking away saves, and Escape leaves it as it was. */
export function FolderNameInput({ name, onSave, onDone }: Props) {
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const finished = useRef(false);

  const finish = async (save: boolean) => {
    if (finished.current) return;
    finished.current = true;
    const next = draft.trim();
    if (save && next && next !== name) {
      try {
        await onSave(next);
      } catch (err) {
        finished.current = false;
        setError((err as Error).message || 'Could not rename the folder');
        return;
      }
    }
    onDone();
  };

  return (
    <>
      <input
        className="tree-rename-input"
        aria-label="Folder name"
        aria-invalid={error !== null}
        autoFocus
        onFocus={(e) => e.target.select()}
        value={draft}
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          // Enter may only be choosing a word in an input method
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') void finish(true);
          if (e.key === 'Escape') {
            e.stopPropagation();
            void finish(false);
          }
        }}
        onBlur={() => void finish(true)}
      />
      {error && <div className="tree-rename-error" role="alert">{error}</div>}
    </>
  );
}
