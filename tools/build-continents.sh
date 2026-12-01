#!/usr/bin/env bash
# Build data/continents.json: { "<adm0_a3>": "<continent>" } for every feature
# in data/countries.geojson. Drives the continent breakdown in the stats panel.
#
# Source is Natural Earth's CONTINENT field (countries first, then map units
# for the split-out overseas territories keyed by GU_A3). Natural Earth files
# a few island states under "Seven seas (open ocean)"; those are reassigned
# using their SUBREGION, or by UN M49 for the handful with no useful subregion.
set -euo pipefail

BASE="https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson"
DATA="$(cd "$(dirname "$0")/.." && pwd)/data"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

curl -fsSL "$BASE/ne_50m_admin_0_countries.geojson" -o "$TMP/countries.geojson"
curl -fsSL "$BASE/ne_50m_admin_0_map_units.geojson" -o "$TMP/mapunits.geojson"

jq -n --slurpfile c "$TMP/countries.geojson" --slurpfile m "$TMP/mapunits.geojson" \
  --slurpfile ours "$DATA/countries.geojson" '
  # UN M49 placement for open-ocean territories with no continental subregion.
  def m49: {ATF: "Africa", IOT: "Africa", HMD: "Oceania", SGS: "South America"};
  def place(code; p):
    if (p.CONTINENT | startswith("Seven seas")) | not then p.CONTINENT
    elif m49[code] then m49[code]
    elif (p.SUBREGION | test("Africa")) then "Africa"
    elif (p.SUBREGION | test("Asia")) then "Asia"
    elif (p.SUBREGION | test("Europe")) then "Europe"
    else "Oceania" end;
  ( [ $c[0].features[].properties | {key: .ADM0_A3, value: place(.ADM0_A3; .)} ]
    + [ $m[0].features[].properties | {key: .GU_A3, value: place(.GU_A3; .)} ]
  ) as $pairs
  | (reduce $pairs[] as $p ({}; if has($p.key) then . else .[$p.key] = $p.value end)) as $all
  | [ $ours[0].features[].properties.adm0_a3 ] as $codes
  | reduce $codes[] as $k ({}; .[$k] = ($all[$k] // error("no continent for \($k)")))
' > "$DATA/continents.json"

echo "Wrote $(jq length "$DATA/continents.json") entries to data/continents.json"
