# Travel Tracker — Design

Date: 2026-07-12
Status: approved

## Purpose

A personal travel tracker, replicating the two features of the Skratch Android
app that matter to its user:

1. A world map showing colour-coded places at four levels — Countries, Regions,
   Cities, Attractions.
2. A browsable, filterable list of those same places.

Everything else Skratch does (eSIMs, eVisas, weather, photo timelines, stats,
achievements, social feeds, curated guides) is explicitly out of scope.

This is a private, single-user tool. It is not a product.

## Constraints

- Static site: plain HTML, CSS and ES modules. No framework, no bundler, no
  build step. Deployed to GitHub Pages from `main`.
- Free. No paid services.
- Must sync across the user's phone and laptop.
- The site repo is public (GitHub Pages requires it on the free plan). The
  travel data must not be.

## Data model

Statuses:

| Level      | Lived | Visited | Want to go |
|------------|-------|---------|------------|
| Country    | yes   | yes     | yes        |
| Region     | yes   | yes     | yes        |
| City       | yes   | yes     | yes        |
| Attraction | no    | yes     | yes        |

"Region" means the administrative level below country (admin-1): states,
provinces, prefectures, départements.

Saved data never contains geometry. Shapes come from the shipped GeoJSON;
the user's file records only which place holds which status.

```json
{
  "version": 1,
  "places": [
    { "id": "country:PRT",      "level": "country",    "name": "Portugal",    "status": "visited", "updatedAt": "2026-07-12T10:04:11.000Z" },
    { "id": "region:2007967579","level": "region",     "name": "Lisboa",      "status": "lived",   "updatedAt": "2026-07-12T10:05:02.000Z" },
    { "id": "city:38.72,-9.14", "level": "city",       "name": "Lisbon",      "coords": [38.7223, -9.1393], "status": "visited", "updatedAt": "2026-07-12T10:06:40.000Z" },
    { "id": "attr:osm:157443",  "level": "attraction", "name": "Belém Tower", "coords": [38.6916, -9.2160], "status": "want",    "updatedAt": "2026-07-12T10:07:15.000Z" },
    { "id": "country:ESP",      "level": "country",    "name": "Spain",       "status": null,      "updatedAt": "2026-07-12T10:09:01.000Z" }
  ]
}
```

Two fields exist purely to make the merge correct, and both were missed on the
first pass through this design:

- **`updatedAt`** (ISO 8601, UTC). "Last edit wins" is meaningless without a
  per-place timestamp to compare. It is set on every status change.
- **`status: null` is a tombstone, not a deletion.** Clearing a place keeps the
  record with `status: null` and a fresh `updatedAt`. If clearing *removed* the
  record instead, a merge would see the place present on the other device and
  absent locally, conclude it was simply new there, and **resurrect it** —
  clearing a country on the laptop would silently undo itself from the phone.
  Records with `status: null` render as unmarked and are hidden from the list.

Areas (countries, regions) are keyed by codes already present in the Natural
Earth properties, so a click resolves directly to an ID. Precisely:

- `country:<adm0_a3>` — the 3-letter country code, e.g. `country:PRT`.
- `region:<ne_id>` — Natural Earth's own feature ID, e.g. `region:2007967579`.

**Regions are keyed by `ne_id`, not by ISO code, and this matters.** Measured
against the real 10m dataset: `ne_id` is unique across all 4,596 regions, but
`iso_3166_2` has 60 duplicate groups — `AU-NSW`, for instance, is shared by both
New South Wales *and* Lord Howe Island, which are separate shapes. Keying by ISO
would mean marking one silently marks the other. `iso_3166_2` and `name` are
still stored as display/reference properties; they are just not the key.

Because `ne_id` is an opaque identifier that could in principle change between
Natural Earth releases, the split region files are **committed to the repo** —
the dataset is frozen at the version we ship, so IDs cannot shift under the
user's saved data. Regenerating from a newer Natural Earth release is therefore a
deliberate, reviewable act, not an accident.

Points (cities, attractions) carry their own coordinates, because no shipped
file contains them. `version` exists so the shape can change later without
guesswork.

The whole file is a few kilobytes. It diffs well in git and ports directly to
Firestore.

## Map data

Source: Natural Earth via the `nvkelso/natural-earth-vector` repo.

| File | Contents | Size |
|------|----------|------|
| `data/countries.geojson` | 50m countries | 2.9 MB |
| `data/regions/<A3>.geojson` | one file per country's admin-1 regions | 96 KB – 1.2 MB each |

Two findings from measuring the real files, both of which shaped this design:

- The **50m** admin-1 file is small (2.2 MB) because it is nearly empty: 294
  regions across only 9 countries (Australia, Brazil, Canada, China, India,
  Indonesia, Russia, South Africa, USA). It is unusable here — it has no regions
  for Portugal, France, Japan or the UK.
- The **10m** admin-1 file is genuinely global — 4,596 regions across 253
  countries — but is 38.8 MB, far too large to serve as one file.

Resolution: take the 10m file, strip the ~60 unused properties down to the four
we need (`ne_id`, `name`, `iso_3166_2`, `adm0_a3`), split it into one
FeatureCollection per country, and **fetch a country's regions only when the user
opens that country**. Full global coverage, full detail, and no download ever
exceeds ~1 MB. The resulting files are committed, freezing the dataset (see
Data model).

Countries use 50m rather than 110m because 110m omits small island nations
(Malta, Singapore, the Caribbean), which a travel tracker cannot tolerate.

**Known quirk, accepted:** Natural Earth's admin-1 granularity varies by
country. Japan gives 47 prefectures and Portugal 20 districts, as expected — but
France gives 101 départements rather than 13 régions, and the UK gives 232
council areas rather than 4 nations. No free global dataset offers a consistent
"obvious" tier. Accepted as-is; individual countries can be hand-curated later
if the granularity proves annoying in practice.

