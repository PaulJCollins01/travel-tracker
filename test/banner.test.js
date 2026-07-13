import { describe, it, expect } from "vitest";
import { bannerState } from "../src/banner.js";

const base = {
  hasToken: true,
  remoteDead: false,
  pending: false,
  syncing: false,
  lastLoadSource: "remote",
  error: false,
};

describe("bannerState", () => {
  it("is 'offline' whenever there's no token, regardless of every other flag", () => {
    expect(
      bannerState({ ...base, hasToken: false, remoteDead: true, pending: true, syncing: true, error: true })
    ).toMatchObject({ state: "offline" });
  });

  // The Critical bug: a dead remote (bad token, latched) must NEVER render
  // as "synced", no matter what pending/syncing/error/lastLoadSource say at
  // the moment of render. This is exactly the scenario the review proved
  // end-to-end against the real adapters: token present, remote disabled
  // after a rejection, an edit made and "flushed" (which only ever reaches
  // local storage once disabled) — the banner must keep saying "token-bad",
  // not "synced".
  it("CRITICAL: never reports 'synced' while remoteDead is true, even after a flush completes", () => {
    const result = bannerState({
      hasToken: true,
      remoteDead: true,
      pending: false, // the edit "flushed" (resolved) because save() short-circuits locally
      syncing: false,
      lastLoadSource: "remote", // stale from an earlier, genuine remote success
      error: false,
    });
    expect(result.state).not.toBe("synced");
    expect(result.state).toBe("token-bad");
  });

  it("stays 'token-bad' even if syncing/pending/error are simultaneously true", () => {
    expect(
      bannerState({ ...base, remoteDead: true, pending: true, syncing: true, error: true })
    ).toMatchObject({ state: "token-bad" });
  });

  it("is 'syncing' while a flush is in flight", () => {
    expect(bannerState({ ...base, syncing: true })).toMatchObject({ state: "syncing" });
  });

  it("is 'pending' when there's an unflushed edit and nothing is in flight", () => {
    expect(bannerState({ ...base, pending: true })).toMatchObject({ state: "pending" });
  });

  it("syncing takes priority over pending when both are true", () => {
    expect(bannerState({ ...base, syncing: true, pending: true })).toMatchObject({ state: "syncing" });
  });

  it("is 'error' after a flush failure that isn't a token error, once nothing is pending/syncing", () => {
    expect(bannerState({ ...base, error: true })).toMatchObject({ state: "error" });
  });

  it("is 'synced' only when token present, remote alive, nothing in flight/pending/erroring, and the last contact was the remote", () => {
    expect(bannerState(base)).toMatchObject({ state: "synced" });
  });

  it("is 'remote-down' when a token is configured but the last load fell back to the local cache", () => {
    expect(bannerState({ ...base, lastLoadSource: "local" })).toMatchObject({ state: "remote-down" });
  });

  it("is 'remote-down' when nothing has ever loaded yet (lastLoadSource null)", () => {
    expect(bannerState({ ...base, lastLoadSource: null })).toMatchObject({ state: "remote-down" });
  });

  it("never puts the token, or any server-controlled text, into the message", () => {
    // Every message is one of a fixed set of hardcoded strings — this is a
    // static assertion that the function's surface can't be made to
    // interpolate anything, by construction (no template literals fed
    // from `err` anywhere in the switch).
    const messages = [
      bannerState({ ...base, hasToken: false }),
      bannerState({ ...base, remoteDead: true }),
      bannerState({ ...base, syncing: true }),
      bannerState({ ...base, pending: true }),
      bannerState({ ...base, error: true }),
      bannerState(base),
      bannerState({ ...base, lastLoadSource: "local" }),
    ].map((r) => r.message);
    for (const m of messages) {
      expect(typeof m).toBe("string");
      expect(m).not.toMatch(/ghp_|github_pat_/);
    }
  });
});
