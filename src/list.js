import { statusLabel, colorFor, LEVELS, STATUSES } from "./colors.js";
import { escapeHtml } from "./dom.js";

// This is the text alternative the palette's accessibility review requires:
// the map's translucent fills fall below 3:1 contrast on their own, so every
// place's status must also be stated in words somewhere reachable. Every row
// below renders `${name} — ${statusLabel}` as text; the coloured dot is a
// supplement, never the only signal.
export function filterPlaces(places, { level, status, query } = {}) {
  const q = (query ?? "").trim().toLowerCase();
  return places
    .filter((p) => p.status !== null && p.status !== undefined) // tombstones are not places
    .filter((p) => (level ? p.level === level : true))
    .filter((p) => (status ? p.status === status : true))
    .filter((p) => (q ? p.name.toLowerCase().includes(q) : true))
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Group headings use real English plurals, not a naive `${level}s` (which
// produced "countrys" and "citys"). LEVELS is a closed, fixed vocabulary —
// not attacker-shaped data — so a constant lookup is both the simplest fix
// and needs no escapeHtml() call at the use site.
const GROUP_LABELS = {
  country: "Countries",
  region: "Regions",
  city: "Cities",
  attraction: "Attractions",
};
export function groupLabel(level) {
  return GROUP_LABELS[level] ?? level;
}

export function createList({ el, store, onSelect }) {
  const filters = { level: "", status: "", query: "" };

  // The filter bar (search input + two selects) is built exactly once here.
  // The previous version rebuilt this whole chunk via `el.innerHTML = ...`
  // inside render(), which runs on every keystroke in #list-q (its own
  // `input` listener calls render()) and on every store change. Replacing
  // the input's outerHTML on every keystroke destroys and recreates the
  // element, so the browser drops focus after each character — the user has
  // to re-click the box before typing the next letter, making "searchable"
  // unusable. Splitting "static chrome" from "the part that actually
  // changes" (the results list) removes the churn at its root instead of
  // working around it with a save/restore-selection dance; it's also just
  // less DOM work per keystroke.
  //
  // Filters are chip rows (buttons with aria-pressed) rather than <select>s:
  // one tap instead of two, and each chip shows how many places it matches.
  // LEVELS/STATUSES are a fixed vocabulary (not attacker-shaped data), but
  // escapeHtml() is used anyway per the security note below, at zero cost.
  const chip = (group, value, label, color) =>
    `<button type="button" class="chip" data-group="${group}" data-value="${escapeHtml(value)}" ` +
    `aria-pressed="${value === ""}"${color ? ` style="--c:${color}"` : ""}>` +
    `${color ? "<i></i>" : ""}${escapeHtml(label)} <span class="n"></span></button>`;
  const statusChips = [chip("status", "", "All")]
    .concat(STATUSES.map((s) => chip("status", s, statusLabel(s), colorFor(s))))
    .join("");
  const levelChips = [chip("level", "", "All levels")]
    .concat(LEVELS.map((l) => chip("level", l, groupLabel(l))))
    .join("");

  el.innerHTML = `
    <div class="list-filters">
      <input id="list-q" type="search" placeholder="Filter your places…" aria-label="Filter your places" />
      <div class="chips" role="group" aria-label="Filter by status">${statusChips}</div>
      <div class="chips" role="group" aria-label="Filter by level">${levelChips}</div>
    </div>
    <div class="list-count"></div>
    <div class="list-results"></div>
  `;

  const qInput = el.querySelector("#list-q");
  const chips = [...el.querySelectorAll(".chip")];
  const countEl = el.querySelector(".list-count");
  const resultsEl = el.querySelector(".list-results");

  function activate(id) {
    onSelect(store.get(id));
  }

  // Only this — the grouped results — is rebuilt on every keystroke/store
  // change. It never contains #list-q, so a re-render (whether from typing,
  // a filter change, or an unrelated store update such as marking a country
  // on the map while the search box is focused) can never blur or destroy
  // the input the user is typing into.
  function renderResults() {
    const matches = filterPlaces(store.getAll(), filters);
    const groups = LEVELS.map((level) => ({
      level,
      items: matches.filter((p) => p.level === level),
    })).filter((g) => g.items.length > 0);

    countEl.textContent = `${matches.length} place${matches.length === 1 ? "" : "s"}`;

    // Chip counts: how many places each chip would show, given the *other*
    // filters — so the numbers always predict what a tap will produce.
    for (const c of chips) {
      const n = filterPlaces(store.getAll(), { ...filters, [c.dataset.group]: c.dataset.value }).length;
      c.querySelector(".n").textContent = String(n);
      c.setAttribute("aria-pressed", String(filters[c.dataset.group] === c.dataset.value));
    }

    if (matches.length === 0) {
      const anyMarked = filterPlaces(store.getAll(), {}).length > 0;
      resultsEl.innerHTML = anyMarked
        ? `<div class="empty"><strong>No matches</strong>Try a different filter.</div>`
        : `<div class="empty"><strong>No places yet</strong>Click a country on the map, or search above to add a city.</div>`;
      return;
    }

    // Every interpolated value below is either escaped (names, ids) or drawn
    // from a fixed vocabulary (colorFor/statusLabel/groupLabel return
    // constants). Names and ids are attacker-shaped (Nominatim, and a
    // GitHub token lives in this page's localStorage) so escapeHtml() here
    // is mandatory, no exceptions.
    resultsEl.innerHTML = groups
      .map(
        (g) => `
        <section>
          <h2><span>${groupLabel(g.level)}</span><span>${g.items.length}</span></h2>
          <ul>
            ${g.items
              .map(
                (p) => `
              <li data-id="${escapeHtml(p.id)}" tabindex="0" role="button">
                <i class="dot" style="background:${colorFor(p.status)}"></i>
                <span class="name">${escapeHtml(p.name)}</span>
                <span class="status" style="--c:${colorFor(p.status)}">${escapeHtml(statusLabel(p.status))}</span>
                <svg class="icon chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
              </li>`
              )
              .join("")}
          </ul>
        </section>`
      )
      .join("");

    resultsEl.querySelectorAll("li[data-id]").forEach((li) => {
      li.addEventListener("click", () => activate(li.dataset.id));
      // Rows are focusable (tabindex="0", role="button") but a click
      // listener alone leaves a keyboard user able to focus a row and
      // unable to do anything with it. This view exists specifically to
      // satisfy an accessibility requirement, so Enter/Space activation
      // (the standard behaviour native <button>s get for free) matters here
      // more than usual.
      li.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " " || e.key === "Spacebar") {
          e.preventDefault();
          activate(li.dataset.id);
        }
      });
    });
  }

  qInput.addEventListener("input", (e) => {
    filters.query = e.target.value;
    renderResults();
  });
  for (const c of chips) {
    c.addEventListener("click", () => {
      filters[c.dataset.group] = c.dataset.value;
      renderResults();
    });
  }

  store.subscribe(renderResults);
  renderResults();
  // Lets the overview's stat tiles open the list pre-filtered.
  function setFilters(next) {
    Object.assign(filters, { level: "", status: "", query: "" }, next);
    qInput.value = filters.query;
    renderResults();
  }

  return { refresh: renderResults, setFilters };
}
