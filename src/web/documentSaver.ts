export interface SavedDocument {
  id: string;
  revision: number;
}

interface Entry {
  /** The revision the text was written on top of. */
  revision: number;
  /** Text the server does not have yet. */
  draft: string | null;
  /** Text on its way to the server. */
  sending: string | null;
  /** Text last sent without an answer, so the server may have it. */
  sent: string | null;
  timer: ReturnType<typeof setTimeout> | null;
  saving: Promise<void> | null;
  /** The last save did not go through. */
  failed: boolean;
}

export interface DocumentSaverOptions<T extends SavedDocument> {
  delayMs: number;
  retryMs: number;
  save: (docId: string, content: string, expectedRevision: number) => Promise<T>;
  /** `hasNewerText` is true when more was typed while this save was on its way. */
  onSaved: (docId: string, saved: T, hasNewerText: boolean) => void;
  onError: (docId: string, error: unknown) => void;
  /** The unsaved text of a document changed, or is no longer unsaved. */
  onUnsavedChange?: (docId: string) => void;
  /** Whether to send the same text again after `retryMs`. */
  shouldRetry: (error: unknown) => boolean;
  /** Whether a save of this text finishes even if the page closes. */
  outlivesPage: (content: string) => boolean;
}

/**
 * Saves edits a moment after typing stops, separately for each document, so that a save
 * belongs to the document it was typed in whichever one is open when it finishes.
 * A document has one save on its way at a time: the next needs the revision it returns.
 */
export class DocumentSaver<T extends SavedDocument> {
  private entries = new Map<string, Entry>();

  constructor(private readonly options: DocumentSaverOptions<T>) {}

  edit(docId: string, content: string, revision: number): void {
    let entry = this.entries.get(docId);
    if (!entry) {
      entry = { revision, draft: null, sending: null, sent: null, timer: null, saving: null, failed: false };
      this.entries.set(docId, entry);
    }
    // While text is unsaved, it still builds on the revision it started from
    if (entry.draft === null && !entry.saving) entry.revision = Math.max(entry.revision, revision);
    entry.draft = content;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = setTimeout(() => void this.flush(docId), this.options.delayMs);
    this.options.onUnsavedChange?.(docId);
  }

  /** Takes over text an earlier page left unsaved, on exactly the revision it was written on. */
  restore(docId: string, content: string, revision: number): void {
    this.discard(docId);
    this.edit(docId, content, revision);
  }

  /** Saves what is waiting now. Failures go to `onError`, and the text is kept. */
  async flush(docId: string): Promise<void> {
    const entry = this.entries.get(docId);
    if (!entry) return;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = null;
    while (entry.saving) await entry.saving;
    if (entry.draft === null || this.entries.get(docId) !== entry) return;
    entry.saving = this.saveDraft(docId, entry, entry.draft);
    await entry.saving;
  }

  flushAll(): Promise<void[]> {
    return Promise.all([...this.entries.keys()].map((docId) => this.flush(docId)));
  }

  /** Whether closing the page now would lose text, after `flushAll` has sent what it can. */
  wouldLoseText(): boolean {
    return [...this.entries.values()].some(
      (e) => e.draft !== null || (e.sending !== null && (e.failed || !this.options.outlivesPage(e.sending))),
    );
  }

  hasFailed(docId: string): boolean {
    return this.entries.get(docId)?.failed ?? false;
  }

  /** The newest text the server has not confirmed, with the revision it builds on. */
  unsaved(docId: string): { content: string; revision: number; sent: string | null } | null {
    const entry = this.entries.get(docId);
    const content = entry?.draft ?? entry?.sending ?? null;
    return entry && content !== null ? { content, revision: entry.revision, sent: entry.sent } : null;
  }

  isBusy(docId: string): boolean {
    return this.unsaved(docId) !== null;
  }

  /** Forgets unsaved text. A save already on its way still reaches the server. */
  discard(docId: string): void {
    const entry = this.entries.get(docId);
    if (entry?.timer) clearTimeout(entry.timer);
    this.entries.delete(docId);
    this.options.onUnsavedChange?.(docId);
  }

  private async saveDraft(docId: string, entry: Entry, content: string): Promise<void> {
    entry.draft = null;
    entry.sending = content;
    entry.sent = content;
    this.options.onUnsavedChange?.(docId);
    let saved: T;
    try {
      saved = await this.options.save(docId, content, entry.revision);
    } catch (error) {
      entry.saving = null;
      entry.sending = null;
      entry.draft ??= content;
      entry.failed = true;
      if (this.entries.get(docId) !== entry) return;
      if (!entry.timer && this.options.shouldRetry(error)) {
        entry.timer = setTimeout(() => void this.flush(docId), this.options.retryMs);
      }
      this.options.onError(docId, error);
      return;
    }
    entry.saving = null;
    entry.sending = null;
    entry.sent = null;
    entry.failed = false;
    entry.revision = saved.revision;
    if (this.entries.get(docId) !== entry) return;
    this.options.onUnsavedChange?.(docId);
    this.options.onSaved(docId, saved, entry.draft !== null);
  }
}
