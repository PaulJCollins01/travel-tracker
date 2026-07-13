import { describe, it, expect, vi } from "vitest";
import { createGithubAdapter } from "../src/adapters/github.js";

const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const opts = (fetchFn) => ({
  owner: "PaulJCollins01", repo: "travel-tracker-data",
  path: "places.json", token: "ghp_test", fetchFn,
});

describe("github adapter", () => {
  it("loads and decodes the file, keeping the sha as the revision", async () => {
    const doc = { version: 1, places: [] };
    const fetchFn = vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ content: b64(JSON.stringify(doc)), sha: "abc123" }),
    }));

    const { doc: loaded, revision } = await createGithubAdapter(opts(fetchFn)).load();
    expect(loaded).toEqual(doc);
    expect(revision).toBe("abc123");
  });

  it("treats a missing file as an empty doc, not an error", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 404 }));
    const { doc, revision } = await createGithubAdapter(opts(fetchFn)).load();
    expect(doc).toEqual({ version: 1, places: [] });
    expect(revision).toBeNull();
  });

  it("sends the token and the sha when saving", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true, status: 200, json: async () => ({ content: { sha: "def456" } }),
    }));
    const revision = await createGithubAdapter(opts(fetchFn)).save({ version: 1, places: [] }, "abc123");

    const [url, init] = fetchFn.mock.calls[0];
    expect(url).toContain("/repos/PaulJCollins01/travel-tracker-data/contents/places.json");
    expect(init.headers.Authorization).toBe("Bearer ghp_test");
    expect(JSON.parse(init.body).sha).toBe("abc123");
    expect(revision).toBe("def456");
  });

  it("raises ConflictError on a stale sha so the store can merge and retry", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 409 }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.save({ version: 1, places: [] }, "stale")).rejects.toMatchObject({
      name: "ConflictError",
    });
  });

  it("raises ConflictError on a failed precondition (412) too", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 412 }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.save({ version: 1, places: [] }, "stale")).rejects.toMatchObject({
      name: "ConflictError",
    });
  });

  it("raises a clear error on a bad token", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 401 }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.load()).rejects.toThrow(/token/i);
  });

  it("round-trips non-ASCII place names (e.g. Belém Tower) through encode/decode unchanged", async () => {
    const doc = { version: 1, places: [{ id: "1", name: "Belém Tower", city: "Évora" }] };
    let sentBody;
    const fetchFn = vi.fn(async (url, init) => {
      if (init?.method === "PUT") {
        sentBody = JSON.parse(init.body);
        return { ok: true, status: 200, json: async () => ({ content: { sha: "sha1" } }) };
      }
      return {
        ok: true, status: 200,
        json: async () => ({ content: sentBody.content, sha: "sha1" }),
      };
    });

    const adapter = createGithubAdapter(opts(fetchFn));
    await adapter.save(doc, null);
    const { doc: loaded } = await adapter.load();
    expect(loaded).toEqual(doc);
  });

  it("never includes the token in a thrown error's message", async () => {
    const token = "ghp_super_secret_token_value";
    const fetchFn = vi.fn(async () => ({ ok: false, status: 401 }));
    const adapter = createGithubAdapter({
      owner: "PaulJCollins01", repo: "travel-tracker-data",
      path: "places.json", token, fetchFn,
    });
    try {
      await adapter.load();
      throw new Error("expected load() to throw");
    } catch (err) {
      expect(err.message).not.toContain(token);
    }
  });
});
