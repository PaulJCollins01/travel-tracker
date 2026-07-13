# Travel Tracker Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A static Leaflet web app where the user marks countries, regions, cities and attractions as Lived / Visited / Want to go, sees them colour-coded on a world map, browses them in a filterable list, and has that data sync between phone and laptop via a private GitHub repo.

**Architecture:** Plain ES modules loaded directly by the browser — no bundler, no build step, no framework. `store.js` is the single source of truth and the only module that knows about persistence; it writes through a swappable adapter (`local.js` today, `github.js` for sync, `firebase.js` hypothetically later). `map.js` and `list.js` are pure consumers of the store and know nothing about where data lives. Boundary geometry ships as static GeoJSON, split per country so nothing large is ever downloaded.

**Tech Stack:** Leaflet 1.9.4 (self-hosted, not CDN), Natural Earth GeoJSON, Nominatim geocoding, GitHub Contents API, Vitest (dev-only), GitHub Pages.

**Spec:** `docs/superpowers/specs/2026-07-12-travel-tracker-design.md`

## Global Constraints

- **No build step.** The deployed site is files a browser opens directly. Node and Vitest are dev-only; nothing compiles, bundles or transpiles. `index.html` loads `src/main.js` with `<script type="module">`.
- **No CDN at runtime.** Leaflet is vendored into `vendor/`. The page holds a credential; it must not execute third-party scripts.
- **Statuses:** `lived`, `visited`, `want`. Countries, regions and cities take all three; **attractions take only `visited` and `want`**.
- **Colours (validated, do not substitute):** lived `#2a78d6`, visited `#1baf7a`, want `#eda100`. Unmarked = no fill.
- **Colour never carries meaning alone.** Legend always visible; popups state the status in words; the list view states it in text.
- **Region IDs use Natural Earth's `ne_id`, never `iso_3166_2`** — 60 ISO codes are duplicated in the real data (`AU-NSW` is both New South Wales and Lord Howe Island).
- **Clearing a place writes `status: null`, never deletes the record.** Deleting causes resurrection on merge.
- **Every status change sets `updatedAt`** (ISO 8601 UTC). Merge is last-write-wins per place ID, compared on `updatedAt`.
- The GitHub token is a fine-grained PAT scoped to *Contents: read & write* on the data repo only. It is never logged, never committed, never sent anywhere but `api.github.com`.
- **Never interpolate a place name into HTML.** Place names come from Nominatim — i.e. from strangers on the internet — and this page holds a token in `localStorage`, so an XSS is a token theft. Every name reaching the DOM goes through `escapeHtml()` (`src/dom.js`) or is set with `textContent`. This is not optional and applies to `popupHtml`, the list rows, and the search results.

---

## File Structure

| File | Responsibility |
|------|----------------|
| `index.html` | Page shell: map container, list panel, legend, layer toggles, token dialog |
| `styles.css` | Layout and theming |
| `vendor/leaflet.js`, `vendor/leaflet.css`, `vendor/images/` | Self-hosted Leaflet 1.9.4 |
| `src/colors.js` | Statuses, levels, status→colour. Single source of truth for both. |
| `src/store.js` | In-memory places + `mergePlaces()`; persists via an adapter; emits change events |
| `src/adapters/local.js` | localStorage adapter (also the offline cache) |
| `src/adapters/github.js` | GitHub Contents API adapter; surfaces conflicts as `ConflictError` |
| `src/map.js` | Leaflet map, country/region polygons, city/attraction pins, click→popup |
| `src/regions.js` | Lazy per-country region GeoJSON loading + cache |
| `src/search.js` | Nominatim geocoding |
| `src/list.js` | List view: grouping, filtering, search, fly-to |
| `src/main.js` | Bootstrap and wiring; the only file that names a specific adapter |
| `tools/build-regions.sh` | One-off: fetch, trim and split Natural Earth data |
| `data/countries.geojson`, `data/regions/<A3>.geojson` | Committed boundary data |
| `test/*.test.js` | Vitest unit tests |

---

## Task 1: Project setup, vendored Leaflet, test runner

**Files:**
- Create: `package.json`, `vendor/leaflet.js`, `vendor/leaflet.css`, `vendor/images/*`, `test/smoke.test.js`
- Delete: `app.js` (the placeholder scaffold)
- Modify: `index.html`, `.gitignore`

**Interfaces:**
- Consumes: nothing.
- Produces: a working `npm test`; Leaflet available at `./vendor/leaflet.js`.

- [ ] **Step 1: Create `package.json`**

```json
{
  "name": "travel-tracker",
  "private": true,
  "type": "module",
  "scripts": {
    "test": "vitest run",
    "test:watch": "vitest"
  },
  "devDependencies": {
    "vitest": "^3.2.4"
  }
}
```

- [ ] **Step 2: Install Vitest**

Run: `npm install`
Expected: `node_modules/` created; `node_modules` is already in `.gitignore`.

- [ ] **Step 3: Vendor Leaflet (do not use the CDN)**

```bash
mkdir -p vendor/images
curl -fsSL https://unpkg.com/leaflet@1.9.4/dist/leaflet.js  -o vendor/leaflet.js
curl -fsSL https://unpkg.com/leaflet@1.9.4/dist/leaflet.css -o vendor/leaflet.css
for f in marker-icon.png marker-icon-2x.png marker-shadow.png layers.png layers-2x.png; do
  curl -fsSL "https://unpkg.com/leaflet@1.9.4/dist/images/$f" -o "vendor/images/$f"
done
```

Verify the CSS references resolve: `leaflet.css` expects `images/` as a sibling, which is what we created.

- [ ] **Step 4: Write a smoke test**

`test/smoke.test.js`:
```js
import { describe, it, expect } from "vitest";

describe("test runner", () => {
  it("runs", () => {
    expect(1 + 1).toBe(2);
  });
});
```

- [ ] **Step 5: Run the tests**

Run: `npm test`
Expected: PASS, 1 test.

- [ ] **Step 6: Replace `index.html` and delete the placeholder**

`index.html` — note `vendor/`, not unpkg, and `type="module"`:
```html
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Travel Tracker</title>
    <link rel="stylesheet" href="./vendor/leaflet.css" />
    <link rel="stylesheet" href="./styles.css" />
  </head>
  <body>
    <header class="app-header">
      <h1>Travel Tracker</h1>
      <div id="sync-status" class="sync-status" role="status"></div>
    </header>
    <main>
      <div id="map"></div>
      <aside id="list-panel"></aside>
    </main>
    <script src="./vendor/leaflet.js"></script>
    <script type="module" src="./src/main.js"></script>
  </body>
</html>
```

```bash
rm app.js
```

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "Set up Vitest and vendor Leaflet

Leaflet is self-hosted rather than loaded from a CDN: the page will hold a
GitHub token, so it must not execute third-party scripts."
```

---

## Task 2: `colors.js` and `dom.js` — palette and HTML escaping

**Files:**
- Create: `src/colors.js`, `test/colors.test.js`, `src/dom.js`, `test/dom.test.js`

**Interfaces:**
- Consumes: nothing.
- Produces:
  - `LEVELS: string[]` — `["country","region","city","attraction"]`
  - `STATUSES: string[]` — `["lived","visited","want"]`
  - `statusesFor(level: string): string[]`
  - `colorFor(status: string|null): string|null`
  - `statusLabel(status: string|null): string`
  - `escapeHtml(s: string): string` (from `src/dom.js`)

### Part A — `src/dom.js`

Place names come from Nominatim and land in `innerHTML`. Because this page keeps
a GitHub token in `localStorage`, an XSS here is a token theft, not a prank.

- [ ] **Step A1: Write the failing test**

`test/dom.test.js`:
```js
import { describe, it, expect } from "vitest";
import { escapeHtml } from "../src/dom.js";

