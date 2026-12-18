// Édition d'un tracé (admin) : opérations pures sur la liste des points, utilisées par l'éditeur
// du site et vérifiées par les tests. Les points ajoutés ou fortement déplacés perdent leur
// altitude ; le serveur la complète à l'enregistrement.
import { haversine } from './geo';
import { RouteMatcher } from './matcher';
import { cumulativeDistances, interpolateElevations, profileAt } from './profile';
import type { GpxPoint, RouteProfile } from './types';

/** Tracé compact échangé avec l'API (`GET` / `PUT /api/admin/routes/:id/track`). */
export interface CompactTrackPoints {
  lat: number[];
  lon: number[];
  ele: (number | null)[];
}

export function toCompactPoints(points: GpxPoint[]): CompactTrackPoints {
  return {
    lat: points.map((p) => Math.round(p.lat * 1e6) / 1e6),
    lon: points.map((p) => Math.round(p.lon * 1e6) / 1e6),
    ele: points.map((p) => (p.ele === undefined || !Number.isFinite(p.ele) ? null : Math.round(p.ele * 10) / 10)),
  };
}

export function fromCompactPoints(c: CompactTrackPoints): GpxPoint[] {
  return c.lat.map((lat, i) => {
    const p: GpxPoint = { lat, lon: c.lon[i] };
    const e = c.ele[i];
    if (e !== null && e !== undefined && Number.isFinite(e)) p.ele = e;
    return p;
  });
}

/** Indices [a, b] des points compris dans la portion [startM, endM] (au moins un point). */
export function indexRange(dist: number[], startM: number, endM: number): [number, number] {
  // Tolérance d'un demi-mètre : une borne posée sur un point le garde malgré les arrondis.
  const s = Math.min(startM, endM) - 0.5;
  const e = Math.max(startM, endM) + 0.5;
  let a = dist.findIndex((d) => d >= s);
  if (a < 0) a = dist.length - 1;
  let b = a;
  while (b + 1 < dist.length && dist[b + 1] <= e) b++;
  return [a, b];
}

/** Insère des points intermédiaires (sans altitude) pour qu'aucun écart ne dépasse maxGapM. */
export function densify(points: GpxPoint[], maxGapM = 50): GpxPoint[] {
  const out: GpxPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (i > 0) {
      const q = points[i - 1];
      const d = haversine(q.lat, q.lon, p.lat, p.lon);
      const n = Math.floor(d / maxGapM);
      for (let k = 1; k <= n; k++) {
        const f = k / (n + 1);
        out.push({ lat: q.lat + (p.lat - q.lat) * f, lon: q.lon + (p.lon - q.lon) * f });
      }
    }
    out.push(p);
  }
  return out;
}

function ensureTwo(points: GpxPoint[]): GpxPoint[] {
  if (points.length < 2) throw new Error('Le tracé doit garder au moins deux points.');
  return points;
}

/** Supprime la portion [startM, endM] ; les deux bouts restants sont reliés en ligne droite. */
export function deleteRange(points: GpxPoint[], startM: number, endM: number): GpxPoint[] {
  const [a, b] = indexRange(cumulativeDistances(points), startM, endM);
  return ensureTwo([...points.slice(0, a), ...points.slice(b + 1)]);
}

/** Rectangle de sélection sur la carte (degrés). */
export interface LatLonBox {
  south: number;
  west: number;
  north: number;
  east: number;
}

export const inBox = (p: { lat: number; lon: number }, b: LatLonBox) => p.lat >= b.south && p.lat <= b.north && p.lon >= b.west && p.lon <= b.east;

/** Portions du tracé dont les points sont dans le rectangle : indices de début et de fin (inclus), dans l'ordre. */
export function runsInBox(points: GpxPoint[], box: LatLonBox): [number, number][] {
  const runs: [number, number][] = [];
  let start = -1;
  for (let i = 0; i <= points.length; i++) {
    const inside = i < points.length && inBox(points[i], box);
    if (inside && start < 0) start = i;
    else if (!inside && start >= 0) {
      runs.push([start, i - 1]);
      start = -1;
    }
  }
  return runs;
}

/** Ligne droite (points intermédiaires sans altitude, complétée à l'enregistrement) entre deux points, bouts exclus. */
function junction(p: GpxPoint, q: GpxPoint): GpxPoint[] {
  return densify([p, q]).slice(1, -1);
}

/**
 * Supprime tous les points du tracé qui sont dans le rectangle : chaque trou est relié en ligne droite du
 * dernier point avant au premier point après ; une portion au départ ou à l'arrivée raccourcit le tracé.
 */
