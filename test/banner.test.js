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

  // Minor bug fix: main.js's runFlush() sets `pending = true` AND
  // `error = true` in the very same catch block when a flush fails for a
  // reason other than a bad token (the edit really is still unflushed
  // either way) - so this combination is the ACTUAL state a failed,
  // not-currently-retrying flush leaves behind, not a hypothetical one.
  // With the old pending-before-error ordering this rendered as "Unsynced
  // changes — saving…" forever: dishonestly implying a save was in
  // progress when nothing was being retried and nothing was scheduled to.
  // It must render as "error" instead, so the message matches reality.
  it("MINOR FIX: renders 'error', not 'pending', when a failed flush leaves both flags set", () => {
    const result = bannerState({ ...base, pending: true, error: true, syncing: false });
    expect(result.state).toBe("error");
    expect(result.message).not.toMatch(/saving/i);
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

  // FIX for the vacuous test this replaces: the original asserted every
  // message doesn't match /ghp_|github_pat_/ against a fixed, hand-written
  // set of hardcoded strings none of which was ever going to contain that
  // pattern — bannerState() never receives a token in the first place, so
  // that version could never fail regardless of what the implementation
  // did. `lastLoadSource` is the one string-typed, technically
  // caller-supplied field this function accepts (main.js only ever sets it
  // to "remote"/"local"/null, but nothing here enforces that), so this
  // drives an attacker/bug-shaped value straight through it and asserts the
  // message is still one of the fixed strings, never an echo of the input —
  // a regression like ``message: `Last synced via ${lastLoadSource}`` `` in
  // the fallback branch would make this fail.
  it("never echoes lastLoadSource (the one caller-supplied string this function accepts) into the message, even if it holds a token-shaped value", () => {
    const result = bannerState({ ...base, lastLoadSource: "ghp_super_secret_token_value" });
    expect(result.message).not.toContain("ghp_super_secret_token_value");
    expect(result).toMatchObject({
      state: "remote-down",
      message: "Sync unavailable right now — showing the last saved copy on this device",
    });
  });
});
