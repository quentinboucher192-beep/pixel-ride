// Prévisions pour choisir l'heure de départ : météo heure par heure (Open-Meteo) en quelques dizaines de
// points du parcours, puis, pour une heure de départ et une vitesse moyenne, ce que le cycliste rencontrera
// à l'heure où il passera à chaque endroit (vent de face ou de dos selon sa direction, pluie, températures).
import { profileAt, routeHeadingAt } from './profile';
import type { RouteProfile } from './types';
import { weatherLabel } from './weather';
import { relativeWind, type WindLabel } from './wind';
import { HOUR_MS, windUV } from './windfield';

/** Fenêtre des départs proposés (h) : les 7 prochains jours. */
export const DEPARTURE_WINDOW_H = 7 * 24;
/** Vitesse moyenne la plus basse proposée (km/h) : fixe la durée de sortie la plus longue à prévoir. */
export const FORECAST_MIN_SPEED_KMH = 15;
/** Points par demande à Open-Meteo (plusieurs petites demandes en parallèle plutôt qu'une lourde). */
export const FORECAST_BATCH = 6;
const MAX_POINTS = 40;
const MIN_SPACING_M = 8000;

const VARS = [
  'temperature_2m',
  'apparent_temperature',
  'precipitation',
  'precipitation_probability',
  'weather_code',
  'wind_speed_10m',
  'wind_direction_10m',
  'wind_gusts_10m',
  'is_day',
] as const;

export interface ForecastPoint {
  distM: number;
  lat: number;
  lon: number;
}

/** Prévisions heure par heure en des points du parcours (null : valeur absente). */
export interface RouteForecast {
  generatedAt: number;
  /** Heures (ms), communes à tous les points. */
  times: number[];
  points: ForecastPoint[];
  /** Pour chaque point, une valeur par heure. */
  temp: (number | null)[][];
  feels: (number | null)[][];
  /** Précipitations (mm dans l'heure) et probabilité (%). */
  rain: (number | null)[][];
  prob: (number | null)[][];
  code: (number | null)[][];
  /** Vent moyen et rafales (km/h), direction d'où il vient (°). */
  wind: (number | null)[][];
  dir: (number | null)[][];
  gust: (number | null)[][];
  /** 1 de jour, 0 de nuit. */
  day: (number | null)[][];
}

/** Points du parcours où demander les prévisions : départ, arrivée et au plus 40 en tout (un tous les 8 km au moins). */
export function forecastPoints(profile: RouteProfile): ForecastPoint[] {
  const total = profile.totalDist;
  const n = Math.max(2, Math.min(MAX_POINTS, Math.floor(total / MIN_SPACING_M) + 1));
  const out: ForecastPoint[] = [];
  for (let k = 0; k < n; k++) {
    const d = (total * k) / (n - 1);
    const at = profileAt(profile, d);
    out.push({ distM: Math.round(d), lat: Math.round(at.lat * 1e4) / 1e4, lon: Math.round(at.lon * 1e4) / 1e4 });
  }
  return out;
}

/**
 * Heures à demander : de l'heure en cours jusqu'à la fin de la sortie la plus tardive (dernier départ
 * proposé, à la vitesse la plus basse), sans dépasser les 16 jours d'Open-Meteo.
 */
export function forecastHours(profile: RouteProfile, now: number): { start: number; end: number } {
  const start = Math.floor(now / HOUR_MS) * HOUR_MS;
  const rideH = Math.ceil(profile.totalDist / 1000 / FORECAST_MIN_SPEED_KMH);
  return { start, end: start + Math.min(15 * 24, DEPARTURE_WINDOW_H + 1 + rideH + 1) * HOUR_MS };
}

const isoHour = (t: number) => new Date(t).toISOString().slice(0, 13) + ':00';

export function openMeteoForecastUrl(base: string, points: ForecastPoint[], hours: { start: number; end: number }): string {
  return (
    `${base.replace(/\/+$/, '')}/v1/forecast?latitude=${points.map((p) => p.lat.toFixed(4)).join(',')}` +
    `&longitude=${points.map((p) => p.lon.toFixed(4)).join(',')}` +
    `&hourly=${VARS.join(',')}&wind_speed_unit=kmh&timeformat=unixtime&timezone=GMT` +
    `&start_hour=${isoHour(hours.start)}&end_hour=${isoHour(hours.end)}`
  );
}

