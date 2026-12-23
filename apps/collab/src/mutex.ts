/** All WebSocket messages and HTTP operations for a document share this FIFO. */
export class DocumentMutex {
  private readonly tails = new Map<string, Promise<void>>();
  async acquire(id: string): Promise<() => void> {
    const previous = this.tails.get(id) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>(resolve => { release = resolve; });
    this.tails.set(id, next);
    await previous;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      release();
      if (this.tails.get(id) === next) this.tails.delete(id);
    };
  }
  async run<T>(id: string, operation: () => Promise<T>): Promise<T> {
    const release = await this.acquire(id);
    try { return await operation(); } finally { release(); }
  }
}
