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

  it("raises ConflictError on a 422 sha-missing response (first-write race)", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: false, status: 422,
      json: async () => ({ message: 'Invalid request.\n\n"sha" wasn\'t supplied.' }),
    }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.save({ version: 1, places: [] }, null)).rejects.toMatchObject({
      name: "ConflictError",
    });
  });

  it("does not treat every 422 as a conflict when the body doesn't mention sha", async () => {
    // A revision IS present here: a sha-less PUT (revision null) is now always
    // treated as a conflict (see the "unreadable/sha-less 422" test below), so
    // this case - an unrelated validation error while we DID send a sha - is
    // the one that should still surface as a plain failure.
    const fetchFn = vi.fn(async () => ({
      ok: false, status: 422,
      json: async () => ({ message: "Some other validation error." }),
    }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.save({ version: 1, places: [] }, "current-sha")).rejects.not.toMatchObject({
      name: "ConflictError",
    });
  });

  it("does not treat a 422 mentioning an unrelated word containing 'sha' (Shanghai) as a conflict", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: false, status: 422,
      json: async () => ({ message: "Validation failed: Shanghai is not a valid value" }),
    }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.save({ version: 1, places: [] }, "current-sha")).rejects.not.toMatchObject({
      name: "ConflictError",
    });
  });

  it("raises ConflictError on a 422 with an unparseable body, even off the first-write race (unreadable body implies a stale/sha-less write)", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: false, status: 422,
      json: async () => { throw new Error("not json (e.g. a proxy's HTML error page)"); },
    }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.save({ version: 1, places: [] }, null)).rejects.toMatchObject({
      name: "ConflictError",
    });
  });

  it("throws a clear, actionable error when the Contents API reports a file too large to return (encoding: none)", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true, status: 200,
      json: async () => ({ content: "", encoding: "none", size: 1_500_000, sha: "big-sha" }),
    }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.load()).rejects.toThrow(/too large|1 ?MB/i);
  });

  it("treats a 422 with an unparseable (non-JSON) body as a plain failure, not a crash", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: false, status: 422,
      json: async () => { throw new Error("not json"); },
    }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.save({ version: 1, places: [] }, null)).rejects.toThrow();
  });

  it("end-to-end: the store merges and retries through a real first-write-race 422, instead of throwing", async () => {
    const doc = { version: 1, places: [{ id: "a", status: "visited", updatedAt: "2026-01-01T00:00:00.000Z" }] };
    let putCount = 0;
    const fetchFn = vi.fn(async (url, init) => {
      if (init?.method === "PUT") {
        putCount++;
        if (putCount === 1) {
          return {
            ok: false, status: 422,
            json: async () => ({ message: 'Invalid request.\n\n"sha" wasn\'t supplied.' }),
          };
        }
        return { ok: true, status: 200, json: async () => ({ content: { sha: "sha-after-merge" } }) };
      }
      // GET: first load() (before store.setStatus) 404s (empty remote); the
      // conflict-retry load() inside flush() returns the "remote" doc that
      // raced ahead of us.
      return {
        ok: true, status: 200,
        json: async () => ({ content: b64(JSON.stringify(doc)), sha: "remote-sha" }),
      };
    });

    const { createStore } = await import("../src/store.js");
    const adapter = createGithubAdapter(opts(fetchFn));
    const store = createStore(adapter);
    await store.load();
    store.setStatus({ id: "b", status: "visited" }, "visited");
    await store.flush();

    expect(putCount).toBe(2);
    const ids = store.getAll().map((p) => p.id).sort();
    expect(ids).toEqual(["a", "b"]);
  });

  it("uses a configurable branch (default main) for both load's ref and save's body", async () => {
    let getUrl;
    let putBody;
    const fetchFn = vi.fn(async (url, init) => {
      if (init?.method === "PUT") {
        putBody = JSON.parse(init.body);
        return { ok: true, status: 200, json: async () => ({ content: { sha: "s1" } }) };
      }
      getUrl = url;
      return { ok: false, status: 404 };
    });

    const adapter = createGithubAdapter({
      owner: "PaulJCollins01", repo: "travel-tracker-data",
      path: "places.json", token: "ghp_test", branch: "trunk", fetchFn,
    });
    await adapter.load();
    await adapter.save({ version: 1, places: [] }, null);

    expect(getUrl).toContain("ref=trunk");
    expect(putBody.branch).toBe("trunk");
  });

  it("defaults the branch to main when not configured", async () => {
    let getUrl;
    let putBody;
    const fetchFn = vi.fn(async (url, init) => {
      if (init?.method === "PUT") {
        putBody = JSON.parse(init.body);
        return { ok: true, status: 200, json: async () => ({ content: { sha: "s1" } }) };
      }
      getUrl = url;
      return { ok: false, status: 404 };
    });

    const adapter = createGithubAdapter(opts(fetchFn));
    await adapter.load();
    await adapter.save({ version: 1, places: [] }, null);

    expect(getUrl).toContain("ref=main");
    expect(putBody.branch).toBe("main");
  });

  it("encodes and round-trips a large doc (~2000 places, past the old btoa-spread call-stack ceiling)", async () => {
    const places = [];
    for (let i = 0; i < 2000; i++) {
      places.push({
        id: `p${i}`,
        name: i === 500 ? "Belém" : `Place ${i}`,
        status: "visited",
        updatedAt: "2026-01-01T00:00:00.000Z",
      });
    }
    const doc = { version: 1, places };
    let sentBody;
    const fetchFn = vi.fn(async (url, init) => {
      if (init?.method === "PUT") {
        sentBody = JSON.parse(init.body);
        return { ok: true, status: 200, json: async () => ({ content: { sha: "sha-big" } }) };
      }
      return { ok: true, status: 200, json: async () => ({ content: sentBody.content, sha: "sha-big" }) };
    });

    const adapter = createGithubAdapter(opts(fetchFn));
    await adapter.save(doc, null);
    const { doc: loaded } = await adapter.load();
    expect(loaded).toEqual(doc);
  });

  it("treats a 201 (first-ever create) as success and returns its sha", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true, status: 201, json: async () => ({ content: { sha: "created-sha" } }),
    }));
    const adapter = createGithubAdapter(opts(fetchFn));
    const revision = await adapter.save({ version: 1, places: [] }, null);
    expect(revision).toBe("created-sha");
  });

  it("distinguishes rate limiting (403 with rate-limit signal) from a bad token, and does not retry it as a conflict", async () => {
    const fetchFn = vi.fn(async () => ({
      ok: false, status: 403,
      headers: { get: (name) => (name.toLowerCase() === "x-ratelimit-remaining" ? "0" : null) },
      json: async () => ({ message: "API rate limit exceeded for installation." }),
    }));
    const adapter = createGithubAdapter(opts(fetchFn));
    let err;
    try {
      await adapter.load();
    } catch (e) {
      err = e;
    }
    expect(err).toBeTruthy();
    expect(err.name).not.toBe("ConflictError");
    expect(err.message).toMatch(/rate limit/i);
  });

  it("still reports a bad/expired token on a plain 401", async () => {
    const fetchFn = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ message: "Bad credentials" }) }));
    const adapter = createGithubAdapter(opts(fetchFn));
    await expect(adapter.load()).rejects.toThrow(/token/i);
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
