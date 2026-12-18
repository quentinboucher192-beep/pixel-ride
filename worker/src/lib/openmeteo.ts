import {
  applySampledElevations,
  buildWindField,
  cumulativeDistances,
  FORECAST_BATCH,
  forecastHours,
  forecastPoints,
  gridPoints,
  openMeteoForecastUrl,
  parseOpenMeteoForecast,
  openMeteoUrl,
  openMeteoWindUrl,
  parseOpenMeteo,
  parseOpenMeteoWind,
  sampleForElevation,
  HOUR_MS,
  type GpxPoint,
  type RouteForecast,
  type RouteProfile,
  type Weather,
  type WindField,
  type WindGridSpec,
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

/** Requêtes en cours ou récentes dans cette instance (plusieurs spectateurs → une seule demande). */
const windInFlight = new Map<string, { at: number; p: Promise<WindField | null> }>();

/**
 * Champ de vent réel (grilles de prévisions) à une heure ronde, mis en cache :
 * 30 min pour l'heure actuelle et à venir, une semaine pour les heures passées.
 */
export async function fetchWindField(env: Env, specs: WindGridSpec[], hourT: number, now = Date.now()): Promise<WindField | null> {
  const sig = specs.map((g) => `${g.lat0},${g.lon0},${g.lat1},${g.lon1},${g.nx}x${g.ny}`).join(';');
  const key = `https://cache.pixel-ride.invalid/wind/v1/${hourT}/${encodeURIComponent(sig)}`;
  const memo = windInFlight.get(key);
  if (memo && now - memo.at < 10 * 60_000) return memo.p;
  const p = (async (): Promise<WindField | null> => {
    const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
    const hit = cache ? await cache.match(key).catch(() => undefined) : undefined;
    if (hit) return hit.json<WindField>();
    const points = specs.flatMap(gridPoints);
    try {
      const res = await fetch(openMeteoWindUrl(base(env), points, hourT), { headers: { 'User-Agent': 'pixel-ride/1.0' } });
      if (!res.ok) return null;
      const values = parseOpenMeteoWind(await res.json(), points.length, hourT);
      if (!values) return null;
      const field = buildWindField(hourT, specs, values);
      const ttl = hourT < now - 3 * HOUR_MS ? 7 * 86_400 : 1800;
      if (cache) {
        await cache
          .put(key, new Response(JSON.stringify(field), { headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` } }))
          .catch(() => undefined);
      }
      return field;
    } catch {
      return null;
    }
  })();
  windInFlight.set(key, { at: now, p });
  // Un échec n'est pas gardé longtemps : nouvel essai possible deux minutes plus tard.
  p.then((f) => {
    if (!f) windInFlight.set(key, { at: now - 8 * 60_000, p });
  });
  if (windInFlight.size > 200) windInFlight.delete(windInFlight.keys().next().value!);
  return p;
}

export type ForecastResult = { forecast: RouteForecast } | { error: string };

const FORECAST_TIMEOUT_MS = 25_000;

/** Une demande de prévisions pour quelques points ; un nouvel essai si le service est occupé. */
async function fetchForecastBatch(url: string): Promise<{ json: unknown[] } | { error: string }> {
  for (let attempt = 1; ; attempt++) {
    let error: string;
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'pixel-ride/1.0' }, signal: AbortSignal.timeout(FORECAST_TIMEOUT_MS) });
      if (res.ok) {
        const json = (await res.json()) as unknown;
        return { json: Array.isArray(json) ? json : [json] };
      }
      error = res.status === 429 ? 'service saturé (429)' : `erreur ${res.status}`;
      // Demande refusée : inutile de la refaire.
      if (res.status >= 400 && res.status < 500 && res.status !== 429) return { error };
    } catch (e) {
      error = (e as Error).name === 'TimeoutError' ? `pas de réponse en ${FORECAST_TIMEOUT_MS / 1000} s` : 'connexion impossible';
      if ((e as Error).name === 'TimeoutError') return { error };
    }
    if (attempt >= 2) return { error };
    await new Promise((r) => setTimeout(r, 1500));
  }
}

/**
 * Prévisions heure par heure le long d'un parcours (pour choisir l'heure de départ), gardées 30 minutes
 * par tracé : plusieurs ouvertures du panneau ne refont pas la demande. Les points sont demandés par petits
 * lots en parallèle (une seule grosse demande est lente chez Open-Meteo).
 */
export async function fetchRouteForecast(env: Env, profileKey: string, profile: RouteProfile, now = Date.now()): Promise<ForecastResult> {
  const slot = Math.floor(now / 1_800_000);
  const key = `https://cache.pixel-ride.invalid/forecast/v2/${encodeURIComponent(profileKey)}/${slot}`;
  const cache = (globalThis as unknown as { caches?: { default?: Cache } }).caches?.default;
  const hit = cache ? await cache.match(key).catch(() => undefined) : undefined;
  if (hit) return { forecast: await hit.json<RouteForecast>() };
  const points = forecastPoints(profile);
  const hours = forecastHours(profile, now);
  const batches: (typeof points)[] = [];
  for (let i = 0; i < points.length; i += FORECAST_BATCH) batches.push(points.slice(i, i + FORECAST_BATCH));
  const answers = await Promise.all(batches.map((b) => fetchForecastBatch(openMeteoForecastUrl(base(env), b, hours))));
  const failed = answers.find((a): a is { error: string } => 'error' in a);
  if (failed) return failed;
  const forecast = parseOpenMeteoForecast(
    answers.flatMap((a) => ('json' in a ? a.json : [])),
    points,
    now,
  );
  if (!forecast) return { error: 'réponse incomplète' };
  if (cache) {
    await cache
      .put(key, new Response(JSON.stringify(forecast), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=1800' } }))
      .catch(() => undefined);
  }
  return { forecast };
}
