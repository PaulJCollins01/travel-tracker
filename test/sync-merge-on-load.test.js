import { describe, it, expect, vi } from "vitest";
import { createSyncAdapter } from "../src/sync.js";
import { createStore, mergePlaces } from "../src/store.js";
import { createLocalAdapter } from "../src/adapters/local.js";
import { createGithubAdapter } from "../src/adapters/github.js";
import { bannerState } from "../src/banner.js";

const place = (id, status, updatedAt) => ({
  id, level: "country", name: id, status, updatedAt,
});

// createLocalAdapter defaults to window.localStorage, which does not exist in
// the Node test environment — always inject storage.
const fakeStorage = () => {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
  };
};

// A fake in-memory GitHub server, driving the REAL createGithubAdapter (via
// its fetchFn injection point) rather than stubbing github.js's methods
// directly — so this test also proves the fix survives real encode/decode
// and real sha/conflict semantics, not just a mocked adapter shape.
function fakeGithubServer() {
  let content = null; // { doc, sha } | null (no file yet)
  let shaCounter = 0;
  let online = true;
  const puts = [];
  const fetchFn = vi.fn(async (url, init) => {
    if (!online) throw new Error("network error: offline");
    if (init?.method === "PUT") {
      const body = JSON.parse(init.body);
      const sentSha = body.sha ?? null;
      if ((content?.sha ?? null) !== sentSha) {
        return { ok: false, status: 409 };
      }
      const decoded = JSON.parse(
        Buffer.from(body.content, "base64").toString("utf8")
      );
      shaCounter++;
      const newSha = `sha${shaCounter}`;
      content = { doc: decoded, sha: newSha };
      puts.push(decoded);
      return { ok: true, status: 200, json: async () => ({ content: { sha: newSha } }) };
    }
    if (!content) return { ok: false, status: 404 };
    return {
      ok: true,
      status: 200,
      json: async () => ({
        content: Buffer.from(JSON.stringify(content.doc), "utf8").toString("base64"),
        sha: content.sha,
      }),
    };
  });
  return {
    fetchFn,
    puts,
    setOnline: (v) => { online = v; },
    serverPlaces: () => content?.doc?.places ?? [],
  };
}

describe("CRITICAL — offline edit must survive a reopen, not be destroyed by load()", () => {
  it("A -> D repro: an offline edit is merged, kept in memory/cache, and pushed to GitHub on reconnect", async () => {
    const server = fakeGithubServer();
    const sharedStorage = fakeStorage();

    // --- A. load online -------------------------------------------------
    const local1 = createLocalAdapter(sharedStorage);
    const remote1 = createGithubAdapter({
      owner: "o", repo: "r", path: "places.json", token: "ghp_test", fetchFn: server.fetchFn,
    });
    const sync1 = createSyncAdapter({ local: local1, remote: remote1 });
    const store1 = createStore(sync1);

    await store1.load();
    store1.setStatus({ id: "country:FRA", level: "country", name: "France" }, "visited");
    await store1.flush();

    expect(server.serverPlaces().map((p) => p.id)).toEqual(["country:FRA"]);

    // --- B. offline edit ESP --------------------------------------------
    server.setOnline(false);
    store1.setStatus({ id: "country:ESP", level: "country", name: "Spain" }, "want");
    await expect(store1.flush()).rejects.toThrow();

    // Cache must already hold both, even though the remote never got ESP —
    // local-first save() writes to localStorage before the network is touched.
    const cachedAfterB = JSON.parse(sharedStorage.getItem("travel-tracker/places"));
    expect(cachedAfterB.places.map((p) => p.id).sort()).toEqual(["country:ESP", "country:FRA"]);
    expect(server.serverPlaces().map((p) => p.id)).toEqual(["country:FRA"]); // remote PUTs for ESP: 0

    // --- C. pagehide (tab closes) ----------------------------------------
    // Nothing more happens in this session; store1/sync1 are simply dropped,
    // simulating the tab closing with the edit unflushed.

    // --- D. reopen, wifi back --------------------------------------------
    server.setOnline(true);
    const local2 = createLocalAdapter(sharedStorage); // same underlying storage: "same browser"
    const remote2 = createGithubAdapter({
      owner: "o", repo: "r", path: "places.json", token: "ghp_test", fetchFn: server.fetchFn,
    });
    const sync2 = createSyncAdapter({ local: local2, remote: remote2 });
    const store2 = createStore(sync2);

    await store2.load();

    // In memory: Spain must NOT have been destroyed.
    const idsInMemory = store2.getAll().map((p) => p.id).sort();
    expect(idsInMemory).toEqual(["country:ESP", "country:FRA"]);
    expect(store2.get("country:ESP").status).toBe("want");

    // In the cache: same.
    const cachedAfterD = JSON.parse(sharedStorage.getItem("travel-tracker/places"));
    expect(cachedAfterD.places.map((p) => p.id).sort()).toEqual(["country:ESP", "country:FRA"]);

    // On the server: the merged edit must have actually been pushed, not just
    // sit in memory. This is the exact assertion the original bug fails:
    // "remote PUTs ever made: 0".
    expect(server.puts.length).toBeGreaterThan(0);
    const serverIds = server.serverPlaces().map((p) => p.id).sort();
    expect(serverIds).toEqual(["country:ESP", "country:FRA"]);

    // The banner is now allowed to say "synced" — and this time it would be
    // telling the truth, because the data really did reach GitHub.
    const state = bannerState({
      hasToken: true,
      remoteDead: false,
      pending: Boolean(sync2.needsFlush?.()),
      syncing: false,
      error: false,
      lastLoadSource: sync2.getLastLoadSource(),
    });
    expect(state.state).toBe("synced");
  });
});