describe("escapeHtml", () => {
  it("neutralises a script tag hidden in a place name", () => {
    expect(escapeHtml(`<img src=x onerror="steal(localStorage)">`))
      .toBe("&lt;img src=x onerror=&quot;steal(localStorage)&quot;&gt;");
  });

  it("escapes every dangerous character", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });

  it("leaves ordinary place names untouched", () => {
    expect(escapeHtml("Belém Tower")).toBe("Belém Tower");
    expect(escapeHtml("Saint-Étienne")).toBe("Saint-Étienne");
  });

  it("handles non-strings without throwing", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
  });
});
```

- [ ] **Step A2: Run to verify it fails**

Run: `npx vitest run test/dom.test.js`
Expected: FAIL — cannot resolve `../src/dom.js`.

- [ ] **Step A3: Implement `src/dom.js`**

```js
const ENTITIES = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/**
 * Place names come from Nominatim — arbitrary strings from the internet — and
 * this page holds a GitHub token in localStorage. Any name that reaches innerHTML
 * MUST come through here.
 */
export function escapeHtml(value) {
  if (value == null) return "";
  return String(value).replace(/[&<>"']/g, (c) => ENTITIES[c]);
}
```

- [ ] **Step A4: Run to verify it passes**

Run: `npx vitest run test/dom.test.js`
Expected: PASS, 4 tests.

### Part B — `src/colors.js`

- [ ] **Step 1: Write the failing tests**

`test/colors.test.js`:
```js
import { describe, it, expect } from "vitest";
import { LEVELS, STATUSES, statusesFor, colorFor, statusLabel } from "../src/colors.js";

describe("colors", () => {
  it("exposes the four levels", () => {
    expect(LEVELS).toEqual(["country", "region", "city", "attraction"]);
  });

  it("gives all three statuses to countries, regions and cities", () => {
    for (const level of ["country", "region", "city"]) {
      expect(statusesFor(level)).toEqual(["lived", "visited", "want"]);
    }
  });

  it("excludes 'lived' for attractions", () => {
    expect(statusesFor("attraction")).toEqual(["visited", "want"]);
  });

  it("maps each status to its validated colour", () => {
    expect(colorFor("lived")).toBe("#2a78d6");
    expect(colorFor("visited")).toBe("#1baf7a");
    expect(colorFor("want")).toBe("#eda100");
  });

  it("has no colour for unmarked places", () => {
    expect(colorFor(null)).toBeNull();
    expect(colorFor(undefined)).toBeNull();
  });

  it("labels statuses in words, because colour must never stand alone", () => {
    expect(statusLabel("lived")).toBe("Lived");
    expect(statusLabel("visited")).toBe("Visited");
    expect(statusLabel("want")).toBe("Want to go");
    expect(statusLabel(null)).toBe("Unmarked");
  });

  it("every status has a colour and a label", () => {
    for (const s of STATUSES) {
      expect(colorFor(s)).toMatch(/^#[0-9a-f]{6}$/);
      expect(statusLabel(s)).not.toBe("Unmarked");
    }
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run test/colors.test.js`
Expected: FAIL — cannot resolve `../src/colors.js`.

- [ ] **Step 3: Implement**

`src/colors.js`:
```js
export const LEVELS = ["country", "region", "city", "attraction"];
export const STATUSES = ["lived", "visited", "want"];

const COLORS = {
  lived: "#2a78d6",
  visited: "#1baf7a",
  want: "#eda100",
};

const LABELS = {
  lived: "Lived",
  visited: "Visited",
  want: "Want to go",
};

// Attractions cannot be "lived" in.
const STATUSES_BY_LEVEL = {
  country: STATUSES,
  region: STATUSES,
  city: STATUSES,
  attraction: ["visited", "want"],
};

export function statusesFor(level) {
  return STATUSES_BY_LEVEL[level] ?? [];
}

export function colorFor(status) {
  return COLORS[status] ?? null;
}

export function statusLabel(status) {
  return LABELS[status] ?? "Unmarked";
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run test/colors.test.js`
Expected: PASS, 7 tests.

- [ ] **Step 5: Commit**

```bash
git add src/colors.js test/colors.test.js
git commit -m "Add colors module: statuses, levels and validated palette"
```

---

## Task 3: `store.js` — state and the merge

This is the highest-risk logic in the app. A bug here looks like travel history quietly disappearing, so it is tested first and hardest.

**Files:**
- Create: `src/store.js`, `test/store.test.js`

**Interfaces:**
- Consumes: nothing (adapter is injected).
- Produces:
  - `mergePlaces(localPlaces, remotePlaces): Place[]` — pure, exported for testing
  - `createStore(adapter): Store`
  - `Place = { id, level, name, status, coords?, updatedAt }`
  - `Store = { load(), getAll(), get(id), setStatus(placeInput, status), subscribe(fn): unsubscribe, flush() }`
  - Adapter contract: `{ load(): Promise<{doc, revision}>, save(doc, revision): Promise<revision> }`

- [ ] **Step 1: Write the failing tests**

`test/store.test.js`:
```js
import { describe, it, expect, vi } from "vitest";
import { mergePlaces, createStore } from "../src/store.js";

const place = (id, status, updatedAt) => ({
  id, level: "country", name: id, status, updatedAt,
});

describe("mergePlaces", () => {
  it("keeps places that exist on only one side", () => {
    const merged = mergePlaces(
      [place("country:PRT", "visited", "2026-01-01T00:00:00Z")],
      [place("country:ESP", "want", "2026-01-01T00:00:00Z")]
    );
    expect(merged.map((p) => p.id).sort()).toEqual(["country:ESP", "country:PRT"]);
  });

  it("takes the most recently updated version of a conflicting place", () => {
    const merged = mergePlaces(
      [place("country:PRT", "visited", "2026-01-02T00:00:00Z")],
      [place("country:PRT", "want", "2026-01-01T00:00:00Z")]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBe("visited");
  });

  it("lets the remote win when it is newer", () => {
    const merged = mergePlaces(
      [place("country:PRT", "visited", "2026-01-01T00:00:00Z")],
      [place("country:PRT", "want", "2026-01-03T00:00:00Z")]
    );
    expect(merged[0].status).toBe("want");
  });

  // The bug this exists to prevent: clearing a place on one device must not be
  // undone by a sync from a device that still has it marked.
  it("does not resurrect a place cleared on the newer side", () => {
    const merged = mergePlaces(
      [place("country:ESP", null, "2026-01-05T00:00:00Z")],
      [place("country:ESP", "visited", "2026-01-01T00:00:00Z")]
    );
    expect(merged).toHaveLength(1);
    expect(merged[0].status).toBeNull();
  });

  it("keeps a tombstone even when it is the only record", () => {
    const merged = mergePlaces([place("country:ESP", null, "2026-01-05T00:00:00Z")], []);
    expect(merged[0].status).toBeNull();
  });

  it("is order-independent", () => {
    const a = [place("country:PRT", "visited", "2026-01-02T00:00:00Z")];
    const b = [place("country:PRT", "want", "2026-01-01T00:00:00Z")];
    expect(mergePlaces(a, b)).toEqual(mergePlaces(b, a));
  });

  it("mutates neither input", () => {
    const a = [place("country:PRT", "visited", "2026-01-02T00:00:00Z")];
    const b = [place("country:PRT", "want", "2026-01-01T00:00:00Z")];
    const aCopy = structuredClone(a);
    const bCopy = structuredClone(b);
    mergePlaces(a, b);
    expect(a).toEqual(aCopy);
    expect(b).toEqual(bCopy);
  });
});

const fakeAdapter = () => {
  let doc = { version: 1, places: [] };
  let revision = "r0";
  return {
    load: vi.fn(async () => ({ doc: structuredClone(doc), revision })),
    save: vi.fn(async (next) => {
      doc = structuredClone(next);
      revision = `r${Number(revision.slice(1)) + 1}`;
      return revision;
    }),
  };
};

describe("createStore", () => {
  it("loads places from the adapter", async () => {
    const adapter = fakeAdapter();
    adapter.load = vi.fn(async () => ({
      doc: { version: 1, places: [place("country:PRT", "visited", "2026-01-01T00:00:00Z")] },
      revision: "r0",
    }));
    const store = createStore(adapter);
    await store.load();
    expect(store.get("country:PRT").status).toBe("visited");
  });

  it("sets a status and stamps updatedAt", async () => {
    const store = createStore(fakeAdapter());
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    const p = store.get("country:PRT");
    expect(p.status).toBe("visited");
    expect(Date.parse(p.updatedAt)).not.toBeNaN();
  });

  it("clears with a tombstone rather than deleting", async () => {
    const store = createStore(fakeAdapter());
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, null);
    expect(store.get("country:PRT").status).toBeNull();
    expect(store.getAll()).toHaveLength(1);
  });

  it("notifies subscribers on change", async () => {
    const store = createStore(fakeAdapter());
    await store.load();
    const seen = vi.fn();
    store.subscribe(seen);
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    expect(seen).toHaveBeenCalled();
  });

  it("persists on flush", async () => {
    const adapter = fakeAdapter();
    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    await store.flush();
    expect(adapter.save).toHaveBeenCalled();
  });

  it("merges and retries when the adapter reports a conflict", async () => {
    const adapter = fakeAdapter();
    let firstSave = true;
    adapter.load = vi.fn(async () => ({
      doc: {
        version: 1,
        places: [place("country:ESP", "want", "2026-01-09T00:00:00Z")],
      },
      revision: "r9",
    }));
    adapter.save = vi.fn(async (doc, revision) => {
      if (firstSave) {
        firstSave = false;
        const err = new Error("conflict");
        err.name = "ConflictError";
        throw err;
      }
      return "r10";
    });

    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "country:PRT", level: "country", name: "Portugal" }, "visited");
    await store.flush();

    expect(adapter.save).toHaveBeenCalledTimes(2);
    // Both the local edit and the remote place survived the conflict.
    const ids = store.getAll().map((p) => p.id).sort();
    expect(ids).toEqual(["country:ESP", "country:PRT"]);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run test/store.test.js`
Expected: FAIL — cannot resolve `../src/store.js`.

- [ ] **Step 3: Implement**

`src/store.js`:
```js
const MAX_CONFLICT_RETRIES = 3;

function newer(a, b) {
  return Date.parse(a.updatedAt) >= Date.parse(b.updatedAt) ? a : b;
}

/**
 * Last-write-wins per place ID, compared on updatedAt.
 * Tombstones (status: null) are ordinary records and win like any other, which
 * is what stops a cleared place being resurrected by the other device's copy.
 */
export function mergePlaces(localPlaces, remotePlaces) {
  const byId = new Map();
  for (const p of [...localPlaces, ...remotePlaces]) {
    const existing = byId.get(p.id);
    byId.set(p.id, existing ? newer(existing, p) : p);
  }
  return [...byId.values()]
    .map((p) => ({ ...p }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

export function createStore(adapter) {
  let places = new Map();
  let revision = null;
  let dirty = false;
  const listeners = new Set();

  const emit = () => listeners.forEach((fn) => fn());
  const toDoc = () => ({ version: 1, places: [...places.values()] });
  const fromDoc = (doc) => new Map((doc?.places ?? []).map((p) => [p.id, p]));

  return {
    async load() {
      const { doc, revision: rev } = await adapter.load();
      places = fromDoc(doc);
      revision = rev;
      emit();
    },

    getAll() {
      return [...places.values()];
    },

    get(id) {
      return places.get(id) ?? null;
    },

    setStatus(input, status) {
      const existing = places.get(input.id);
      places.set(input.id, {
        ...existing,
        ...input,
        status,
        updatedAt: new Date().toISOString(),
      });
      dirty = true;
      emit();
    },

    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },

    async flush() {
      if (!dirty) return;
      for (let attempt = 0; attempt <= MAX_CONFLICT_RETRIES; attempt++) {
        try {
          revision = await adapter.save(toDoc(), revision);
          dirty = false;
          return;
        } catch (err) {
          if (err.name !== "ConflictError" || attempt === MAX_CONFLICT_RETRIES) throw err;
          const { doc, revision: rev } = await adapter.load();
          places = fromDoc({ places: mergePlaces(this.getAll(), doc?.places ?? []) });
          revision = rev;
          emit();
        }
      }
    },
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run test/store.test.js`
Expected: PASS, 13 tests.

- [ ] **Step 5: Commit**

```bash
git add src/store.js test/store.test.js
git commit -m "Add store with last-write-wins merge and tombstones

Tombstones are the point: deleting a cleared place lets a merge treat it as
new on the other device and resurrect it."
```

---

## Task 4: `adapters/local.js` — localStorage

**Files:**
- Create: `src/adapters/local.js`, `test/local-adapter.test.js`

**Interfaces:**
- Consumes: the adapter contract from Task 3.
- Produces: `createLocalAdapter(storage = window.localStorage, key = "travel-tracker/places")`

- [ ] **Step 1: Write the failing tests**

`test/local-adapter.test.js`:
```js
import { describe, it, expect } from "vitest";
import { createLocalAdapter } from "../src/adapters/local.js";

const fakeStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
};

describe("local adapter", () => {
  it("returns an empty doc when nothing is stored", async () => {
    const { doc } = await createLocalAdapter(fakeStorage()).load();
    expect(doc).toEqual({ version: 1, places: [] });
  });

  it("round-trips a doc", async () => {
    const storage = fakeStorage();
    const adapter = createLocalAdapter(storage);
    const doc = {
      version: 1,
      places: [{ id: "country:PRT", level: "country", name: "Portugal", status: "visited", updatedAt: "2026-01-01T00:00:00Z" }],
    };
    await adapter.save(doc, null);
    const { doc: loaded } = await adapter.load();
    expect(loaded).toEqual(doc);
  });

  it("survives corrupt JSON rather than throwing", async () => {
    const storage = fakeStorage();
    storage.setItem("travel-tracker/places", "{not json");
    const { doc } = await createLocalAdapter(storage).load();
    expect(doc).toEqual({ version: 1, places: [] });
  });

  it("never reports a conflict", async () => {
    const adapter = createLocalAdapter(fakeStorage());
    await expect(adapter.save({ version: 1, places: [] }, "anything")).resolves.toBeDefined();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run test/local-adapter.test.js`
Expected: FAIL — cannot resolve module.

- [ ] **Step 3: Implement**

`src/adapters/local.js`:
```js
const KEY = "travel-tracker/places";
const EMPTY = { version: 1, places: [] };

export function createLocalAdapter(storage = window.localStorage, key = KEY) {
  return {
    async load() {
      const raw = storage.getItem(key);
      if (!raw) return { doc: structuredClone(EMPTY), revision: null };
      try {
        const doc = JSON.parse(raw);
        if (!doc || !Array.isArray(doc.places)) return { doc: structuredClone(EMPTY), revision: null };
        return { doc, revision: null };
      } catch {
        // Corrupt local cache must never brick the app; the remote is the truth.
        return { doc: structuredClone(EMPTY), revision: null };
      }
    },

    // localStorage has no revisions, so it can never conflict.
    async save(doc) {
      storage.setItem(key, JSON.stringify(doc));
      return null;
    },
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run test/local-adapter.test.js`
Expected: PASS, 4 tests.

- [ ] **Step 5: Commit**

```bash
git add src/adapters/local.js test/local-adapter.test.js
git commit -m "Add localStorage adapter"
```

---

## Task 5: `tools/build-regions.sh` — generate the map data

**Files:**
- Create: `tools/build-regions.sh`
- Generates: `data/countries.geojson`, `data/regions/<A3>.geojson`, `data/regions/index.json`

**Interfaces:**
- Consumes: nothing.
- Produces: committed GeoJSON. Country features carry `adm0_a3` and `name`; region features carry `ne_id`, `name`, `iso_3166_2`, `adm0_a3`.

- [ ] **Step 1: Write the script**

`tools/build-regions.sh`:
```bash
#!/usr/bin/env bash
# Fetch Natural Earth data, trim it, and split regions one file per country.
#
# The 50m admin-1 file is NOT used: it holds only 294 regions across 9 countries.
# The 10m file is global (4,596 regions, 253 countries) but 38 MB, hence the split.
#
# Regions are keyed by ne_id, not iso_3166_2 — 60 ISO codes are duplicated
# (AU-NSW is both New South Wales and Lord Howe Island).
set -euo pipefail

BASE="https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson"
OUT="$(cd "$(dirname "$0")/.." && pwd)/data"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

mkdir -p "$OUT/regions"

echo "Fetching countries (50m)…"
curl -fsSL "$BASE/ne_50m_admin_0_countries.geojson" -o "$TMP/countries.geojson"

echo "Trimming countries…"
jq -c '{type:"FeatureCollection",features:[.features[]|{
  type:"Feature",
  properties:{adm0_a3:.properties.ADM0_A3, name:.properties.NAME},
  geometry:.geometry
}]}' "$TMP/countries.geojson" > "$OUT/countries.geojson"

echo "Fetching regions (10m, ~38 MB)…"
curl -fsSL "$BASE/ne_10m_admin_1_states_provinces.geojson" -o "$TMP/regions.geojson"

echo "Trimming and splitting regions by country…"
jq -c '[.features[]|{
  type:"Feature",
  properties:{ne_id:.properties.ne_id, name:.properties.name,
              iso_3166_2:.properties.iso_3166_2, adm0_a3:.properties.adm0_a3},
  geometry:.geometry
}]' "$TMP/regions.geojson" > "$TMP/trimmed.json"

jq -r '[.[].properties.adm0_a3]|unique|.[]' "$TMP/trimmed.json" > "$TMP/codes.txt"

while read -r a3; do
  jq -c --arg a "$a3" '{type:"FeatureCollection",features:[.[]|select(.properties.adm0_a3==$a)]}' \
    "$TMP/trimmed.json" > "$OUT/regions/$a3.geojson"
done < "$TMP/codes.txt"

# Which countries actually have region data, so the UI can say so.
jq -r -s '.[0]|[.[].properties.adm0_a3]|unique' "$TMP/trimmed.json" > "$OUT/regions/index.json"

echo "Countries: $(jq '.features|length' "$OUT/countries.geojson")"
echo "Region files: $(ls -1 "$OUT/regions"/*.geojson | wc -l | tr -d ' ')"
echo "Done."
```

- [ ] **Step 2: Run it**

```bash
chmod +x tools/build-regions.sh
./tools/build-regions.sh
```

Expected: `Countries: 242` (approximately — the exact count is whatever Natural Earth ships), `Region files: 253`.

- [ ] **Step 3: Verify the invariant the whole data model rests on**

```bash
jq -s '[.[0].features[].properties.ne_id] | (length) as $n | (unique|length) as $u | {features:$n, unique_ne_id:$u, ok:($n==$u)}' data/regions/*.geojson
```
Expected: `"ok": true` — `ne_id` is unique. If this is false, stop; the ID scheme is broken.

- [ ] **Step 4: Verify a country we care about is present**

```bash
jq '.features|length' data/regions/PRT.geojson   # expect 20
jq '.features|length' data/regions/JPN.geojson   # expect 47
```

- [ ] **Step 5: Commit**

```bash
git add tools/build-regions.sh data/
git commit -m "Add Natural Earth data and the script that builds it

Regions are split per country (Portugal 96 KB) because the only globally
complete admin-1 file is 38 MB. The files are committed to freeze ne_id,
which the saved data keys on."
```

---

## Task 6: `map.js` — countries layer, click to set status, legend

**Files:**
- Create: `src/map.js`, `src/main.js`
- Modify: `index.html`, `styles.css`

**Interfaces:**
- Consumes: `createStore` (Task 3), `createLocalAdapter` (Task 4), `colorFor`/`statusesFor`/`statusLabel` (Task 2).
- Produces: `createMap({ el, store }): { map, refresh() }`, and `styleForStatus(status)` exported for testing.

- [ ] **Step 1: Write the failing test for the styling rule**

`test/map-style.test.js`:
```js
import { describe, it, expect } from "vitest";
import { styleForStatus } from "../src/map.js";

describe("styleForStatus", () => {
  it("fills a marked place in its status colour with a solid stroke", () => {
    const s = styleForStatus("visited");
    expect(s.fillColor).toBe("#1baf7a");
    expect(s.color).toBe("#1baf7a");
    expect(s.fillOpacity).toBeGreaterThan(0.4);
    expect(s.opacity).toBe(1);
  });

  it("leaves unmarked places unfilled with only a hairline boundary", () => {
    const s = styleForStatus(null);
    expect(s.fillOpacity).toBe(0);
    expect(s.color).toBe("#898781");
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run test/map-style.test.js`
Expected: FAIL — cannot resolve `../src/map.js`.

- [ ] **Step 3: Implement `src/map.js`**

`styleForStatus` is a pure function and must be defined before anything that touches Leaflet, so the test can import the module without a DOM.

```js
import { colorFor, statusesFor, statusLabel } from "./colors.js";
import { escapeHtml } from "./dom.js";

const UNMARKED_STROKE = "#898781";

export function styleForStatus(status) {
  const color = colorFor(status);
  if (!color) {
    return { fillOpacity: 0, color: UNMARKED_STROKE, weight: 0.5, opacity: 0.6 };
  }
  // Full-opacity stroke keeps the boundary crisp against busy map tiles, where
  // the translucent fill alone falls below 3:1 contrast.
  return { fillColor: color, fillOpacity: 0.6, color, weight: 1.5, opacity: 1 };
}

function popupHtml(place, level) {
  const buttons = statusesFor(level)
    .map((s) => `<button data-status="${s}">${statusLabel(s)}</button>`)
    .join("");
  // escapeHtml is mandatory: place.name may come from Nominatim.
  return `
    <div class="popup">
      <strong>${escapeHtml(place.name)}</strong>
      <div class="popup-status">${statusLabel(place.status ?? null)}</div>
      <div class="popup-actions">${buttons}
        <button data-status="" class="clear">Clear</button>
      </div>
    </div>`;
}

export const countryIdOf = (f) => `country:${f.properties.adm0_a3}`;

export function createMap({ el, store }) {
  const map = L.map(el).setView([30, 0], 2);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  // Shared by the country and region layers — they differ only in id and level,
  // and duplicating this would let the two drift apart.
  function openAreaPopup(layer, id, level, name) {
    const place = store.get(id) ?? { status: null };
    const popup = L.popup()
      .setLatLng(layer.getBounds().getCenter())
      .setContent(popupHtml({ name, status: place.status ?? null }, level))
      .openOn(map);

    popup.getElement().querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        store.setStatus({ id, level, name }, btn.dataset.status || null);
        map.closePopup();
      });
    });
  }

  const countryLayer = L.geoJSON(null, {
    style: (f) => styleForStatus(store.get(countryIdOf(f))?.status ?? null),
    onEachFeature: (f, layer) =>
      layer.on("click", () =>
        openAreaPopup(layer, countryIdOf(f), "country", f.properties.name)
      ),
  }).addTo(map);

  async function loadCountries() {
    const res = await fetch("./data/countries.geojson");
    if (!res.ok) throw new Error(`countries.geojson: ${res.status}`);
    countryLayer.addData(await res.json());
  }

  const refresh = () =>
    countryLayer.setStyle((f) => styleForStatus(store.get(countryIdOf(f))?.status ?? null));
  store.subscribe(refresh);

  return { map, loadCountries, refresh, openAreaPopup };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run test/map-style.test.js`
Expected: PASS, 2 tests.

- [ ] **Step 5: Write `src/main.js`**

```js
import { createStore } from "./store.js";
import { createLocalAdapter } from "./adapters/local.js";
import { createMap } from "./map.js";

const store = createStore(createLocalAdapter());
await store.load();

// `map` is needed by the list view in Task 9 (fly-to), so keep it in scope.
const { map, loadCountries } = createMap({ el: document.getElementById("map"), store });
await loadCountries();

// Persist shortly after the last change, so marking five countries is one write.
let timer;
store.subscribe(() => {
  clearTimeout(timer);
  timer = setTimeout(() => store.flush().catch(console.error), 1000);
});
```

- [ ] **Step 6: Add the legend to `index.html`**

Inside `<main>`, after the map div:
```html
<div class="legend" aria-label="Map legend">
  <span><i style="background:#2a78d6"></i>Lived</span>
  <span><i style="background:#1baf7a"></i>Visited</span>
  <span><i style="background:#eda100"></i>Want to go</span>
  <span><i class="unmarked"></i>Unmarked</span>
</div>
```

- [ ] **Step 7: Verify in the real browser**

Run: `python3 -m http.server 8000` and open http://localhost:8000.
Expected: world map; clicking a country opens a popup naming it and its status; choosing "Visited" fills it green; reloading the page keeps it green (it persisted to localStorage).

- [ ] **Step 8: Commit**

```bash
git add -A
git commit -m "Add map with clickable countries and status colouring"
```

---

## Task 7: `regions.js` — lazy per-country regions

**Files:**
- Create: `src/regions.js`
- Modify: `src/map.js`, `index.html`

**Interfaces:**
- Consumes: `data/regions/<A3>.geojson` (Task 5).
- Produces: `createRegionLoader(fetchFn = fetch): { load(a3): Promise<FeatureCollection|null>, has(a3): boolean }` and `regionIdOf(feature): string`.

- [ ] **Step 1: Write the failing tests**

`test/regions.test.js`:
```js
import { describe, it, expect, vi } from "vitest";
import { createRegionLoader, regionIdOf } from "../src/regions.js";

describe("regionIdOf", () => {
  it("keys on ne_id, not the ambiguous ISO code", () => {
    const f = { properties: { ne_id: 2007967579, iso_3166_2: "AU-NSW", name: "New South Wales" } };
    expect(regionIdOf(f)).toBe("region:2007967579");
  });
});

describe("createRegionLoader", () => {
  it("fetches a country's regions once and caches them", async () => {
    const fc = { type: "FeatureCollection", features: [] };
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => fc }));
    const loader = createRegionLoader(fetchFn);

    await loader.load("PRT");
    await loader.load("PRT");

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith("./data/regions/PRT.geojson");
  });

  it("returns null for a country with no region file, without throwing", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 404 }));
    const loader = createRegionLoader(fetchFn);
    await expect(loader.load("XXX")).resolves.toBeNull();
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run test/regions.test.js`
Expected: FAIL — cannot resolve module.

- [ ] **Step 3: Implement `src/regions.js`**

```js
// Regions key on ne_id: iso_3166_2 has 60 duplicate groups in the real data
// (AU-NSW is both New South Wales and Lord Howe Island).
export function regionIdOf(feature) {
  return `region:${feature.properties.ne_id}`;
}

export function createRegionLoader(fetchFn = fetch) {
  const cache = new Map();

  return {
    has: (a3) => cache.has(a3),

    async load(a3) {
      if (cache.has(a3)) return cache.get(a3);
      const res = await fetchFn(`./data/regions/${a3}.geojson`);
      // A missing file is normal — not every country has admin-1 data.
      const fc = res.ok ? await res.json() : null;
      cache.set(a3, fc);
      return fc;
    },
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run test/regions.test.js`
Expected: PASS, 3 tests.

- [ ] **Step 5: Wire the regions layer into `src/map.js`**

Add a "Regions" toggle. When the layer is on, load regions for whichever countries are in view (their `adm0_a3` comes from the country features already loaded), and render them exactly like countries but keyed with `regionIdOf` and level `"region"`.

Add to `createMap`, after `countryLayer`:
```js
import { createRegionLoader, regionIdOf } from "./regions.js";

const regionLoader = createRegionLoader();
const regionLayer = L.geoJSON(null, {
  style: (f) => styleForStatus(store.get(regionIdOf(f))?.status ?? null),
  onEachFeature: (f, layer) =>
    layer.on("click", (e) => {
      L.DomEvent.stopPropagation(e);   // don't also hit the country underneath
      openAreaPopup(f, layer, regionIdOf(f), "region", f.properties.name);
    }),
});

async function showRegionsFor(a3) {
  const fc = await regionLoader.load(a3);
  if (fc) regionLayer.addData(fc);
}
```

Refactor `openPopup` into a shared `openAreaPopup(feature, layer, id, level, name)` used by both layers — the popup logic is identical apart from the ID and level, and duplicating it would let the two drift.

Add the layer control:
```js
L.control.layers(null, { Countries: countryLayer, Regions: regionLayer }, { collapsed: false }).addTo(map);
```

Regions load on demand: when the Regions layer is enabled, call `showRegionsFor` for each country currently intersecting the viewport.

- [ ] **Step 6: Verify in the browser**

Expected: enabling "Regions" and looking at Portugal loads 20 districts; clicking one colours *only* that district; the country underneath is unaffected.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "Add lazily-loaded region layer keyed on ne_id"
```

---

## Task 8: `search.js` — pin cities and attractions

**Files:**
- Create: `src/search.js`, `test/search.test.js`
- Modify: `src/map.js`, `index.html`, `styles.css`

**Interfaces:**
- Consumes: nothing.
- Produces: `search(query, { fetchFn, level }): Promise<Result[]>` where `Result = { id, name, coords: [lat, lon], level }`, and `placeIdFor(level, osmType, osmId)`.

- [ ] **Step 1: Write the failing tests**

`test/search.test.js`:
```js
import { describe, it, expect, vi } from "vitest";
import { search, placeIdFor } from "../src/search.js";

const nominatimResult = {
  osm_type: "relation",
  osm_id: 157443,
  display_name: "Lisbon, Portugal",
  name: "Lisbon",
  lat: "38.7222524",
  lon: "-9.1393366",
};

describe("search", () => {
  it("maps Nominatim results to places with numeric coords", async () => {
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => [nominatimResult] }));
    const [result] = await search("Lisbon", { fetchFn, level: "city" });

    expect(result.name).toBe("Lisbon");
    expect(result.coords).toEqual([38.7222524, -9.1393366]);
    expect(result.level).toBe("city");
    expect(result.id).toBe("city:relation:157443");
  });

  it("returns an empty list rather than throwing when Nominatim fails", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 429 }));
    await expect(search("Lisbon", { fetchFn, level: "city" })).resolves.toEqual([]);
  });

  it("gives the same place the same id every time", () => {
    expect(placeIdFor("attraction", "way", 42)).toBe("attraction:way:42");
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run test/search.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement `src/search.js`**

```js
const ENDPOINT = "https://nominatim.openstreetmap.org/search";

export function placeIdFor(level, osmType, osmId) {
  return `${level}:${osmType}:${osmId}`;
}

/**
 * Nominatim is a free, rate-limited public service. A failure here must never
 * break the app — the caller falls back to dropping a pin manually.
 */
export async function search(query, { fetchFn = fetch, level = "city", limit = 8 } = {}) {
  const params = new URLSearchParams({ q: query, format: "json", limit: String(limit) });
  let res;
  try {
    res = await fetchFn(`${ENDPOINT}?${params}`);
  } catch {
    return [];
  }
  if (!res.ok) return [];

  const raw = await res.json();
  return raw.map((r) => ({
    id: placeIdFor(level, r.osm_type, r.osm_id),
    name: r.name || r.display_name,
    label: r.display_name,
    coords: [Number(r.lat), Number(r.lon)],
    level,
  }));
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run test/search.test.js`
Expected: PASS, 3 tests.

- [ ] **Step 5: Add the search box and pin rendering**

In `index.html`, above the map:
```html
<div class="search">
  <select id="search-level">
    <option value="city">City</option>
    <option value="attraction">Attraction</option>
  </select>
  <input id="search-input" type="search" placeholder="Search for a place…" />
  <ul id="search-results" hidden></ul>
</div>
```

Add to `src/map.js`, inside `createMap`:

```js
// Point places (cities, attractions) are re-rendered wholesale on every change.
// There are tens of these, not thousands, so simplicity beats diffing.
const pinLayer = L.layerGroup().addTo(map);

function renderPins() {
  pinLayer.clearLayers();
  for (const p of store.getAll()) {
    if (!p.coords || p.status == null) continue; // tombstones and areas have no pin
    const s = styleForStatus(p.status);
    const marker = L.circleMarker(p.coords, {
      ...s,
      radius: 7,        // >= 8px mark
      weight: 2,
      color: "#ffffff", // white ring separates the pin from busy tiles
      fillOpacity: 1,
    }).addTo(pinLayer);

    marker.on("click", () => {
      const popup = L.popup()
        .setLatLng(p.coords)
        .setContent(popupHtml(p, p.level))
        .openOn(map);
      popup.getElement().querySelectorAll("button").forEach((btn) => {
        btn.addEventListener("click", () => {
          store.setStatus(
            { id: p.id, level: p.level, name: p.name, coords: p.coords },
            btn.dataset.status || null
          );
          map.closePopup();
        });
      });
    });
  }
}

store.subscribe(renderPins);
```

Add `renderPins` to the returned object, and call it once after `loadCountries()`.

Wire the search box in `src/main.js`:

```js
import { search } from "./search.js";

const input = document.getElementById("search-input");
const levelSel = document.getElementById("search-level");
const results = document.getElementById("search-results");

let debounce;
input.addEventListener("input", () => {
  clearTimeout(debounce);
  debounce = setTimeout(async () => {
    const q = input.value.trim();
    if (q.length < 3) return (results.hidden = true);

    const found = await search(q, { level: levelSel.value });
    results.hidden = found.length === 0;
    // r.label is straight from Nominatim — escape it.
    results.innerHTML = found
      .map((r, i) => `<li data-i="${i}">${escapeHtml(r.label)}</li>`)
      .join("");

    results.querySelectorAll("li").forEach((li) => {
      li.addEventListener("click", () => {
        const r = found[Number(li.dataset.i)];
        // Default to "want"; the popup lets the user change it immediately.
        store.setStatus(
          { id: r.id, level: r.level, name: r.name, coords: r.coords },
          "want"
        );
        map.flyTo(r.coords, 10);
        results.hidden = true;
        input.value = "";
      });
    });
  }, 300); // Nominatim's usage policy: don't fire on every keystroke
});
```

`popupHtml` already calls `statusesFor(level)`, so an attraction's popup automatically offers only **Visited** and **Want to go** — no extra branching needed.

- [ ] **Step 6: Verify in the browser**

Expected: searching "Lisbon" lists results; picking one drops a gold pin; clicking the pin offers Lived/Visited/Want. Switching the selector to Attraction and searching "Belém Tower" drops a pin whose popup offers **only** Visited and Want to go.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "Add Nominatim search and city/attraction pins"
```

---

## Task 9: `list.js` — the filterable list (and the accessibility relief)

The list is not a nice-to-have: the palette's contrast warning is discharged by the presence of a text view of every place and status. It must always be reachable.

**Files:**
- Create: `src/list.js`, `test/list.test.js`
- Modify: `src/main.js`, `index.html`, `styles.css`

**Interfaces:**
- Consumes: store (Task 3), colors (Task 2).
- Produces: `filterPlaces(places, { level, status, query }): Place[]` (pure, tested) and `createList({ el, store, onSelect }): { refresh() }`.

- [ ] **Step 1: Write the failing tests**

`test/list.test.js`:
```js
import { describe, it, expect } from "vitest";
import { filterPlaces } from "../src/list.js";

const places = [
  { id: "country:PRT", level: "country", name: "Portugal", status: "visited", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "country:ESP", level: "country", name: "Spain", status: "want", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "city:1", level: "city", name: "Lisbon", status: "visited", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "country:FRA", level: "country", name: "France", status: null, updatedAt: "2026-01-01T00:00:00Z" },
];

describe("filterPlaces", () => {
  it("hides cleared places (tombstones)", () => {
    expect(filterPlaces(places, {}).map((p) => p.id)).not.toContain("country:FRA");
  });

  it("filters by level", () => {
    expect(filterPlaces(places, { level: "city" }).map((p) => p.name)).toEqual(["Lisbon"]);
  });

  it("filters by status", () => {
    expect(filterPlaces(places, { status: "want" }).map((p) => p.name)).toEqual(["Spain"]);
  });

  it("searches by name, case-insensitively", () => {
    expect(filterPlaces(places, { query: "lisb" }).map((p) => p.name)).toEqual(["Lisbon"]);
  });

  it("combines filters", () => {
    expect(filterPlaces(places, { level: "country", status: "visited" }).map((p) => p.name)).toEqual(["Portugal"]);
  });

  it("returns everything marked when no filters are given", () => {
    expect(filterPlaces(places, {})).toHaveLength(3);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run test/list.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement `filterPlaces` and the view**

`src/list.js`:
```js
import { statusLabel, colorFor, LEVELS } from "./colors.js";
import { escapeHtml } from "./dom.js";

export function filterPlaces(places, { level, status, query } = {}) {
  const q = (query ?? "").trim().toLowerCase();
  return places
    .filter((p) => p.status !== null && p.status !== undefined) // tombstones are not places
    .filter((p) => (level ? p.level === level : true))
    .filter((p) => (status ? p.status === status : true))
    .filter((p) => (q ? p.name.toLowerCase().includes(q) : true))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function createList({ el, store, onSelect }) {
  const filters = { level: "", status: "", query: "" };

  function render() {
    const matches = filterPlaces(store.getAll(), filters);
    const groups = LEVELS.map((level) => ({
      level,
      items: matches.filter((p) => p.level === level),
    })).filter((g) => g.items.length > 0);

    // Every interpolated value is either escaped or drawn from a fixed vocabulary
    // (colorFor/statusLabel return constants). Names and ids are attacker-shaped.
    el.innerHTML = `
      <div class="list-filters">
        <input id="list-q" type="search" placeholder="Search your places…" value="${escapeHtml(filters.query)}" />
      </div>
      <div class="list-count">${matches.length} place${matches.length === 1 ? "" : "s"}</div>
      ${groups
        .map(
          (g) => `
        <section>
          <h2>${escapeHtml(g.level)}s</h2>
          <ul>
            ${g.items
              .map(
                (p) => `
              <li data-id="${escapeHtml(p.id)}">
                <i class="dot" style="background:${colorFor(p.status)}"></i>
                <span class="name">${escapeHtml(p.name)}</span>
                <span class="status">${statusLabel(p.status)}</span>
              </li>`
              )
              .join("")}
          </ul>
        </section>`
        )
        .join("")}
    `;

    el.querySelector("#list-q").addEventListener("input", (e) => {
      filters.query = e.target.value;
      render();
    });

    el.querySelectorAll("li[data-id]").forEach((li) => {
      li.addEventListener("click", () => onSelect(store.get(li.dataset.id)));
    });
  }

  store.subscribe(render);
  render();
  return { refresh: render };
}
```

Also add level and status `<select>` filters bound to `filters.level` / `filters.status` in the same way.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run test/list.test.js`
Expected: PASS, 6 tests.

- [ ] **Step 5: Wire into `main.js` and fly to the selected place**

```js
import { createList } from "./list.js";

createList({
  el: document.getElementById("list-panel"),
  store,
  onSelect: (place) => {
    if (place.coords) map.flyTo(place.coords, 10);
    // Areas have no coords; find their layer and fit to its bounds instead.
  },
});
```

- [ ] **Step 6: Verify in the browser**

Expected: marking places populates the list; each row shows the place name **and its status in words**; typing filters it; clicking a row moves the map.

- [ ] **Step 7: Commit**

```bash
git add -A
git commit -m "Add filterable list view

The list is also the text alternative the palette's contrast warning requires:
status is stated in words, never by colour alone."
```

---

## Task 10: `adapters/github.js` — sync

**Files:**
- Create: `src/adapters/github.js`, `test/github-adapter.test.js`

**Interfaces:**
- Consumes: adapter contract (Task 3).
- Produces: `createGithubAdapter({ owner, repo, path, token, fetchFn }): Adapter`, throwing `ConflictError` (a subclass with `name === "ConflictError"`) on a 409/412.

- [ ] **Step 1: Write the failing tests**

`test/github-adapter.test.js`:
```js
import { describe, it, expect, vi } from "vitest";
import { createGithubAdapter } from "../src/adapters/github.js";

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const opts = (fetchFn) => ({
  owner: "PaulJCollins01", repo: "travel-tracker-data",
  path: "places.json", token: "ghp_test", fetchFn,
});

describe("github adapter", () => {
  it("loads and decodes the file, keeping the sha as the revision", async () => {
    const doc = { version: 1, places: [] };
    const fetchFn = vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ content: b64(JSON.stringify(doc)), sha: "abc123" }),
    }));

    const { doc: loaded, revision } = await createGithubAdapter(opts(fetchFn)).load();
    expect(loaded).toEqual(doc);
    expect(revision).toBe("abc123");
  });

  it("treats a missing file as an empty doc, not an error", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 404 }));
    const { doc, revision } = await createGithubAdapter(opts(fetchFn)).load();
    expect(doc).toEqual({ version: 1, places: [] });
    expect(revision).toBeNull();
  });

  it("sends the token and the sha when saving", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true, status: 200, json: async () => ({ content: { sha: "def456" } }),
    }));
    const revision = await createGithubAdapter(opts(fetchFn)).save({ version: 1, places: [] }, "abc123");

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toContain("/repos/PaulJCollins01/travel-tracker-data/contents/places.json");
    expect(init.headers.Authorization).toBe("Bearer ghp_test");
    expect(JSON.parse(init.body).sha).toBe("abc123");
    expect(revision).toBe("def456");
  });

  it("raises ConflictError on a stale sha so the store can merge and retry", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 409 }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.save({ version: 1, places: [] }, "stale")).rejects.toMatchObject({
      name: "ConflictError",
    });
  });

  it("raises a clear error on a bad token", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 401 }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.load()).rejects.toThrow(/token/i);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run test/github-adapter.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement `src/adapters/github.js`**

```js
const EMPTY = { version: 1, places: [] };

export class ConflictError extends Error {
  constructor(message = "The file changed on the server") {
    super(message);
    this.name = "ConflictError";
  }
}

const decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
const encode = (str) => btoa(String.fromCharCode(...new TextEncoder().encode(str)));

export function createGithubAdapter({ owner, repo, path, token, fetchFn = fetch }) {
  const url = `https://api.github.com/repos/${owner}/${repo}/contents/${path}`;
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
  };

  return {
    async load() {
      const res = await fetchFn(`${url}?ref=main`, { headers });
      if (res.status === 404) return { doc: structuredClone(EMPTY), revision: null };
      if (res.status === 401 || res.status === 403) {
        throw new Error("GitHub rejected the token. Check it hasn't expired.");
      }
      if (!res.ok) throw new Error(`GitHub load failed: ${res.status}`);

      const body = await res.json();
      return { doc: JSON.parse(decode(body.content)), revision: body.sha };
    },

    async save(doc, revision) {
      const res = await fetchFn(url, {
        method: "PUT",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: "Update places",
          content: encode(JSON.stringify(doc, null, 2)),
          ...(revision ? { sha: revision } : {}),
        }),
      });

      // 409/412 mean another device wrote first. The store merges and retries.
      if (res.status === 409 || res.status === 412) throw new ConflictError();
      if (res.status === 401 || res.status === 403) {
        throw new Error("GitHub rejected the token. Check it hasn't expired.");
      }
      if (!res.ok) throw new Error(`GitHub save failed: ${res.status}`);

      const body = await res.json();
      return body.content.sha;
    },
  };
}
```

Note `atob`/`btoa` exist in browsers and in Node ≥ 16, so the tests run unmodified.

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run test/github-adapter.test.js`
Expected: PASS, 5 tests.

- [ ] **Step 5: Run the whole suite**

Run: `npm test`
Expected: PASS — all tests from every task.

- [ ] **Step 6: Commit**

```bash
git add src/adapters/github.js test/github-adapter.test.js
git commit -m "Add GitHub Contents API adapter with conflict detection"
```

---

## Task 11: Sync wiring — token entry, write-through cache, status banner

**Files:**
- Create: `src/sync.js`, `test/sync.test.js`
- Modify: `src/main.js`, `index.html`, `styles.css`

**Interfaces:**
- Consumes: both adapters, store.
- Produces: `createSyncAdapter({ local, remote }): Adapter` — writes to local *first*, then remote; `readToken()` / `saveToken(t)` / `clearToken()`.

- [ ] **Step 1: Write the failing tests**

`test/sync.test.js`:
```js
import { describe, it, expect, vi } from "vitest";
import { createSyncAdapter } from "../src/sync.js";

const okAdapter = () => ({
  load: vi.fn(async () => ({ doc: { version: 1, places: [] }, revision: "r1" })),
  save: vi.fn(async () => "r2"),
});

describe("createSyncAdapter", () => {
  it("writes locally even when the remote fails, so no edit is ever lost", async () => {
    const local = okAdapter();
    const remote = okAdapter();
    remote.save = vi.fn(async () => { throw new Error("offline"); });

    const sync = createSyncAdapter({ local, remote });
    const doc = { version: 1, places: [] };

    await expect(sync.save(doc, "r1")).rejects.toThrow("offline");
    expect(local.save).toHaveBeenCalledWith(doc, null);  // local still got it
  });

  it("prefers the remote doc on load when the remote is reachable", async () => {
    const local = okAdapter();
    const remote = okAdapter();
    remote.load = vi.fn(async () => ({
      doc: { version: 1, places: [{ id: "country:PRT" }] }, revision: "r9",
    }));

    const { doc, revision } = await createSyncAdapter({ local, remote }).load();
    expect(doc.places).toHaveLength(1);
    expect(revision).toBe("r9");
  });

  it("falls back to the local cache when the remote is unreachable", async () => {
    const local = okAdapter();
    local.load = vi.fn(async () => ({
      doc: { version: 1, places: [{ id: "country:ESP" }] }, revision: null,
    }));
    const remote = okAdapter();
    remote.load = vi.fn(async () => { throw new Error("offline"); });

    const { doc } = await createSyncAdapter({ local, remote }).load();
    expect(doc.places[0].id).toBe("country:ESP");
  });

  it("passes a ConflictError through untouched", async () => {
    const local = okAdapter();
    const remote = okAdapter();
    const err = new Error("conflict");
    err.name = "ConflictError";
    remote.save = vi.fn(async () => { throw err; });

    const sync = createSyncAdapter({ local, remote });
    await expect(sync.save({ version: 1, places: [] }, "r1")).rejects.toMatchObject({
      name: "ConflictError",
    });
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `npx vitest run test/sync.test.js`
Expected: FAIL.

- [ ] **Step 3: Implement `src/sync.js`**

```js
const TOKEN_KEY = "travel-tracker/token";

export const readToken = () => localStorage.getItem(TOKEN_KEY);
export const saveToken = (t) => localStorage.setItem(TOKEN_KEY, t);
export const clearToken = () => localStorage.removeItem(TOKEN_KEY);

/**
 * Local-first. Every write lands in localStorage before the network is touched,
 * so an edit survives being offline, and a failed sync never costs data.
 */
export function createSyncAdapter({ local, remote }) {
  return {
    async load() {
      try {
        const fromRemote = await remote.load();
        await local.save(fromRemote.doc, null); // refresh the cache
        return fromRemote;
      } catch (err) {
        if (err.message?.match(/token/i)) throw err; // a bad token must be surfaced
        return local.load();                          // otherwise: work offline
      }
    },

    async save(doc, revision) {
      await local.save(doc, null);      // cache first — never lose the edit
      return remote.save(doc, revision); // may throw ConflictError; store retries
    },
  };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run test/sync.test.js`
Expected: PASS, 4 tests.

- [ ] **Step 5: Add the token dialog to `index.html`**

```html
<dialog id="token-dialog">
  <form method="dialog">
    <h2>Connect sync</h2>
    <p>
      Paste a GitHub fine-grained token with <strong>Contents: read &amp; write</strong>
      on <code>travel-tracker-data</code> only. It is stored in this browser and sent
      only to api.github.com.
    </p>
    <input id="token-input" type="password" autocomplete="off" placeholder="github_pat_…" />
    <menu>
      <button value="cancel">Work offline</button>
      <button id="token-save" value="save">Save</button>
    </menu>
  </form>
</dialog>
```

- [ ] **Step 6: Wire `main.js` to choose the adapter**

```js
import { createLocalAdapter } from "./adapters/local.js";
import { createGithubAdapter } from "./adapters/github.js";
import { createSyncAdapter, readToken } from "./sync.js";

const DATA_REPO = { owner: "PaulJCollins01", repo: "travel-tracker-data", path: "places.json" };

const local = createLocalAdapter();
const token = readToken();

// The one line that decides where data lives. A Firebase adapter would slot in
// here and nothing else in the app would change.
const adapter = token
  ? createSyncAdapter({ local, remote: createGithubAdapter({ ...DATA_REPO, token }) })
  : local;

const store = createStore(adapter);
```

Show a banner in `#sync-status`: "Syncing to GitHub", "Working offline — changes saved on this device only" (with a **Connect** button opening the dialog), or "Unsynced changes" while a flush is pending/failed.

- [ ] **Step 7: Create the private data repo**

```bash
gh repo create travel-tracker-data --private --description "Travel tracker data (private)"
```

Then create the token at https://github.com/settings/personal-access-tokens/new:
- Repository access: **Only select repositories** → `travel-tracker-data`
- Permissions: **Contents: Read and write** (nothing else)
- Expiry: 1 year

- [ ] **Step 8: Verify sync end-to-end in the browser**

1. Open the app, click Connect, paste the token.
2. Mark a country. Wait ~2 seconds.
3. Run `gh api repos/PaulJCollins01/travel-tracker-data/contents/places.json --jq '.sha'` — expect a sha.
4. Open the app in a different browser (or phone), paste the token, and confirm the country is already marked.
5. Turn off wifi, mark another country, confirm it still appears and the banner says unsynced; restore wifi and confirm it syncs.

- [ ] **Step 9: Commit**

```bash
git add -A
git commit -m "Add GitHub sync: token entry, local-first writes, status banner"
```

---

## Task 12: Deploy and verify on GitHub Pages

**Files:**
- Modify: `README.md`

- [ ] **Step 1: Run the full test suite**

Run: `npm test`
Expected: PASS, all tests.

- [ ] **Step 2: Confirm no CDN references remain**

Run: `grep -rn "unpkg\|cdn\|jsdelivr" index.html src/ || echo "clean — no third-party scripts"`
Expected: `clean`. The page holds a token; this must stay true.

- [ ] **Step 2b: Confirm every name reaching innerHTML is escaped**

Run:
```bash
grep -rn 'innerHTML\|setContent' src/ | grep -v 'escapeHtml' || echo "clean — no unescaped interpolation"
```
Expected: only lines that pass through `escapeHtml` (or `popupHtml`, which escapes internally). An unescaped place name is a token theft on this page, not a cosmetic bug.

- [ ] **Step 3: Confirm no token is committed**

Run: `git grep -in "github_pat_\|ghp_" -- . ':!docs' ':!*.md' || echo "clean — no token in the repo"`
Expected: `clean`.

- [ ] **Step 4: Update `README.md`**

Document: what it is, how to run locally, how to regenerate map data (`tools/build-regions.sh`), how to set up the token, and the fact that Node is dev-only.

- [ ] **Step 5: Push and verify the live site**

```bash
git push
```

Wait for the Pages build, then:
```bash
curl -s -o /dev/null -w '%{http_code}\n' https://pauljcollins01.github.io/travel-tracker/
curl -s -o /dev/null -w '%{http_code}\n' https://pauljcollins01.github.io/travel-tracker/data/countries.geojson
```
Expected: `200` for both.

- [ ] **Step 6: Verify the real thing in a browser**

Open https://pauljcollins01.github.io/travel-tracker/ on the **phone**, connect the token, and confirm the countries marked on the laptop are already there. This is the whole point of the project; it isn't done until this works.

- [ ] **Step 7: Commit**

```bash
git add README.md
git commit -m "Document setup and deployment"
git push
```

---

## Notes for the implementer

- **Do not substitute the colours.** They were validated against real OpenStreetMap tile colours for colour-vision-deficiency separation. Changing them silently breaks an accessibility guarantee.
- **Do not key regions on `iso_3166_2`.** It looks like the obvious key and it is duplicated 60 times in the real data.
- **Do not "simplify" tombstones into deletions.** It will look like it works and will silently resurrect cleared places on the next sync from another device.
- The store's `flush()` retry loop is the only place merge runs in anger. If you change it, the tests in Task 3 are the specification.
