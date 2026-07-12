// Placeholder data — replace once the app's real behaviour is defined.
const PLACES = [
  { name: "London", coords: [51.5074, -0.1278] },
  { name: "Lisbon", coords: [38.7223, -9.1393] },
];

const INITIAL_VIEW = { center: [45.0, 0.0], zoom: 4 };

function initMap() {
  const map = L.map("map").setView(INITIAL_VIEW.center, INITIAL_VIEW.zoom);

  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution:
      '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);

  const markers = PLACES.map((place) =>
    L.marker(place.coords).bindPopup(place.name).addTo(map)
  );

  if (markers.length > 0) {
    map.fitBounds(L.featureGroup(markers).getBounds(), { padding: [48, 48] });
  }

  return map;
}

document.addEventListener("DOMContentLoaded", () => {
  const status = document.getElementById("status");

  try {
    initMap();
    status.textContent = `${PLACES.length} places`;
  } catch (error) {
    status.textContent = "Map failed to load.";
    console.error(error);
  }
});
