export interface StoredDraft {
  key: string;
  docId: string;
  /** The page that wrote it. Each page load has its own. */
  pageId: string;
  username: string;
  content: string;
  /** The revision the text was written on top of. */
  revision: number;
  /** Text last sent to the server without an answer, so it may be stored there. */
  sent: string | null;
  writtenAt: number;
}

export type UnsavedText = Pick<StoredDraft, 'content' | 'revision' | 'sent'>;

const DATABASE = 'agent-docs';
const DRAFTS = 'drafts';
const WRITE_EVERY_MS = 500;
const LOCK_PREFIX = 'agent-docs-page-';

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const opening = indexedDB.open(DATABASE, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(DRAFTS, { keyPath: 'key' });
    opening.onsuccess = () => resolve(opening.result);
    opening.onerror = () => reject(opening.error);
  });
}

/**
 * Keeps unsaved text on disk, so that it survives a browser crash or a restart of the device.
 * Without working browser storage it does nothing, and text is only kept in the page.
 */
export class DraftStore {
  private readonly pageId = Array.from(crypto.getRandomValues(new Uint32Array(3)), (n) => n.toString(36)).join('');
  private readonly database: Promise<IDBDatabase | null>;
  private changed = new Set<string>();
  private obsolete = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly options: {
      unsaved: (docId: string) => UnsavedText | null;
      username: () => string;
    },
  ) {
    this.database = Promise.resolve().then(openDatabase).catch(() => null);
    // Held until the page is gone, however it goes, which tells other pages whose text is still in use
    void navigator.locks?.request(LOCK_PREFIX + this.pageId, () => new Promise(() => {})).catch(() => {});
  }

  /** Call when a document's unsaved text changes, or is no longer unsaved. */
  noteChange(docId: string): void {
    this.changed.add(docId);
    this.timer ??= setTimeout(() => void this.writeNow(), WRITE_EVERY_MS);
  }

  /** Deletes a draft another page left, together with the next write, so text is never in neither place. */
  remove(draft: StoredDraft): void {
    this.obsolete.add(draft.key);
    this.noteChange(draft.docId);
  }

  async writeNow(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const database = await this.database;
    if (!database || (this.changed.size === 0 && this.obsolete.size === 0)) return;
    const changed = [...this.changed];
    const obsolete = [...this.obsolete];
    this.changed.clear();
    this.obsolete.clear();
    try {
      // "strict" waits for the disk, which a restart of the device needs
      const drafts = database.transaction(DRAFTS, 'readwrite', { durability: 'strict' }).objectStore(DRAFTS);
      for (const docId of changed) {
        const key = `${this.pageId}:${docId}`;
        const text = this.options.unsaved(docId);
        if (!text) {
          drafts.delete(key);
          continue;
        }
        const draft: StoredDraft = {
          key,
          docId,
          pageId: this.pageId,
          username: this.options.username(),
          content: text.content,
          revision: text.revision,
          sent: text.sent,
          writtenAt: Date.now(),
        };
        drafts.put(draft);
      }
      for (const key of obsolete) drafts.delete(key);
    } catch {
      // The text is still in the page
    }
  }

  /** This person's drafts from pages that are gone, newest first. */
  async leftBehind(): Promise<StoredDraft[]> {
    try {
      const database = await this.database;
      if (!database) return [];
      const all = await new Promise<StoredDraft[]>((resolve, reject) => {
        const reading = database.transaction(DRAFTS).objectStore(DRAFTS).getAll();
        reading.onsuccess = () => resolve(reading.result as StoredDraft[]);
        reading.onerror = () => reject(reading.error);
      });
      const held = (await navigator.locks?.query())?.held ?? [];
      const open = new Set(held.map((lock) => lock.name));
      return all
        .filter(
          (draft) =>
            draft.pageId !== this.pageId &&
            draft.username === this.options.username() &&
            !this.obsolete.has(draft.key) &&
            !open.has(LOCK_PREFIX + draft.pageId),
        )
        .sort((a, b) => b.writtenAt - a.writtenAt);
    } catch {
      return [];
    }
  }
}

/**
 * The revision a draft left behind builds on, or null when the server already has its text.
 * A page often closes before it hears that its last save arrived, so that is checked first:
 * otherwise saved text would come back later as a conflict with whatever was written since.
 */
export async function revisionToBuildOn(
  draft: UnsavedText,
  document: { content: string; revision: number },
  getRevisionContent: (revision: number) => Promise<string>,
): Promise<number | null> {
  if (draft.content === document.content) return null;
  if (draft.revision >= document.revision) return draft.revision;
  const next = draft.revision + 1;
  const nextContent = next === document.revision ? document.content : await getRevisionContent(next).catch(() => null);
  if (nextContent === null) return draft.revision;
  if (nextContent === draft.content) return null;
  return nextContent === draft.sent ? next : draft.revision;
}