describe("merge-on-load must not over-claim 'synced' when the push-back fails", () => {
  it("keeps the merged edit in memory/cache and flags it unflushed when remote.save fails during the load-time push", async () => {
    const local = createLocalAdapter(fakeStorage());
    // Local cache already holds an edit the remote doesn't have.
    await local.save(
      { version: 1, places: [place("country:ESP", "want", "2026-07-12T00:00:00Z")] },
      null
    );

    const remote = {
      load: vi.fn(async () => ({ doc: { version: 1, places: [] }, revision: "r1" })),
      save: vi.fn(async () => { throw new Error("network blip"); }),
    };

    const sync = createSyncAdapter({ local, remote });
    const { doc, revision } = await sync.load();

    // The edit must survive in the returned doc (and therefore in memory)...
    expect(doc.places.map((p) => p.id)).toEqual(["country:ESP"]);
    // ...but the revision must still be the remote's, so the next real save
    // doesn't send a stale/mismatched sha.
    expect(revision).toBe("r1");

    // ...and the adapter must say the push didn't happen, so the banner
    // never claims "synced" for it.
    expect(sync.needsFlush()).toBe(true);
    const state = bannerState({
      hasToken: true,
      remoteDead: false,
      pending: true, // main.js sets this from needsFlush()
      syncing: false,
      error: false,
      lastLoadSource: sync.getLastLoadSource(),
    });
    expect(state.state).not.toBe("synced");
  });

  it("does not swallow a bad/expired token surfaced during the load-time push-back", async () => {
    const local = createLocalAdapter(fakeStorage());
    await local.save(
      { version: 1, places: [place("country:ESP", "want", "2026-07-12T00:00:00Z")] },
      null
    );
    const remote = {
      load: vi.fn(async () => ({ doc: { version: 1, places: [] }, revision: "r1" })),
      save: vi.fn(async () => { throw new Error("GitHub rejected the token. Check it hasn't expired."); }),
    };
    const sync = createSyncAdapter({ local, remote });
    await expect(sync.load()).rejects.toThrow(/rejected the token/i);
  });
});

describe("merging on load must not resurrect a tombstone (pinned at the sync layer)", () => {
  it("keeps a place cleared locally (and not yet pushed) cleared, and pushes the tombstone to the remote", async () => {
    const local = {
      load: vi.fn(async () => ({
        doc: { version: 1, places: [place("country:ESP", null, "2026-01-05T00:00:00Z")] },
        revision: null,
      })),
      save: vi.fn(async () => null),
    };
    const remote = {
      load: vi.fn(async () => ({
        doc: { version: 1, places: [place("country:ESP", "visited", "2026-01-01T00:00:00Z")] },
        revision: "r1",
      })),
      save: vi.fn(async (doc) => "r2"),
    };

    const sync = createSyncAdapter({ local, remote });
    const { doc, revision } = await sync.load();

    expect(doc.places[0].status).toBeNull(); // not resurrected
    expect(revision).toBe("r2"); // pushed successfully -> new sha
    expect(remote.save).toHaveBeenCalled();
    const pushedDoc = remote.save.mock.calls[0][0];
    expect(pushedDoc.places[0].status).toBeNull();
    expect(sync.needsFlush()).toBe(false);
  });

  it("lets a newer remote tombstone win over a stale local copy that still shows the place marked, without an unnecessary push", async () => {
    const local = {
      load: vi.fn(async () => ({
        doc: { version: 1, places: [place("country:ESP", "visited", "2026-01-01T00:00:00Z")] },
        revision: null,
      })),
      save: vi.fn(async () => null),
    };
    const remote = {
      load: vi.fn(async () => ({
        doc: { version: 1, places: [place("country:ESP", null, "2026-01-05T00:00:00Z")] },
        revision: "r1",
      })),
      save: vi.fn(async () => "r2"),
    };

    const sync = createSyncAdapter({ local, remote });
    const { doc } = await sync.load();

    expect(doc.places[0].status).toBeNull(); // remote's tombstone wins, not resurrected
    expect(remote.save).not.toHaveBeenCalled(); // nothing the remote didn't already have
    expect(sync.needsFlush()).toBe(false);
  });
});
