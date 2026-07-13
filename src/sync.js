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

  return {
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
      await local.save(fromRemote.doc, null); // refresh the cache
      lastLoadSource = "remote";
      return fromRemote;
    },

    async save(doc, revision) {
      await local.save(doc, null); // cache first — never lose the edit
      if (remoteDisabled) return null;
      return remote.save(doc, revision); // may throw ConflictError; store retries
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
  };
}
