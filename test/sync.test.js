import { describe, it, expect, vi } from "vitest";
import { createSyncAdapter, readToken, saveToken, clearToken, isTokenError } from "../src/sync.js";
import { createGithubAdapter } from "../src/adapters/github.js";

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
    // Identity, not shape: store.js's conflict-retry loop in store.js checks
    // `err?.name !== "ConflictError"` against whatever this layer lets
    // through. toMatchObject({ name }) would still pass if some future
    // refactor rewrapped the error into a fresh object with the same name —
    // and a rewrapped error breaks every two-device conflict merge while
    // every test using toMatchObject stays green. Asserting the exact same
    // reference makes that regression fail loudly here instead.
    await expect(sync.save({ version: 1, places: [] }, "r1")).rejects.toBe(err);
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
    // Use github.js's real wording, not an ad-hoc stand-in: an unrealistic
    // fixture like "token rejected" is exactly what let isTokenError()'s
    // matcher drift out of sync with the adapter it's meant to recognize
    // without any test catching it (see the coupling tests in the
    // "isTokenError" describe block below).
    remote.load = vi.fn(async () => { throw new Error("GitHub rejected the token. Check it hasn't expired."); });

    const sync = createSyncAdapter({ local, remote });
    await expect(sync.load()).rejects.toThrow(/rejected the token/i);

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

describe("isTokenError", () => {
  // COUPLING TEST: nothing else pins the wording match between sync.js's
  // isTokenError() and github.js's thrown message together. Without this,
  // rewording github.js's error text would silently break bad-token
  // detection — main.js would stop offering "Reconnect" on an actually-dead
  // token — while every existing test stayed green. This drives the real
  // adapter (src/adapters/github.js is unmodified) with a fake fetchFn
  // returning 401 and asserts the error it actually throws is recognized.
  it("recognizes the real error createGithubAdapter throws on a 401", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 401 }));
    const adapter = createGithubAdapter({
      owner: "o", repo: "r", path: "p.json", token: "ghp_test", fetchFn,
    });

    let thrown;
    try {
      await adapter.load();
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeDefined();
    expect(isTokenError(thrown)).toBe(true);
  });

  // The Important bug: a captive portal / corporate proxy / hand-edited
  // places.json can make a 200 response body fail JSON parsing. Both
  // JSON.parse and Response#json() throw a SyntaxError whose message is
  // exactly this shape ("Unexpected token '<' ... is not valid JSON") for a
  // non-JSON (e.g. HTML login page) body — and the old `/token/i` matcher
  // matched the word "token" inside "Unexpected token", misclassifying a
  // parse failure as a rejected credential. main.js treats any token error
  // as fatal: it calls disableRemote() and shows the reconnect dialog, and
  // dismissing that dialog with Escape used to call clearToken() —
  // deleting a perfectly valid token over what was really a transient
  // network/proxy hiccup.
  it("does NOT mistake a JSON parse SyntaxError for a rejected token", () => {
    const err = new SyntaxError(
      "Unexpected token '<', \"<!DOCTYPE \"... is not valid JSON"
    );
    expect(isTokenError(err)).toBe(false);
  });
});
