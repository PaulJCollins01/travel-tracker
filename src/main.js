import { createStore } from "./store.js";
import { createLocalAdapter } from "./adapters/local.js";
import { createGithubAdapter } from "./adapters/github.js";
import { createSyncAdapter, readToken, saveToken, clearToken, isTokenError } from "./sync.js";
import { bannerState } from "./banner.js";
import { createMap } from "./map.js";
import { createList } from "./list.js";
import { search } from "./search.js";
import { escapeHtml } from "./dom.js";

const DATA_REPO = { owner: "PaulJCollins01", repo: "travel-tracker-data", path: "places.json", branch: "main" };

const syncStatus = document.getElementById("sync-status");
const tokenDialog = document.getElementById("token-dialog");
const tokenInput = document.getElementById("token-input");

const local = createLocalAdapter();
const token = readToken();

// The one line that decides where data lives. A Firebase adapter would slot
// in here and nothing else in the app would change. `adapter` is captured
// once and never swapped — createStore() below holds this exact reference
// for the app's whole lifetime, so reconnecting with a different token (see
// the dialog wiring at the bottom) reloads the page rather than trying to
// splice a new adapter into a live store.
const remote = token ? createGithubAdapter({ ...DATA_REPO, token }) : null;
const adapter = token ? createSyncAdapter({ local, remote }) : local;

const store = createStore(adapter);

// --- Sync status banner -----------------------------------------------
//
// Never claim data is synced when it isn't: under-claiming ("working
// offline") is fine, over-claiming ("synced") when a write actually failed
// is the one thing this banner must never do. The actual state machine
// lives in ./banner.js as a pure, unit-tested function — this file only
// keeps the handful of flags that feed it and calls it before every render.
//
//   remoteDead      — latched true once a saved token is rejected by GitHub
//                      this session (never reset back to false: the only way
//                      out is reconnecting, which reloads the page). THIS is
//                      the fix for the Critical over-claim bug: it used to be
//                      folded into the same variable that drove rendering,
//                      and a single subsequent edit silently erased the latch
//                      (see git history / banner.js's doc comment for the
//                      full mechanism). Keeping it in its own variable that
//                      only ever goes false -> true makes that unreachable.
//   pending         — there's a local edit not yet flushed to the remote.
//   syncing         — a flush to the remote is currently in flight.
//   error           — the last flush attempt failed for a reason other than
//                      a bad token (offline, rate-limited, conflict retries
//                      exhausted); cleared the next time a flush succeeds.
//   lastLoadSource  — "remote" | "local" | null: where the data currently in
//                      memory last genuinely came from. Only ever set to
//                      "remote" by a load or flush that actually reached
//                      GitHub — never by one that short-circuited locally
//                      because remoteDead is true — so bannerState() can
//                      never be tricked into rendering "synced" off a write
//                      that never left the browser.
let remoteDead = false;
let pending = false;
let syncing = false;
let error = false;
let lastLoadSource = null;

function renderBanner() {
  const { state, message } = bannerState({
    hasToken: Boolean(token),
    remoteDead,
    pending,
    syncing,
    lastLoadSource,
    error,
  });

  syncStatus.innerHTML = "";
  syncStatus.classList.toggle("is-error", state === "token-bad" || state === "error");

  // textContent only — the message set is a fixed, hardcoded list in
  // banner.js with nothing server-controlled ever interpolated into it.
  const text = document.createElement("span");
  text.textContent = message;
  syncStatus.appendChild(text);

  if (state === "offline" || state === "token-bad") {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = state === "token-bad" ? "Reconnect" : "Connect";
    button.addEventListener("click", () => {
      tokenInput.value = "";
      tokenDialog.showModal();
    });
    syncStatus.appendChild(button);
  }
}

