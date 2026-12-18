// Champ de vent réel autour d'un parcours : grilles de prévisions Open-Meteo (une fine autour
// du tracé, une large pour les vues dézoomées), interpolées pour animer les flux sur la carte.

/** Grille régulière de vent ; u vers l'est, v vers le nord (km/h), ligne j = 0 au sud. */
export interface WindGrid {
  lat0: number;
  lon0: number;
  lat1: number;
  lon1: number;
  nx: number;
  ny: number;
  u: number[];
  v: number[];
}

/** Champ de vent à une heure donnée (t en ms, arrondi à l'heure) ; grilles de la plus fine à la plus large. */
export interface WindField {
  t: number;
  grids: WindGrid[];
}

export type WindGridSpec = Omit<WindGrid, 'u' | 'v'>;

export const HOUR_MS = 3_600_000;

/** Heure ronde la plus proche. */
export function nearestHour(t: number): number {
  return Math.round(t / HOUR_MS) * HOUR_MS;
}

/**
 * Grilles couvrant un parcours (bbox = [minLat, minLon, maxLat, maxLon]) :
 * une fine (parcours + marge, 7 × 7 points au plus) et une large (5 fois plus grande, 5 × 5).
 */
export function windGridSpecs(bbox: [number, number, number, number]): WindGridSpec[] {
  const [minLat, minLon, maxLat, maxLon] = bbox;
  const cLat = (minLat + maxLat) / 2;
  const cLon = (minLon + maxLon) / 2;
  const cos = Math.max(0.2, Math.cos((cLat * Math.PI) / 180));
  // Portée en degrés de latitude (la longitude est corrigée pour garder des cellules à peu près carrées).
  const spanLat = Math.max(maxLat - minLat, (maxLon - minLon) * cos, 0.02);
  const fine = Math.max(0.12, spanLat * 1.5);
  const wide = Math.max(1.2, fine * 5);
  const spec = (half: number, n: number): WindGridSpec => {
    const lat0 = Math.max(-84, cLat - half);
    const lat1 = Math.min(84, cLat + half);
    const hl = half / cos;
    return { lat0: round4(lat0), lon0: round4(cLon - hl), lat1: round4(lat1), lon1: round4(cLon + hl), nx: n, ny: n };
  };
  return [spec(fine / 2, 7), spec(wide / 2, 5)];
}

const round4 = (x: number) => Math.round(x * 1e4) / 1e4;

/** Points d'une grille, ligne par ligne du sud au nord, d'ouest en est. */
export function gridPoints(g: WindGridSpec): { lat: number; lon: number }[] {
  const pts: { lat: number; lon: number }[] = [];
  for (let j = 0; j < g.ny; j++) {
    for (let i = 0; i < g.nx; i++) {
      pts.push({
        lat: round4(g.lat0 + ((g.lat1 - g.lat0) * j) / (g.ny - 1)),
        lon: round4(g.lon0 + ((g.lon1 - g.lon0) * i) / (g.nx - 1)),
      });
    }
  }
  return pts;
}

/** Composantes du vent (u vers l'est, v vers le nord) à partir de la vitesse et de la direction d'où il vient. */
export function windUV(kmh: number, fromDeg: number): { u: number; v: number } {
  const r = (fromDeg * Math.PI) / 180;
  return { u: -kmh * Math.sin(r), v: -kmh * Math.cos(r) };
}

/** Champ uniforme (une seule mesure : celle de la position du cycliste). */
export function uniformField(t: number, kmh: number, fromDeg: number): WindField {
  const { u, v } = windUV(kmh, fromDeg);
  return { t, grids: [{ lat0: -84, lon0: -180, lat1: 84, lon1: 180, nx: 2, ny: 2, u: [u, u, u, u], v: [v, v, v, v] }] };
}

function sampleGrid(g: WindGrid, lat: number, lon: number): { u: number; v: number } {
  const fx = Math.min(g.nx - 1, Math.max(0, ((lon - g.lon0) / (g.lon1 - g.lon0)) * (g.nx - 1)));
  const fy = Math.min(g.ny - 1, Math.max(0, ((lat - g.lat0) / (g.lat1 - g.lat0)) * (g.ny - 1)));
  const i = Math.min(g.nx - 2, Math.floor(fx));
  const j = Math.min(g.ny - 2, Math.floor(fy));
  const a = fx - i;
  const b = fy - j;
  const k = j * g.nx + i;
  const lerp = (arr: number[]) =>
    (arr[k] * (1 - a) + arr[k + 1] * a) * (1 - b) + (arr[k + g.nx] * (1 - a) + arr[k + g.nx + 1] * a) * b;
  return { u: lerp(g.u), v: lerp(g.v) };
}

const inside = (g: WindGrid, lat: number, lon: number) => lat >= g.lat0 && lat <= g.lat1 && lon >= g.lon0 && lon <= g.lon1;