## Architecture

```
index.html            page shell, layer toggles, legend
styles.css
vendor/
  leaflet.js|css      self-hosted, not CDN (see Security)
data/
  countries.geojson
  regions/<A3>.geojson
src/
  main.js             bootstrap and wiring
  store.js            single source of truth for places; emits change events
  adapters/
    github.js         reads/writes places.json in the private data repo
    local.js          localStorage; also the offline cache
  map.js              Leaflet layers, polygon styling, click handling
  list.js             list view: grouping, filtering, search
  search.js           Nominatim geocoding for cities and attractions
  colors.js           status → colour. Single source of truth.
tools/
  build-regions.sh    one-off: fetch, trim and split the 10m regions file
test/
```

`store.js` is the load-bearing boundary. It holds places in memory; `map.js` and
`list.js` read from it and notify it of changes, and it persists through
whichever adapter is active. **Neither the map nor the list knows GitHub
exists.** Migrating to Firebase later means writing `adapters/firebase.js` with
the same `load()` / `save()` interface and changing one line in `main.js`. Adding
login is then additive, not a rewrite.

`colors.js` exists as its own module so the legend and the map cannot drift out
of sync — a classic and invisible bug.

## Sync

The user's data lives in `places.json` in a **separate private repo**
(`travel-tracker-data`). The app reads and writes it through the GitHub REST
API. Private repos are free; only the site repo must be public.

**Local-first.** Every change writes to `localStorage` and updates the UI
immediately, then syncs to GitHub in the background, debounced (~2s) so marking
five countries produces one commit rather than five. The UI never blocks on the
network, and the app works offline.

**Conflicts.** GitHub's contents API requires the current blob `sha`. If the
phone and laptop both write, the second is rejected with a 409. The app
re-fetches, merges per place ID (last edit wins), and retries. Silent data loss
on conflict is the standard way tools like this quietly corrupt themselves; it is
handled explicitly rather than left to chance.

**No token** → the app runs local-only with a banner. Nothing breaks.

## Security

Writing to a private repo requires a credential in the browser, which deserves
stating plainly rather than glossing:

- A **fine-grained personal access token**, scoped to *Contents: read & write* on
  `travel-tracker-data` **only**, with an expiry. If leaked, the blast radius is
  the travel data — not the account, not other repos.
- Stored in `localStorage`, pasted once per device.
- **Leaflet is self-hosted, not loaded from a CDN.** SRI hashes protect against a
  tampered file, but a page holding a credential should not execute third-party
  scripts at all when it doesn't have to. Vendoring Leaflet removes the category.
- Nominatim is called for search, but is sent only a query string — never the
  token, never the user's data.

The residual risk is low but not zero. Firebase Auth would eliminate it by
replacing the held key with a login, which is the main reason to migrate later.

## Interaction

- Four independently toggleable layers: Countries, Regions, Cities, Attractions.
- **Click a shape → popup with status buttons** (Lived / Visited / Want to go /
  Clear). Deliberately not click-to-cycle: with four states, cycling means
  clicking Portugal three times to undo a mistake, and mis-taps are easy on a
  phone.
- Regions are off by default and load per country on demand.
- Cities and attractions are added by typing a name into a search box (Nominatim),
  picking a result, and dropping a coloured pin.
- The list panel sits beside the map on desktop and becomes a tab on mobile.
  Clicking an entry flies the map to it.

### Palette (validated)

| Status | Colour |
|--------|--------|
| Lived | `#2a78d6` blue |
| Visited | `#1baf7a` green |
| Want to go | `#eda100` gold |
| Unmarked | no fill; hairline boundary only |

Validated with the `dataviz` skill's checker against the actual OpenStreetMap
tile colours (land `#f2efe9`, water `#aad3df`) rather than a flat chart surface.
Worst-case colour-vision-deficiency separation is ΔE 47.2 against a target of
≥12, so the three statuses stay distinct under protanopia, deuteranopia and
tritanopia.

The checker raises a contrast warning — translucent fills over map tiles fall
below 3:1 — which obliges **relief through a second channel**, not colour alone:

- the legend is always on screen;
- clicking a place names its status in words;
- **the list view is the required table view** — every place and its status in
  text.

Polygons therefore use a ~0.6-opacity fill with a full-opacity stroke in the same
hue, so the boundary stays crisp against busy tiles.

## Error handling

Every failure degrades rather than breaks:

| Failure | Behaviour |
|---------|-----------|
| No token | Local-only mode, banner explaining changes aren't syncing |
| Expired/invalid token | Clear message, prompt to re-paste |
| Offline | Keep working; show "unsynced changes"; retry when back |
| Write conflict (409) | Re-fetch, merge, retry automatically |
| Nominatim down or rate-limiting | Show the error; allow dropping a pin manually |
| A region file fails to load | That layer reports the error; the rest of the app carries on |

## Testing

Node + Vitest, installed via Homebrew. Node is a **development dependency only** —
the deployed site remains plain static files with no build step.

Tested, because these are where silent corruption hides:

- conflict merge logic (the priority — a bug here looks like a country you marked
  last year quietly vanishing, and is unreconstructable)
- status transitions, including clearing
- ID derivation from GeoJSON properties
- the colour lookup

Not unit-tested: Leaflet rendering itself. Verified by driving the real app.

## Out of scope

Notes, ratings, "recommended" flags, photos, stats, achievements, social
features, multi-user, login. The list view is browse-and-filter only.

Login and multi-user become possible if and when the Firebase adapter is written;
the architecture keeps that door open and otherwise ignores it.
