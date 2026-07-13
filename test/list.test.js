import { describe, it, expect } from "vitest";
import { filterPlaces, groupLabel } from "../src/list.js";

const places = [
  { id: "country:PRT", level: "country", name: "Portugal", status: "visited", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "country:ESP", level: "country", name: "Spain", status: "want", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "city:1", level: "city", name: "Lisbon", status: "visited", updatedAt: "2026-01-01T00:00:00Z" },
  { id: "country:FRA", level: "country", name: "France", status: null, updatedAt: "2026-01-01T00:00:00Z" },
];

describe("filterPlaces", () => {
  it("hides cleared places (tombstones)", () => {
    expect(filterPlaces(places, {}).map((p) => p.id)).not.toContain("country:FRA");
  });

  it("filters by level", () => {
    expect(filterPlaces(places, { level: "city" }).map((p) => p.name)).toEqual(["Lisbon"]);
  });

  it("filters by status", () => {
    expect(filterPlaces(places, { status: "want" }).map((p) => p.name)).toEqual(["Spain"]);
  });

  it("searches by name, case-insensitively", () => {
    expect(filterPlaces(places, { query: "lisb" }).map((p) => p.name)).toEqual(["Lisbon"]);
  });

  it("combines filters", () => {
    expect(filterPlaces(places, { level: "country", status: "visited" }).map((p) => p.name)).toEqual(["Portugal"]);
  });

  it("returns everything marked when no filters are given", () => {
    expect(filterPlaces(places, {})).toHaveLength(3);
  });
});

describe("groupLabel", () => {
  it("pluralises irregular levels correctly instead of naively appending 's'", () => {
    expect(groupLabel("country")).toBe("Countries");
    expect(groupLabel("city")).toBe("Cities");
  });

  it("pluralises the regular levels too", () => {
    expect(groupLabel("region")).toBe("Regions");
    expect(groupLabel("attraction")).toBe("Attractions");
  });
});
