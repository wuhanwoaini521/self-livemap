const listeners = new Set<() => void>();
let counts = { search: 0, route: 0, ai: 0, savedSearch: 0, savedRoute: 0, savedAI: 0 };
export const snapshot = () => counts;
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function record(kind: keyof typeof counts) {
  counts = { ...counts, [kind]: counts[kind] + 1 };
  listeners.forEach(fn => fn());
}

// Share concurrent jobs. A failed response never poisons a later retry.
export function memoJob<T>(valid: (result: T) => boolean, ttl: number, hit: "savedRoute" | "savedAI") {
  const cache = new Map<string, { job: Promise<T>; until: number }>();
  return (key: string, run: () => Promise<T>) => {
    const entry = cache.get(key);
    if (entry && entry.until > Date.now()) {
      record(hit);
      return entry.job;
    }
    cache.delete(key);
    if (cache.size >= 256) cache.delete(cache.keys().next().value!);
    const job = run();
    cache.set(key, {job, until: Infinity});
    function settle(ok: boolean) {
      if (cache.get(key)?.job !== job) return;
      if (ok) cache.set(key, {job, until: Date.now() + ttl});
      else cache.delete(key);
    }
    job.then(value => settle(valid(value)), () => settle(false));
    return job;
  };
}
