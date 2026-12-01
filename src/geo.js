const EARTH_RADIUS_KM = 6371.0088; // mean radius
const RAD = Math.PI / 180;

/**
 * Signed area (km²) of a closed [lon, lat] ring on a sphere — the spherical
 * excess approximation used by d3-geo and turf. The sign depends on winding
 * order; callers take Math.abs(). Used by tools/build-areas.mjs.
 */
export function ringAreaKm2(ring) {
  const n = ring.length;
  if (n < 3) return 0;
  let total = 0;
  for (let i = 0; i < n; i++) {
    const lower = ring[i];
    const middle = ring[(i + 1) % n];
    const upper = ring[(i + 2) % n];
    total += (upper[0] - lower[0]) * RAD * Math.sin(middle[1] * RAD);
  }
  return (total * EARTH_RADIUS_KM * EARTH_RADIUS_KM) / 2;
}
