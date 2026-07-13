import { describe, it, expect, vi } from "vitest";
import { createSyncController } from "../src/sync-controller.js";
import { createStore } from "../src/store.js";

// A fake adapter shaped like createSyncAdapter()'s return value (see
// src/sync.js), but with every knob exposed directly so each test can drive
// exactly the failure/success sequence it needs without a real network or a
// real GitHub-shaped fetchFn. main.js/sync-controller.js only ever call
// load()/save()/disableRemote()/getLastLoadSource()/needsFlush() on it — the
// same surface the real sync adapter exposes.
function fakeAdapter({ initialDoc = { version: 1, places: [] } } = {}) {
  let doc = initialDoc;
  let revision = "r0";
  let disabled = false;
  let lastLoadSource = null;
  let needsFlushFlag = false;
  return {
    _setNeedsFlush: (v) => { needsFlushFlag = v; },
    _setLastLoadSource: (v) => { lastLoadSource = v; },
    load: vi.fn(async () => {
      if (disabled) { lastLoadSource = "local"; return { doc, revision }; }
      return { doc, revision };
    }),
    save: vi.fn(async (d, rev) => {
      if (disabled) return null;
      doc = d;
      revision = "r" + Math.random();
      return revision;
    }),
    disableRemote: vi.fn(() => { disabled = true; }),
    getLastLoadSource: vi.fn(() => lastLoadSource),
    needsFlush: vi.fn(() => needsFlushFlag),
  };
}

function tokenError() {
  return new Error("GitHub rejected the token. Check it hasn't expired.");
}

// Deterministic, synchronous stand-ins for setTimeout/clearTimeout so backoff
// retries can be fired manually instead of waiting on real timers. Each call
// to the scheduling fn is captured so tests can assert a retry really was
// scheduled (not just "eventually consistent" by luck).
function fakeClock() {
  const scheduled = [];
  return {
    setTimeoutFn: (fn, ms) => { const id = { fn, ms }; scheduled.push(id); return id; },
    clearTimeoutFn: (id) => { const i = scheduled.indexOf(id); if (i >= 0) scheduled.splice(i, 1); },
    scheduled,
    fireAll: async () => {
      const toRun = scheduled.splice(0, scheduled.length);
      for (const { fn } of toRun) await fn();
    },
    pendingCount: () => scheduled.length,
  };
}