// Reconnecting (pasting a new token) or explicitly choosing "Work offline"
// changes which adapter the whole app runs on. Rather than splice a new
// adapter into the already-constructed `store` (and every module — map.js,
// list.js — that already holds a reference to it), reload the page: a fresh
// load reads the new/cleared token from localStorage and rebuilds everything
// from scratch, which is simple and can't leave stale references around.
tokenDialog.addEventListener("close", () => {
  const value = tokenInput.value.trim();
  tokenInput.value = "";
  // returnValue is only set to a button's `value` when that button actually
  // submits the form. Dismissing a <dialog> with Escape runs the browser's
  // default cancel behavior instead, which does NOT set returnValue — it's
  // left holding whatever it was from a PREVIOUS open (or "" the very first
  // time). Treating that leftover/empty value as equivalent to the explicit
  // "Work offline" button (value="cancel") used to call clearToken()
  // unconditionally in the else branch below — deleting a working,
  // never-rejected token just because the user hit Escape or clicked
  // outside the dialog. Only an explicit button click may change the token;
  // anything else is a no-op (and doesn't reload, since nothing changed).
  if (tokenDialog.returnValue === "save" && value) {
    saveToken(value);
  } else if (tokenDialog.returnValue === "cancel") {
    clearToken();
  } else {
    return;
  }
  location.reload();
});

renderBanner();

// --- Initial load --------------------------------------------------------
async function initialLoad() {
  try {
    await store.load();
    // A resolved load() isn't necessarily a *remote* success: the sync
    // adapter's local-fallback branch (remote unreachable, but not a bad
    // token) resolves too, using the cached copy — getLastLoadSource() is
    // the only way to tell those apart and avoid over-claiming "synced".
    lastLoadSource = token ? adapter.getLastLoadSource?.() ?? null : null;
    // CRITICAL FIX (part 2): load() may have just merged in an offline edit
    // the remote didn't have and failed to push it back (a network blip
    // right after reconnecting, a conflict, ...) — needsFlush() is how the
    // sync adapter reports that. Treat it exactly like an unflushed edit so
    // the banner never claims "synced" for data that hasn't actually
    // reached GitHub yet, and so the `online` retry below (and any future
    // edit) knows there's still something to push.
    if (token && adapter.needsFlush?.()) {
      pending = true;
    }
  } catch (err) {
    if (token && isTokenError(err)) {
      // A bad/expired token must never be silently treated as "offline" —
      // but store.js only populates its in-memory places from a *successful*
      // load(). Left alone, the store's places would stay empty for the rest
      // of this session, and the next edit's local-first save() would
      // overwrite the local cache with just that one new place, destroying
      // every previously-synced place still sitting in it. disableRemote()
      // switches the adapter to local-only so the retry below populates the
      // store from the intact local cache instead, and neither load() nor
      // save() hits the dead token again this session.
      adapter.disableRemote();
      remoteDead = true; // latched: see the doc comment above this file's flags
      try {
        await store.load();
      } catch (localErr) {
        console.error(localErr);
      }
    } else {
      // Anything else (e.g. the local cache itself failing to read, which
      // local.js is designed never to do) — don't crash the app over it.
      // Leave lastLoadSource as-is (null on first load) rather than forcing
      // an "offline" claim that would be wrong when a token IS configured;
      // bannerState() renders that as "remote-down", which is honest: it
      // isn't confirmed synced, whatever went wrong here.
      console.error(err);
    }
  }
  renderBanner();
}
await initialLoad();

const { map, loadCountries, renderPins, flyToPlace } = createMap({
  el: document.getElementById("map"),
  store,
  syncStatusEl: syncStatus,
});

// The list view is also the text alternative the palette's contrast warning
// requires: every row states name and status in words, never colour alone.
createList({
  el: document.getElementById("list-panel"),
  store,
  onSelect: flyToPlace,
});
try {
  await loadCountries();
} catch (err) {
  console.error(err);
  // Base tiles and the map itself still work with no country overlay; only
  // surface that the overlay failed, via the existing status element rather
  // than a new UI component. The string is hardcoded English, not
  // interpolated data, so it doesn't need escapeHtml. This intentionally
  // overwrites the sync banner rendered above — a failed map overlay is the
  // more actionable problem for the user to see right now.
  syncStatus.textContent = "Map data failed to load — check your connection and reload.";
}
renderPins();

