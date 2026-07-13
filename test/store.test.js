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
});
