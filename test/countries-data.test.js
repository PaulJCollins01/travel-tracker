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
