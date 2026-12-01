import { colorFor, statusesFor, statusLabel } from "./colors.js";
import { escapeHtml } from "./dom.js";
import { createRegionLoader, regionIdOf } from "./regions.js";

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

// Routes a point place (city/attraction) to the layer group matching its
// level. Pulled out as its own pure function so the routing decision — the
// one thing that's easy to get backwards when a marker vanishes into the
// wrong overlay — is unit-testable without touching Leaflet at all.
export function pointLayerFor(level, { cityLayer, attractionLayer }) {
  return level === "attraction" ? attractionLayer : cityLayer;
}

export function createMap({ el, store, syncStatusEl }) {
  const map = L.map(el).setView([30, 0], 2);

  // CARTO Voyager renders labels in Latin/English script worldwide (verified:
  // Tokyo/Nerima/Kawasaki, Moscow/Podolsk/Domodedovo appear in English rather
  // than local script, unlike stock OSM tiles). CARTO's terms require
  // crediting both OSM (source data) and CARTO (rendering) — both are kept
  // below.
  L.tileLayer("https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}{r}.png?key=cb1_5ja2_1_dbd835dda582fb7fc745adde", {
   subdomains: "abcd",
    maxZoom: 20,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors ' +
      '&copy; <a href="https://carto.com/attributions">CARTO</a>',
  }).addTo(map);

  // Shared by the country and region layers — they differ only in id and level,
  // and duplicating this would let the two drift apart.
  //
  // `countryCode` (region's adm0_a3) is threaded through here only for
  // regions and persisted onto the place record by setStatus below. Without
  // it, a region place has no country association at all: its Leaflet layer
  // only exists once that country's region GeoJSON has been fetched, which
  // (a) only happens lazily and (b) is lost on every reload since the
  // Regions overlay is off by default — so flyToPlace (see below) would have
  // no way to know which per-country file to (re)load to find the layer
  // again.
  function openAreaPopup(layer, id, level, name, countryCode) {
    const place = store.get(id) ?? { status: null };
    const popup = L.popup()
      .setLatLng(layer.getBounds().getCenter())
      .setContent(popupHtml({ name, status: place.status ?? null }, level))
      .openOn(map);

    popup.getElement().querySelectorAll("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        const input = countryCode ? { id, level, name, countryCode } : { id, level, name };
        store.setStatus(input, btn.dataset.status || null);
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

  // Regions layer: off by default, populated lazily (see loadVisibleRegions
  // below) rather than eagerly — fetching all 251 country region files up
  // front would be a lot of unrequested traffic for detail most sessions
  // never look at.
  const regionLoader = createRegionLoader();
  const regionLayer = L.geoJSON(null, {
    style: (f) => styleForStatus(store.get(regionIdOf(f))?.status ?? null),
    onEachFeature: (f, layer) =>
      layer.on("click", (e) => {
        // Regions are painted on top of their country's polygon as separate
        // sibling <path> elements, so a click's native DOM target is only
        // ever the topmost one — the region layer underneath the country
        // never receives it regardless of this call. What stopPropagation
        // *does* prevent is the same click also being resolved against the
        // Map object itself: Leaflet's event dispatch walks the DOM
        // ancestor chain from the click target up to the map container,
        // firing on every registered target it passes (region layer, then
        // the map), so without this a map-level "click" listener would
        // still see it. Verified by reading vendor/leaflet.js's
        // stopPropagation/_findEventTargets implementation, not in a
        // browser — see task-7-report.md.
        L.DomEvent.stopPropagation(e);
        openAreaPopup(layer, regionIdOf(f), "region", f.properties.name, f.properties.adm0_a3);
      }),
  });

  // Countries whose region file has already been fetched and added to
  // regionLayer. Without this, re-triggering loadVisibleRegions() (e.g. on
  // every moveend while panning around inside the same country) would call
  // regionLayer.addData() again with the same cached FeatureCollection,
  // adding duplicate overlapping layers each time.
  const loadedRegionCountries = new Set();

  // data/regions/index.json lists which of the 251 countries actually have
  // a region file. Fetched once, lazily (only once Regions is switched on),
  // so a country known to have no admin-1 data is skipped instead of
  // spending a 404 round trip on it; createRegionLoader already tolerates a
  // 404 gracefully, this just avoids requesting it in the first place.
  let regionIndexPromise = null;
  function loadRegionIndex() {
    if (!regionIndexPromise) {
      regionIndexPromise = fetch("./data/regions/index.json")
        .then((res) => (res.ok ? res.json() : []))
        .then((codes) => new Set(codes))
        .catch(() => new Set());
    }
    return regionIndexPromise;
  }

  async function showRegionsFor(a3) {
    if (loadedRegionCountries.has(a3)) return;
    loadedRegionCountries.add(a3);
    const fc = await regionLoader.load(a3);
    if (fc) regionLayer.addData(fc);
  }

  // Trigger: whichever countries currently intersect the viewport, refreshed
  // on moveend. This is the simplest rule that satisfies "load lazily,
  // one country at a time" — it never fetches all 251 files, it re-checks
  // as the user pans/zooms, and reuses Leaflet's own bounds math instead of
  // pulling in a geometry library for viewport-vs-polygon intersection.
  // Bounding-box intersection is coarser than the true polygon (a country
  // that merely clips the viewport's corner still counts as "in view"), so
  // this errs toward fetching a little more rather than occasionally
  // fetching nothing for a visible sliver of a country.
  async function loadVisibleRegions() {
    const index = await loadRegionIndex();
    const bounds = map.getBounds();
    const wanted = [];
    countryLayer.eachLayer((layer) => {
      const a3 = layer.feature?.properties?.adm0_a3;
      if (!a3 || loadedRegionCountries.has(a3)) return;
      if (index.size > 0 && !index.has(a3)) return;
      if (layer.getBounds().intersects(bounds)) wanted.push(a3);
    });
    await Promise.all(wanted.map(showRegionsFor));
  }

  map.on("overlayadd", (e) => {
    if (e.layer === regionLayer) loadVisibleRegions();
  });
  map.on("moveend", () => {
    if (map.hasLayer(regionLayer)) loadVisibleRegions();
  });

  async function loadCountries() {
    const res = await fetch("./data/countries.geojson");
    if (!res.ok) throw new Error(`countries.geojson: ${res.status}`);
    countryLayer.addData(await res.json());
  }

  const refresh = () => {
    countryLayer.setStyle((f) => styleForStatus(store.get(countryIdOf(f))?.status ?? null));
    regionLayer.setStyle((f) => styleForStatus(store.get(regionIdOf(f))?.status ?? null));
  };
  store.subscribe(refresh);

  // Areas (countries/regions) have no `coords` of their own — their shape
  // lives in countryLayer/regionLayer, keyed by feature, not by our place id.
  // This is the one place that knows how to map a place id back to its
  // Leaflet layer, so the list view (Task 9) can fly to an area without
  // reaching into countryLayer/regionLayer/*Idof itself.
  function findAreaLayer(id) {
    let found = null;
    countryLayer.eachLayer((layer) => {
      if (!found && countryIdOf(layer.feature) === id) found = layer;
    });
    if (found) return found;
    regionLayer.eachLayer((layer) => {
      if (!found && regionIdOf(layer.feature) === id) found = layer;
    });
    return found;
  }

  // Single entry point for "move the map to this place", regardless of
  // whether it's a point (city/attraction, has `coords`) or an area (country/
  // region, no `coords` — must fit to its polygon's bounds instead).
  //
  // Countries are always found: countryLayer is loaded eagerly at startup.
  // Regions are the hard case — region GeoJSON is fetched lazily per country
  // and the Regions overlay is OFF by default, so on a fresh page load
  // findAreaLayer() misses for essentially every previously-marked region,
  // not just an edge case. Rather than accept that as a silent no-op, we
  // reuse the map's own per-country region loader (showRegionsFor) to fetch
  // just that one country's file — never all 251 — and retry the lookup.
  //
  // That only works if the place record carries a countryCode (persisted by
  // openAreaPopup going forward). Regions marked before this fix shipped
  // have no countryCode, and recovering one would mean scanning every
  // country's region file for a matching ne_id — a potentially large
  // number of fetches for something that used to silently do nothing at
  // all. Instead of either extreme (expensive recovery vs. continued silent
  // failure), we say so plainly via #sync-status so the user understands
  // why nothing happened and what to do (re-mark it) — silent failure is
  // the one option ruled out.
  async function flyToPlace(place) {
    if (place?.coords) {
      map.flyTo(place.coords, 10);
      return;
    }
    if (!place) return;

    let layer = findAreaLayer(place.id);
    if (!layer && place.level === "region") {
      if (place.countryCode) {
        await showRegionsFor(place.countryCode);
        layer = findAreaLayer(place.id);
      } else {
        if (syncStatusEl) {
          syncStatusEl.textContent =
            `Can't jump to "${place.name}" — it was marked before the app tracked which ` +
            `country a region belongs to. Re-mark it on the map to fix this for good.`;
        }
        return;
      }
    }
    if (layer) map.fitBounds(layer.getBounds());
  }

  // Point places (cities, attractions) are re-rendered wholesale on every
  // change. There are tens of these, not thousands, so simplicity beats
  // diffing. Cities and attractions are split into two separate layer
  // groups so each can be toggled independently in the layers control;
  // pointLayerFor() (above) is the one place that decides which group a
  // given place's level belongs to.
  const cityLayer = L.layerGroup().addTo(map);
  const attractionLayer = L.layerGroup().addTo(map);

  L.control
    .layers(
      null,
      {
        Countries: countryLayer,
        Regions: regionLayer,
        Cities: cityLayer,
        Attractions: attractionLayer,
      },
      { collapsed: false }
    )
    .addTo(map);

  function renderPins() {
    // clearLayers() on both groups regardless of which is currently shown/
    // hidden via the layers control — Leaflet layer groups track their
    // members whether or not they're attached to the map, so a toggled-off
    // overlay still gets cleared and rebuilt here, and toggling it back on
    // shows the fresh set rather than a stale or duplicated one.
    cityLayer.clearLayers();
    attractionLayer.clearLayers();
    for (const p of store.getAll()) {
      if (!p.coords || p.status == null) continue; // tombstones and areas have no pin
      const s = styleForStatus(p.status);
      const target = pointLayerFor(p.level, { cityLayer, attractionLayer });
      const marker = L.circleMarker(p.coords, {
        ...s,
        radius: 7, // >= 8px mark
        weight: 2,
        color: "#ffffff", // white ring separates the pin from busy tiles
        fillOpacity: 1,
      }).addTo(target);

      marker.on("click", () => {
        const popup = L.popup()
          .setLatLng(p.coords)
          .setContent(popupHtml(p, p.level))
          .openOn(map);
        popup.getElement().querySelectorAll("button").forEach((btn) => {
          btn.addEventListener("click", () => {
            store.setStatus(
              { id: p.id, level: p.level, name: p.name, coords: p.coords },
              btn.dataset.status || null
            );
            map.closePopup();
          });
        });
      });
    }
  }

  store.subscribe(renderPins);

  return { map, loadCountries, refresh, openAreaPopup, renderPins, flyToPlace };
}
