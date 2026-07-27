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
# Prefer NAME_EN (English) over NAME (local); all 242 countries have NAME_EN
# and it is even better English in some cases ("Marshall Is." -> "Marshall
# Islands"). Fall back to NAME only if NAME_EN is somehow absent/empty.
jq -c '{type:"FeatureCollection",features:[.features[]|{
  type:"Feature",
  properties:{adm0_a3:.properties.ADM0_A3, name:(.properties.NAME_EN // .properties.NAME)},
  geometry:.geometry
}]}' "$TMP/countries.geojson" > "$OUT/countries.geojson"

echo "Splitting overseas territories…"
"$(dirname "$0")/split-territories.sh" "$OUT/countries.geojson"

echo "Fetching regions (10m, ~38 MB)…"
curl -fsSL "$BASE/ne_10m_admin_1_states_provinces.geojson" -o "$TMP/regions.geojson"

echo "Trimming and splitting regions by country…"
# Prefer name_en (English) over name (local); 4,589 of 4,596 regions have
# name_en (the other 7 fall back to name). 1,265 of those differ from the
# local name (e.g. Xizang -> Tibet, Kalimantan Timur -> East Kalimantan).
# ne_id remains the key exactly as before — this only changes the display
# name property, never the ID scheme the user's saved data keys on.
jq -c '[.features[]|{
  type:"Feature",
  properties:{ne_id:.properties.ne_id, name:(.properties.name_en // .properties.name),
              iso_3166_2:.properties.iso_3166_2, adm0_a3:.properties.adm0_a3},
  geometry:.geometry
}]' "$TMP/regions.geojson" > "$TMP/trimmed.json"

jq -r '[.[].properties.adm0_a3]|unique|.[]' "$TMP/trimmed.json" > "$TMP/codes.txt"

# Clear stale region files before regenerating
rm -f "$OUT/regions"/*.geojson

while read -r a3; do
  jq -c --arg a "$a3" '{type:"FeatureCollection",features:[.[]|select(.properties.adm0_a3==$a)]}' \
    "$TMP/trimmed.json" > "$OUT/regions/$a3.geojson"
done < "$TMP/codes.txt"

# Which countries actually have region data, so the UI can say so.
jq -r -s '.[0]|[.[].properties.adm0_a3]|unique' "$TMP/trimmed.json" > "$OUT/regions/index.json"

# Validate data integrity before declaring success
COUNTRY_COUNT=$(jq '.features|length' "$OUT/countries.geojson")
if (( COUNTRY_COUNT < 200 )); then
  echo "ERROR: countries.geojson has only $COUNTRY_COUNT features (expected >200). Upstream data may be corrupt." >&2
  exit 1
fi

if jq -e '.features[]|select(.properties.adm0_a3==null or .properties.name==null)' "$OUT/countries.geojson" | grep -q .; then
  echo "ERROR: countries.geojson contains null adm0_a3 or null name. Natural Earth property names may have changed; data mapping is broken." >&2
  exit 1
fi

REGION_FILE_COUNT=$(ls -1 "$OUT/regions"/*.geojson 2>/dev/null | wc -l | tr -d ' ')
if (( REGION_FILE_COUNT < 200 )); then
  echo "ERROR: Only $REGION_FILE_COUNT region files generated (expected >200). Data split failed or all regions have null adm0_a3; check for upstream schema changes." >&2
  exit 1
fi

# Count features, not their keys: `.features[]|length` would give each feature's
# key count (3), summing to 3x the real total and passing this check even if
# two-thirds of the regions had vanished.
TOTAL_REGIONS=$(jq -s '[.[].features[]]|length' "$OUT/regions"/*.geojson)
if (( TOTAL_REGIONS < 4000 )); then
  echo "ERROR: Only $TOTAL_REGIONS total region features across all files (expected >4000). Data may be incomplete or corrupted." >&2
  exit 1
fi

if ! jq -s '[.[].features[].properties.ne_id]|length==((unique|length))' "$OUT/regions"/*.geojson | grep -q true; then
  echo "ERROR: ne_id is not unique across all region files. The ID scheme is broken and saved data cannot be reliably keyed." >&2
  exit 1
fi

echo "Countries: $COUNTRY_COUNT"
echo "Region files: $REGION_FILE_COUNT"
echo "Total region features: $TOTAL_REGIONS"
echo "Done."