// --- Place search (cities/attractions), backed by Nominatim ---------------
//
// Nominatim is a free, rate-limited public service: requests are debounced
// (~300ms) and gated on a 3-character minimum so the app never fires one per
// keystroke. A failed lookup (network error, 429, non-ok) resolves to an
// empty result list via search()'s own try/catch — it never throws here, so
// the map keeps working even when the geocoder is unreachable.
const searchInput = document.getElementById("search-input");
const searchLevel = document.getElementById("search-level");
const searchResults = document.getElementById("search-results");

// Nominatim requests can resolve out of order (an earlier, slower request
// can finish after a later, faster one). `searchSeq` is a monotonically
// increasing token: each debounce cycle claims the next value before
// awaiting search(), and only the request holding the *current* value is
// allowed to write to the DOM when it resolves. This closes two races:
// stale results overwriting fresher ones, and an in-flight response
// repopulating the dropdown after the user has cleared the input.
let debounceTimer;
let searchSeq = 0;
searchInput.addEventListener("input", () => {
  clearTimeout(debounceTimer);
  debounceTimer = setTimeout(async () => {
    const mySeq = ++searchSeq;
    const q = searchInput.value.trim();
    if (q.length < 3) {
      searchResults.hidden = true;
      searchResults.innerHTML = "";
      return;
    }

    const found = await search(q, { level: searchLevel.value });
    if (mySeq !== searchSeq) return; // a newer request has since superseded this one
    searchResults.hidden = found.length === 0;
    // r.label is straight from Nominatim's display_name — an arbitrary,
    // attacker-influenceable string. escapeHtml() is mandatory here; this
    // page holds a GitHub token in localStorage (Task 11), so a missed
    // escape here is a token-theft XSS, not a cosmetic bug.
    searchResults.innerHTML = found
      .map((r, i) => `<li data-i="${i}">${escapeHtml(r.label)}</li>`)
      .join("");

    searchResults.querySelectorAll("li").forEach((li) => {
      li.addEventListener("click", () => {
        const r = found[Number(li.dataset.i)];
        // Default to "want"; the popup lets the user change it immediately.
        store.setStatus({ id: r.id, level: r.level, name: r.name, coords: r.coords }, "want");
        map.flyTo(r.coords, 10);
        searchResults.hidden = true;
        searchInput.value = "";
      });
    });
  }, 300); // Nominatim's usage policy: don't fire on every keystroke
});

