import { createStore } from "./store.js";
import { createLocalAdapter } from "./adapters/local.js";
import { createMap } from "./map.js";

const syncStatus = document.getElementById("sync-status");

const store = createStore(createLocalAdapter());
await store.load();

// `map` is needed by the list view in Task 9 (fly-to), so keep it in scope.
const { map, loadCountries } = createMap({ el: document.getElementById("map"), store });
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
