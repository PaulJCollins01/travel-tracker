import { describe, it, expect, vi } from "vitest";
import { createRegionLoader, regionIdOf } from "../src/regions.js";

describe("regionIdOf", () => {
  it("keys on ne_id, not the ambiguous ISO code", () => {
    const f = { properties: { ne_id: 2007967579, iso_3166_2: "AU-NSW", name: "New South Wales" } };
    expect(regionIdOf(f)).toBe("region:2007967579");
  });
});

describe("createRegionLoader", () => {
  it("fetches a country's regions once and caches them", async () => {
    const fc = { type: "FeatureCollection", features: [] };
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => fc }));
    const loader = createRegionLoader(fetchFn);

    await loader.load("PRT");
    await loader.load("PRT");

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith("./data/regions/PRT.geojson");
  });

  it("returns null for a country with no region file, without throwing", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 404 }));
    const loader = createRegionLoader(fetchFn);
    await expect(loader.load("XXX")).resolves.toBeNull();
  });
});
