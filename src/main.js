import { createStore } from "./store.js";
import { createLocalAdapter } from "./adapters/local.js";
import { createGithubAdapter } from "./adapters/github.js";
import { createSyncAdapter, readToken, saveToken, clearToken, isTokenError } from "./sync.js";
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
// is the one thing this banner must never do. `mode` is the single source
// of truth for what's rendered; every place that changes it is listed below.
//   "offline"     — no token configured, or the user chose "Work offline".
//   "token-bad"   — a saved token was rejected by GitHub; needs re-pasting.
//   "remote-down" — a token is configured but the remote was unreachable on
//                   load (e.g. no network) — running off the cached copy,
//                   NOT the same as "synced".
//   "syncing"     — a flush to the remote is in flight.
//   "synced"      — the last flush to the remote succeeded and nothing is dirty.
//   "pending"     — there's a local edit not yet flushed (still in the debounce window).
//   "error"       — a flush to the remote failed for a reason other than a bad token
//                   (e.g. offline, rate-limited, conflict retries exhausted).
let mode = token ? "syncing" : "offline";

function renderBanner() {
  syncStatus.innerHTML = "";
  syncStatus.classList.toggle("is-error", mode === "token-bad" || mode === "error");

  const text = document.createElement("span");
  text.textContent = {
    offline: "Working offline — changes saved on this device only",
    "token-bad": "Your GitHub token was rejected — reconnect to resume syncing",
    "remote-down": "Sync unavailable right now — showing the last saved copy on this device",
    syncing: "Syncing to GitHub…",
    synced: "Synced to GitHub",
    pending: "Unsynced changes — saving…",
    error: "Unsynced changes — will retry when back online",
  }[mode];
  syncStatus.appendChild(text);

  if (mode === "offline" || mode === "token-bad") {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = mode === "token-bad" ? "Reconnect" : "Connect";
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
  if (tokenDialog.returnValue === "save" && value) {
    saveToken(value);
  } else {
    clearToken();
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
    if (!token) mode = "offline";
    else mode = adapter.getLastLoadSource?.() === "remote" ? "synced" : "remote-down";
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
      mode = "token-bad";
      try {
        await store.load();
      } catch (localErr) {
        console.error(localErr);
      }
    } else {
      // Anything else (e.g. the local cache itself failing to read, which
      // local.js is designed never to do) — don't crash the app over it.
      console.error(err);
      mode = "offline";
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
// `hasPendingEdit` shadows store.js's internal `dirty` flag (which isn't
// exposed). It matters because store.flush() silently no-ops and resolves
// immediately when nothing is dirty — flushPending() below calls flush()
// unconditionally on every visibilitychange/pagehide, so without this guard
// a spurious call with nothing to save would resolve "successfully" and
// this wrapper would flip the banner to "Synced to GitHub" despite no
// write ever reaching the remote.
let hasPendingEdit = false;

function runFlush() {
  if (!hasPendingEdit) return Promise.resolve();
  hasPendingEdit = false;
  if (token && mode !== "token-bad") mode = "syncing";
  return store
    .flush()
    .then(() => {
      mode = token && mode !== "token-bad" ? "synced" : "offline";
    })
    .catch((err) => {
      console.error(err); // safe: adapters' error messages never include the token itself
      hasPendingEdit = true; // the edit is still unflushed; keep saying so honestly
      if (token && isTokenError(err)) {
        adapter.disableRemote();
        mode = "token-bad";
      } else {
        mode = token ? "error" : "offline";
      }
    })
    .finally(renderBanner);
}

// Persist shortly after the last change, so marking five countries is one write.
let timer;
store.subscribe(() => {
  hasPendingEdit = true;
  mode = token && mode !== "token-bad" ? "pending" : "offline";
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
