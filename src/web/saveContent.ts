export interface SaveApi<R extends { document: { content: string; revision: number } }> {
  updateDoc: (docId: string, input: { content: string; expectedRevision: number }) => Promise<R>;
  getDoc: (docId: string) => Promise<R>;
}

/** The HTTP status of a failed request. Undefined when no reply came at all. */
export function errorStatus(error: unknown): number | undefined {
  return (error as { status?: number } | null)?.status;
}

/** Worth sending again as it is: the server could not be reached, or it broke. */
export function isTemporaryFailure(error: unknown): boolean {
  const status = errorStatus(error);
  return status === undefined || status >= 500;
}

/**
 * Makes a save that recognizes its own earlier work. When a reply is lost, the server may
 * have stored the text already, and sending it again would look like someone else's change.
 */
export function createContentSaver<R extends { document: { content: string; revision: number } }>(api: SaveApi<R>) {
  const unanswered = new Map<string, Set<string>>();

  return async (docId: string, content: string, expectedRevision: number): Promise<R> => {
    try {
      const result = await api.updateDoc(docId, { content, expectedRevision });
      unanswered.delete(docId);
      return result;
    } catch (error) {
      const sent = unanswered.get(docId) ?? new Set<string>();
      if (isTemporaryFailure(error)) {
        unanswered.set(docId, sent.add(content));
        throw error;
      }
      if (errorStatus(error) !== 409 || sent.size === 0) throw error;
      const current = await api.getDoc(docId);
      const oursIsLatest = current.document.revision === expectedRevision + 1 && sent.has(current.document.content);
      if (!oursIsLatest) throw error;
      if (current.document.content !== content) {
        const result = await api.updateDoc(docId, { content, expectedRevision: current.document.revision });
        unanswered.delete(docId);
        return result;
      }
      unanswered.delete(docId);
      return current;
    }
  };
}