export function deleteInBox(points: GpxPoint[], box: LatLonBox): GpxPoint[] {
  const runs = runsInBox(points, box);
  if (!runs.length) return points;
  const out: GpxPoint[] = [];
  let i = 0;
  for (const [a, b] of runs) {
    out.push(...points.slice(i, a));
    if (a > 0 && b < points.length - 1) out.push(...junction(points[a - 1], points[b + 1]));
    i = b + 1;
  }
  out.push(...points.slice(i));
  return ensureTwo(out);
}

/**
 * Supprime le sommet k (une poignée de la carte) : le tracé va en ligne droite de la poignée précédente a à
 * la suivante b. Au départ (k = a) ou à l'arrivée (k = b), le tracé commence à b ou finit à a.
 */
export function deleteVertex(points: GpxPoint[], k: number, a: number, b: number): GpxPoint[] {
  if (k <= a) return ensureTwo(points.slice(b));
  if (k >= b) return ensureTwo(points.slice(0, a + 1));
  return ensureTwo([...points.slice(0, a + 1), ...junction(points[a], points[b]), ...points.slice(b)]);
}

/** Ne garde que la portion [startM, endM] (rogner le départ et l'arrivée). */
export function keepRange(points: GpxPoint[], startM: number, endM: number): GpxPoint[] {
  const [a, b] = indexRange(cumulativeDistances(points), startM, endM);
  return ensureTwo(points.slice(a, b + 1));
}

/** Remplace la portion [startM, endM] par le chemin passant par `via` (points ajoutés densifiés). */
export function replaceRange(points: GpxPoint[], startM: number, endM: number, via: { lat: number; lon: number }[]): GpxPoint[] {
  const [a, b] = indexRange(cumulativeDistances(points), startM, endM);
  const before = points.slice(0, a);
  const after = points.slice(b + 1);
  const anchorA = before[before.length - 1] ?? null;
  const anchorB = after[0] ?? null;
  const chain = [...(anchorA ? [anchorA] : []), ...via.map((v) => ({ lat: v.lat, lon: v.lon })), ...(anchorB ? [anchorB] : [])];
  const dense = densify(chain);
  const middle = dense.slice(anchorA ? 1 : 0, anchorB ? dense.length - 1 : dense.length);
  return ensureTwo([...before, ...middle, ...after]);
}

/** Ajoute des points au départ ou à l'arrivée (densifiés depuis l'extrémité). */
export function extend(points: GpxPoint[], via: { lat: number; lon: number }[], side: 'start' | 'end'): GpxPoint[] {
  if (!via.length) return points;
  if (side === 'end') {
    const last = points[points.length - 1];
    const dense = densify([last, ...via.map((v) => ({ lat: v.lat, lon: v.lon }))]);
    return [...points, ...dense.slice(1)];
  }
  const first = points[0];
  const dense = densify([...via.map((v) => ({ lat: v.lat, lon: v.lon })).reverse(), first]);
  return [...dense.slice(0, -1), ...points];
}

export function reverseTrack(points: GpxPoint[]): GpxPoint[] {
  return [...points].reverse();
}

/**
 * Déplace le point `k` en (lat, lon) et entraîne en douceur les points voisins jusqu'aux indices
 * `a` et `b` (exclus), avec un poids qui décroît linéairement selon la distance le long du tracé.
 * Un point déplacé de plus de `keepEleM` mètres perd son altitude.
 */
export function softMove(points: GpxPoint[], k: number, lat: number, lon: number, a: number, b: number, keepEleM = 25): GpxPoint[] {
  const dist = cumulativeDistances(points);
  const dLat = lat - points[k].lat;
  const dLon = lon - points[k].lon;
  const lo = Math.max(0, Math.min(a, k));
  const hi = Math.min(points.length - 1, Math.max(b, k));
  const out = points.slice();
  for (let i = lo + (lo < k ? 1 : 0); i <= hi - (hi > k ? 1 : 0); i++) {
    let w: number;
    if (i === k) w = 1;
    else if (i < k) w = dist[k] > dist[lo] ? (dist[i] - dist[lo]) / (dist[k] - dist[lo]) : 0;
    else w = dist[hi] > dist[k] ? (dist[hi] - dist[i]) / (dist[hi] - dist[k]) : 0;
    if (w <= 0) continue;
    const p = points[i];
    const moved: GpxPoint = { lat: p.lat + dLat * w, lon: p.lon + dLon * w };
    if (p.ele !== undefined && haversine(p.lat, p.lon, moved.lat, moved.lon) <= keepEleM) moved.ele = p.ele;
    out[i] = moved;
  }
  return out;
}

export interface GpxWaypoint {
  lat: number;
  lon: number;
  name: string;
  desc?: string;
  type?: string;
  ele?: number;
}

function esc(s: string): string {
  return s.replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]!);
}

