import { LEVELS } from "./colors.js";

// Fixed display order. Antarctica is included so "continents" means all seven.
export const CONTINENTS = [
  "Europe",
  "Asia",
  "Africa",
  "North America",
  "South America",
  "Oceania",
  "Antarctica",
];

const BEEN = new Set(["lived", "visited"]);

function emptyCounts() {
  return { lived: 0, visited: 0, want: 0, been: 0 };
}

/**
 * Pure summary of the user's places for the stats panel.
 *
 * "Been" means lived or visited — the number travel trackers lead with.
 * `continents` is data/continents.json ({ adm0_a3: continent }); its size is
 * also the denominator for "% of the world", since it lists exactly the
 * countries and territories this map can mark.
 * `areas` is data/areas.json ({ adm0_a3: km² }), for land area covered.
 */
export function computeStats(places, continents = {}, areas = {}) {
  const byLevel = Object.fromEntries(LEVELS.map((l) => [l, emptyCounts()]));
  const byContinent = Object.fromEntries(
    CONTINENTS.map((c) => [c, { ...emptyCounts(), total: 0 }])
  );
  for (const continent of Object.values(continents)) {
    if (byContinent[continent]) byContinent[continent].total += 1;
  }

  let areaBeen = 0;
  for (const p of places) {
    if (!p.status || !byLevel[p.level]) continue; // tombstones / unknown levels
    const counts = byLevel[p.level];
    if (counts[p.status] === undefined) continue;
    counts[p.status] += 1;
    if (BEEN.has(p.status)) counts.been += 1;

    if (p.level === "country") {
      const code = p.id.slice("country:".length);
      if (BEEN.has(p.status)) areaBeen += areas[code] ?? 0;
      const c = byContinent[continents[code]];
      if (c) {
        c[p.status] += 1;
        if (BEEN.has(p.status)) c.been += 1;
      }
    }
  }

  const totalCountries = Object.keys(continents).length;
  const totalArea = Object.values(areas).reduce((a, b) => a + b, 0);
  const countriesBeen = byLevel.country.been;
  return {
    byLevel,
    countries: {
      been: countriesBeen,
      total: totalCountries,
      percent: totalCountries ? (countriesBeen / totalCountries) * 100 : 0,
    },
    area: {
      been: areaBeen,
      total: totalArea,
      percent: totalArea ? (areaBeen / totalArea) * 100 : 0,
    },
    continents: CONTINENTS.map((name) => ({ name, ...byContinent[name] })),
    continentsBeen: CONTINENTS.filter((c) => byContinent[c].been > 0).length,
    bucketList: LEVELS.reduce((n, l) => n + byLevel[l].want, 0),
    totalMarked: LEVELS.reduce((n, l) => n + byLevel[l].been + byLevel[l].want, 0),
  };
}

/** "6.8%" for small shares, "12%" once it's big enough that decimals are noise. */
export function formatPercent(pct) {
  if (pct === 0) return "0%";
  if (pct < 10) return `${pct.toFixed(1).replace(/\.0$/, "")}%`;
  return `${Math.round(pct)}%`;
}

/** Compact km²: "245 km²", "38.4k km²", "9.44M km²". */
export function formatArea(km2) {
  if (km2 >= 1e6) return `${(km2 / 1e6).toFixed(km2 >= 1e7 ? 1 : 2).replace(/\.?0+$/, "")}M km²`;
  if (km2 >= 1e3) return `${(km2 / 1e3).toFixed(km2 >= 1e5 ? 0 : 1).replace(/\.0$/, "")}k km²`;
  return `${Math.round(km2)} km²`;
}
