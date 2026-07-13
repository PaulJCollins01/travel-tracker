const ENDPOINT = "https://nominatim.openstreetmap.org/search";

export function placeIdFor(level, osmType, osmId) {
  return `${level}:${osmType}:${osmId}`;
}

/**
 * Nominatim is a free, rate-limited public service. A failure here (network
 * error, non-ok response, 429) must never break the app — the caller falls
 * back to the map still working with no search results.
 *
 * Nominatim's `display_name` (and `name`) are arbitrary attacker-influenceable
 * strings. This function does NOT escape them — it's a pure data-mapping
 * function, not a rendering one. Every caller that puts `.label` or `.name`
 * into HTML MUST run it through escapeHtml() from src/dom.js first (see
 * src/main.js and src/map.js's popupHtml()).
 */
export async function search(query, { fetchFn = fetch, level = "city", limit = 8 } = {}) {
  // accept-language=en: without it Nominatim returns names in the local
  // script/language (e.g. Tokyo as 東京, Moscow as Москва), which is exactly
  // the leak this app is fixing everywhere else (tiles, region/country data).
  const params = new URLSearchParams({
    q: query,
    format: "json",
    limit: String(limit),
    "accept-language": "en",
  });
  let res;
  try {
    res = await fetchFn(`${ENDPOINT}?${params}`);
  } catch {
    return [];
  }
  if (!res.ok) return [];

  const raw = await res.json();
  return raw.map((r) => ({
    id: placeIdFor(level, r.osm_type, r.osm_id),
    name: r.name || r.display_name,
    label: r.display_name,
    coords: [Number(r.lat), Number(r.lon)],
    level,
  }));
}
