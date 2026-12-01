#!/usr/bin/env node
// Build data/areas.json: { "<adm0_a3>": <land area in km²> } for every feature
// in data/countries.geojson. Drives the "land area covered" stat.
//
// Area is computed on a sphere (spherical excess, the same ring formula d3-geo
// and turf use) from the shipped 50m geometry, so it is the area of the shape
// you see on the map — accurate to a percent or two, plenty for a progress
// stat. Run with: node tools/build-areas.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { ringAreaKm2 } from "../src/geo.js";

const root = new URL("../data/", import.meta.url);
const fc = JSON.parse(readFileSync(new URL("countries.geojson", root)));

function polygonArea(rings) {
  // First ring is the outer boundary; the rest are holes.
  const [outer, ...holes] = rings.map((r) => Math.abs(ringAreaKm2(r)));
  return outer - holes.reduce((a, b) => a + b, 0);
}

const out = {};
for (const f of fc.features) {
  const g = f.geometry;
  const polys = g.type === "Polygon" ? [g.coordinates] : g.coordinates;
  out[f.properties.adm0_a3] = Math.round(polys.reduce((sum, p) => sum + polygonArea(p), 0));
}

writeFileSync(new URL("areas.json", root), JSON.stringify(out) + "\n");
const total = Object.values(out).reduce((a, b) => a + b, 0);
console.log(`Wrote ${Object.keys(out).length} areas, total ${Math.round(total / 1e6)}M km²`);