describe("createSyncController", () => {
  it("no token -> offline, and never reports synced no matter what happens", async () => {
    const store = createStore({
      load: vi.fn(async () => ({ doc: { version: 1, places: [] }, revision: null })),
      save: vi.fn(async () => null),
    });
    const states = [];
    const clock = fakeClock();
    const controller = createSyncController({
      store,
      adapter: { load: store.load, save: store.save },
      hasToken: false,
      onState: (s) => states.push(s),
      ...clock,
    });

    await controller.init();
    store.setStatus({ id: "country:FRA", level: "country", name: "France" }, "visited");
    controller.onEdit();
    await controller.flush();

    expect(states.every((s) => s.state !== "synced")).toBe(true);
    expect(states.some((s) => s.state === "offline")).toBe(true);
  });

  it("bad token on init -> token-bad, never offline, never synced even after an edit", async () => {
    const adapter = fakeAdapter();
    adapter.load.mockRejectedValueOnce(tokenError());
    const store = createStore(adapter);
    const states = [];
    const clock = fakeClock();
    const controller = createSyncController({
      store, adapter, hasToken: true, onState: (s) => states.push(s), ...clock,
    });

    await controller.init();
    expect(states.at(-1).state).toBe("token-bad");
    expect(states.some((s) => s.state === "offline")).toBe(false);

    controller.onEdit();
    await controller.flush();
    expect(states.every((s) => s.state !== "synced")).toBe(true);
    expect(states.at(-1).state).toBe("token-bad");
  });

  it("plain user edit: pending -> syncing -> synced", async () => {
    const adapter = fakeAdapter();
    const store = createStore(adapter);
    const states = [];
    const clock = fakeClock();
    const controller = createSyncController({
      store, adapter, hasToken: true, onState: (s) => states.push(s), ...clock,
    });

    await controller.init();
    store.setStatus({ id: "country:FRA", level: "country", name: "France" }, "visited");
    controller.onEdit();
    expect(states.at(-1).state).toBe("pending");

    await controller.flush();
    const seen = states.map((s) => s.state);
    expect(seen).toContain("syncing");
    expect(states.at(-1).state).toBe("synced");
  });

  // THE CRITICAL SEQUENCE from the bug report: a load-time merge push-back
  // fails, then a visibilitychange-triggered flush must NOT claim "synced"
  // (data never reached GitHub), and must not claim to be saving/syncing
  // when nothing is actually in flight.
  it("CRITICAL: a failed load-time push-back followed by a flush() must not report synced", async () => {
    const adapter = fakeAdapter();
    adapter._setLastLoadSource("remote"); // the READ succeeded; only the push-back failed
    adapter._setNeedsFlush(true); // load()-time merge could not be pushed back
    const store = createStore(adapter);
    const states = [];
    const clock = fakeClock();
    const controller = createSyncController({
      store, adapter, hasToken: true, onState: (s) => states.push(s), ...clock,
    });

    await controller.init();
    // Honest at init: unflushed, and must not claim a save is in progress
    // when nothing is scheduled synchronously (a retry is scheduled, but
    // nothing is "in flight" right this instant).
    expect(states.at(-1).state).not.toBe("synced");
    expect(states.at(-1).message).not.toMatch(/saving/i);

    // Simulate a visibilitychange: store isn't `dirty` (a load-time merge
    // never sets it), so store.flush() alone would no-op and — on the
    // pre-fix code — the wrapper would then claim "synced". It must not.
    await controller.flush();
    expect(states.every((s) => s.state !== "synced")).toBe(true);
    expect(states.at(-1).message).not.toMatch(/^Synced/);
  });

  it("a successful merge-on-load push-back DOES report synced", async () => {
    const adapter = fakeAdapter();
    adapter._setLastLoadSource("remote");
    adapter._setNeedsFlush(false); // the push-back succeeded before init() ran
    const store = createStore(adapter);
    const states = [];
    const clock = fakeClock();
    const controller = createSyncController({
      store, adapter, hasToken: true, onState: (s) => states.push(s), ...clock,
    });

    await controller.init();
    expect(states.at(-1).state).toBe("synced");
  });

  it("a failed push-back retries via a scheduled backoff and eventually reports synced once it lands", async () => {
    const adapter = fakeAdapter();
    adapter._setLastLoadSource("remote");
    adapter._setNeedsFlush(true);
    const store = createStore(adapter);
    const states = [];
    const clock = fakeClock();
    const controller = createSyncController({
      store, adapter, hasToken: true, onState: (s) => states.push(s), ...clock,
    });

    await controller.init();
    expect(states.at(-1).state).not.toBe("synced");
    expect(clock.pendingCount()).toBeGreaterThan(0); // a real retry was scheduled

    // Make the next attempt succeed, then fire the scheduled retry.
    adapter._setNeedsFlush(false);
    await clock.fireAll();

    expect(states.at(-1).state).toBe("synced");
  });

  it("does not swallow a bad token surfaced by a retried push-back", async () => {
    const adapter = fakeAdapter();
    adapter._setLastLoadSource("remote");
    adapter._setNeedsFlush(true);
    const store = createStore(adapter);
    const states = [];
    const clock = fakeClock();
    const controller = createSyncController({
      store, adapter, hasToken: true, onState: (s) => states.push(s), ...clock,
    });

    await controller.init();
    expect(clock.pendingCount()).toBeGreaterThan(0);

    adapter.load.mockRejectedValueOnce(tokenError());
    await clock.fireAll();

    expect(states.at(-1).state).toBe("token-bad");
    expect(states.some((s) => s.state === "offline")).toBe(false);
  });

  it("retry() (the online-event path) uses store.load(), not adapter.load() directly, so the store's in-memory state stays current", async () => {
    const adapter = fakeAdapter();
    const store = createStore(adapter);
    const storeLoadSpy = vi.spyOn(store, "load");
    const states = [];
    const clock = fakeClock();
    const controller = createSyncController({
      store, adapter, hasToken: true, onState: (s) => states.push(s), ...clock,
    });

    await controller.init();
    storeLoadSpy.mockClear();
    adapter._setNeedsFlush(true);
    controller.onEdit(); // pending must be true for retry()/flush() to act
    await controller.retry();

    expect(storeLoadSpy).toHaveBeenCalled();
  });

  it("never claims 'synced' while a bad token is latched, even across many edits and flushes", async () => {
    const adapter = fakeAdapter();
    adapter.load.mockRejectedValueOnce(tokenError());
    const store = createStore(adapter);
    const states = [];
    const clock = fakeClock();
    const controller = createSyncController({
      store, adapter, hasToken: true, onState: (s) => states.push(s), ...clock,
    });

    await controller.init();
    for (let i = 0; i < 3; i++) {
      store.setStatus({ id: `country:X${i}`, level: "country", name: `X${i}` }, "visited");
      controller.onEdit();
      await controller.flush();
    }
    expect(states.every((s) => s.state !== "synced")).toBe(true);
  });
});
