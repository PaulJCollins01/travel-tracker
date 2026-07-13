// Pure function that decides what the #sync-status banner shows, given a
// snapshot of the sync bookkeeping. Deliberately split out of main.js: that
// module runs its DOM wiring (reading localStorage, opening dialogs, etc.)
// as side effects at import time, which makes it unimportable from a test.
// This function is where every render decision is made; main.js only calls
// it and paints whatever comes back via textContent (never innerHTML with
// interpolated text — see main.js's renderBanner()).
//
// Never claim data is synced when it isn't: under-claiming ("working
// offline") is fine, over-claiming ("synced") when a write actually failed
// is the one thing this must never do.
//
// Ordering below is deliberate and most-authoritative first:
//   1. no token at all -> "offline", unconditionally.
//   2. remoteDead (a bad/expired token was detected this session, latched
//      by disableRemote() having been called) -> ALWAYS "token-bad",
//      regardless of what pending/syncing/error/lastLoadSource say.
//
//      This is the fix for the Critical over-claim bug: previously "the
//      remote is dead" was folded into the same variable used for render
//      state (`mode`), so `mode = token && mode !== "token-bad" ? "pending"
//      : "offline"` silently erased the latch on the very next edit (once
//      mode !== "token-bad", every later `mode !== "token-bad"` guard is
//      vacuously true), and a flush that only ever reached local storage
//      (adapter.save() short-circuits to `null` without touching the
//      remote once disabled) rendered as "Synced to GitHub". Keeping
//      remoteDead in its own variable, checked first, makes that
//      unreachable no matter what the other flags do.
//   3. syncing / pending / error describe the in-flight save cycle for the
//      CURRENT edit and take priority over the stale "how did the last
//      load go" signal.
//   4. otherwise fall back to what the last successful remote contact
//      (the initial load, or a flush that actually reached the remote —
//      never one that short-circuited because the remote was disabled)
//      reported.
export function bannerState({ hasToken, remoteDead, pending, syncing, lastLoadSource, error }) {
  if (!hasToken) {
    return { state: "offline", message: "Working offline — changes saved on this device only" };
  }
  if (remoteDead) {
    return {
      state: "token-bad",
      message: "Your GitHub token was rejected — reconnect to resume syncing",
    };
  }
  if (syncing) {
    return { state: "syncing", message: "Syncing to GitHub…" };
  }
  if (pending) {
    return { state: "pending", message: "Unsynced changes — saving…" };
  }
  if (error) {
    return { state: "error", message: "Unsynced changes — will retry when back online" };
  }
  if (lastLoadSource === "remote") {
    return { state: "synced", message: "Synced to GitHub" };
  }
  return {
    state: "remote-down",
    message: "Sync unavailable right now — showing the last saved copy on this device",
  };
}
