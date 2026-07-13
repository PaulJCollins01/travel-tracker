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

  it("is order-independent", () => {
    const a = [place("country:PRT", "visited", "2026-01-02T00:00:00Z")];
    const b = [place("country:PRT", "want", "2026-01-01T00:00:00Z")];
    expect(mergePlaces(a, b)).toEqual(mergePlaces(b, a));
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

  it("persists on flush", async () => {
    const adapter = fakeAdapter();
    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    await store.flush();
    expect(adapter.save).toHaveBeenCalled();
  });

  it("merges and retries when the adapter reports a conflict", async () => {
    const adapter = fakeAdapter();
    let firstSave = true;
    adapter.load = vi.fn(async () => ({
      doc: {
        version: 1,
        places: [place("country:ESP", "want", "2026-01-09T00:00:00Z")],
      },
      revision: "r9",
    }));
    adapter.save = vi.fn(async (doc, revision) => {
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
  });
});
