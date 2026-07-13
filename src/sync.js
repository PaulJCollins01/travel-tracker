import { mergePlaces } from "./store.js";

const TOKEN_KEY = "travel-tracker/token";

// Same "optional storage, defaults to window.localStorage" shape as
// createLocalAdapter (src/adapters/local.js): callers in the app pass
// nothing and get the real browser storage, tests inject a fake one so this
// file never needs a jsdom environment. The default is only evaluated when
// the parameter is omitted, so referencing `window` here is safe even under
// vitest's plain node environment.
export function readToken(storage = window.localStorage) {
  return storage.getItem(TOKEN_KEY);
}

export function saveToken(token, storage = window.localStorage) {
  storage.setItem(TOKEN_KEY, token);
}

export function clearToken(storage = window.localStorage) {
  storage.removeItem(TOKEN_KEY);
}

// A token error must never be mistaken for "offline": offline is transient
// and recovers on its own once the network comes back, but a dead token
// never will, and if it's swallowed as "offline" the fallback to the local
// cache makes the app look synced while it silently drifts. The github
// adapter's only token-shaped failure message is "GitHub rejected the
// token..." (see src/adapters/github.js's tokenOrRateLimitError) — a rate
// limit failure is deliberately NOT matched here, since that's transient
// like a network blip and should fall back to the local cache like any
// other unreachable-remote case.
//
// The matcher must be narrow, not just "contains token": a bare /token/i
// also matches `SyntaxError: Unexpected token '<', "<!DOCTYPE "... is not
// valid JSON` — exactly what JSON.parse()/Response#json() throw when a
// captive portal, corporate proxy, or a hand-edited places.json answers a
// 200 with a non-JSON body. github.js checks `!res.ok` before ever parsing,
// so that's reachable on an OK response — precisely the offline-ish
// situation this check exists to tell apart from a truly dead token. main.js
// treats a token error as fatal (disableRemote() + reconnect prompt, and
// choosing to dismiss that prompt deletes the stored token), so a false
// positive here destroys a perfectly valid credential. Match the actual
// wording github.js throws, which no SyntaxError produces.
export const isTokenError = (err) => /rejected the token/i.test(err?.message ?? "");

/**
 * Local-first. Every write lands in localStorage before the network is
 * touched, so an edit survives being offline, and a failed sync never costs
 * data. Reads prefer the remote (the source of truth across devices) and
 * refresh the local cache from it; if the remote is unreachable they fall
 * back to the local cache instead — UNLESS the failure is a bad/expired
 * token, which must surface so the UI can prompt for a fresh one rather
 * than silently working on stale local data forever.
 */
