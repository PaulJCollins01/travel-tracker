import { isTokenError } from "./sync.js";
import { bannerState } from "./banner.js";

// The sync/flag "state machine" that used to live directly in main.js as
// module-level `let`s and a handful of async functions closing over them.
// Three separate Critical over-claim bugs have now hidden in that wiring —
// not in bannerState() itself (that's pure and unit-tested in
// test/banner.test.js) — because the wiring was untestable: main.js runs DOM
// side effects (reading localStorage, opening <dialog>s) at import time, so
// it can never be imported from a test.
//
// This module has none of that: it takes a store, an adapter, whether a
// token is configured, and an onState callback, and exposes the handful of
// actions main.js's event listeners need to call. main.js becomes thin DOM
// wiring: grab elements, attach listeners that call these methods, paint
// whatever onState hands back.
//
// BINDING INVARIANT this module exists to enforce by construction: the
// banner may only ever render "synced" when data has genuinely reached
// GitHub. See bannerState() in ./banner.js for the precise ordering that
// makes remoteDead/error/pending outrank a stale lastLoadSource — this
// module's whole job is to keep those flags honest going in.
export function createSyncController({
  store,
  adapter,
  hasToken,
  onState,
  // Backoff for retrying a push-back that failed for a reason other than a
  // dead token (5xx, secondary rate limit, a conflict that couldn't resolve,
  // a transient network blip that isn't reported via the `online` event —
  // e.g. the machine was online throughout and a server-side failure is
  // what needs retrying). Injectable so tests can fire retries deterministically
  // instead of waiting on real timers.
  setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
  clearTimeoutFn = (id) => clearTimeout(id),
  backoffBaseMs = 15_000,
  backoffMaxMs = 5 * 60_000,
  debounceMs = 1000,
}) {
  // See main.js's original doc comment (preserved in git history / the
  // Critical fix commit) for why each of these exists and must be latched
  // or cleared exactly the way it is below.
  let remoteDead = false;
  let pending = false;
  let syncing = false;
  let error = false;
  let lastLoadSource = null;

  let debounceTimer = null;
  let retryTimer = null;
  let retryDelay = backoffBaseMs;

  const computeState = () =>
    bannerState({ hasToken, remoteDead, pending, syncing, lastLoadSource, error });

  const notify = () => onState?.(computeState());

  function cancelRetry() {
    if (retryTimer) {
      clearTimeoutFn(retryTimer);
      retryTimer = null;
    }
    retryDelay = backoffBaseMs;
  }

  // Bounded exponential backoff. Not tied to the `online` event at all —
  // that event only fires on a connectivity transition, but a load-time
  // push-back can fail for reasons that have nothing to do with this
  // machine's connectivity (a 5xx, a secondary rate limit, a conflict that
  // didn't resolve). Without this, that class of failure had NO retry at
  // all: the edit sat unpushed until the user happened to make another edit
  // or reload the page.
  function scheduleRetry() {
    if (retryTimer) return; // already scheduled — don't stack retries
    retryTimer = setTimeoutFn(async () => {
      retryTimer = null;
      retryDelay = Math.min(retryDelay * 2, backoffMaxMs);
      await flush();
    }, retryDelay);
  }

  // Re-drives a load()-time merge that couldn't push itself back to GitHub.
  // store.js's own `dirty` flag is only ever set by setStatus() — a
  // load()-time merge never touches it — so store.flush() alone can never
  // retry this case; it always resolves as a no-op instead. Calling
  // store.load() (not adapter.load() directly — see retry() below for why
  // that distinction matters) re-reads the local cache, re-merges against a
  // fresh remote read, and re-attempts the push, exactly like sync.js's
  // load() already does the first time.
  async function reattemptMergePush() {
    try {
      await store.load();
    } catch (err) {
      syncing = false;
      pending = true;
      if (hasToken && isTokenError(err)) {
        adapter.disableRemote();
        remoteDead = true;
        cancelRetry();
      } else {
        error = true;
        scheduleRetry();
      }
      notify();
      return;
    }

    lastLoadSource = adapter.getLastLoadSource?.() ?? lastLoadSource;
    syncing = false;
    if (adapter.needsFlush?.()) {
      // Still unflushed: honest reporting means not implying a save is
      // currently in progress (nothing is, right this instant) while making
      // sure something really is scheduled to retry it.
      pending = true;
      error = true;
      scheduleRetry();
    } else {
      pending = false;
      error = false;
      lastLoadSource = "remote";
      cancelRetry();
    }
    notify();
  }

  // Every flush of an edit — the post-edit debounce, a visibilitychange /
  // pagehide flush, or a scheduled backoff retry — goes through here so the
  // banner always reflects reality: "syncing" only while a write to GitHub
  // is actually in flight, "synced" only once it has genuinely succeeded,
  // and an explicit non-"synced" state whenever it hasn't.
  async function flush() {
    if (!pending) return; // flush() must be safely callable unconditionally
    pending = false;
    if (hasToken && !remoteDead) syncing = true;
    notify();

    try {
      await store.flush();
    } catch (err) {
      syncing = false;
      pending = true; // the edit is still unflushed; keep saying so honestly
      if (hasToken && isTokenError(err)) {
        adapter.disableRemote();
        remoteDead = true;
        cancelRetry();
      } else {
        error = true;
        scheduleRetry();
      }
      notify();
      return;
    }

    // CRITICAL FIX: store.flush() resolving is NOT sufficient proof the data
    // reached GitHub. store.js's `dirty` flag is only set by setStatus() — a
    // load()-time merge never touches it — so when the only outstanding
    // thing is an unpushed merge, store.flush() no-ops and resolves
    // immediately with nothing ever sent over the network. Checking
    // needsFlush() here (instead of trusting the resolution) is what closes
    // that hole: if it's still true, re-drive the actual push rather than
    // rendering "synced" for a write that never happened.
    if (hasToken && !remoteDead && adapter.needsFlush?.()) {
      await reattemptMergePush();
      return;
    }

    syncing = false;
    if (hasToken && !remoteDead) {
      lastLoadSource = "remote";
      error = false;
    }
    cancelRetry();
    notify();
  }

  // Called whenever the store reports an edit (store.subscribe()). Schedules
  // the post-edit debounce; main.js wires `store.subscribe(() => controller.onEdit())`.
  function onEdit() {
    pending = true;
    notify();
    clearTimeoutFn(debounceTimer);
    debounceTimer = setTimeoutFn(() => {
      flush();
    }, debounceMs);
  }

  // The `online` event's retry path. Deliberately goes through store.load()
  // rather than calling adapter.load() directly (a MINOR fix): calling the
  // adapter directly bypasses the store, so the store's in-memory
  // places/revision never get updated by a load()-time re-merge — it used to
  // only converge later via a conflict-retry the next time something saved,
  // which is correct but does a needless 409 round-trip to get there.
  // Cancels any pending backoff first: a connectivity signal is a good
  // reason to try immediately rather than wait out however much of the
  // backoff window is left.
  async function retry() {
    cancelRetry();
    await flush();
  }

  async function init() {
    notify(); // paint whatever the pre-load state is (e.g. "offline") immediately
    try {
      await store.load();
      // A resolved load() isn't necessarily a *remote* success — the sync
      // adapter's local-fallback branch resolves too. getLastLoadSource() is
      // the only way to tell those apart.
      lastLoadSource = hasToken ? adapter.getLastLoadSource?.() ?? null : null;
      // CRITICAL FIX: load() may have just merged in an offline edit and
      // failed to push it back. Treat that exactly like an unflushed edit —
      // AND mark it honestly as not-currently-saving (error, not bare
      // pending) while making sure a real retry is scheduled, rather than
      // stranding it until the user happens to edit again.
      if (hasToken && adapter.needsFlush?.()) {
        pending = true;
        error = true;
        scheduleRetry();
      }
    } catch (err) {
      if (hasToken && isTokenError(err)) {
        adapter.disableRemote();
        remoteDead = true;
        try {
          await store.load();
        } catch (localErr) {
          console.error(localErr);
        }
      } else {
        console.error(err);
      }
    }
    notify();
  }

  return { init, onEdit, flush, retry, getState: computeState };
}
