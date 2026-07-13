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

export function createList({ el, store, onSelect }) {
  const filters = { level: "", status: "", query: "" };

  function render() {
    const matches = filterPlaces(store.getAll(), filters);
    const groups = LEVELS.map((level) => ({
      level,
      items: matches.filter((p) => p.level === level),
    })).filter((g) => g.items.length > 0);

    const levelOptions = LEVELS.map(
      (l) => `<option value="${escapeHtml(l)}"${filters.level === l ? " selected" : ""}>${escapeHtml(l)}</option>`
    ).join("");
    const statusOptions = STATUSES.map(
      (s) =>
        `<option value="${escapeHtml(s)}"${filters.status === s ? " selected" : ""}>${escapeHtml(statusLabel(s))}</option>`
    ).join("");

    // Every interpolated value below is either escaped (names, ids, the
    // free-text query echoed back into its own input) or drawn from a fixed
    // vocabulary (colorFor/statusLabel/LEVELS/STATUSES return constants).
    // Names and ids are attacker-shaped (Nominatim, Task 11 token in
    // localStorage) so escapeHtml() is mandatory, no exceptions.
    el.innerHTML = `
      <div class="list-filters">
        <input id="list-q" type="search" placeholder="Search your places…" value="${escapeHtml(filters.query)}" />
        <select id="list-level">
          <option value="">All levels</option>
          ${levelOptions}
        </select>
        <select id="list-status">
          <option value="">All statuses</option>
          ${statusOptions}
        </select>
      </div>
      <div class="list-count">${matches.length} place${matches.length === 1 ? "" : "s"}</div>
      ${groups
        .map(
          (g) => `
        <section>
          <h2>${escapeHtml(g.level)}s</h2>
          <ul>
            ${g.items
              .map(
                (p) => `
              <li data-id="${escapeHtml(p.id)}" tabindex="0" role="button">
                <i class="dot" style="background:${colorFor(p.status)}"></i>
                <span class="name">${escapeHtml(p.name)}</span>
                <span class="status">${escapeHtml(statusLabel(p.status))}</span>
              </li>`
              )
              .join("")}
          </ul>
        </section>`
        )
        .join("")}
    `;

    el.querySelector("#list-q").addEventListener("input", (e) => {
      filters.query = e.target.value;
      render();
    });
    el.querySelector("#list-level").addEventListener("change", (e) => {
      filters.level = e.target.value;
      render();
    });
    el.querySelector("#list-status").addEventListener("change", (e) => {
      filters.status = e.target.value;
      render();
    });

    el.querySelectorAll("li[data-id]").forEach((li) => {
      li.addEventListener("click", () => onSelect(store.get(li.dataset.id)));
    });
  }

  store.subscribe(render);
  render();
  return { refresh: render };
}
