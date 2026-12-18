import { describe, expect, it } from 'vitest';
import {
  bestDepartures,
  departureForecast,
  departureVerdict,
  forecastHours,
  forecastPoints,
  momentScore,
  openMeteoForecastUrl,
  parseOpenMeteoForecast,
} from '../src/forecast';
import { buildProfile } from '../src/profile';
import type { GpxPoint } from '../src/types';

const H = 3_600_000;
const T0 = Date.UTC(2026, 11, 18, 0);

/** Parcours d'ouest en est, ~47 km le long du 45e parallèle. */
function route() {
  const pts: GpxPoint[] = [];
  for (let lon = 4.9; lon <= 5.5 + 1e-9; lon += 0.002) pts.push({ lat: 45, lon, ele: 200 });
  return buildProfile(pts);
}

/**
 * Réponse Open-Meteo simulée sur 5 jours : vent d'ouest 20 km/h (de dos) pendant 48 h, puis d'est (de face) ;
 * pluie de 3 mm/h de la 60e à la 70e heure ; 15 °C.
 */
function answer(points: { lat: number; lon: number }[]) {
  const n = 120;
  const time = Array.from({ length: n }, (_, h) => (T0 + h * H) / 1000);
  const one = () => ({
    hourly: {
      time,
      temperature_2m: time.map(() => 15),
      apparent_temperature: time.map(() => 13),
      precipitation: time.map((_, h) => (h >= 60 && h <= 70 ? 3 : 0)),
      precipitation_probability: time.map((_, h) => (h >= 58 && h <= 72 ? 90 : 5)),
      weather_code: time.map((_, h) => (h >= 60 && h <= 70 ? 63 : 1)),
      wind_speed_10m: time.map(() => 20),
      wind_direction_10m: time.map((_, h) => (h < 48 ? 270 : 90)),
      wind_gusts_10m: time.map(() => 30),
      // Jour de 7 h à 17 h (UTC).
      is_day: time.map((_, h) => (h % 24 >= 7 && h % 24 < 17 ? 1 : 0)),
    },
  });
  return points.map(one);
}

