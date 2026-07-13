const MAX_CONFLICT_RETRIES = 3;

function newer(a, b) {
  return Date.parse(a.updatedAt) >= Date.parse(b.updatedAt) ? a : b;
}

/**
 * Last-write-wins per place ID, compared on updatedAt.
 * Tombstones (status: null) are ordinary records and win like any other, which
 * is what stops a cleared place being resurrected by the other device's copy.
 */
export function mergePlaces(localPlaces, remotePlaces) {
  const byId = new Map();
  for (const p of [...localPlaces, ...remotePlaces]) {
    const existing = byId.get(p.id);
    byId.set(p.id, existing ? newer(existing, p) : p);
  }
  return [...byId.values()]
    .map((p) => ({ ...p }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function createStore(adapter) {
  let places = new Map();
  let revision = null;
  let dirty = false;
  const listeners = new Set();

  const emit = () => listeners.forEach((fn) => fn());
  const toDoc = () => ({ version: 1, places: [...places.values()] });
  const fromDoc = (doc) => new Map((doc?.places ?? []).map((p) => [p.id, p]));

  return {
    async load() {
      const { doc, revision: rev } = await adapter.load();
      places = fromDoc(doc);
      revision = rev;
      emit();
    },

    getAll() {
      return [...places.values()];
    },

    get(id) {
      return places.get(id) ?? null;
    },

    setStatus(input, status) {
      const existing = places.get(input.id);
      places.set(input.id, {
        ...existing,
        ...input,
        status,
        updatedAt: new Date().toISOString(),
      });
      dirty = true;
      emit();
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    async flush() {
      if (!dirty) return;
      for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
        try {
          revision = await adapter.save(toDoc(), revision);
          dirty = false;
          return;
        } catch (err) {
          if (err.name !== "ConflictError" || attempt === MAX_CONFLICT_RETRIES) throw err;
          const { doc, revision: rev } = await adapter.load();
          places = fromDoc({ places: mergePlaces(this.getAll(), doc?.places ?? []) });
          revision = rev;
          emit();
        }
      }
    },
  };
}
