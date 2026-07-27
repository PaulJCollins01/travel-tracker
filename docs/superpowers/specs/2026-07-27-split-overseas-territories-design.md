# Split overseas territories from their mainland country

**Date:** 2026-07-27
**Status:** Approved design

## Problem

Every sovereign country is a single feature in `data/countries.geojson` (from
Natural Earth's `ne_50m_admin_0_countries`). France's feature is one
MultiPolygon of 10 pieces covering metropolitan France **plus** French Guiana
(South America), Guadeloupe, Martinique, Réunion, and Mayotte. Because they are
all one feature keyed `country:FRA`, clicking anywhere marks the whole set, so
"I visited France" also lights up French Guiana ~7,000 km away. There is no way
to mark these territories separately — they are literally the same feature.

The goal: geographically-detached overseas parts should be their own
clickable, separately-markable country-level entries, while integral parts
(Corsica, Alaska, the Canary Islands, the four UK home nations) stay merged
into their sovereign country.

## Approach

Regenerate `data/countries.geojson` in `tools/build-regions.sh` by patching in
split-out features from Natural Earth's **map-units** layer
(`ne_50m_admin_0_map_units`), which disaggregates each sovereign into its
constituent geo-units (metropolitan France, French Guiana, Guadeloupe, … each a
separate feature with a `GU_A3` code and `ADM0_A3` sovereign code).

Rather than rebuild all 242 countries from map-units (which would over-split the
UK into England/Scotland/Wales/NI and require dissolving shared borders), we
**patch only the affected sovereigns** and leave the other 239 features
byte-identical to today. Which territories split is driven by a **curated
allow-list** of `GU_A3` codes, so the choice is explicit and easy to amend
later.

### Split allow-list (7 territories)

| GU_A3 | Name (NAME_EN) | Split from |
|-------|----------------|-----------|
| GUF | French Guiana | France |
| GLP | Guadeloupe | France |
| MTQ | Martinique | France |
| REU | Réunion | France |
| MYT | Mayotte | France |
| NLY | Caribbean Netherlands | Netherlands |
| TKL | Tokelau | New Zealand |

Deliberately **kept merged** (chosen by the user, though Natural Earth flags
them `HOMEPART=0`): Svalbard and Jan Mayen (Norway), Azores and Madeira
(Portugal), Zanzibar (Tanzania), Bougainville (Papua New Guinea). Their
sovereigns' features in `countries.geojson` are left untouched.

### Build transformation

Given `SPLIT = {GUF, GLP, MTQ, REU, MYT, NLY, TKL}`:

1. **Derive the drop-set** = the `ADM0_A3` of every map-unit whose `GU_A3` is in
   `SPLIT`. For this allow-list that is exactly `{FRA, NLD, NZL}`.
2. **Keep** every feature from the original `countries.geojson` whose `adm0_a3`
   is **not** in the drop-set (239 features, unchanged).
3. **From map-units, for units whose `ADM0_A3` is in the drop-set**, emit:
   - if `GU_A3 ∈ SPLIT` → a **territory** feature `{adm0_a3: GU_A3, name: NAME_EN}`
   - else → the **mainland** feature `{adm0_a3: ADM0_A3, name: NAME_EN}`
     (each affected sovereign has exactly one such home unit, so no polygon
     merge is ever needed).

Output feature schema is unchanged: `{ type, properties: { adm0_a3, name }, geometry }`.
Result: 242 → **249** features (drop 3 sovereigns, add 3 mainlands + 7 territories).
Names use `NAME_EN` (falling back to `NAME`), consistent with the existing script.

### Why this keys correctly (no destructive migration)

The mainland is re-keyed by its **`ADM0_A3`**, so France's home unit becomes
`country:FRA` — identical to today. Consequences:

- An existing saved `country:FRA` mark stays on **metropolitan France** (correct).
- Each territory gets a **new** id (`country:GUF`, `country:MYT`, …) and starts
  **unmarked** — which is the entire point of the fix.
- No previously-used country id disappears, so nothing in saved data is orphaned
  or resurrected. The store keys on `id` (`src/store.js`), `country:` ids come
  from `countryIdOf` in `src/map.js`; neither changes.

Verified against the real data: mainland `FXX` bbox is Europe-only and includes
Corsica (9.6°E, 41.4°N); `GUF` bbox is South America (−54.6°..−51.7° lon). None
of the 7 `GU_A3` codes collide with an existing `adm0_a3` in `countries.geojson`.

## Files changed

- **`tools/build-regions.sh`** — fetch `ne_50m_admin_0_map_units.geojson`
  alongside the countries file; add the patch step above before the existing
  country-count / null-property validation (which the 249-feature output still
  passes: >200 features, no null `adm0_a3`/`name`).
- **`data/countries.geojson`** — regenerated (committed output).
- **New test** (e.g. `test/countries-data.test.js`) — a data-integrity guard
  that reads the committed `countries.geojson` and asserts:
  - a `FRA` feature exists and its geometry does **not** extend into South
    American longitudes (no piece with lon < −20);
  - a `GUF` (French Guiana) feature exists and lies in South America;
  - all 7 territory codes are present, and `NLD`/`NZL` still exist.

## Out of scope / known limitations

- **Regions overlay.** `data/regions/FRA.geojson` still holds French Guiana's
  admin-1 regions (keyed `adm0_a3=FRA`). After the split, the mainland `FRA`
  feature's bounds are European, and the new `GUF` feature has no region file,
  so French Guiana's admin-1 regions will no longer lazily load in the Regions
  overlay (which is off by default). Country-level marking — the reported
  problem — is fully fixed; re-splitting the region files is a separate, larger
  change and is not addressed here.
- The 6 kept-merged territories (Svalbard, Azores, Madeira, Zanzibar,
  Bougainville, Jan Mayen) remain part of their sovereign's single feature, by
  explicit user choice. Adding any later is a one-line change: append its
  `GU_A3` to the allow-list and re-run the build.
