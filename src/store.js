const MAX_CONFLICT_RETRIES = 3;

// Deterministic, key-order-independent serialisation used to break exact
// timestamp ties. Plain JSON.stringify is symmetric in argument order but NOT
// invariant to key insertion order, and Firestore (the migration target this
// adapter boundary exists for) normalises map key order on write/read. Two
// devices merging the exact same pair of logical records must agree on the
// winner even if one of them read a record back with its keys reordered by
// the transport - sorting keys recursively before comparing guarantees that.
function canonicalStringify(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalStringify(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

// `updatedAt` comes from each device's own clock, not a shared server clock.
// A device with a badly wrong clock will therefore win conflicts it
// shouldn't. This is an accepted limitation of last-write-wins, not a bug.
function newer(a, b) {
  const ta = Date.parse(a.updatedAt);
  const tb = Date.parse(b.updatedAt);
  const taValid = !Number.isNaN(ta);
  const tbValid = !Number.isNaN(tb);
  if (taValid && tbValid && ta !== tb) return ta > tb ? a : b;
  // A missing or unparseable updatedAt (Date.parse -> NaN) must lose to any
  // record with a valid one, never win by default. The naive `ta !== tb`
  // check treats NaN as merely "not equal", and `ta > tb` is false for NaN on
  // either side, so the `b` branch (always the remote, at both call sites)
  // was taken unconditionally - letting a remote record with no updatedAt
  // beat every local record, including a tombstone. Treating an invalid
  // timestamp as the oldest possible value closes that hole.
  if (taValid !== tbValid) return taValid ? a : b;
  // Equal timestamps (or both invalid): break the tie with a comparison that
  // is deterministic, independent of argument order, and independent of key
  // insertion order, so two devices merging the same pair of records always
  // agree on the winner. Using `>=` over the local side here would make the
  // winner depend on which side is "local", so two devices editing the same
  // place in the same millisecond would each keep their own value and never
  // converge (ping-pong forever).
  return canonicalStringify(a) <= canonicalStringify(b) ? a : b;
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
  // while a beforeunload flush is still in progress) racing on `revision`,
  // and lets load() wait for a save that's already underway (see below).
  let inFlightFlush = null;
  // Lets flush() wait for a load() that's already underway, the mirror image
  // of load() waiting on inFlightFlush above. Without this, a flush() that
  // starts while a load() is mid-flight can save and clear `dirty` before
  // that load()'s stale, pre-edit snapshot lands; the snapshot then sees
  // dirty === false, takes the wholesale-replace branch, and overwrites the
  // just-saved edit out of memory - already persisted, so not lost for good,
  // but gone from the UI until the next load. Serialising in both directions
  // closes that window instead of relying on self-healing.
  let inFlightLoad = null;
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

  const doLoad = async () => {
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

  const load = async () => {
    // If a flush() is in flight, wait for it to settle before reading and
    // overwriting `revision`/`places`. Without this, a load() racing a save
    // can clobber both fields out from under the running flush; it only
    // recovers today because the resulting stale-revision save gets rejected
    // by the adapter's revision precondition and retried as a conflict. That
    // recovery depends on the adapter enforcing that precondition - waiting
    // here removes the race instead of relying on it.
    if (inFlightFlush) await inFlightFlush.catch(() => {});
    if (inFlightLoad) return inFlightLoad;
    const promise = doLoad().finally(() => {
      inFlightLoad = null;
    });
    inFlightLoad = promise;
    promise.catch(() => {});
    return promise;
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
    // Mirror of the wait load() does on inFlightFlush: if a load() is
    // already underway, let it land first so doFlush() saves against
    // up-to-date `places`/`revision` instead of racing the snapshot load()
    // is about to apply. Only deferred through a .then() when there's
    // actually a load to wait for - calling doFlush() directly otherwise
    // (rather than via Promise.resolve().then(doFlush)) keeps doFlush(),
    // and therefore the first adapter.save() call, synchronous with this
    // call to flush() in the common case, which tests rely on to grab the
    // in-flight save promise before making further edits.
    const runFlush = inFlightLoad ? inFlightLoad.catch(() => {}).then(doFlush) : doFlush();
    const promise = runFlush.finally(() => {
      inFlightFlush = null;
    });
    inFlightFlush = promise;
    // flush() is routinely detached and its returned promise dropped (e.g.
    // `addEventListener("beforeunload", store.flush)`), so nothing ever
    // observes a retry-exhausted ConflictError - which would otherwise
    // surface as an unhandled promise rejection. Attaching a no-op catch
    // here marks `promise` itself as handled regardless of what the caller
    // does with the reference we return; a caller that DOES keep and
    // await/catch the returned promise still sees the rejection normally.
    promise.catch(() => {});
    return promise;
  };

  return { load, getAll, get, setStatus, subscribe, flush };
}