const RANGES: Record<(typeof VARS)[number], [number, number]> = {
  temperature_2m: [-70, 60],
  apparent_temperature: [-90, 70],
  precipitation: [0, 300],
  precipitation_probability: [0, 100],
  weather_code: [0, 99],
  wind_speed_10m: [0, 400],
  wind_direction_10m: [0, 360],
  wind_gusts_10m: [0, 500],
  is_day: [0, 1],
};

/** Lit la réponse d'Open-Meteo (un objet par point) ; null si elle est incomplète ou incohérente. */
export function parseOpenMeteoForecast(json: unknown, points: ForecastPoint[], generatedAt: number): RouteForecast | null {
  const list = Array.isArray(json) ? json : [json];
  if (list.length !== points.length) return null;
  let times: number[] | null = null;
  const cols = Object.fromEntries(VARS.map((v) => [v, [] as (number | null)[][]])) as Record<(typeof VARS)[number], (number | null)[][]>;
  for (const item of list) {
    const h = (item as { hourly?: Record<string, unknown> } | null)?.hourly;
    const t = h?.time;
    if (!Array.isArray(t) || t.length < 2 || t.length > 24 * 16 || !t.every((x) => typeof x === 'number' && Number.isFinite(x))) return null;
    const ms = (t as number[]).map((x) => x * 1000);
    if (!times) times = ms;
    else if (ms.length !== times.length || ms.some((x, i) => x !== times![i])) return null;
    for (const v of VARS) {
      const arr = h?.[v];
      if (!Array.isArray(arr) || arr.length !== ms.length) return null;
      const [lo, hi] = RANGES[v];
      cols[v].push(arr.map((x) => (typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi ? x : null)));
    }
  }
  if (!times) return null;
  return {
    generatedAt,
    times,
    points,
    temp: cols.temperature_2m,
    feels: cols.apparent_temperature,
    rain: cols.precipitation,
    prob: cols.precipitation_probability,
    code: cols.weather_code,
    wind: cols.wind_speed_10m,
    dir: cols.wind_direction_10m,
    gust: cols.wind_gusts_10m,
    day: cols.is_day,
  };
}

/** Conditions rencontrées à un endroit du parcours, à l'heure du passage. */
export interface ForecastSample {
  distM: number;
  t: number;
  temp: number | null;
  feels: number | null;
  /** mm/h à ce moment. */
  rain: number | null;
  prob: number | null;
  code: number | null;
  wind: number | null;
  /** D'où vient le vent (°). */
  dir: number | null;
  gust: number | null;
  /** Composante de face (+) ou de dos (−) selon la direction du cycliste (km/h). */
  head: number | null;
  label: WindLabel | null;
  /** Flèche du vent par rapport au cycliste (0 : il pousse droit devant). */
  arrowDeg: number | null;
  /** Passage de nuit. */
  night: boolean | null;
  /** Note des conditions à ce moment (0 à 100), null sans prévisions. */
  score: number | null;
}

export interface DepartureForecast {
  departure: number;
  arrival: number;
  /** Prévisions disponibles jusqu'à l'arrivée. */
  complete: boolean;
  /** Composante moyenne de face (+) / de dos (−), pondérée par la distance (km/h). */
  headKmh: number;
  /** Vent de côté moyen (km/h). */
  crossKmh: number;
  /** Parts de la distance avec un vent de face, de dos, de côté, calme (0 à 1). */
  share: { face: number; dos: number; cote: number; calme: number };
  /** Vent et rafales : moyennes sur le temps passé en selle, et maximums (km/h). */
  windMean: number;
  windMax: number;
  gustMean: number;
  gustMax: number;
  /** Pluie reçue en route (mm), part de la distance sous la pluie (≥ 0,2 mm/h), risque max (%) et où. */
  rainMm: number;
  wetShare: number;
  probMax: number;
  probMaxAtM: number;
  /** Températures et ressenti : moyennes sur le temps passé en selle, extrêmes. */
  tempMean: number;
  tempMin: number;
  tempMax: number;
  feelsMean: number;
  feelsMin: number;
  /** Part de la distance parcourue de nuit (0 à 1). */
  nightShare: number;
  /** Temps le plus fréquent en route. */
  sky: string;
  /**
   * 0 (très mauvaises conditions) à 100 (idéales) : moyenne, sur le temps passé en selle, de la note des
   * conditions rencontrées à chaque instant.
   */
  score: number;
  /** Un relevé tous les ~10 km, pour le détail. */
  samples: ForecastSample[];
}

