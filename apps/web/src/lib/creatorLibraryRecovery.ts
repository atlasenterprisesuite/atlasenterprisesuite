type LibraryOptions = {
  signal: AbortSignal;
  current: () => boolean;
  onRetry: () => void;
  timeoutMs?: number;
  delayMs?: number;
};

type ReadRows<T> = (signal: AbortSignal) => Promise<T[]>;

function transient(error: unknown) {
  if (error instanceof TypeError) return true; // fetch network failure
  return typeof error === 'object' && error !== null && 'status' in error
    && typeof error.status === 'number' && [408, 502, 503, 504].includes(error.status);
}

// Scope the retry policy to the two library GETs. Never replay generation or saves.
export async function recoverLibrary<P, A>(
  projects: ReadRows<P>, assets: ReadRows<A>, options: LibraryOptions
): Promise<[P[], A[]]> {
  const group = new AbortController();
  const cancel = () => group.abort();
  options.signal.addEventListener('abort', cancel, { once: true });
  function check() {
    if (options.signal.aborted || group.signal.aborted || !options.current()) {
      throw new Error('library_context_changed');
    }
  }

  async function read<T>(load: ReadRows<T>): Promise<T[]> {
    for (let attempt = 0; ; attempt++) {
      check();
      const request = new AbortController();
      const stop = () => request.abort();
      group.signal.addEventListener('abort', stop, { once: true });
      let timer: ReturnType<typeof setTimeout> | undefined;
      let expired = false;
      try {
        const interrupted = new Promise<never>((_, reject) => {
          request.signal.addEventListener('abort', () => reject(new Error('library_interrupted')), { once: true });
          timer = setTimeout(() => {
            expired = true;
            stop();
          }, options.timeoutMs ?? 12000);
        });
        const rows = await Promise.race([load(request.signal), interrupted]);
        check();
        if (!Array.isArray(rows)) throw new Error('invalid_library_response');
        return rows;
      } catch (error) {
        check();
        if (attempt > 0 || (!expired && !transient(error))) throw error;
      } finally {
        clearTimeout(timer);
        group.signal.removeEventListener('abort', stop);
      }
      options.onRetry();
      check();
      await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(wait);
          group.signal.removeEventListener('abort', done);
          resolve();
        };
        const wait = setTimeout(done, options.delayMs ?? 800);
        group.signal.addEventListener('abort', done, { once: true });
      });
    }
  }

  try {
    const result = await Promise.all([read(projects), read(assets)]);
    check();
    return result;
  } finally {
    options.signal.removeEventListener('abort', cancel);
    cancel();
  }
}
