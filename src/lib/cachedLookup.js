export function createCachedLookup({ ttlMs, load }) {
  const entries = new Map();

  return {
    get(key, input) {
      const entry = entries.get(key);
      if (entry?.pending) return entry.pending;
      if (entry && entry.expiresAt > Date.now()) return Promise.resolve(entry.items);

      const pending = Promise.resolve().then(() => load(input)).then((items) => {
        if (entries.get(key)?.pending === pending) {
          entries.set(key, { items, expiresAt: Date.now() + ttlMs });
        }
        return items;
      }, (error) => {
        if (entries.get(key)?.pending === pending) entries.delete(key);
        throw error;
      });
      entries.set(key, { pending });
      return pending;
    },

    invalidate(key) {
      entries.delete(key);
    }
  };
}