/** Valeur à une heure donnée (interpolée entre deux heures) pour un point. */
function atTime(series: (number | null)[], times: number[], t: number): number | null {
  if (t < times[0] || t > times[times.length - 1]) return null;
  const k = Math.min(times.length - 2, Math.max(0, Math.floor((t - times[0]) / HOUR_MS)));
  const a = series[k];
  const b = series[k + 1];
  const f = (t - times[k]) / (times[k + 1] - times[k]);
  if (a == null) return f < 0.5 ? null : b;
  if (b == null) return f < 0.5 ? a : null;
  return a + (b - a) * Math.max(0, Math.min(1, f));
}

/** Valeur interpolée le long du parcours (entre les deux points de prévision voisins) et dans le temps. */
function valueAt(f: RouteForecast, series: (number | null)[][], distM: number, t: number): number | null {
  const pts = f.points;
  let i = 1;
  while (i < pts.length - 1 && pts[i].distM < distM) i++;
  const a = atTime(series[i - 1], f.times, t);
  const b = atTime(series[i], f.times, t);
  const span = pts[i].distM - pts[i - 1].distM;
  const g = span > 0 ? Math.max(0, Math.min(1, (distM - pts[i - 1].distM) / span)) : 0;
  if (a == null) return g >= 0.5 ? b : null;
  if (b == null) return g < 0.5 ? a : null;
  return a + (b - a) * g;
}

/** Vent d'un point de prévision à une heure donnée, en composantes (interpolées dans le temps). */
function windUVAt(f: RouteForecast, k: number, t: number): { u: number; v: number } | null {
  const times = f.times;
  if (t < times[0] || t > times[times.length - 1]) return null;
  const h = Math.min(times.length - 2, Math.max(0, Math.floor((t - times[0]) / HOUR_MS)));
  const uv = (j: number) => {
    const s = f.wind[k][j];
    const d = f.dir[k][j];
    return s == null || d == null ? null : windUV(s, d);
  };
  const a = uv(h);
  const b = uv(h + 1);
  const fr = Math.max(0, Math.min(1, (t - times[h]) / (times[h + 1] - times[h])));
  if (!a || !b) return (fr < 0.5 ? a : b) ?? null;
  return { u: a.u + (b.u - a.u) * fr, v: a.v + (b.v - a.v) * fr };
}

/** Vent (vitesse, direction d'où il vient) le long du parcours, interpolé par composantes. */
function windAt(f: RouteForecast, distM: number, t: number): { kmh: number; dir: number } | null {
  const pts = f.points;
  let i = 1;
  while (i < pts.length - 1 && pts[i].distM < distM) i++;
  const a = windUVAt(f, i - 1, t);
  const b = windUVAt(f, i, t);
  const span = pts[i].distM - pts[i - 1].distM;
  const g = span > 0 ? Math.max(0, Math.min(1, (distM - pts[i - 1].distM) / span)) : 0;
  const w = a && b ? { u: a.u + (b.u - a.u) * g, v: a.v + (b.v - a.v) * g } : g < 0.5 ? a : b;
  if (!w) return null;
  // u, v : vers où souffle le vent ; la direction météo est celle d'où il vient.
  return { kmh: Math.hypot(w.u, w.v), dir: ((Math.atan2(-w.u, -w.v) * 180) / Math.PI + 360) % 360 };
}

const STEP_M = 1000;

