import { createStore } from "./store.js";
import { createLocalAdapter } from "./adapters/local.js";
import { createMap } from "./map.js";
import { createList } from "./list.js";
import { search } from "./search.js";
import { escapeHtml } from "./dom.js";

const syncStatus = document.getElementById("sync-status");

const store = createStore(createLocalAdapter());
await store.load();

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
  // interpolated data, so it doesn't need escapeHtml.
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
    // page will hold a GitHub token in localStorage (Task 11), so a missed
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

// Persist shortly after the last change, so marking five countries is one write.
let timer;
store.subscribe(() => {
  clearTimeout(timer);
  timer = setTimeout(() => store.flush().catch(console.error), 1000);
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
// network leg failing) is caught here so it doesn't surface as an
// unhandled promise rejection; flush() already no-ops when nothing is
// dirty, so this is safe to call unconditionally.
const flushPending = () => {
  clearTimeout(timer);
  store.flush().catch(console.error);
};
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushPending();
});
window.addEventListener("pagehide", flushPending);
