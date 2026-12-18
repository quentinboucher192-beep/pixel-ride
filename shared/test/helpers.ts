import { destination } from '../src/geo';
import type { GpxPoint, TrackPoint } from '../src/types';

/** Trace en ligne droite : départ, cap, longueur, pas, fonction d'altitude (distance → m). */
export function line(
  lat: number,
  lon: number,
  bearingDeg: number,
  lengthM: number,
  stepM: number,
  ele: (d: number) => number = () => 100,
): GpxPoint[] {
  const out: GpxPoint[] = [];
  for (let d = 0; d <= lengthM + 1e-6; d += stepM) {
    const p = destination(lat, lon, bearingDeg, d);
    out.push({ lat: p.lat, lon: p.lon, ele: ele(d) });
  }
  return out;
}

/** Aller-retour : aller vers le nord puis retour au point de départ (léger décalage de 5 m). */
export function outAndBack(lengthM: number): GpxPoint[] {
  const go = line(45, 5, 0, lengthM, 20, (d) => 200 + d * 0.05);
  const end = go[go.length - 1];
  const shifted = destination(end.lat, end.lon, 90, 5);
  const back = line(shifted.lat, shifted.lon, 180, lengthM, 20, (d) => 200 + (lengthM - d) * 0.05);
  return [...go, ...back];
}

/** Fait rouler un cycliste le long de points de parcours à vitesse constante (m/s), un point par seconde. */
export function ride(route: GpxPoint[], speedMs: number, t0: number, fromM = 0, toM = Infinity): TrackPoint[] {
  const dists: number[] = [0];
  for (let i = 1; i < route.length; i++) {
    const a = route[i - 1];
    const b = route[i];
    const dLat = ((b.lat - a.lat) * Math.PI) / 180;
    const dLon = ((b.lon - a.lon) * Math.PI) / 180;
    const s =
      Math.sin(dLat / 2) ** 2 + Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLon / 2) ** 2;
    dists.push(dists[i - 1] + 2 * 6371008.8 * Math.asin(Math.sqrt(s)));
  }
  const total = Math.min(toM, dists[dists.length - 1]);
  const out: TrackPoint[] = [];
  let j = 0;
  for (let d = fromM, t = t0; d <= total; d += speedMs, t += 1000) {
    while (j < dists.length - 2 && dists[j + 1] < d) j++;
    const f = (d - dists[j]) / Math.max(1e-9, dists[j + 1] - dists[j]);
    const a = route[j];
    const b = route[j + 1];
    out.push({
      t,
      lat: a.lat + (b.lat - a.lat) * f,
      lon: a.lon + (b.lon - a.lon) * f,
      ele: (a.ele ?? 0) + ((b.ele ?? 0) - (a.ele ?? 0)) * f,
      spd: speedMs,
      bat: 80,
    });
  }
  return out;
}

/** Points immobiles (avec un léger bruit déterministe) pendant durationS secondes. */
export function stay(p: TrackPoint, durationS: number): TrackPoint[] {
  const out: TrackPoint[] = [];
  for (let i = 1; i <= durationS; i++) {
    out.push({ ...p, t: p.t + i * 1000, lat: p.lat + (i % 3) * 1e-6, spd: 0.2 });
  }
  return out;
}

export function toGpx(points: GpxPoint[], { route = false, name = 'Test' } = {}): string {
  const pts = points
    .map((p) =>
      route
        ? `<rtept lat="${p.lat}" lon="${p.lon}">${p.ele !== undefined ? `<ele>${p.ele}</ele>` : ''}</rtept>`
        : `<trkpt lat="${p.lat}" lon="${p.lon}">${p.ele !== undefined ? `<ele>${p.ele}</ele>` : ''}</trkpt>`,
    )
    .join('');
  return route
    ? `<?xml version="1.0"?><gpx version="1.1"><rte><name>${name}</name>${pts}</rte></gpx>`
    : `<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${name}</name><trkseg>${pts}</trkseg></trk></gpx>`;
}
