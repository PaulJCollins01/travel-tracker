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
