# Split Overseas Territories Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Break 7 geographically-detached overseas territories out of their mainland country's single map feature, so marking a country (e.g. France) no longer marks its distant territories (e.g. French Guiana).

**Architecture:** A new standalone script `tools/split-territories.sh` rewrites `data/countries.geojson` in place: it fetches Natural Earth's map-units layer and, for a curated allow-list of geo-unit codes, replaces each affected sovereign's single feature with its home mainland (re-keyed by the original `adm0_a3`, so saved marks persist) plus one separate feature per split territory (keyed by its `GU_A3` code). `tools/build-regions.sh` calls this script so full data refreshes stay reproducible. A vitest data-integrity test guards the committed output.

**Tech Stack:** bash, jq, curl (existing data pipeline), vitest (existing test runner), Natural Earth `ne_50m_admin_0_map_units` GeoJSON.

## Global Constraints

- Feature schema in `countries.geojson` stays exactly `{ type:"Feature", properties:{ adm0_a3, name }, geometry }` — no new properties.
- Place names use English: `NAME_EN` with fallback to `NAME` (matches existing `build-regions.sh`).
- Data pipeline stays pure bash + jq + curl — **no new npm/runtime dependencies**.
- Mainland features MUST keep their original `adm0_a3` (`FRA`, `NLD`, `NZL`) so existing saved `country:<code>` marks (keyed by `id` in `src/store.js`, produced by `countryIdOf` in `src/map.js`) still land on the mainland. Territories get new codes and start unmarked.
- Split allow-list (Natural Earth `GU_A3` codes), verbatim: `GUF, GLP, MTQ, REU, MYT, NLY, TKL`.
- Territories deliberately kept merged (must NOT become separate features): Svalbard `NSV`, Jan Mayen `NJM`, Azores `PAZ`, Madeira `PMD`, Zanzibar `TZZ`, Bougainville `PNB`.

---

### Task 1: Split territories out of `countries.geojson`

**Files:**
- Create: `tools/split-territories.sh`
- Create: `test/countries-data.test.js`
- Modify: `tools/build-regions.sh` (add one call after the country-trim step)
- Regenerate (committed output): `data/countries.geojson`

**Interfaces:**
- Consumes: nothing from earlier tasks. Reads the committed `data/countries.geojson` (schema `{properties:{adm0_a3,name},geometry}`) and the fetched `ne_50m_admin_0_map_units.geojson` (schema includes `properties.ADM0_A3`, `properties.GU_A3`, `properties.NAME_EN`, `properties.NAME`).
- Produces: a `data/countries.geojson` with 249 features — the 3 sovereigns `FRA/NLD/NZL` replaced by their home mainland (same codes) plus 7 territory features `GUF, GLP, MTQ, REU, MYT, NLY, TKL`.

- [ ] **Step 1: Write the failing data-integrity test**

Create `test/countries-data.test.js`:

