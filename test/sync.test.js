import { describe, it, expect, vi } from "vitest";
import { createSyncAdapter, readToken, saveToken, clearToken } from "../src/sync.js";

const okAdapter = () => ({
  load: vi.fn(async () => ({ doc: { version: 1, places: [] }, revision: "r1" })),
  save: vi.fn(async () => "r2"),
});

describe("createSyncAdapter", () => {
  it("writes locally even when the remote fails, so no edit is ever lost", async () => {
    const local = okAdapter();
    const remote = okAdapter();
    remote.save = vi.fn(async () => { throw new Error("offline"); });

    const sync = createSyncAdapter({ local, remote });
    const doc = { version: 1, places: [] };

    await expect(sync.save(doc, "r1")).rejects.toThrow("offline");
    expect(local.save).toHaveBeenCalledWith(doc, null); // local still got it
  });

  it("prefers the remote doc on load when the remote is reachable", async () => {
    const local = okAdapter();
    const remote = okAdapter();
    remote.load = vi.fn(async () => ({
      doc: { version: 1, places: [{ id: "country:PRT" }] }, revision: "r9",
    }));

    const { doc, revision } = await createSyncAdapter({ local, remote }).load();
    expect(doc.places).toHaveLength(1);
    expect(revision).toBe("r9");
  });

  it("falls back to the local cache when the remote is unreachable", async () => {
    const local = okAdapter();
    local.load = vi.fn(async () => ({
      doc: { version: 1, places: [{ id: "country:ESP" }] }, revision: null,
    }));
    const remote = okAdapter();
    remote.load = vi.fn(async () => { throw new Error("offline"); });

    const { doc } = await createSyncAdapter({ local, remote }).load();
    expect(doc.places[0].id).toBe("country:ESP");
  });

  it("passes a ConflictError through untouched", async () => {
    const local = okAdapter();
    const remote = okAdapter();
    const err = new Error("conflict");
    err.name = "ConflictError";
    remote.save = vi.fn(async () => { throw err; });

    const sync = createSyncAdapter({ local, remote });
    await expect(sync.save({ version: 1, places: [] }, "r1")).rejects.toMatchObject({
      name: "ConflictError",
    });
  });

  it("does not swallow a bad/expired token as offline on load", async () => {
    const local = okAdapter();
    const remote = okAdapter();
    remote.load = vi.fn(async () => {
      throw new Error("GitHub rejected the token. Check it hasn't expired.");
    });

    const sync = createSyncAdapter({ local, remote });
    await expect(sync.load()).rejects.toThrow(/token/i);
    // Falling back to the local cache would be indistinguishable from "synced"
    // in the UI, so the local adapter must never be touched on this path.
    expect(local.load).not.toHaveBeenCalled();
  });

  it("refreshes the local cache from a successful remote load", async () => {
    const local = okAdapter();
    const remote = okAdapter();
    const doc = { version: 1, places: [{ id: "country:FRA" }] };
    remote.load = vi.fn(async () => ({ doc, revision: "r7" }));

    await createSyncAdapter({ local, remote }).load();
    expect(local.save).toHaveBeenCalledWith(doc, null);
  });
});

describe("createSyncAdapter — getLastLoadSource escape hatch", () => {
  // The local-fallback branch of load() must resolve (that's the point of
  // local-first), which makes a remote-unreachable load indistinguishable
  // from a genuine remote success unless it's surfaced separately — without
  // this, the UI has no honest way to avoid claiming "Synced to GitHub"
  // while actually running off the cache.
  it("reports \"remote\" after a successful remote load", async () => {
    const sync = createSyncAdapter({ local: okAdapter(), remote: okAdapter() });
    await sync.load();
    expect(sync.getLastLoadSource()).toBe("remote");
  });

  it("reports \"local\" after falling back from an unreachable remote", async () => {
    const remote = okAdapter();
    remote.load = vi.fn(async () => { throw new Error("offline"); });
    const sync = createSyncAdapter({ local: okAdapter(), remote });
    await sync.load();
    expect(sync.getLastLoadSource()).toBe("local");
  });

  it("reports \"local\" once disableRemote() has been called", async () => {
    const sync = createSyncAdapter({ local: okAdapter(), remote: okAdapter() });
    sync.disableRemote();
    await sync.load();
    expect(sync.getLastLoadSource()).toBe("local");
  });
});

describe("createSyncAdapter — disableRemote escape hatch", () => {
  // Not part of the load()/save() Adapter contract store.js relies on — an
  // out-of-band recovery path for the caller (main.js). store.js populates
  // its in-memory places map only from a *successful* load(); since a
  // bad-token load() must reject (tested above), a session that starts with
  // a dead token would otherwise have an empty in-memory store forever, and
  // the next local-first save() would overwrite the local cache with just
  // the newly-added place, destroying every previously-synced place. Calling
  // disableRemote() after catching that rejection lets a second load() come
  // back from the intact local cache instead, with no further remote calls.
  it("makes load() resolve from the local cache without touching remote, once called", async () => {
    const local = okAdapter();
    const remote = okAdapter();
    remote.load = vi.fn(async () => { throw new Error("token rejected"); });

    const sync = createSyncAdapter({ local, remote });
    await expect(sync.load()).rejects.toThrow(/token/i);

    sync.disableRemote();
    const { doc } = await sync.load();
    expect(doc).toEqual({ version: 1, places: [] });
    expect(remote.load).toHaveBeenCalledTimes(1); // not called again
  });

  it("makes save() write only to local, once called", async () => {
    const local = okAdapter();
    const remote = okAdapter();
    const sync = createSyncAdapter({ local, remote });

    sync.disableRemote();
    const result = await sync.save({ version: 1, places: [] }, "r1");
    expect(local.save).toHaveBeenCalled();
    expect(remote.save).not.toHaveBeenCalled();
    expect(result).toBeNull();
  });
});

describe("token storage", () => {
  const fakeStorage = () => {
    const map = new Map();
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => map.set(k, String(v)),
      removeItem: (k) => map.delete(k),
    };
  };

  it("round-trips a token through save/read/clear", () => {
    const storage = fakeStorage();
    expect(readToken(storage)).toBeNull();
    saveToken("ghp_abc123", storage);
    expect(readToken(storage)).toBe("ghp_abc123");
    clearToken(storage);
    expect(readToken(storage)).toBeNull();
  });
});