/** Conditions à un instant de la sortie (null : inconnue). */
export interface MomentConditions {
  /** Composante de face (+) ou de dos (−), vent de côté, vent moyen, rafales (km/h). */
  head: number | null;
  cross: number | null;
  wind: number | null;
  gust: number | null;
  /** mm/h et %. */
  rain: number | null;
  prob: number | null;
  temp: number | null;
  feels: number | null;
}

/**
 * Note des conditions à un instant, de 0 à 100. Pénalités : vent de face (le vent de dos aide, à moitié et
 * dans une limite), vent fort, vent de côté, rafales, pluie (dès qu'il pleut, puis selon l'intensité),
 * risque de pluie, froid ressenti, chaleur.
 */
export function momentScore(m: MomentConditions): number {
  let p = 0;
  if (m.head != null) p += m.head > 0 ? Math.min(35, m.head) * 2 : Math.max(-15, m.head * 0.5);
  if (m.wind != null) p += Math.max(0, m.wind - 15) * 0.6;
  if (m.cross != null) p += Math.abs(m.cross) * 0.3;
  if (m.gust != null) p += Math.max(0, m.gust - 40) * 0.7;
  if (m.rain != null) p += (m.rain >= 0.2 ? 30 : 0) + Math.min(30, m.rain * 8);
  if (m.prob != null) p += m.prob * 0.1;
  const feels = m.feels ?? m.temp;
  if (feels != null) p += Math.max(0, 8 - feels) * 2;
  if (m.temp != null) p += Math.max(0, m.temp - 28) * 2;
  return Math.max(0, Math.min(100, 100 - p));
}