/** Vent interpolé en un point : grille la plus fine qui le contient, sinon la plus large (bords prolongés). */
export function sampleWind(field: WindField, lat: number, lon: number): { u: number; v: number } | null {
  if (!field.grids.length) return null;
  for (const g of field.grids) if (inside(g, lat, lon)) return sampleGrid(g, lat, lon);
  return sampleGrid(field.grids[field.grids.length - 1], lat, lon);
}

/** URL Open-Meteo : vent horaire de plusieurs points, pour une heure (UTC). */
export function openMeteoWindUrl(base: string, points: { lat: number; lon: number }[], hourT: number): string {
  const hour = new Date(hourT).toISOString().slice(0, 13) + ':00';
  return (
    `${base.replace(/\/+$/, '')}/v1/forecast?latitude=${points.map((p) => p.lat.toFixed(4)).join(',')}` +
    `&longitude=${points.map((p) => p.lon.toFixed(4)).join(',')}` +
    `&hourly=wind_speed_10m,wind_direction_10m&wind_speed_unit=kmh&timeformat=unixtime&timezone=GMT` +
    `&start_hour=${hour}&end_hour=${hour}`
  );
}

/**
 * Lit la réponse d'Open-Meteo (un objet pour un point, un tableau pour plusieurs) :
 * vitesse et direction à l'heure demandée pour chaque point, ou null si incomplète.
 */
export function parseOpenMeteoWind(json: unknown, count: number, hourT: number): { kmh: number; dir: number }[] | null {
  const list = Array.isArray(json) ? json : [json];
  if (list.length !== count) return null;
  const out: { kmh: number; dir: number }[] = [];
  for (const item of list) {
    const h = (item as { hourly?: Record<string, unknown> } | null)?.hourly;
    const time = h?.time;
    const sp = h?.wind_speed_10m;
    const dir = h?.wind_direction_10m;
    if (!Array.isArray(time) || !Array.isArray(sp) || !Array.isArray(dir) || !time.length) return null;
    let k = time.indexOf(Math.round(hourT / 1000));
    if (k < 0) k = 0;
    const s = sp[k];
    const d = dir[k];
    if (typeof s !== 'number' || typeof d !== 'number' || !Number.isFinite(s) || !Number.isFinite(d) || s < 0 || s > 400) return null;
    out.push({ kmh: s, dir: d });
  }
  return out;
}

/** Assemble les grilles à partir des mesures (dans l'ordre de gridPoints, grille après grille). */
export function buildWindField(hourT: number, specs: WindGridSpec[], values: { kmh: number; dir: number }[]): WindField {
  let k = 0;
  const grids = specs.map((s) => {
    const n = s.nx * s.ny;
    const u: number[] = [];
    const v: number[] = [];
    for (let i = 0; i < n; i++) {
      const w = windUV(values[k + i].kmh, values[k + i].dir);
      u.push(Math.round(w.u * 10) / 10);
      v.push(Math.round(w.v * 10) / 10);
    }
    k += n;
    return { ...s, u, v };
  });
  return { t: hourT, grids };
}

/** Classes de vent le long d'un parcours : 0 dos fort, 1 dos, 2 côté (ou calme), 3 face, 4 face forte. */
export const WIND_CLASS_LABELS = ['dos fort', 'dos', 'côté', 'face', 'face forte'] as const;

/** Composante du vent dans le sens de la marche (km/h) au-delà de laquelle il aide ou freine nettement. */
export const WIND_TAIL_STRONG = 12;
export const WIND_TAIL_LIGHT = 4;

/** Classe d'une composante de vent (positive = de dos). */
export function windClass(tailKmh: number): number {
  if (tailKmh >= WIND_TAIL_STRONG) return 0;
  if (tailKmh >= WIND_TAIL_LIGHT) return 1;
  if (tailKmh > -WIND_TAIL_LIGHT) return 2;
  if (tailKmh > -WIND_TAIL_STRONG) return 3;
  return 4;
}

/**
 * Vent de dos (positif) ou de face (négatif) en chaque point d'un parcours, selon le cap calculé sur
 * ~300 m autour du point (les petits zigzags ne changent pas la couleur), puis classe de chaque point.
 */
export function routeWindClasses(lat: ArrayLike<number>, lon: ArrayLike<number>, step: number, field: WindField): Uint8Array {
  const n = lat.length;
  const out = new Uint8Array(n);
  const k = Math.max(1, Math.round(150 / Math.max(1, step)));
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - k);
    const b = Math.min(n - 1, i + k);
    const cos = Math.cos((lat[i] * Math.PI) / 180);
    const ex = (lon[b] - lon[a]) * cos;
    const ny = lat[b] - lat[a];
    const len = Math.hypot(ex, ny);
    const w = sampleWind(field, lat[i], lon[i]);
    out[i] = !w || len === 0 ? 2 : windClass((w.u * ex + w.v * ny) / len);
  }
  return out;
}
