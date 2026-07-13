import { describe, it, expect } from "vitest";
import { createLocalAdapter } from "../src/adapters/local.js";

const fakeStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
};

describe("local adapter", () => {
  it("returns an empty doc when nothing is stored", async () => {
    const { doc } = await createLocalAdapter(fakeStorage()).load();
    expect(doc).toEqual({ version: 1, places: [] });
  });

  it("round-trips a doc", async () => {
    const storage = fakeStorage();
    const adapter = createLocalAdapter(storage);
    const doc = {
      version: 1,
      places: [{ id: "country:PRT", level: "country", name: "Portugal", status: "visited", updatedAt: "2026-01-01T00:00:00Z" }],
    };
    await adapter.save(doc, null);
    const { doc: loaded } = await adapter.load();
    expect(loaded).toEqual(doc);
  });

  it("survives corrupt JSON rather than throwing", async () => {
    const storage = fakeStorage();
    storage.setItem("travel-tracker/places", "{not json");
    const { doc } = await createLocalAdapter(storage).load();
    expect(doc).toEqual({ version: 1, places: [] });
  });

  it("never reports a conflict", async () => {
    const adapter = createLocalAdapter(fakeStorage());
    await expect(adapter.save({ version: 1, places: [] }, "anything")).resolves.toBeDefined();
  });
});