/** Conditions d'une sortie partant à `departure`, à `speedKmh` de moyenne (pauses comprises). */
export function departureForecast(f: RouteForecast, profile: RouteProfile, departure: number, speedKmh: number): DepartureForecast {
  const total = profile.totalDist;
  const v = Math.max(1, speedKmh) / 3.6; // m/s
  const arrival = departure + (total / v) * 1000;
  const n = Math.max(1, Math.ceil(total / STEP_M));
  let head = 0;
  let windMean = 0;
  let gustMean = 0;
  let gustW = 0;
  let tempMean = 0;
  let feelsMean = 0;
  let tempW = 0;
  let scoreSum = 0;
  let scoreW = 0;
  let cross = 0;
  let windW = 0;
  const share = { face: 0, dos: 0, cote: 0, calme: 0 };
  let windMax = 0;
  let gustMax = 0;
  let rainMm = 0;
  let wet = 0;
  let probMax = 0;
  let probMaxAtM = 0;
  let tempMin = Infinity;
  let tempMax = -Infinity;
  let feelsMin = Infinity;
  let complete = true;
  let nightShare = 0;
  const sky = new Map<string, number>();
  const samples: ForecastSample[] = [];
  const every = Math.max(1, Math.round(Math.max(10_000, total / 40) / STEP_M));
  for (let k = 0; k <= n; k++) {
    const d = Math.min(total, k * STEP_M);
    const seg = k === 0 || k === n ? STEP_M / 2 : STEP_M;
    const w = Math.min(seg, total) / total;
    const t = departure + (d / v) * 1000;
    const temp = valueAt(f, f.temp, d, t);
    if (temp == null) complete = false;
    const feels = valueAt(f, f.feels, d, t);
    const rain = valueAt(f, f.rain, d, t);
    const prob = valueAt(f, f.prob, d, t);
    const code = valueAt(f, f.code, d, t);
    const gust = valueAt(f, f.gust, d, t);
    const wd = windAt(f, d, t);
    const isDay = f.day ? valueAt(f, f.day, d, t) : null;
    const night = isDay == null ? null : isDay < 0.5;
    if (night) nightShare += w;
    let rel: ReturnType<typeof relativeWind> | null = null;
    if (wd) {
      rel = relativeWind(wd.dir, wd.kmh, routeHeadingAt(profile, d));
      head += rel.headKmh * w;
      windMean += wd.kmh * w;
      cross += Math.abs(rel.crossKmh) * w;
      windW += w;
      const key = rel.label === 'FACE' ? 'face' : rel.label === 'DOS' ? 'dos' : rel.label === 'CALME' ? 'calme' : 'cote';
      share[key] += w;
      windMax = Math.max(windMax, wd.kmh);
    }
    if (gust != null) {
      gustMax = Math.max(gustMax, gust);
      gustMean += gust * w;
      gustW += w;
    }
    if (rain != null) {
      // Pluie reçue sur ce kilomètre : intensité (mm/h) × temps passé.
      rainMm += rain * ((Math.min(seg, total) / v) / 3600);
      if (rain >= 0.2) wet += w;
    }
    if (prob != null) {
      if (prob > probMax) {
        probMax = prob;
        probMaxAtM = d;
      }
    }
    if (temp != null) {
      tempMin = Math.min(tempMin, temp);
      tempMax = Math.max(tempMax, temp);
      tempMean += temp * w;
      feelsMean += (feels ?? temp) * w;
      tempW += w;
    }
    if (feels != null) feelsMin = Math.min(feelsMin, feels);
    if (code != null) {
      const label = weatherLabel(Math.round(code));
      sky.set(label, (sky.get(label) ?? 0) + w);
    }
    // Note de cet instant, comptée selon le temps passé (vitesse constante : la distance).
    const moment =
      temp == null
        ? null
        : momentScore({ head: rel?.headKmh ?? null, cross: rel?.crossKmh ?? null, wind: wd?.kmh ?? null, gust, rain, prob, temp, feels });
    if (moment != null) {
      scoreSum += moment * w;
      scoreW += w;
    }
    if (k % every === 0 || k === n) {
      samples.push({
        distM: d,
        t,
        temp,
        feels,
        rain,
        prob,
        code: code == null ? null : Math.round(code),
        wind: wd ? Math.round(wd.kmh) : null,
        dir: wd ? Math.round(wd.dir) : null,
        gust,
        head: rel ? rel.headKmh : null,
        label: rel ? rel.label : null,
        arrowDeg: rel ? rel.arrowDeg : null,
        night,
        score: moment == null ? null : Math.round(moment),
      });
    }
  }
  const norm = windW > 0 ? 1 / windW : 0;
  head *= norm;
  windMean *= norm;
  cross *= norm;
  for (const key of Object.keys(share) as (keyof typeof share)[]) share[key] *= norm;
  if (!Number.isFinite(tempMin)) tempMin = tempMax = feelsMin = NaN;
  if (!Number.isFinite(feelsMin)) feelsMin = tempMin;
  const score = scoreW > 0 ? Math.round(scoreSum / scoreW) : 0;
  const mean = (sum: number, weight: number) => (weight > 0 ? Math.round((sum / weight) * 10) / 10 : NaN);
  const skyTop = [...sky.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  return {
    departure,
    arrival,
    complete,
    headKmh: Math.round(head * 10) / 10,
    crossKmh: Math.round(cross * 10) / 10,
    share,
    windMean: Math.round(windMean),
    windMax: Math.round(windMax),
    gustMean: Math.round(mean(gustMean, gustW)) || 0,
    gustMax: Math.round(gustMax),
    rainMm: Math.round(rainMm * 10) / 10,
    wetShare: wet,
    probMax: Math.round(probMax),
    probMaxAtM,
    tempMean: mean(tempMean, tempW),
    tempMin,
    tempMax,
    feelsMean: mean(feelsMean, tempW),
    feelsMin,
    nightShare: Math.min(1, nightShare),
    sky: skyTop,
    score,
    samples,
  };
}

/** Appréciation d'une note de conditions. */
export function departureVerdict(score: number): string {
  return score >= 80 ? 'excellentes' : score >= 65 ? 'bonnes' : score >= 45 ? 'moyennes' : score >= 25 ? 'difficiles' : 'mauvaises';
}

/** Les meilleurs départs, espacés d'au moins `gapH` heures. */
export function bestDepartures(list: DepartureForecast[], count = 3, gapH = 3): DepartureForecast[] {
  const out: DepartureForecast[] = [];
  for (const d of [...list].filter((x) => x.complete).sort((a, b) => b.score - a.score || a.departure - b.departure)) {
    if (out.every((o) => Math.abs(o.departure - d.departure) >= gapH * HOUR_MS)) out.push(d);
    if (out.length >= count) break;
  }
  return out;
}
