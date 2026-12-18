import type { LatLon } from './types';

export const EARTH_RADIUS_M = 6371008.8;
const RAD = Math.PI / 180;

export function toRad(deg: number): number {
  return deg * RAD;
}

export function toDeg(rad: number): number {
  return rad / RAD;
}

/** Distance orthodromique (m). */
export function haversine(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const dLat = (bLat - aLat) * RAD;
  const dLon = (bLon - aLon) * RAD;
  const s =
    Math.sin(dLat / 2) ** 2 + Math.cos(aLat * RAD) * Math.cos(bLat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(s)));
}

export function distance(a: LatLon, b: LatLon): number {
  return haversine(a.lat, a.lon, b.lat, b.lon);
}

/** Cap initial de a vers b (degrés, 0 = nord, sens horaire). */
export function bearing(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const φ1 = aLat * RAD;
  const φ2 = bLat * RAD;
  const Δλ = (bLon - aLon) * RAD;
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return normalizeDeg(toDeg(Math.atan2(y, x)));
}

/** Ramène un angle dans [0, 360). */
export function normalizeDeg(d: number): number {
  const r = d % 360;
  return r < 0 ? r + 360 : r;
}

/** Ramène un angle dans (-180, 180]. */
export function signedDeg(d: number): number {
  let r = normalizeDeg(d);
  if (r > 180) r -= 360;
  return r;
}

/** Point situé à une distance et un cap donnés. */
export function destination(lat: number, lon: number, bearingDeg: number, distM: number): LatLon {
  const δ = distM / EARTH_RADIUS_M;
  const θ = bearingDeg * RAD;
  const φ1 = lat * RAD;
  const λ1 = lon * RAD;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 =
    λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return { lat: toDeg(φ2), lon: normalizeDeg(toDeg(λ2) + 180) - 180 };
}

/**
 * Projection d'un point sur le segment [a, b] dans un repère local équirectangulaire centré sur p.
 * Renvoie la distance (m) entre p et le segment et la fraction (0..1) le long du segment.
 */
export function projectOnSegment(
  pLat: number,
  pLon: number,
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): { offset: number; frac: number } {
  const k = Math.cos(pLat * RAD) * RAD * EARTH_RADIUS_M;
  const ky = RAD * EARTH_RADIUS_M;
  const ax = (aLon - pLon) * k;
  const ay = (aLat - pLat) * ky;
  const bx = (bLon - pLon) * k;
  const by = (bLat - pLat) * ky;
  const dx = bx - ax;
  const dy = by - ay;
  const len2 = dx * dx + dy * dy;
  let frac = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0;
  if (frac < 0) frac = 0;
  else if (frac > 1) frac = 1;
  const x = ax + frac * dx;
  const y = ay + frac * dy;
  return { offset: Math.sqrt(x * x + y * y), frac };
}

/** Recherche dichotomique : plus grand indice i tel que arr[i] <= v (arr croissant). */
export function lowerIndex(arr: ArrayLike<number>, v: number): number {
  let lo = 0;
  let hi = arr.length - 1;
  if (hi < 0) return -1;
  if (v < arr[0]) return 0;
  if (v >= arr[hi]) return hi;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (arr[mid] <= v) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** Interpolation linéaire d'une série indexée par une abscisse croissante. */
export function interpAt(xs: ArrayLike<number>, ys: ArrayLike<number>, x: number): number {
  const n = xs.length;
  if (n === 0) return 0;
  if (x <= xs[0]) return ys[0];
  if (x >= xs[n - 1]) return ys[n - 1];
  const i = lowerIndex(xs, x);
  const x0 = xs[i];
  const x1 = xs[i + 1];
  const f = x1 > x0 ? (x - x0) / (x1 - x0) : 0;
  return ys[i] + (ys[i + 1] - ys[i]) * f;
}

/** Projection Web Mercator normalisée (0..1). */
export function mercator(lat: number, lon: number): { x: number; y: number } {
  const x = (lon + 180) / 360;
  const s = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * RAD);
  const y = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  return { x, y };
}

export function isValidLatLon(lat: unknown, lon: unknown): boolean {
  return (
    typeof lat === 'number' &&
    typeof lon === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    lat >= -90 &&
    lat <= 90 &&
    lon >= -180 &&
    lon <= 180
  );
}
