import { describe, it, expect } from "vitest";
import { styleForStatus } from "../src/map.js";

describe("styleForStatus", () => {
  it("fills a marked place in its status colour with a solid stroke", () => {
    const s = styleForStatus("visited");
    expect(s.fillColor).toBe("#1baf7a");
    expect(s.color).toBe("#1baf7a");
    expect(s.fillOpacity).toBeGreaterThan(0.4);
    expect(s.opacity).toBe(1);
  });

  it("leaves unmarked places unfilled with only a hairline boundary", () => {
    const s = styleForStatus(null);
    expect(s.fillOpacity).toBe(0);
    expect(s.color).toBe("#898781");
  });
});
