import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { computeStats, formatPercent, CONTINENTS } from "../src/stats.js";

const continents = { FRA: "Europe", ESP: "Europe", JPN: "Asia", PER: "South America" };
const t = "2026-01-01T00:00:00Z";
const place = (id, level, status) => ({ id, level, name: id, status, updatedAt: t });

describe("computeStats", () => {
  it("counts lived + visited as 'been' and leaves 'want' out of it", () => {
    const s = computeStats(
      [
        place("country:FRA", "country", "lived"),
        place("country:ESP", "country", "visited"),
        place("country:JPN", "country", "want"),
      ],
      continents
    );
    expect(s.countries).toEqual({ been: 2, total: 4, percent: 50 });
    expect(s.byLevel.country).toEqual({ lived: 1, visited: 1, want: 1, been: 2 });
    expect(s.bucketList).toBe(1);
  });

  it("ignores tombstones", () => {
    const s = computeStats([place("country:FRA", "country", null)], continents);
    expect(s.countries.been).toBe(0);
    expect(s.totalMarked).toBe(0);
  });

  it("breaks countries down by continent and counts continents reached", () => {
    const s = computeStats(
      [place("country:FRA", "country", "visited"), place("country:JPN", "country", "want")],
      continents
    );
    const europe = s.continents.find((c) => c.name === "Europe");
    const asia = s.continents.find((c) => c.name === "Asia");
    expect(europe).toMatchObject({ total: 2, been: 1, visited: 1 });
    expect(asia).toMatchObject({ total: 1, been: 0, want: 1 });
    expect(s.continentsBeen).toBe(1); // a bucket-list country doesn't count
  });

  it("counts every level and sums the bucket list across them", () => {
    const s = computeStats(
      [
        place("region:1", "region", "visited"),
        place("city:a", "city", "want"),
        place("attraction:b", "attraction", "want"),
      ],
      continents
    );
    expect(s.byLevel.region.been).toBe(1);
    expect(s.bucketList).toBe(2);
    expect(s.totalMarked).toBe(3);
  });
});

describe("formatPercent", () => {
  it("keeps one decimal for small shares and drops it for large ones", () => {
    expect(formatPercent(0)).toBe("0%");
    expect(formatPercent(6.83)).toBe("6.8%");
    expect(formatPercent(4)).toBe("4%");
    expect(formatPercent(42.4)).toBe("42%");
  });
});

describe("data/continents.json", () => {
  const data = JSON.parse(readFileSync(new URL("../data/continents.json", import.meta.url)));
  const countries = JSON.parse(readFileSync(new URL("../data/countries.geojson", import.meta.url)));

  it("covers every country on the map with a known continent", () => {
    for (const f of countries.features) {
      expect(CONTINENTS).toContain(data[f.properties.adm0_a3]);
    }
  });
});