export function createSyncAdapter({ local, remote }) {
  // Set by disableRemote() (see below) after a caller has observed a
  // load()-time token error. Not part of the load()/save() contract
  // store.js talks to — a deliberate escape hatch for main.js.
  let remoteDisabled = false;

  // Which source the most recent successful load() actually came from.
  // Needed because the local-fallback branch below *resolves* (it must —
  // that's the whole point of local-first), which makes it indistinguishable
  // from a genuine remote success at the call site unless it's exposed
  // separately. Without this, main.js would have no honest way to tell "the
  // remote is unreachable, we're on the cached copy" apart from "we just
  // synced with the remote", and would end up over-claiming "Synced to
  // GitHub" while actually offline — exactly the over-claim this whole
  // sync layer exists to avoid.
  let lastLoadSource = null; // "remote" | "local" | null (nothing loaded yet)

  // True when the most recent load() merged in a local edit the remote
  // didn't have and could NOT push it back (a network blip, a conflict, a
  // rate limit — anything short of a dead token). Exposed via needsFlush()
  // below so main.js can (a) keep the banner honest — a merged edit that
  // hasn't actually reached GitHub must never render as "synced" — and (b)
  // retry the push later (e.g. on the next `online` event) instead of
  // stranding it until the user happens to make another edit.
  let pendingMergeFlush = false;

  return {
    // CRITICAL FIX: this used to do `await local.save(fromRemote.doc, null)`
    // — blindly overwriting the local cache with whatever the remote had,
    // with no merge. An edit that reached localStorage but never reached
    // GitHub (e.g. made offline, or the tab closed inside the post-edit
    // debounce window) exists ONLY in that cache. store.js's own
    // merge-on-load protection (see doLoad()'s `dirty` branch) can't help:
    // on a fresh page load `dirty` is false, so the cache gets clobbered
    // before the store ever has a chance to read it — silently destroying
    // the edit in both the cache and, via the very next load(), in memory
    // too. The fix is to MERGE the local cache with the remote doc (reusing
    // store.js's own mergePlaces(), not a second merge implementation), and
    // — since store.js only ever flushes when its own `dirty` flag is set by
    // setStatus(), which a load()-time merge never touches — to push any
    // merge result the remote doesn't have back to GitHub right here, so it
    // doesn't just sit unflushed in memory until another edit happens to
    // trigger a real save.
    async load() {
      if (remoteDisabled) {
        lastLoadSource = "local";
        return local.load();
      }
      let fromRemote;
      try {
        fromRemote = await remote.load();
      } catch (err) {
        if (isTokenError(err)) throw err; // a bad token must be surfaced, never swallowed
        lastLoadSource = "local";
        return local.load(); // remote unreachable: work offline from the cache
      }

      const fromLocal = await local.load();
      const remotePlaces = fromRemote.doc?.places ?? [];
      const localPlaces = fromLocal.doc?.places ?? [];
      const merged = mergePlaces(localPlaces, remotePlaces);
      const mergedDoc = { version: 1, places: merged };

      // Reuse mergePlaces() itself, rather than writing a second comparator,
      // to get a normalized (cloned + id-sorted) view of the remote-only
      // side to diff the merge result against: mergePlaces(remotePlaces, [])
      // runs the remote data through the exact same clone/sort pipeline as
      // `merged`, so a plain deep-equality check between the two tells us
      // whether the merge actually added or changed anything the remote
      // doesn't already have — i.e. whether there's an unflushed local edit
      // that needs pushing back.
      const remoteOnly = mergePlaces(remotePlaces, []);
      const hasUnflushedEdits = JSON.stringify(merged) !== JSON.stringify(remoteOnly);

      await local.save(mergedDoc, null); // cache the MERGE RESULT, never the bare remote doc

      if (!hasUnflushedEdits) {
        lastLoadSource = "remote";
        pendingMergeFlush = false;
        return { doc: mergedDoc, revision: fromRemote.revision };
      }

      // There's an edit the remote doesn't have yet — push it back now
      // instead of leaving it stranded in memory/cache with no flush ever
      // scheduled for it.
      try {
        const newRevision = await remote.save(mergedDoc, fromRemote.revision);
        lastLoadSource = "remote";
        pendingMergeFlush = false;
        // The doc really did just reach GitHub at `newRevision` — returning
        // the stale pre-push revision here would make the very next save()
        // conflict-loop against content that's already out of date.
        return { doc: mergedDoc, revision: newRevision };
      } catch (err) {
        if (isTokenError(err)) throw err; // a dead token must still surface, never swallowed
        // Couldn't push right now (offline again, a conflict, rate limit...).
        // The edit is safe in memory and in the cache — return it — but flag
        // that it's still unflushed so the caller never claims "synced" for
        // it and knows to retry the push later.
        pendingMergeFlush = true;
        lastLoadSource = "remote"; // the READ did genuinely reach the remote; only the push-back failed
        return { doc: mergedDoc, revision: fromRemote.revision };
      }
    },

    async save(doc, revision) {
      await local.save(doc, null); // cache first — never lose the edit
      if (remoteDisabled) return null;
      // May throw (including ConflictError, which store.js retries) — in
      // which case pendingMergeFlush is deliberately left untouched below.
      const newRevision = await remote.save(doc, revision);
      // MINOR FIX: a successful save() here genuinely pushes whatever is
      // currently in memory — which, after a load()-time merge, includes
      // that merged edit — to GitHub. Previously only a later load() ever
      // cleared pendingMergeFlush, so needsFlush() kept reporting an edit as
      // unflushed for the rest of the session even after a plain user edit's
      // flush had already, genuinely, landed it. Clearing it here, only on a
      // save that actually reached the remote, is what makes needsFlush()
      // (and therefore the banner) stop over-claiming "still unflushed".
      pendingMergeFlush = false;
      return newRevision;
    },

    // Escape hatch, not part of the Adapter contract: store.js only ever
    // calls load()/save(), so adding this can't affect it. It exists because
    // store.js populates its in-memory places map solely from a *successful*
    // load() — a session that starts with a dead token would otherwise be
    // stuck with an empty in-memory store forever (the rejection above never
    // lets doLoad() assign `places`), and the next local-first save() would
    // then overwrite the local cache with just the newly-added place(s),
    // destroying every previously-synced place still sitting in the cache.
    // main.js calls this once it has caught and shown that token error, then
    // calls load() again so it resolves from the intact local cache instead
    // — and neither load() nor save() hits the dead token again this session.
    disableRemote() {
      remoteDisabled = true;
    },

    // See lastLoadSource above. Also not part of the Adapter contract.
    getLastLoadSource() {
      return lastLoadSource;
    },

    // See pendingMergeFlush above. Also not part of the Adapter contract:
    // an escape hatch for main.js, mirroring getLastLoadSource().
    needsFlush() {
      return pendingMergeFlush;
    },
  };
}
