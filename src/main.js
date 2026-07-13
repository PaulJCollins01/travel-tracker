import { createStore } from "./store.js";
import { createLocalAdapter } from "./adapters/local.js";
import { createGithubAdapter } from "./adapters/github.js";
import { createSyncAdapter, readToken, saveToken, clearToken } from "./sync.js";
import { createSyncController } from "./sync-controller.js";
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
// is the one thing this banner must never do.
//
// The actual state machine — the flags that feed bannerState() (./banner.js,
// a pure, unit-tested function) and every load/flush/retry that mutates
// them — lives in ./sync-controller.js, not here. Three separate Critical
// over-claim bugs hid in this wiring when it lived inline in main.js as
// module-level `let`s: main.js runs DOM side effects at import time (reading
// localStorage, opening <dialog>s), which makes it unimportable from a test,
// so the wiring itself never got exercised the way bannerState() did. This
// file now only grabs elements, hands the controller its dependencies, and
// paints whatever `onState` calls back with.
const controller = createSyncController({
  store,
  adapter,
  hasToken: Boolean(token),
  onState: renderBanner,
});

function renderBanner({ state, message }) {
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

renderBanner(controller.getState());

// --- Initial load --------------------------------------------------------
// All of the load/merge/token-error/needsFlush handling that used to live
// here as a hand-rolled try/catch now lives in controller.init() — see
// src/sync-controller.js's doc comment and test/sync-controller.test.js for
// the behaviour and the Critical-bug regression tests that pin it.
await controller.init();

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
// All of the "syncing while in flight, synced only once it genuinely
// succeeded, retry a failed push-back instead of stranding it" logic that
// used to live here now lives in the controller (see src/sync-controller.js
// and its tests). This file just wires the DOM/browser events that should
// trigger it — persist shortly after the last change, so marking five
// countries is one write.
store.subscribe(() => controller.onEdit());

// The debounce above trades write volume for a window where a change is on
// screen but not yet persisted. If the tab closes (or, on a phone, the OS
// kills a backgrounded page) inside that window, the debounce timer never
// fires and the edit is lost even though the user saw it "saved". Flush
// immediately once the page is being hidden/unloaded, closing that window.
//
// `visibilitychange` + `pagehide` are used instead of `beforeunload`
// because mobile Safari/Chrome frequently do not fire `beforeunload` at
// all (backgrounding, tab discard, OS-level kill), while both of these do.
// `flush()` is async and its network leg cannot be reliably awaited during
// teardown, but the localStorage write inside the adapter happens
// synchronously before the first `await`, so it lands regardless — the
// local-first guarantee this store was built for. controller.flush() already
// no-ops when nothing is pending, so it's safe to call unconditionally.
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") controller.flush();
});
window.addEventListener("pagehide", () => controller.flush());

// A flush only ever fires from the 1s post-edit debounce or the
// visibilitychange/pagehide handlers above — there was no retry on
// reconnect, so an edit that failed to flush while offline (or while the
// remote was briefly unreachable) used to sit unflushed until the user
// happened to make another edit. controller.retry() covers that (and is
// itself just one of several ways the controller's own bounded backoff
// timer can also trigger a retry, for failures that have nothing to do with
// this `online` event at all — see sync-controller.js).
window.addEventListener("online", () => controller.retry());
