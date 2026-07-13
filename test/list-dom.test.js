// @vitest-environment jsdom
//
// The only DOM-level test for createList. Everything else in list.test.js
// exercises the pure filterPlaces()/groupLabel() helpers, which is why the
// focus-stealing bug (Task 9 IMPORTANT 1) and the escaping guarantee were
// both unverified by tests before this file existed — neither is visible
// from a pure-function test.
import { describe, it, expect, vi, afterEach } from "vitest";
import { createList } from "../src/list.js";

// Tests that need document.activeElement (focus tracking) attach `el` to
// document.body, since jsdom only tracks focus for connected elements. Left
// unremoved, those elements accumulate across tests and produce duplicate
// id="list-q" elements in the same document — which trips a jsdom/nwsapi
// optimization for `#id` selectors (it consults document-wide id lookup
// before checking subtree containment), causing querySelector("#list-q")
// to spuriously return null for a later, unrelated `el`. Clearing the body
// after each test avoids that cross-test contamination.
afterEach(() => {
  document.body.innerHTML = "";
});

function makeStore(initialPlaces) {
  const places = new Map(initialPlaces.map((p) => [p.id, p]));
  const listeners = new Set();
  return {
    getAll: () => [...places.values()],
    get: (id) => places.get(id) ?? null,
    subscribe: (fn) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    setStatus(input, status) {
      const existing = places.get(input.id);
      places.set(input.id, { ...existing, ...input, status, updatedAt: new Date().toISOString() });
      listeners.forEach((fn) => fn());
    },
  };
}

const portugal = {
  id: "country:PRT",
  level: "country",
  name: "Portugal",
  status: "visited",
  updatedAt: "2026-01-01T00:00:00Z",
};
const spain = {
  id: "country:ESP",
  level: "country",
  name: "Spain",
  status: "want",
  updatedAt: "2026-01-01T00:00:00Z",
};

describe("createList (DOM)", () => {
  it("renders a place's status as text, not colour alone", () => {
    const el = document.createElement("div");
    const store = makeStore([portugal]);
    createList({ el, store, onSelect: () => {} });

    const statusEl = el.querySelector("li .status");
    expect(statusEl.textContent).toBe("Visited");
    expect(el.textContent).toContain("Visited");
  });

  it("escapes a hostile place name instead of creating a live element", () => {
    const el = document.createElement("div");
    const hostile = "<img src=x onerror=alert(1)>";
    const store = makeStore([{ ...portugal, id: "city:1", level: "city", name: hostile }]);
    createList({ el, store, onSelect: () => {} });

    // No live <img> was created anywhere in the rendered output.
    expect(el.querySelector("img")).toBeNull();
    // The hostile string shows up only as inert text.
    expect(el.querySelector(".name").textContent).toBe(hostile);
    expect(el.querySelector("li").innerHTML).not.toContain("<img");
  });

  it("does not destroy or blur the search input while typing", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const store = makeStore([portugal, spain]);
    createList({ el, store, onSelect: () => {} });

    const input = el.querySelector("#list-q");
    input.focus();
    expect(document.activeElement).toBe(input);

    input.value = "p";
    input.dispatchEvent(new Event("input", { bubbles: true }));

    // Same node (not destroyed/recreated) and still focused.
    expect(el.querySelector("#list-q")).toBe(input);
    expect(document.activeElement).toBe(input);
  });

  it("does not steal focus when a re-render is triggered by an unrelated store change", () => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const store = makeStore([portugal]);
    createList({ el, store, onSelect: () => {} });

    const input = el.querySelector("#list-q");
    input.focus();

    // e.g. marking a country on the map while the search box is focused.
    store.setStatus({ id: "country:FRA", level: "country", name: "France" }, "want");

    expect(el.querySelector("#list-q")).toBe(input);
    expect(document.activeElement).toBe(input);
  });

  it("activates a row on Enter and Space for keyboard users", () => {
    const el = document.createElement("div");
    const onSelect = vi.fn();
    const store = makeStore([portugal]);
    createList({ el, store, onSelect });

    const li = el.querySelector("li[data-id]");
    li.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    li.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }));

    expect(onSelect).toHaveBeenCalledTimes(2);
    expect(onSelect).toHaveBeenCalledWith(portugal);
  });
});
