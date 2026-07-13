const KEY = "travel-tracker/places";
const EMPTY = { version: 1, places: [] };

export function createLocalAdapter(storage = window.localStorage, key = KEY) {
  return {
    async load() {
      const raw = storage.getItem(key);
      if (!raw) return { doc: structuredClone(EMPTY), revision: null };
      try {
        const doc = JSON.parse(raw);
        if (!doc || !Array.isArray(doc.places)) return { doc: structuredClone(EMPTY), revision: null };
        return { doc, revision: null };
      } catch {
        // Corrupt local cache must never brick the app; the remote is the truth.
        return { doc: structuredClone(EMPTY), revision: null };
      }
    },

    // localStorage has no revisions, so it can never conflict.
    async save(doc) {
      storage.setItem(key, JSON.stringify(doc));
      return null;
    },
  };
}