```javascript
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const data = JSON.parse(
  readFileSync(new URL("../data/countries.geojson", import.meta.url))
);
const byCode = new Map(data.features.map((f) => [f.properties.adm0_a3, f]));

// Min/max longitude across a feature's geometry — enough to tell a
// Europe-only France from one that reaches into South America.
function lonRange(feature) {
  let min = Infinity;
  let max = -Infinity;
  const walk = (c) => {
    if (typeof c[0] === "number") {
      min = Math.min(min, c[0]);
      max = Math.max(max, c[0]);
    } else {
      c.forEach(walk);
    }
  };
  walk(feature.geometry.coordinates);
  return [min, max];
}

describe("countries.geojson overseas-territory split", () => {
  it("keeps mainland France in Europe, not spanning South America", () => {
    const fra = byCode.get("FRA");
    expect(fra).toBeTruthy();
    expect(lonRange(fra)[0]).toBeGreaterThan(-20); // French Guiana sits near -54
  });

  it("exposes French Guiana as its own South-American feature", () => {
    const guf = byCode.get("GUF");
    expect(guf).toBeTruthy();
    const [min, max] = lonRange(guf);
    expect(min).toBeLessThan(-40);
    expect(max).toBeLessThan(-40);
  });

  it("splits all seven chosen territories into their own features", () => {
    for (const code of ["GUF", "GLP", "MTQ", "REU", "MYT", "NLY", "TKL"]) {
      expect(byCode.has(code), `missing ${code}`).toBe(true);
    }
  });

  it("keeps the three sovereign mainlands, one feature per code", () => {
    for (const code of ["FRA", "NLD", "NZL"]) {
      expect(byCode.has(code), `missing ${code}`).toBe(true);
    }
    const codes = data.features.map((f) => f.properties.adm0_a3);
    expect(new Set(codes).size).toBe(codes.length); // no duplicate codes
  });

  it("leaves territories chosen to stay merged out of the feature list", () => {
    for (const code of ["NSV", "NJM", "PAZ", "PMD", "TZZ", "PNB"]) {
      expect(byCode.has(code), `${code} should stay merged`).toBe(false);
    }
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `npx vitest run test/countries-data.test.js`
Expected: FAIL — `GUF` is absent and mainland `FRA` still spans South America (its `lonRange` min is ~-61), so the first three cases fail.

- [ ] **Step 3: Create the split script**

Create `tools/split-territories.sh`:

```bash
#!/usr/bin/env bash
# Break selected geographically-detached overseas territories out of their
# mainland country's single feature, so marking e.g. France no longer marks
# French Guiana. Rewrites the given countries.geojson in place.
#
# The mainland keeps its original adm0_a3 (FRA/NLD/NZL) so saved country:<code>
# marks stay on the mainland; each territory becomes its own feature keyed by
# its Natural Earth GU_A3 code and starts unmarked.
#
# Idempotent: running it twice produces the same output.
set -euo pipefail

COUNTRIES="${1:-$(cd "$(dirname "$0")/.." && pwd)/data/countries.geojson}"
BASE="https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

# GU_A3 (Natural Earth geo-unit) codes to break out as their own country-level
# features: geographically-detached overseas parts, NOT integral home regions.
# Corsica, Alaska, the Canary Islands and the UK home nations stay merged
# because they are the same geo-unit as (or a home part of) their sovereign.
# To split one more later (e.g. Svalbard NSV), append its GU_A3 here and re-run.
SPLIT='["GUF","GLP","MTQ","REU","MYT","NLY","TKL"]'

echo "Fetching map units (50m)…"
curl -fsSL "$BASE/ne_50m_admin_0_map_units.geojson" -o "$TMP/mapunits.geojson"

# Sovereign codes (ADM0_A3) that own at least one split territory. Their single
# feature in countries.geojson gets replaced by home-mainland + territories.
DROP=$(jq -c --argjson s "$SPLIT" \
  '[.features[] | select(.properties.GU_A3 as $g | $s | index($g)) | .properties.ADM0_A3] | unique' \
  "$TMP/mapunits.geojson")

# Codes to remove from the original file before appending replacements: the
# affected sovereigns AND the split territory codes. Removing the territory
# codes too keeps the script idempotent (a second run has no duplicates).
REMOVE=$(jq -cn --argjson d "$DROP" --argjson s "$SPLIT" '$d + $s | unique')

# Replacement features, pulled from map units: each affected sovereign's units
# become either a territory (keyed by GU_A3) or the home mainland (keyed by the
# sovereign ADM0_A3). Same {adm0_a3,name} schema as the rest of the file.
jq -c --argjson s "$SPLIT" --argjson drop "$DROP" '{
  type: "FeatureCollection",
  features: [
    .features[]
    | select(.properties.ADM0_A3 as $a | $drop | index($a))
    | {
        type: "Feature",
        properties: {
          adm0_a3: (if (.properties.GU_A3 as $g | $s | index($g))
                    then .properties.GU_A3 else .properties.ADM0_A3 end),
          name: (.properties.NAME_EN // .properties.NAME)
        },
        geometry: .geometry
      }
  ]
}' "$TMP/mapunits.geojson" > "$TMP/replacements.geojson"

# Keep every original feature whose code is not being replaced, then append the
# freshly-built mainland + territory features.
jq -c --slurpfile rep "$TMP/replacements.geojson" --argjson remove "$REMOVE" '{
  type: "FeatureCollection",
  features: (
    [ .features[] | select(.properties.adm0_a3 as $a | ($remove | index($a)) | not) ]
    + $rep[0].features
  )
}' "$COUNTRIES" > "$TMP/patched.geojson"

