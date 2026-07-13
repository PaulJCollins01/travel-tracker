import { describe, it, expect, vi } from "vitest";
import { search, placeIdFor } from "../src/search.js";

const nominatimResult = {
  osm_type: "relation",
  osm_id: 157443,
  display_name: "Lisbon, Portugal",
  name: "Lisbon",
  lat: "38.7222524",
  lon: "-9.1393366",
};

describe("search", () => {
  it("maps Nominatim results to places with numeric coords", async () => {
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => [nominatimResult] }));
    const [result] = await search("Lisbon", { fetchFn, level: "city" });

    expect(result.name).toBe("Lisbon");
    expect(result.coords).toEqual([38.7222524, -9.1393366]);
    expect(result.level).toBe("city");
    expect(result.id).toBe("city:relation:157443");
  });

  it("returns an empty list rather than throwing when Nominatim fails", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 429 }));
    await expect(search("Lisbon", { fetchFn, level: "city" })).resolves.toEqual([]);
  });

  it("gives the same place the same id every time", () => {
    expect(placeIdFor("attraction", "way", 42)).toBe("attraction:way:42");
  });

  it("requests English results from Nominatim via accept-language", async () => {
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => [nominatimResult] }));
    await search("Tokyo", { fetchFn, level: "city" });

    const [url] = fetchFn.mock.calls[0];
    const params = new URL(url).searchParams;
    expect(params.get("accept-language")).toBe("en");
  });

  it("returns an empty list when fetchFn itself throws (network error)", async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError("network error");
    });
    await expect(search("Lisbon", { fetchFn, level: "city" })).resolves.toEqual([]);
  });

  it("never sends a raw request per keystroke worth of trust — display_name is preserved verbatim as label, unescaped, for the caller to escape", async () => {
    const malicious = {
      ...nominatimResult,
      display_name: '<img src=x onerror="alert(1)">',
    };
    const fetchFn = vi.fn(async () => ({ ok: true, json: async () => [malicious] }));
    const [result] = await search("x", { fetchFn, level: "city" });
    // search() itself does not escape — it's a pure data-mapping function.
    // The raw string must still be present on `label` so callers rendering
    // it into HTML are the ones responsible for calling escapeHtml(); this
    // assertion pins that contract so it can't silently regress.
    expect(result.label).toBe('<img src=x onerror="alert(1)">');
  });
});
