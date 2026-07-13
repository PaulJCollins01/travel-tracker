import { describe, it, expect } from "vitest";
import { LEVELS, STATUSES, statusesFor, colorFor, statusLabel } from "../src/colors.js";

describe("colors", () => {
  it("exposes the four levels", () => {
    expect(LEVELS).toEqual(["country", "region", "city", "attraction"]);
  });

  it("gives all three statuses to countries, regions and cities", () => {
    for (const level of ["country", "region", "city"]) {
      expect(statusesFor(level)).toEqual(["lived", "visited", "want"]);
    }
  });

  it("excludes 'lived' for attractions", () => {
    expect(statusesFor("attraction")).toEqual(["visited", "want"]);
  });

  it("maps each status to its validated colour", () => {
    expect(colorFor("lived")).toBe("#2a78d6");
    expect(colorFor("visited")).toBe("#1baf7a");
    expect(colorFor("want")).toBe("#eda100");
  });

  it("has no colour for unmarked places", () => {
    expect(colorFor(null)).toBeNull();
    expect(colorFor(undefined)).toBeNull();
  });

  it("labels statuses in words, because colour must never stand alone", () => {
    expect(statusLabel("lived")).toBe("Lived");
    expect(statusLabel("visited")).toBe("Visited");
    expect(statusLabel("want")).toBe("Want to go");
    expect(statusLabel(null)).toBe("Unmarked");
  });

  it("every status has a colour and a label", () => {
    for (const s of STATUSES) {
      expect(colorFor(s)).toMatch(/^#[0-9a-f]{6}$/);
      expect(statusLabel(s)).not.toBe("Unmarked");
    }
  });
});