/** GPX 1.1 d'un parcours : la trace (sans heures) et ses checkpoints en waypoints. */
export function buildRouteGpx(name: string, points: GpxPoint[], waypoints: GpxWaypoint[] = [], desc = ''): string {
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Que des watts" xmlns="http://www.topografix.com/GPX/1/1">',
    `  <metadata><name>${esc(name)}</name>${desc ? `<desc>${esc(desc)}</desc>` : ''}</metadata>`,
  ];
  for (const w of waypoints) {
    const ele = w.ele !== undefined && Number.isFinite(w.ele) ? `<ele>${w.ele.toFixed(1)}</ele>` : '';
    lines.push(
      `  <wpt lat="${w.lat.toFixed(6)}" lon="${w.lon.toFixed(6)}">${ele}<name>${esc(w.name)}</name>` +
        `${w.desc ? `<desc>${esc(w.desc)}</desc>` : ''}${w.type ? `<type>${esc(w.type)}</type>` : ''}</wpt>`,
    );
  }
  lines.push(`  <trk><name>${esc(name)}</name><trkseg>`);
  for (const p of points) {
    const ele = p.ele !== undefined && Number.isFinite(p.ele) ? `<ele>${p.ele.toFixed(1)}</ele>` : '';
    lines.push(`    <trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${ele}</trkpt>`);
  }
  lines.push('  </trkseg></trk>', '</gpx>', '');
  return lines.join('\n');
}

/** Tous les points avec une altitude : les manquantes sont interpolées entre voisins connus. */
export function completeElevations(points: GpxPoint[]): GpxPoint[] {
  const ele = interpolateElevations(points, cumulativeDistances(points));
  return points.map((p, i) => (p.ele !== undefined && Number.isFinite(p.ele) ? p : { ...p, ele: ele[i] }));
}

/** Complète les altitudes manquantes d'un tracé avec celles de son profil enregistré (même tracé). */
export function elevationsFromProfile(points: GpxPoint[], profile: RouteProfile): GpxPoint[] {
  if (points.every((p) => p.ele !== undefined && Number.isFinite(p.ele))) return points;
  const dist = cumulativeDistances(points);
  return points.map((p, i) =>
    p.ele !== undefined && Number.isFinite(p.ele) ? p : { ...p, ele: Math.round(profileAt(profile, dist[i]).ele * 10) / 10 },
  );
}

export interface RelocatedCheckpoint {
  id: string;
  distM: number;
  lat: number;
  lon: number;
  /** false : trop loin du nouveau tracé, gardé à la même distance du départ. */
  matched: boolean;
}

export interface RelocatedSegment {
  id: string;
  startM: number;
  endM: number;
  matched: boolean;
}

/**
 * Recale checkpoints et segments sur un nouveau tracé : chacun reprend sa position géographique
 * s'il en reste à moins de `maxOffsetM` (sens inversé compris), sinon sa distance au départ.
 */
export function relocateOnTrack(
  oldProfile: RouteProfile,
  newProfile: RouteProfile,
  checkpoints: { id: string; distM: number }[],
  segments: { id: string; startM: number; endM: number }[],
  maxOffsetM = 300,
): { checkpoints: RelocatedCheckpoint[]; segments: RelocatedSegment[] } {
  const matcher = new RouteMatcher(newProfile);
  const total = newProfile.totalDist;
  const ratio = oldProfile.totalDist > 0 ? total / oldProfile.totalDist : 1;
  const locate = (oldDist: number): number | null => {
    const at = profileAt(oldProfile, oldDist);
    const m = matcher.global(at.lat, at.lon, oldDist * ratio);
    return m.offset <= maxOffsetM ? Math.max(0, Math.min(total, m.dist)) : null;
  };
  const cps = checkpoints.map((cp) => {
    const found = locate(cp.distM);
    const distM = Math.round(found ?? Math.min(cp.distM, total));
    const at = profileAt(newProfile, distM);
    return { id: cp.id, distM, lat: at.lat, lon: at.lon, matched: found !== null };
  });
  const minLen = Math.min(50, total);
  const segs = segments.map((s) => {
    const a = locate(s.startM);
    const b = locate(s.endM);
    if (a !== null && b !== null && Math.abs(b - a) >= minLen) {
      return { id: s.id, startM: Math.round(Math.min(a, b)), endM: Math.round(Math.max(a, b)), matched: true };
    }
    const startM = Math.max(0, Math.min(s.startM, total - minLen));
    const endM = Math.max(startM + minLen, Math.min(s.endM, total));
    return { id: s.id, startM: Math.round(startM), endM: Math.round(endM), matched: false };
  });
  return { checkpoints: cps, segments: segs };
}
