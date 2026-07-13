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
