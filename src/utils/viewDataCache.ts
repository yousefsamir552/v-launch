/**
 * Lightweight in-memory Stale-While-Revalidate (SWR) cache for instant 0ms tab switching.
 *
 * Stores `{ data, updatedAt, inflightPromise }` per cache key (e.g.
 * `tasks:delegated:assigned_to_me`, `tasks:personal`, `tasks:automated`,
 * `reports:models:...`, `reports:velocity:...`, `reports:materials:...`).
 *
 * Invariant: `clearAllViewCache()` MUST be invoked on logout and user switch.
 */

export interface ViewCacheEntry<T = unknown> {
  data: T;
  updatedAt: number;
  inflightPromise?: Promise<T>;
}

const store = new Map<string, ViewCacheEntry<any>>();
const inflightOnly = new Map<string, Promise<any>>();

/** Returns the cached entry for `key`, if present. */
export function getCached<T = unknown>(key: string): ViewCacheEntry<T> | undefined {
  return store.get(key) as ViewCacheEntry<T> | undefined;
}

/** True when `key` is missing from cache OR older than `ttlMs`. */
export function isCacheStale(key: string, ttlMs: number): boolean {
  const entry = store.get(key);
  if (!entry) return true;
  return Date.now() - entry.updatedAt > ttlMs;
}

/** Stores `data` for `key` with the current timestamp. */
export function setCached<T = unknown>(key: string, data: T): ViewCacheEntry<T> {
  const entry: ViewCacheEntry<T> = {
    data,
    updatedAt: Date.now(),
    inflightPromise: undefined
  };
  store.set(key, entry);
  return entry;
}

/**
 * Fetches and caches `key` while deduplicating concurrent in-flight requests.
 * When `force` is false and an in-flight promise already exists for `key`,
 * callers share that same promise instead of hitting the server twice.
 */
export function fetchWithCache<T>(
  key: string,
  fetcher: () => Promise<T>,
  options?: { force?: boolean }
): Promise<T> {
  const existingEntry = store.get(key) as ViewCacheEntry<T> | undefined;
  const activePromise = existingEntry?.inflightPromise || (inflightOnly.get(key) as Promise<T> | undefined);

  if (!options?.force && activePromise) {
    return activePromise;
  }

  const promise = fetcher()
    .then((data) => {
      setCached(key, data);
      return data;
    })
    .finally(() => {
      if (inflightOnly.get(key) === promise) {
        inflightOnly.delete(key);
      }
      const cur = store.get(key);
      if (cur && cur.inflightPromise === promise) {
        cur.inflightPromise = undefined;
      }
    });

  if (existingEntry) {
    existingEntry.inflightPromise = promise;
  } else {
    inflightOnly.set(key, promise);
  }

  return promise;
}

/** Removes all cached entries whose key starts with `prefix`. */
export function invalidateCache(prefix: string): void {
  if (!prefix) return;
  for (const key of Array.from(store.keys())) {
    if (key.startsWith(prefix)) {
      store.delete(key);
    }
  }
  for (const key of Array.from(inflightOnly.keys())) {
    if (key.startsWith(prefix)) {
      inflightOnly.delete(key);
    }
  }
}

/** Clears the entire in-memory SWR cache (call on logout & user switch). */
export function clearAllViewCache(): void {
  store.clear();
  inflightOnly.clear();
}
