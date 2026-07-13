const MAX_CONFLICT_RETRIES = 3;

// `updatedAt` comes from each device's own clock, not a shared server clock.
// A device with a badly wrong clock will therefore win conflicts it
// shouldn't. This is an accepted limitation of last-write-wins, not a bug.
function newer(a, b) {
  const ta = Date.parse(a.updatedAt);
  const tb = Date.parse(b.updatedAt);
  if (ta !== tb) return ta > tb ? a : b;
  // Equal timestamps: break the tie with a comparison that is deterministic
  // and independent of argument order, so two devices merging the same pair
  // of records always agree on the winner. Using `>=` over the local side
  // here would make the winner depend on which side is "local", so two
  // devices editing the same place in the same millisecond would each keep
  // their own value and never converge (ping-pong forever).
  return JSON.stringify(a) <= JSON.stringify(b) ? a : b;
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
  // Bumped on every setStatus() so flush() can tell whether an edit landed
  // while a save was in flight, rather than blindly marking itself clean.
  let editSeq = 0;
  // Guards against overlapping flush() calls (e.g. a debounce timer firing
  // while a beforeunload flush is still in progress) racing on `revision`.
  let inFlightFlush = null;
  const listeners = new Set();

  const emit = () => listeners.forEach((fn) => fn());
  const fromDoc = (doc) => new Map((doc?.places ?? []).map((p) => [p.id, p]));

  // Defined as plain closures (not object methods) so none of them depend on
  // `this`. That matters most for flush(): it is routinely detached, e.g.
  // `addEventListener("beforeunload", store.flush)` or `setTimeout(store.flush, ms)`,
  // and ESM modules run in strict mode, so a `this.something()` call inside
  // flush would throw "Cannot read properties of undefined" the moment it's
  // invoked detached — and only on the conflict-retry path, so it would pass
  // every test and break the first time two devices actually collide.

  const load = async () => {
    const { doc, revision: rev } = await adapter.load();
    if (dirty) {
      // Unsaved local edits are pending. Replacing `places` wholesale would
      // silently drop them from memory, and the still-set `dirty` flag would
      // then flush the remote doc straight back out, cementing the loss.
      // Merge instead, the same way a conflict retry does.
      places = fromDoc({
        places: mergePlaces([...places.values()], doc?.places ?? []),
      });
    } else {
      places = fromDoc(doc);
    }
    revision = rev;
    emit();
  };

  const getAll = () => [...places.values()];

  const get = (id) => places.get(id) ?? null;

  const setStatus = (input, status) => {
    const existing = places.get(input.id);
    places.set(input.id, {
      ...existing,
      ...input,
      status,
      updatedAt: new Date().toISOString(),
    });
    dirty = true;
    editSeq++;
    emit();
  };

  const subscribe = (fn) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
  };

  const doFlush = async () => {
    let conflicts = 0;
    while (dirty) {
      const seq = editSeq;
      const doc = { version: 1, places: [...places.values()] };
      try {
        revision = await adapter.save(doc, revision);
        // Only clear `dirty` if no edit landed during the await above. An
        // edit that arrives mid-save must not be marked clean, or it is
        // silently discarded: never persisted, gone on reload. If one did
        // land, stay dirty and loop again to save it.
        if (editSeq === seq) dirty = false;
        conflicts = 0;
      } catch (err) {
        if (err?.name !== "ConflictError" || ++conflicts > MAX_CONFLICT_RETRIES) throw err;
        const { doc: remote, revision: rev } = await adapter.load();
        places = fromDoc({
          places: mergePlaces([...places.values()], remote?.places ?? []),
        });
        revision = rev;
        emit();
      }
    }
  };

  const flush = () => {
    if (inFlightFlush) return inFlightFlush;
    inFlightFlush = doFlush().finally(() => {
      inFlightFlush = null;
    });
    return inFlightFlush;
  };

  return { load, getAll, get, setStatus, subscribe, flush };
}