mv "$TMP/patched.geojson" "$COUNTRIES"

COUNT=$(jq '.features | length' "$COUNTRIES")
echo "Split done. countries.geojson now has $COUNT features."
```

Make it executable:

Run: `chmod +x tools/split-territories.sh`

- [ ] **Step 4: Wire the split into the full data pipeline**

In `tools/build-regions.sh`, immediately after the country-trim `jq … > "$OUT/countries.geojson"` block (the one that writes `{adm0_a3, name}` features) and **before** the `echo "Fetching regions (10m…"` line, add:

```bash
echo "Splitting overseas territories…"
"$(dirname "$0")/split-territories.sh" "$OUT/countries.geojson"
```

This leaves the existing country-count / null-property validation later in the script to run against the split (249-feature) output, which still passes (>200 features; every map-unit feature has non-null `ADM0_A3` and `NAME_EN`).

- [ ] **Step 5: Regenerate the committed data**

Run the split directly against the committed file (fetches only the ~3 MB map-units layer; does not touch `data/regions/`):

Run: `bash tools/split-territories.sh data/countries.geojson`
Expected: prints `Split done. countries.geojson now has 249 features.`

- [ ] **Step 6: Run the data-integrity test and the full suite**

Run: `npx vitest run test/countries-data.test.js`
Expected: PASS (all 5 cases).

Run: `npm test`
Expected: PASS — the whole existing suite is green (no existing test asserts a country count).

- [ ] **Step 7: Verify the diff is scoped to the intended change**

Run: `git status --short`
Expected: modified `tools/build-regions.sh`, `data/countries.geojson`; new `tools/split-territories.sh`, `test/countries-data.test.js`. **`data/regions/` shows no changes.**

Run: `git diff --stat data/`
Expected: only `data/countries.geojson` listed.

Spot-check the split visually:

Run: `jq -r '.features[] | select(.properties.adm0_a3 | IN("FRA","GUF","GLP","MTQ","REU","MYT","NLY","TKL")) | "\(.properties.adm0_a3)\t\(.properties.name)"' data/countries.geojson`
Expected: `FRA France`, plus the 7 territories with their English names (e.g. `GUF French Guiana`, `NLY Caribbean Netherlands`, `TKL Tokelau`).

- [ ] **Step 8: Commit**

```bash
git add tools/split-territories.sh tools/build-regions.sh test/countries-data.test.js data/countries.geojson
git commit -m "Split overseas territories from their mainland country

French Guiana, Guadeloupe, Martinique, Réunion, Mayotte, Caribbean
Netherlands and Tokelau are now their own country-level features instead
of being folded into France/Netherlands/New Zealand, so marking the
mainland no longer marks a distant territory. Mainlands keep their
original codes, so existing saved marks are preserved.

Co-Authored-By: Claude Opus 4.8 <noreply@anthropic.com>"
```

---

## Self-Review

**Spec coverage:**
- Regenerate from map-units with the `HOMEPART`-derived split → Task 1 (allow-list is the concrete, user-curated form of that rule). ✓
- 7-territory allow-list (`GUF, GLP, MTQ, REU, MYT, NLY, TKL`) → Global Constraints + Step 3 `SPLIT`. ✓
- Kept-merged territories not split → Step 1 test case 5. ✓
- Mainland keeps original code, no destructive migration → Global Constraints + Step 3 `if … then GU_A3 else ADM0_A3`. ✓
- Edit `build-regions.sh`, regenerate + commit data → Steps 4, 5, 8. ✓
- Data-integrity test (France not in South America, GUF exists) → Step 1. ✓
- Regions overlay out of scope → not touched; Step 7 asserts `data/regions/` unchanged. ✓

**Placeholder scan:** No TBD/TODO; every code and command step is complete. ✓

**Type/name consistency:** `SPLIT` (7 codes), `DROP` (sovereign codes), `REMOVE` (`DROP ∪ SPLIT`) used consistently between the script and test; `adm0_a3`/`name` schema matches the existing file and the test's `byCode` lookup. ✓
