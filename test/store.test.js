import { describe, it, expect, vi } from "vitest";
import { mergePlaces, createStore } from "../src/store.js";

const place = (id, status, updatedAt) => ({
  id, level: "country", name: id, status, updatedAt,
});

describe("mergePlaces", () => {
  it("keeps places that exist on only one side", () => {
    const merged = mergePlaces(
      [place("country:PRT", "visited", "2026-01-01T00:00:00Z")],
      [place("country:ESP", "want", "2026-01-01T00:00:00Z")]
    );
    expect(merged.map((p) => p.id).sort()).toEqual(["country:ESP", "country:PRT"]);
  });

  it("takes the most recently updated version of a conflicting place", () => {
    const merged = mergePlaces(
      [place("country:PRT", "visited", "2026-01-02T00:00:00Z")],
      [place("country:PRT", "want", "2026-01-01T00:00:00Z")]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe("visited");
  });

  it("lets the remote win when it is newer", () => {
    const merged = mergePlaces(
      [place("country:PRT", "visited", "2026-01-01T00:00:00Z")],
      [place("country:PRT", "want", "2026-01-03T00:00:00Z")]
    );
    expect(merged[0].status).toBe("want");
  });

  // The bug this exists to prevent: clearing a place on one device must not be
  // undone by a sync from a device that still has it marked.
  it("does not resurrect a place cleared on the newer side", () => {
    const merged = mergePlaces(
      [place("country:ESP", null, "2026-01-05T00:00:00Z")],
      [place("country:ESP", "visited", "2026-01-01T00:00:00Z")]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBeNull();
  });

  it("keeps a tombstone even when it is the only record", () => {
    const merged = mergePlaces([place("country:ESP", null, "2026-01-05T00:00:00Z")], []);
    expect(merged[0].status).toBeNull();
  });

  // Uses EQUAL timestamps: with different timestamps, order-independence is
  // trivial (the newer one always wins regardless of argument order), so it
  // pins nothing. Equal timestamps are the case that actually exercises the
  // tie-break.
  it("is order-independent", () => {
    const a = [place("country:PRT", "visited", "2026-01-01T00:00:00Z")];
    const b = [place("country:PRT", "want", "2026-01-01T00:00:00Z")];
    expect(mergePlaces(a, b)).toEqual(mergePlaces(b, a));
  });

  // Regression for the ping-pong bug: a tie-break that favors "whichever side
  // is passed as local" means device A keeps its own value, device B keeps
  // its own value, and re-merging the reconciled result against either
  // original device's copy flips the winner back and forth forever. A correct
  // tie-break must be stable under re-merging regardless of which side is
  // "local".
  it("converges instead of ping-ponging when merged repeatedly on equal timestamps", () => {
    const a = [place("country:PRT", "visited", "2026-01-01T00:00:00Z")];
    const b = [place("country:PRT", "want", "2026-01-01T00:00:00Z")];
    const merged = mergePlaces(a, b);

    expect(mergePlaces(merged, a)).toEqual(merged);
    expect(mergePlaces(merged, b)).toEqual(merged);
    expect(mergePlaces(a, merged)).toEqual(merged);
    expect(mergePlaces(b, merged)).toEqual(merged);
  });

  it("mutates neither input", () => {
    const a = [place("country:PRT", "visited", "2026-01-02T00:00:00Z")];
    const b = [place("country:PRT", "want", "2026-01-01T00:00:00Z")];
    const aCopy = structuredClone(a);
    const bCopy = structuredClone(b);
    mergePlaces(a, b);
    expect(a).toEqual(aCopy);
    expect(b).toEqual(bCopy);
  });

  // Regression for the Important finding: the tie-break used to compare
  // JSON.stringify(a) <= JSON.stringify(b), which is symmetric in argument
  // order but NOT invariant to key insertion order. Firestore (the planned
  // migration target for the adapter this module sits behind) normalises map
  // key order, so two devices merging the exact same pair of logical records
  // could disagree on the winner purely because one of them read the record
  // back through a transport that reordered its keys. A correct tie-break
  // must depend only on content, never on how the transport serialised it.
  it("breaks equal-timestamp ties independent of JSON key insertion order", () => {
    const t = "2026-01-01T00:00:00Z";
    const RA = { id: "country:ESP", level: "country", name: "Spain", status: "visited", updatedAt: t };
    const RB = {
      id: "country:ESP", level: "country", name: "Spain", updatedAt: t,
      coords: [40.4, -3.7], status: "want",
    };
    const sortKeys = (obj) =>
      Object.keys(obj).sort().reduce((acc, k) => ({ ...acc, [k]: obj[k] }), {});

    const winnerRaw = mergePlaces([RA], [RB])[0].status;
    // Simulate RB round-tripping through a transport (e.g. Firestore) that
    // normalises map key order before this device reads it back. The
    // logical record is unchanged, so the winner must be too.
    const winnerAfterKeyNormalization = mergePlaces([RA], [sortKeys(RB)])[0].status;

    expect(winnerAfterKeyNormalization).toBe(winnerRaw);
  });

  // Regression for the Important finding: `ta !== tb` is true when either
  // timestamp is NaN (missing/unparseable updatedAt), and `ta > tb` is false
  // in that case, so the `b` (always the remote, per both call sites) branch
  // was taken unconditionally - a remote record with no updatedAt beat every
  // local record, including a tombstone. That is exactly the resurrection
  // tombstones exist to prevent.
  it("does not let a remote record with a missing updatedAt beat a valid local tombstone", () => {
    const merged = mergePlaces(
      [place("country:ESP", null, "2026-01-05T00:00:00Z")],
      [{ id: "country:ESP", level: "country", name: "Spain", status: "visited" }]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBeNull();
  });

  it("is commutative when both sides have a missing or unparseable updatedAt", () => {
    const a = { id: "country:ESP", level: "country", name: "Spain", status: "visited" };
    const b = { id: "country:ESP", level: "country", name: "Spain", status: "want", updatedAt: "not-a-date" };
    expect(mergePlaces([a], [b])).toEqual(mergePlaces([b], [a]));
  });
});

const fakeAdapter = () => {
  let doc = { version: 1, places: [] };
  let revision = "r0";
  return {
    load: vi.fn(async () => ({ doc: structuredClone(doc), revision })),
    save: vi.fn(async (next) => {
      doc = structuredClone(next);
      revision = `r${Number(revision.slice(1)) + 1}`;
      return revision;
    }),
  };
};

describe("createStore", () => {
  it("loads places from the adapter", async () => {
    const adapter = fakeAdapter();
    adapter.load = vi.fn(async () => ({
      doc: { version: 1, places: [place("country:PRT", "visited", "2026-01-01T00:00:00Z")] },
      revision: "r0",
    }));
    const store = createStore(adapter);
    await store.load();
    expect(store.get("country:PRT").status).toBe("visited");
  });

  it("sets a status and stamps updatedAt", async () => {
    const store = createStore(fakeAdapter());
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    const p = store.get("country:PRT");
    expect(p.status).toBe("visited");
    expect(Date.parse(p.updatedAt)).not.toBeNaN();
  });

  it("clears with a tombstone rather than deleting", async () => {
    const store = createStore(fakeAdapter());
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, null);
    expect(store.get("country:PRT").status).toBeNull();
    expect(store.getAll()).toHaveLength(1);
  });

  it("notifies subscribers on change", async () => {
    const store = createStore(fakeAdapter());
    await store.load();
    const seen = vi.fn();
    store.subscribe(seen);
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    expect(seen).toHaveBeenCalled();
  });

  it("stops notifying once unsubscribed", async () => {
    const store = createStore(fakeAdapter());
    await store.load();
    const seen = vi.fn();
    const unsubscribe = store.subscribe(seen);
    unsubscribe();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    expect(seen).not.toHaveBeenCalled();
  });

  it("persists on flush", async () => {
    const adapter = fakeAdapter();
    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    await store.flush();
    expect(adapter.save).toHaveBeenCalled();
    // Not just "save was called" - the actual payload must contain the edit.
    // An implementation saving an empty (or stale) doc would still pass a
    // weaker assertion here.
    const savedDoc = adapter.save.mock.calls[0][0];
    const saved = savedDoc.places.find((p) => p.id === "country:PRT");
    expect(saved).toBeDefined();
    expect(saved.status).toBe("visited");
  });

  it("merges and retries when the adapter reports a conflict", async () => {
    const adapter = fakeAdapter();
    let firstSave = true;
    const savedDocs = [];
    adapter.load = vi.fn(async () => ({
      doc: {
        version: 1,
        places: [place("country:ESP", "want", "2026-01-09T00:00:00Z")],
      },
      revision: "r9",
    }));
    adapter.save = vi.fn(async (doc) => {
      savedDocs.push(structuredClone(doc));
      if (firstSave) {
        firstSave = false;
        const err = new Error("conflict");
        err.name = "ConflictError";
        throw err;
      }
      return "r10";
    });

    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    await store.flush();

    expect(adapter.save).toHaveBeenCalledTimes(2);
    // Both the local edit and the remote place survived the conflict.
    const ids = store.getAll().map((p) => p.id).sort();
    expect(ids).toEqual(["country:ESP", "country:PRT"]);

    // Critically, check what was actually SAVED, not just what's in memory -
    // an implementation that merged correctly in memory but persisted a
    // stale doc would otherwise pass.
    const finalSavedDoc = savedDocs[savedDocs.length - 1];
    const savedIds = finalSavedDoc.places.map((p) => p.id).sort();
    expect(savedIds).toEqual(["country:ESP", "country:PRT"]);
  });

  // Regression for the Critical data-loss bug: flush() snapshotted the doc,
  // awaited adapter.save(), then set dirty = false unconditionally. An edit
  // that landed during that await was marked clean and never persisted -
  // present in memory (the user sees it) but gone on reload.
  it("does not lose an edit that arrives while a save is in flight", async () => {
    const adapter = fakeAdapter();
    const realSave = adapter.save;
    let releaseFirstSave;
    let firstCall = true;
    adapter.save = vi.fn((doc, revision) => {
      if (firstCall) {
        firstCall = false;
        return new Promise((resolve) => {
          releaseFirstSave = () => resolve(realSave(doc, revision));
        });
      }
      return realSave(doc, revision);
    });

    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");

    const flushPromise = store.flush(); // save is now in flight, awaiting release

    // Edit arrives while the first save is still pending.
    store.setStatus({ id: "country:ESP", level: "country", name: "Spain" }, "want");

    releaseFirstSave();
    await flushPromise;

    // The Spain edit must have triggered a second save rather than being
    // silently discarded.
    expect(adapter.save.mock.calls.length).toBeGreaterThanOrEqual(2);
    const finalDoc = adapter.save.mock.calls[adapter.save.mock.calls.length - 1][0];
    const ids = finalDoc.places.map((p) => p.id).sort();
    expect(ids).toEqual(["country:ESP", "country:PRT"]);
  });

  it("rethrows when conflict retries are exhausted, leaving the edit dirty", async () => {
    const adapter = fakeAdapter();
    adapter.save = vi.fn(async () => {
      const err = new Error("conflict");
      err.name = "ConflictError";
      throw err;
    });
    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");

    await expect(store.flush()).rejects.toMatchObject({ name: "ConflictError" });
    const callsAfterFirstFailure = adapter.save.mock.calls.length;

    // If flush() had incorrectly cleared `dirty` before rethrowing, a second
    // flush() would be a silent no-op and save would not be attempted again.
    await expect(store.flush()).rejects.toMatchObject({ name: "ConflictError" });
    expect(adapter.save.mock.calls.length).toBeGreaterThan(callsAfterFirstFailure);
  });

  it("propagates a non-ConflictError from save without retrying", async () => {
    const adapter = fakeAdapter();
    adapter.save = vi.fn(async () => {
      throw new Error("network down");
    });
    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");

    await expect(store.flush()).rejects.toThrow("network down");
    expect(adapter.save).toHaveBeenCalledTimes(1);
  });

  it("propagates a thrown non-object without masking it as a TypeError", async () => {
    const adapter = fakeAdapter();
    adapter.save = vi.fn(async () => {
      // eslint-disable-next-line no-throw-literal
      throw null;
    });
    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");

    await expect(store.flush()).rejects.toBe(null);
  });

  // Regression: a plain startup load() (dirty === false) must REPLACE the
  // in-memory places wholesale, not merge them with whatever was already
  // there. An implementation that always merges (instead of branching on
  // `dirty`) would keep this store's previous in-memory copy of ESP alive
  // even after a fresh load() reports it gone, resurrecting stale state.
  it("replaces places wholesale on a plain (non-dirty) load, rather than merging stale in-memory state", async () => {
    const adapter = fakeAdapter();
    adapter.load = vi
      .fn()
      .mockResolvedValueOnce({
        doc: { version: 1, places: [place("country:ESP", "visited", "2026-01-01T00:00:00Z")] },
        revision: "r0",
      })
      .mockResolvedValueOnce({
        doc: { version: 1, places: [] },
        revision: "r1",
      });
    const store = createStore(adapter);

    await store.load();
    expect(store.get("country:ESP").status).toBe("visited");

    await store.load(); // not dirty -> must replace, not merge
    expect(store.getAll()).toHaveLength(0);
    expect(store.get("country:ESP")).toBeNull();
  });

  // Regression for the Important finding: load() correctly MERGES instead of
  // replacing wholesale when there's an unsaved local edit (`dirty`), which
  // is what stops a refresh from destroying an edit the user just made. An
  // implementation that reverted to always-replace would drop the unsaved
  // Portugal edit here without any test noticing.
  it("load() while dirty must MERGE, not drop the unsaved local edit", async () => {
    const adapter = fakeAdapter();
    // adapter.load() returns {ESP:"want"@2026-01-09}; save() -> "r10"
    adapter.load = vi.fn(async () => ({
      doc: {
        version: 1,
        places: [place("country:ESP", "want", "2026-01-09T00:00:00Z")],
      },
      revision: "r9",
    }));
    adapter.save = vi.fn(async () => "r10");

    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited"); // unsaved
    await store.load();                                   // dirty -> must merge, not replace
    expect(store.get("country:PRT")?.status).toBe("visited");
    expect(store.get("country:ESP")?.status).toBe("want");
    await store.flush();                                  // and it must still reach the adapter
    expect(adapter.save.mock.calls.at(-1)[0].places.map((p) => p.id).sort())
      .toEqual(["country:ESP", "country:PRT"]);
  });

  // Companion to the above: the other half of the load() contract. A
  // NON-dirty load() must REPLACE wholesale, not merge - even in a case
  // where merging would (correctly, given only its own two inputs) let the
  // newer-timestamped in-memory record win. If load() merged unconditionally
  // instead of branching on `dirty`, a place tombstoned server-side with an
  // OLDER `updatedAt` than the stale in-memory copy (e.g. written by a
  // clock-skewed device, or simply because this device's copy predates the
  // tombstone) would be resurrected by the merge instead of the fresh,
  // authoritative server doc winning outright.
  it("load() while NOT dirty must REPLACE wholesale, even where a timestamp merge would resurrect a tombstone", async () => {
    const adapter = fakeAdapter();
    adapter.load = vi
      .fn()
      .mockResolvedValueOnce({
        doc: { version: 1, places: [place("country:ESP", "visited", "2026-01-05T00:00:00Z")] },
        revision: "r0",
      })
      .mockResolvedValueOnce({
        doc: { version: 1, places: [place("country:ESP", null, "2026-01-01T00:00:00Z")] },
        revision: "r1",
      });
    const store = createStore(adapter);

    await store.load();
    expect(store.get("country:ESP").status).toBe("visited");

    await store.load(); // not dirty -> must replace, not merge
    expect(store.get("country:ESP").status).toBeNull();
  });

  // Regression for the load()/flush() ordering gap: load() already waited
  // for an in-flight flush(), but flush() did not wait for an in-flight
  // load(). Sequence: a slow load() is in flight -> the user edits -> a
  // flush() that doesn't wait saves the edit and clears `dirty` -> the
  // load()'s stale, pre-edit snapshot then lands, sees `dirty === false`,
  // and takes the wholesale-replace branch - wiping the just-persisted edit
  // out of memory (still safe on the server, but gone from the UI until the
  // next load). flush() must wait for the in-flight load() the same way
  // load() waits for an in-flight flush(), so the load() instead sees
  // `dirty === true` and merges.
  it("a load() concurrent with an edit+flush() does not leave the store showing fewer places than were actually persisted", async () => {
    const adapter = fakeAdapter();
    const realLoad = adapter.load;
    let releaseLoad;
    adapter.load = vi.fn(
      () =>
        new Promise((resolve) => {
          releaseLoad = () => resolve(realLoad());
        })
    );

    const store = createStore(adapter);
    const loadPromise = store.load(); // load() is now in flight, awaiting release

    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    const flushPromise = store.flush(); // must wait for the in-flight load(), not race it

    // Prove flush() is actually waiting rather than racing ahead: without the
    // fix, adapter.save() would already have been called synchronously here.
    await Promise.resolve();
    await Promise.resolve();
    expect(adapter.save).not.toHaveBeenCalled();

    releaseLoad();
    await Promise.all([loadPromise, flushPromise]);

    expect(adapter.save).toHaveBeenCalled();
    const savedIds = adapter.save.mock.calls.at(-1)[0].places.map((p) => p.id);
    expect(savedIds).toContain("country:PRT");

    // The store must still show the persisted edit, not fewer places than
    // were actually saved - no post-save flicker back to the stale,
    // pre-edit snapshot the in-flight load() had queued up.
    expect(store.get("country:PRT")?.status).toBe("visited");
  });

  // Regression for the in-flight flush() guard: overlapping flush() calls
  // must be deduped to the same promise (not race each other on `revision`),
  // and an edit made while that shared flush is still in flight must still
  // make it into a save rather than being silently dropped by the guard.
  it("dedupes overlapping flush() calls to the same promise and still persists an edit made during them", async () => {
    const adapter = fakeAdapter();
    const realSave = adapter.save;
    let releaseFirstSave;
    let firstCall = true;
    adapter.save = vi.fn((doc, revision) => {
      if (firstCall) {
        firstCall = false;
        return new Promise((resolve) => {
          releaseFirstSave = () => resolve(realSave(doc, revision));
        });
      }
      return realSave(doc, revision);
    });

    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");

    const p1 = store.flush();
    const p2 = store.flush(); // overlapping call while the first save is in flight
    expect(p2).toBe(p1);

    store.setStatus({ id: "country:ESP", level: "country", name: "Spain" }, "want");

    releaseFirstSave();
    await p1;

    const finalDoc = adapter.save.mock.calls[adapter.save.mock.calls.length - 1][0];
    const ids = finalDoc.places.map((p) => p.id).sort();
    expect(ids).toEqual(["country:ESP", "country:PRT"]);
  });

  // Regression: flush() used to call `this.getAll()` internally, which threw
  // "Cannot read properties of undefined (reading 'getAll')" the moment it
  // was invoked detached (e.g. `const { flush } = store; flush()`), but only
  // on the conflict-retry path - so it passed every test that never hit a
  // conflict and broke the first time two devices actually collided.
  it("works when detached (no `this`), including through the conflict-retry path", async () => {
    const adapter = fakeAdapter();
    adapter.load = vi.fn(async () => ({
      doc: { version: 1, places: [place("country:ESP", "want", "2026-01-09T00:00:00Z")] },
      revision: "r9",
    }));
    let firstSave = true;
    adapter.save = vi.fn(async () => {
      if (firstSave) {
        firstSave = false;
        const err = new Error("conflict");
        err.name = "ConflictError";
        throw err;
      }
      return "r10";
    });

    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");

    const { flush } = store; // detached
    await flush(); // must not throw, including while hitting the conflict path

    expect(adapter.save).toHaveBeenCalledTimes(2);
  });
});
