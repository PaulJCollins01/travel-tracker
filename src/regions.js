// Regions key on ne_id: iso_3166_2 has 60 duplicate groups in the real data
// (AU-NSW is both New South Wales and Lord Howe Island).
export function regionIdOf(feature) {
  return `region:${feature.properties.ne_id}`;
}

export function createRegionLoader(fetchFn = fetch) {
  const cache = new Map();

  return {
    has: (a3) => cache.has(a3),

    async load(a3) {
      if (cache.has(a3)) return cache.get(a3);
      const res = await fetchFn(`./data/regions/${a3}.geojson`);
      // A missing file is normal — not every country has admin-1 data.
      const fc = res.ok ? await res.json() : null;
      cache.set(a3, fc);
      return fc;
    },
  };
}