// --- Flushing edits, wrapped to keep the banner honest --------------------
//
// Every flush() call in this file goes through this wrapper so the banner
// always reflects reality: "syncing" while the write to GitHub is actually
// in flight, "synced" only once it has genuinely succeeded, and an explicit
// non-"synced" state whenever it hasn't — never optimistically claiming
// success before the remote call resolves.
//
// `pending` (declared with the other banner flags above) shadows store.js's
// internal `dirty` flag (which isn't exposed). It matters because
// store.flush() silently no-ops and resolves immediately when nothing is
// dirty — flushPending() below calls flush() unconditionally on every
// visibilitychange/pagehide, so without this guard a spurious call with
// nothing to save would resolve "successfully" and this wrapper would flip
// the banner to "Synced to GitHub" despite no write ever reaching the remote.
function runFlush() {
  if (!pending) return Promise.resolve();
  pending = false;
  // Only claim to be syncing if the remote is actually going to be tried.
  // Once remoteDead is latched, store.flush() still runs (it must — the
  // local-first save() inside the sync adapter writes to localStorage
  // regardless, so an edit made after the remote died is never lost), but
  // that call short-circuits to a local-only write without ever touching
  // GitHub. Leaving `syncing` false here is belt-and-suspenders: bannerState()
  // already renders "token-bad" ahead of "syncing" whenever remoteDead is
  // true, so this can't leak into the UI either way, but it keeps the flags
  // honest for their own sake.
  if (token && !remoteDead) syncing = true;
  return store
    .flush()
    .then(() => {
      syncing = false;
      // Only a flush that could have actually reached the remote (token
      // present, remote not disabled) may claim the data is now synced.
      // This is the other half of the Critical fix: a save that resolved
      // because it short-circuited locally (remoteDead) must never set
      // lastLoadSource to "remote" — even though, today, bannerState()'s
      // own remoteDead check would already block "synced" from rendering,
      // this keeps the underlying state truthful rather than relying
      // solely on that ordering.
      if (token && !remoteDead) {
        lastLoadSource = "remote";
        error = false;
      }
    })
    .catch((err) => {
      console.error(err); // safe: adapters' error messages never include the token itself
      pending = true; // the edit is still unflushed; keep saying so honestly
      syncing = false;
      if (token && isTokenError(err)) {
        adapter.disableRemote();
        remoteDead = true; // latched: see the doc comment above this file's flags
      } else {
        error = true;
      }
    })
    .finally(renderBanner);
}

// Persist shortly after the last change, so marking five countries is one write.
let timer;
store.subscribe(() => {
  pending = true;
  renderBanner();
  clearTimeout(timer);
  timer = setTimeout(runFlush, 1000);
});

// The debounce above trades write volume for a window where a change is on
// screen but not yet persisted. If the tab closes (or, on a phone, the OS
// kills a backgrounded page) inside that window, the timer above never
// fires and the edit is lost even though the user saw it "saved". Flush
// immediately once the page is being hidden/unloaded, closing that window.
//
// `visibilitychange` + `pagehide` are used instead of `beforeunload`
// because mobile Safari/Chrome frequently do not fire `beforeunload` at
// all (backgrounding, tab discard, OS-level kill), while both of these do.
// `flush()` is async and its network leg cannot be reliably awaited during
// teardown, but the localStorage write inside the adapter happens
// synchronously before the first `await`, so it lands regardless — the
// local-first guarantee this store was built for. Any rejection (e.g. the
// network leg failing) is caught inside runFlush() so it doesn't surface as
// an unhandled promise rejection; flush() already no-ops when nothing is
// dirty, so this is safe to call unconditionally.
const flushPending = () => {
  clearTimeout(timer);
  runFlush();
};
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushPending();
});
window.addEventListener("pagehide", flushPending);

// MINOR FIX: previously a flush only ever fired from the 1s post-edit
// debounce or the visibilitychange/pagehide handlers above — there was no
// retry on reconnect, so an edit that failed to flush while offline (or
// while the remote was briefly unreachable) sat unflushed until the user
// happened to make another edit. `flushPending()` already no-ops when
// nothing is pending, so it's safe to call unconditionally here too.
//
// This also retries a load()-time merge that couldn't push itself back to
// GitHub (see needsFlush() above): that case never sets store.js's internal
// `dirty` flag (only setStatus() does), so store.flush() alone can't retry
// it — calling adapter.load() directly re-reads the (already-merged) local
// cache, re-merges against a fresh remote read, and re-attempts the push.
window.addEventListener("online", () => {
  flushPending();
  if (token && adapter.needsFlush?.()) {
    adapter
      .load()
      .then(() => {
        lastLoadSource = adapter.getLastLoadSource?.() ?? lastLoadSource;
        pending = Boolean(adapter.needsFlush?.());
      })
      .catch((err) => {
        if (isTokenError(err)) {
          adapter.disableRemote();
          remoteDead = true; // latched: see the doc comment above this file's flags
        } else {
          console.error(err); // safe: adapters' error messages never include the token itself
        }
      })
      .finally(renderBanner);
  }
});
