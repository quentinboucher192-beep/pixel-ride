import { applySampledElevations, openMeteoUrl, parseOpenMeteo, sampleForElevation, type GpxPoint, type Weather } from '@pixel-ride/shared';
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
  const values: number[] = [];
  for (let i = 0; i < indices.length; i += 100) {
    const chunk = indices.slice(i, i + 100);
    const lats = chunk.map((k) => points[k].lat.toFixed(5)).join(',');
    const lons = chunk.map((k) => points[k].lon.toFixed(5)).join(',');
    try {
      const res = await fetch(`${base(env)}/v1/elevation?latitude=${lats}&longitude=${lons}`);
      if (!res.ok) return null;
      const data = (await res.json()) as { elevation?: number[] };
      if (!Array.isArray(data.elevation) || data.elevation.length !== chunk.length) return null;
      values.push(...data.elevation);
    } catch {
      return null;
    }
  }
  return applySampledElevations(points, indices, values, dist);
}
