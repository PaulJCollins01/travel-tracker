import { createStore } from "./store.js";
import { createLocalAdapter } from "./adapters/local.js";
import { createGithubAdapter } from "./adapters/github.js";
import { createSyncAdapter, readToken, saveToken, clearToken } from "./sync.js";
import { createSyncController } from "./sync-controller.js";
import { createMap } from "./map.js";
import { createList } from "./list.js";
import { search } from "./search.js";
import { escapeHtml } from "./dom.js";
import { colorFor, statusLabel } from "./colors.js";
import { createOverview } from "./overview.js";
import { createToast } from "./toast.js";
import { createSheet } from "./sheet.js";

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
  syncStatus.dataset.state = state;
  syncStatus.classList.toggle("is-error", state === "token-bad");

  const dot = document.createElement("span");
  dot.className = "sync-dot";
  syncStatus.appendChild(dot);

  // textContent only — the message set is a fixed, hardcoded list in
  // banner.js with nothing server-controlled ever interpolated into it.
  const text = document.createElement("span");
  text.className = "sync-text";
  text.textContent = message;
  text.title = message; // full text when truncated on mobile
  syncStatus.appendChild(text);

  if (state === "offline" || state === "token-bad") {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-sm";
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

// --- Shell: bottom sheet (mobile), toast, padding-aware map ---------------
const panel = document.getElementById("panel");
const sheet = createSheet({
  panel,
  grip: panel.querySelector(".panel-top"),
  handle: panel.querySelector(".sheet-handle"),
});
const toast = createToast(document.getElementById("toast"));

// The part of the map hidden behind the floating panel (desktop) or the
// bottom sheet (mobile), so fly-to and popups land where they can be seen.
function viewPadding() {
  if (sheet.isMobile()) return { topLeft: [0, 0], bottomRight: [0, sheet.coveredBottom()] };
  return { topLeft: [panel.getBoundingClientRect().right, 0], bottomRight: [0, 0] };
}

// Every user-initiated mark goes through here so it can be undone: a
// mis-tap on a country is one click to fix, not a hunt through the list.
// Undo just writes the previous status back (null → a tombstone, which is
// exactly what "unmarked" means to the store and the merge).
function markPlace(input, status) {
  const prev = store.get(input.id)?.status ?? null;
  store.setStatus(input, status);
  toast.show(status ? `${input.name} · ${statusLabel(status)}` : `Cleared ${input.name}`, {
    color: colorFor(status) ?? undefined,
    action: { label: "Undo", onClick: () => store.setStatus(input, prev) },
  });
}

const { map, loadCountries, renderPins, flyToPlace, flyToPoint, setOverlay, isOverlayOn, overlayNames } =
  createMap({
    el: document.getElementById("map"),
    store,
    setStatus: markPlace,
    notify: (message) => toast.show(message, { duration: 8000 }),
    viewPadding,
  });

// Frame the inhabited world in whatever part of the map isn't under the panel.
{
  const pad = viewPadding();
  map.fitBounds(
    [
      [-50, -150],
      [70, 165],
    ],
    { paddingTopLeft: pad.topLeft, paddingBottomRight: pad.bottomRight, animate: false }
  );
}

// --- Panel tabs: Overview / My places --------------------------------------
const tabs = {
  stats: { tab: document.getElementById("tab-stats"), panel: document.getElementById("stats-panel") },
  list: { tab: document.getElementById("tab-list"), panel: document.getElementById("list-panel") },
};
function showTab(name) {
  for (const [key, { tab, panel: p }] of Object.entries(tabs)) {
    tab.setAttribute("aria-selected", String(key === name));
    p.hidden = key !== name;
  }
  panel.querySelector(".panel-body").scrollTop = 0;
  if (sheet.state === "peek") sheet.snap("half");
}
tabs.stats.tab.addEventListener("click", () => showTab("stats"));
tabs.list.tab.addEventListener("click", () => showTab("list"));

// The list view is also the text alternative the palette's contrast warning
// requires: every row states name and status in words, never colour alone.
const list = createList({
  el: tabs.list.panel,
  store,
  onSelect: (place) => {
    if (sheet.isMobile()) sheet.snap("peek");
    flyToPlace(place);
  },
});

const listTabCount = document.getElementById("list-tab-count");
const updateTabCount = () => {
  const n = store.getAll().filter((p) => p.status).length;
  listTabCount.textContent = n ? String(n) : "";
};
store.subscribe(updateTabCount);
updateTabCount();

// Continent lookup for the overview. Optional: without it the overview still
// renders, just with empty continent bars and no "% of world" denominator.
// Same for areas.json: missing → land-area stat reads 0%.
const loadJson = (url) =>
  fetch(url)
    .then((res) => (res.ok ? res.json() : {}))
    .catch(() => ({}));
const [continents, areas] = await Promise.all([
  loadJson("./data/continents.json"),
  loadJson("./data/areas.json"),
]);
createOverview({
  el: tabs.stats.panel,
  store,
  continents,
  areas,
  onOpenList: (filters) => {
    list.setFilters(filters);
    showTab("list");
  },
});

// --- Layer toggles ("Show on map" card) ------------------------------------
const mapTools = document.querySelector(".map-tools");
const layersToggle = document.getElementById("layers-toggle");
const layerToggles = document.getElementById("layer-toggles");
for (const name of overlayNames) {
  const label = document.createElement("label");
  label.className = "switch";
  const text = document.createElement("span");
  text.textContent = name;
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = isOverlayOn(name);
  input.addEventListener("change", () => setOverlay(name, input.checked));
  const track = document.createElement("span");
  track.className = "track";
  label.append(text, input, track);
  layerToggles.appendChild(label);
}
// On mobile the card hides behind a round button; tap outside to close it.
layersToggle.addEventListener("click", (e) => {
  e.stopPropagation();
  const open = mapTools.classList.toggle("is-open");
  layersToggle.setAttribute("aria-expanded", String(open));
});
document.addEventListener("click", (e) => {
  if (!mapTools.contains(e.target)) {
    mapTools.classList.remove("is-open");
    layersToggle.setAttribute("aria-expanded", "false");
  }
});

try {
  await loadCountries();
} catch (err) {
  console.error(err);
  // Base tiles and the map itself still work with no country overlay; only
  // surface that the overlay failed. The string is hardcoded English, not
  // interpolated data. It stays up until dismissed — it's the most
  // actionable problem for the user to see right now.
  toast.show("Map data failed to load — check your connection and reload.", { duration: 0 });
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
const searchLevelGroup = document.getElementById("search-level");
const searchResults = document.getElementById("search-results");
const searchSpinner = document.querySelector(".search-spinner");

// City / Attraction segmented control. `searchLevel.value` mirrors the old
// <select> so the search call below reads the same way it always did.
const searchLevel = { value: "city" };
const PLACEHOLDERS = { city: "Add a city…", attraction: "Add an attraction…" };
searchLevelGroup.querySelectorAll("button").forEach((btn) => {
  btn.addEventListener("click", () => {
    searchLevel.value = btn.dataset.value;
    searchLevelGroup
      .querySelectorAll("button")
      .forEach((b) => b.setAttribute("aria-checked", String(b === btn)));
    searchInput.placeholder = PLACEHOLDERS[searchLevel.value];
    searchInput.focus();
    // Re-run the current query for the new level.
    if (searchInput.value.trim().length >= 3) searchInput.dispatchEvent(new Event("input"));
  });
});

let found = [];
let activeIndex = -1;

function closeResults() {
  searchResults.hidden = true;
  searchResults.innerHTML = "";
  searchInput.setAttribute("aria-expanded", "false");
  searchInput.removeAttribute("aria-activedescendant");
  found = [];
  activeIndex = -1;
}

function setActive(i) {
  const items = searchResults.querySelectorAll("li[data-i]");
  if (!items.length) return;
  activeIndex = (i + items.length) % items.length;
  items.forEach((li, j) => li.setAttribute("aria-selected", String(j === activeIndex)));
  items[activeIndex].scrollIntoView({ block: "nearest" });
  searchInput.setAttribute("aria-activedescendant", items[activeIndex].id);
}

function choose(r) {
  closeResults();
  searchInput.value = "";
  searchInput.blur();
  if (sheet.isMobile()) sheet.snap("peek");
  // Never downgrade a place that's already marked (e.g. searching for a city
  // you've visited would otherwise reset it to "want"): just go there.
  if (!store.get(r.id)?.status) {
    markPlace({ id: r.id, level: r.level, name: r.name, coords: r.coords }, "want");
  }
  flyToPoint(r.coords, 10);
}

const PIN_ICON =
  '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-7-6.2-7-11.5a7 7 0 0 1 14 0C19 14.8 12 21 12 21Z"/><circle cx="12" cy="9.5" r="2.5"/></svg>';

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
  const q = searchInput.value.trim();
  if (q.length < 3) {
    ++searchSeq;
    searchSpinner.hidden = true;
    closeResults();
    return;
  }
  searchSpinner.hidden = false;
  debounceTimer = setTimeout(async () => {
    const mySeq = ++searchSeq;
    const results = await search(q, { level: searchLevel.value });
    if (mySeq !== searchSeq) return; // a newer request has since superseded this one
    searchSpinner.hidden = true;
    found = results;
    activeIndex = -1;
    searchResults.hidden = false;
    searchInput.setAttribute("aria-expanded", "true");

    if (found.length === 0) {
      searchResults.innerHTML = `<li class="r-empty">No places found</li>`;
      return;
    }
    // r.label is straight from Nominatim's display_name — an arbitrary,
    // attacker-influenceable string. escapeHtml() is mandatory here; this
    // page holds a GitHub token in localStorage (Task 11), so a missed
    // escape here is a token-theft XSS, not a cosmetic bug.
    searchResults.innerHTML = found
      .map((r, i) => {
        const sub = r.label.startsWith(r.name) ? r.label.slice(r.name.length).replace(/^,\s*/, "") : r.label;
        return `<li id="sr-${i}" data-i="${i}" role="option" aria-selected="false">${PIN_ICON}
          <span class="r-text"><span class="r-name">${escapeHtml(r.name)}</span>
          <span class="r-sub">${escapeHtml(sub)}</span></span></li>`;
      })
      .join("");

    searchResults.querySelectorAll("li[data-i]").forEach((li) => {
      // Cancelling mousedown keeps focus in the input, so its blur handler
      // doesn't close the list before the click lands (mouse and touch).
      li.addEventListener("mousedown", (e) => e.preventDefault());
      li.addEventListener("click", () => choose(found[Number(li.dataset.i)]));
    });
  }, 300); // Nominatim's usage policy: don't fire on every keystroke
});

searchInput.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    if (searchResults.hidden) return;
    e.preventDefault();
    setActive(activeIndex + (e.key === "ArrowDown" ? 1 : -1));
  } else if (e.key === "Enter") {
    const r = found[activeIndex] ?? found[0];
    if (r) {
      e.preventDefault();
      choose(r);
    }
  } else if (e.key === "Escape") {
    closeResults();
  }
});
searchInput.addEventListener("focus", () => {
  if (sheet.isMobile()) sheet.snap("full");
});
searchInput.addEventListener("blur", () => setTimeout(closeResults, 120));

// "/" focuses search from anywhere, like most map apps.
document.addEventListener("keydown", (e) => {
  if (e.key === "/" && !e.target.closest("input, textarea, dialog")) {
    e.preventDefault();
    searchInput.focus();
  }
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
