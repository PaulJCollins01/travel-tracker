import { colorFor, statusesFor, statusLabel } from "./colors.js";
import { escapeHtml } from "./dom.js";

const UNMARKED_STROKE = "#898781";

export function styleForStatus(status) {
  const color = colorFor(status);
  if (!color) {
    return { fillOpacity: 0, color: UNMARKED_STROKE, weight: 0.5, opacity: 0.6 };
  }
  // Full-opacity stroke keeps the boundary crisp against busy map tiles, where
  // the translucent fill alone falls below 3:1 contrast.
  return { fillColor: color, fillOpacity: 0.6, color, weight: 1.5, opacity: 1 };
}

function popupHtml(place, level) {
  const buttons = statusesFor(level)
    .map((s) => `<button data-status="${s}">${statusLabel(s)}</button>`)
    .join("");
  // escapeHtml is mandatory: place.name may come from Nominatim.
  return `
    <div class="popup">
      <strong>${escapeHtml(place.name)}</strong>
      <div class="popup-status">${statusLabel(place.status ?? null)}</div>
      <div class="popup-actions">${buttons}
        <button data-status="" class="clear">Clear</button>
      </div>
    </div>`;
}

export const countryIdOf = (f) => `country:${f.properties.adm0_a3}`;

export function createMap({ el, store }) {
  const map = L.map(el).setView([30, 0], 2);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  // Shared by the country and region layers — they differ only in id and level,
  // and duplicating this would let the two drift apart.
  function openAreaPopup(layer, id, level, name) {
    const place = store.get(id) ?? { status: null };
    const popup = L.popup()
      .setLatLng(layer.getBounds().getCenter())
      .setContent(popupHtml({ name, status: place.status ?? null }, level))
      .openOn(map);

    popup.getElement().querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        store.setStatus({ id, level, name }, btn.dataset.status || null);
        map.closePopup();
      });
    });
  }

  const countryLayer = L.geoJSON(null, {
    style: (f) => styleForStatus(store.get(countryIdOf(f))?.status ?? null),
    onEachFeature: (f, layer) =>
      layer.on("click", () =>
        openAreaPopup(layer, countryIdOf(f), "country", f.properties.name)
      ),
  }).addTo(map);

  async function loadCountries() {
    const res = await fetch("./data/countries.geojson");
    if (!res.ok) throw new Error(`countries.geojson: ${res.status}`);
    countryLayer.addData(await res.json());
  }

  const refresh = () =>
    countryLayer.setStyle((f) => styleForStatus(store.get(countryIdOf(f))?.status ?? null));
  store.subscribe(refresh);

  return { map, loadCountries, refresh, openAreaPopup };
}
