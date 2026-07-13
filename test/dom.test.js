import { describe, it, expect } from "vitest";
import { escapeHtml } from "../src/dom.js";

describe("escapeHtml", () => {
  it("neutralises a script tag hidden in a place name", () => {
    expect(escapeHtml(`<img src=x onerror="steal(localStorage)">`))
      .toBe("&lt;img src=x onerror=&quot;steal(localStorage)&quot;&gt;");
  });

  it("escapes every dangerous character", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });

  it("leaves ordinary place names untouched", () => {
    expect(escapeHtml("Belém Tower")).toBe("Belém Tower");
    expect(escapeHtml("Saint-Étienne")).toBe("Saint-Étienne");
  });

  it("handles non-strings without throwing", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
  });
});
