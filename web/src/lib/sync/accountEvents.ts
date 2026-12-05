export type UploadProblems = (roomId: string, problems: readonly string[]) => void;

/** Small in-tab signals that have no query of their own. */
export class AccountEvents {
  private readonly outboxListeners = new Set<() => void>();
  private readonly uploadListeners = new Set<UploadProblems>();

  onOutboxChanged(listener: () => void): () => void {
    this.outboxListeners.add(listener);
    return () => this.outboxListeners.delete(listener);
  }

  outboxChanged(): void {
    for (const listener of this.outboxListeners) listener();
  }

  onUploadProblems(listener: UploadProblems): () => void {
    this.uploadListeners.add(listener);
    return () => this.uploadListeners.delete(listener);
  }

  uploadProblems(roomId: string, problems: readonly string[]): void {
    for (const listener of this.uploadListeners) listener(roomId, problems);
  }
}