describe('météo du départ', () => {
  it('demande les prévisions en quelques points du parcours et lit la réponse', () => {
    const r = route();
    const pts = forecastPoints(r);
    expect(pts.length).toBeGreaterThanOrEqual(6);
    expect(pts[0].distM).toBe(0);
    expect(pts.at(-1)!.distM).toBe(Math.round(r.totalDist));
    const hours = forecastHours(r, T0 + 25 * 60_000);
    expect(hours.start).toBe(T0);
    // 7 jours de départs + la sortie à 15 km/h (47 km : 4 h) + marges.
    expect((hours.end - hours.start) / H).toBe(168 + 1 + 4 + 1);
    const url = openMeteoForecastUrl('http://meteo.test/', pts, hours);
    expect(url).toMatch(/^http:\/\/meteo\.test\/v1\/forecast\?latitude=45\.0000,/);
    expect(url).toContain('&start_hour=2026-12-18T00:00&end_hour=2026-12-25T06:00');
    expect(url).toContain('wind_gusts_10m');
    const f = parseOpenMeteoForecast(answer(pts), pts, T0)!;
    expect(f.times).toHaveLength(120);
    expect(f.wind[0][0]).toBe(20);
    // Incomplète ou incohérente : refusée.
    expect(parseOpenMeteoForecast(answer(pts).slice(1), pts, T0)).toBeNull();
    const bad = answer(pts);
    (bad[2].hourly as Record<string, unknown>).wind_speed_10m = [1, 2];
    expect(parseOpenMeteoForecast(bad, pts, T0)).toBeNull();
    // Valeur hors bornes : ignorée (absente).
    const odd = answer(pts);
    odd[1].hourly.temperature_2m[3] = 999;
    expect(parseOpenMeteoForecast(odd, pts, T0)!.temp[1][3]).toBeNull();
  });

  it('vent de dos, de face, pluie en route, prévision trop courte ; meilleurs départs', () => {
    const r = route();
    const pts = forecastPoints(r);
    const f = parseOpenMeteoForecast(answer(pts), pts, T0)!;
    const dos = departureForecast(f, r, T0 + 6 * H, 25);
    expect(dos.complete).toBe(true);
    expect((dos.arrival - dos.departure) / H).toBeCloseTo(r.totalDist / 25_000, 5);
    expect(dos.headKmh).toBeCloseTo(-20, 0);
    expect(dos.share.dos).toBeGreaterThan(0.99);
    expect(dos.rainMm).toBe(0);
    expect(dos.tempMin).toBe(15);
    expect(dos.feelsMin).toBe(13);
    expect(dos.gustMax).toBe(30);
    expect(dos.sky).toBe('Peu nuageux');
    expect(dos.score).toBeGreaterThanOrEqual(90);
    expect(departureVerdict(dos.score)).toBe('excellentes');
    expect(dos.samples[0].label).toBe('DOS');
    // Départ à 6 h, ~1,9 h de route, jour levé entre 6 h et 7 h (vers 6 h 30) : le premier quart de nuit.
    expect(dos.samples[0].night).toBe(true);
    expect(dos.samples.at(-1)!.night).toBe(false);
    expect(dos.nightShare).toBeGreaterThan(0.2);
    expect(dos.nightShare).toBeLessThan(0.35);
    expect(dos.samples.at(-1)!.distM).toBeCloseTo(r.totalDist, 0);

    const face = departureForecast(f, r, T0 + 50 * H, 25);
    expect(face.headKmh).toBeCloseTo(20, 0);
    expect(face.share.face).toBeGreaterThan(0.99);
    expect(face.score).toBeLessThan(dos.score - 30);

    const pluie = departureForecast(f, r, T0 + 62 * H, 25);
    // ~1,9 h sous 3 mm/h.
    expect(pluie.rainMm).toBeGreaterThan(5);
    expect(pluie.wetShare).toBeGreaterThan(0.99);
    expect(pluie.probMax).toBe(90);
    expect(pluie.score).toBeLessThan(face.score);

    // Une boucle sous la pluie, dans un vent fort : le vent de dos ne compense pas le vent de face.
    const loopPts: GpxPoint[] = [];
    for (let k = 0; k <= 360; k++) {
      const a = (k * Math.PI) / 180;
      loopPts.push({ lat: 45 + 0.05 * Math.sin(a), lon: 5 + 0.07 * Math.cos(a), ele: 200 });
    }
    const loop = buildProfile(loopPts);
    const lp = forecastPoints(loop);
    const storm = answer(lp).map((x) => ({
      hourly: { ...x.hourly, wind_speed_10m: x.hourly.wind_speed_10m.map(() => 35), wind_gusts_10m: x.hourly.wind_gusts_10m.map(() => 60) },
    }));
    const wild = departureForecast(parseOpenMeteoForecast(storm, lp, T0)!, loop, T0 + 61 * H, 25);
    expect(Math.abs(wild.headKmh)).toBeLessThan(3);
    expect(departureVerdict(wild.score)).toBe('mauvaises');
    const calm = departureForecast(parseOpenMeteoForecast(answer(lp), lp, T0)!, loop, T0 + 6 * H, 25);
    expect(departureVerdict(calm.score)).toBe('excellentes');

    // La note est la moyenne, sur le temps passé, de la note de chaque instant : une sortie dont la moitié
    // se passe sous la pluie est notée entre une sortie sèche et une sortie toute sous la pluie.
    // (La pluie arrive entre la 59e et la 60e heure ; départ à 58 h 06, ~1 h 53 de route.)
    const moitie = departureForecast(f, r, T0 + 58.1 * H, 25);
    expect(moitie.wetShare).toBeGreaterThan(0.3);
    expect(moitie.wetShare).toBeLessThan(0.7);
    const sec = momentScore({ head: 20, cross: 0, wind: 20, gust: 30, rain: 0, prob: 90, temp: 15, feels: 13 });
    const mouille = momentScore({ head: 20, cross: 0, wind: 20, gust: 30, rain: 3, prob: 90, temp: 15, feels: 13 });
    expect(moitie.score).toBeGreaterThan(mouille + 5);
    expect(moitie.score).toBeLessThan(sec - 5);
    const parts = moitie.samples.filter((x) => x.score != null).map((x) => x.score!);
    expect(Math.max(...parts)).toBeGreaterThanOrEqual(Math.round(sec) - 1);
    expect(Math.min(...parts)).toBeLessThanOrEqual(Math.round(mouille) + 3);

    const tard = departureForecast(f, r, T0 + 119 * H, 25);
    expect(tard.complete).toBe(false);

    const all = Array.from({ length: 72 }, (_, h) => departureForecast(f, r, T0 + h * H, 25));
    const best = bestDepartures(all, 3, 3);
    expect(best).toHaveLength(3);
    expect(best.every((d) => d.departure < T0 + 48 * H)).toBe(true);
    for (let i = 0; i < best.length; i++)
      for (let j = i + 1; j < best.length; j++) expect(Math.abs(best[i].departure - best[j].departure)).toBeGreaterThanOrEqual(3 * H);
  });
});

describe('note des conditions à un instant', () => {
  const calme = { head: 0, cross: 0, wind: 5, gust: 10, rain: 0, prob: 0, temp: 18, feels: 18 };
  it('idéale par temps calme, sec et doux ; chaque gêne la baisse', () => {
    expect(momentScore(calme)).toBe(100);
    expect(momentScore({ ...calme, head: 20, wind: 20 })).toBeLessThan(65);
    expect(momentScore({ ...calme, head: -20, wind: 20 })).toBe(100);
    expect(momentScore({ ...calme, gust: 60 })).toBeCloseTo(86, 5);
    expect(momentScore({ ...calme, rain: 0.5 })).toBeCloseTo(66, 5);
    expect(momentScore({ ...calme, temp: 2, feels: -2 })).toBeCloseTo(80, 5);
    expect(momentScore({ ...calme, temp: 34, feels: 36 })).toBeCloseTo(88, 5);
    expect(momentScore({ ...calme, head: 35, wind: 40, gust: 70, rain: 4, prob: 100, temp: 4, feels: 0 })).toBe(0);
  });
});
