import {
  applySampledElevations,
  cumulativeDistances,
  openMeteoUrl,
  parseOpenMeteo,
  sampleForElevation,
  type GpxPoint,
  type Weather,
} from '@pixel-ride/shared';
import type { Env } from '../env';

function base(env: Env): string {
  return (env.OPEN_METEO_BASE ?? 'https://api.open-meteo.com').replace(/\/+$/, '');
}

/** Météo actuelle à une position (arrondie à ~1 km). */
export async function fetchWeather(env: Env, lat: number, lon: number, now: number): Promise<Weather | null> {
  const url = openMeteoUrl(Math.round(lat * 100) / 100, Math.round(lon * 100) / 100).replace(
    'https://api.open-meteo.com',
    base(env),
  );
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'pixel-ride/1.0' } });
    if (!res.ok) return null;
    return parseOpenMeteo(await res.json(), now);
  } catch {
    return null;
  }
}

/**
 * Complète l'altitude d'un tracé qui n'en a pas, via l'API Elevation d'Open-Meteo
 * (au plus 2 000 points échantillonnés, par lots de 100). Renvoie null en cas d'échec.
 */
export async function fillElevations(env: Env, points: GpxPoint[]): Promise<GpxPoint[] | null> {
  const { indices, dist } = sampleForElevation(points, 2000);
  const values = await queryElevations(env, indices.map((k) => points[k]));
  return values ? applySampledElevations(points, indices, values, dist) : null;
}

/** Altitudes de positions via l'API Elevation (lots de 100). Renvoie null en cas d'échec. */
async function queryElevations(env: Env, positions: { lat: number; lon: number }[]): Promise<number[] | null> {
  const values: number[] = [];
  for (let i = 0; i < positions.length; i += 100) {
    const chunk = positions.slice(i, i + 100);
    const lats = chunk.map((p) => p.lat.toFixed(5)).join(',');
    const lons = chunk.map((p) => p.lon.toFixed(5)).join(',');
    try {
      const res = await fetch(`${base(env)}/v1/elevation?latitude=${lats}&longitude=${lons}`);
      if (!res.ok) return null;
      const data = (await res.json()) as { elevation?: unknown[] };
      if (!Array.isArray(data.elevation) || data.elevation.length !== chunk.length) return null;
      if (!data.elevation.every((v) => typeof v === 'number' && Number.isFinite(v))) return null;
      values.push(...(data.elevation as number[]));
    } catch {
      return null;
    }
  }
  return values;
}

/**
 * Altitude des seuls points qui n'en ont pas (portions ajoutées ou déplacées dans l'éditeur) :
 * un point sur `spacing` mètres au plus 2 000 en tout, plus les bornes de chaque portion.
 * Les points non interrogés gardent une altitude vide, à interpoler ensuite.
 * Renvoie null si le service ne répond pas.
 */
export async function fillMissingElevations(env: Env, points: GpxPoint[]): Promise<{ points: GpxPoint[]; queried: number } | null> {
  const missing = points.map((p, i) => (p.ele === undefined || !Number.isFinite(p.ele) ? i : -1)).filter((i) => i >= 0);
  if (!missing.length) return { points, queried: 0 };
  const dist = cumulativeDistances(points);
  const pick = (spacing: number) => {
    const out: number[] = [];
    let last = -Infinity;
    missing.forEach((i, k) => {
      const runStart = k === 0 || missing[k - 1] !== i - 1;
      const runEnd = k === missing.length - 1 || missing[k + 1] !== i + 1;
      if (runStart || runEnd || dist[i] - last >= spacing) {
        out.push(i);
        last = dist[i];
      }
    });
    return out;
  };
  let spacing = 30;
  let chosen = pick(spacing);
  while (chosen.length > 2000 && spacing < 5000) {
    spacing *= 2;
    chosen = pick(spacing);
  }
  // Trop de petites portions séparées : un point sur N, sans dépasser 2 000 requêtes.
  if (chosen.length > 2000) {
    const stride = Math.ceil(chosen.length / 2000);
    chosen = chosen.filter((_, k) => k % stride === 0);
  }
  const values = await queryElevations(env, chosen.map((i) => points[i]));
  if (!values) return null;
  const out = points.slice();
  chosen.forEach((i, k) => {
    out[i] = { ...points[i], ele: Math.round(values[k] * 10) / 10 };
  });
  return { points: out, queried: chosen.length };
}
