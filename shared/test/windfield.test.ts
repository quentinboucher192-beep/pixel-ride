import { describe, expect, it } from 'vitest';
import {
  buildWindField,
  gridPoints,
  nearestHour,
  openMeteoWindUrl,
  parseOpenMeteoWind,
  sampleWind,
  uniformField,
  windGridSpecs,
  windUV,
} from '../src/windfield';

describe('champ de vent', () => {
  it('composantes : vent d’ouest → souffle vers l’est', () => {
    const w = windUV(20, 270);
    expect(w.u).toBeCloseTo(20);
    expect(w.v).toBeCloseTo(0);
    const n = windUV(10, 0);
    expect(n.v).toBeCloseTo(-10);
  });

  it('grilles : la fine couvre le parcours, la large la contient', () => {
    const specs = windGridSpecs([45, 5, 45.2, 5.3]);
    expect(specs).toHaveLength(2);
    const [fine, wide] = specs;
    expect(fine.lat0).toBeLessThan(45);
    expect(fine.lat1).toBeGreaterThan(45.2);
    expect(fine.lon0).toBeLessThan(5);
    expect(fine.lon1).toBeGreaterThan(5.3);
    expect(wide.lat1 - wide.lat0).toBeGreaterThan((fine.lat1 - fine.lat0) * 4);
    expect(gridPoints(fine)).toHaveLength(49);
    expect(gridPoints(wide)).toHaveLength(25);
  });

  it('interpolation : grille fine à l’intérieur, large au-delà, bords prolongés', () => {
    const specs = windGridSpecs([45, 5, 45.1, 5.1]);
    const pts = specs.flatMap(gridPoints);
    // Vent qui forcit vers le nord (10 km/h au sud de la grille fine → plus au nord).
    const values = pts.map((p) => ({ kmh: Math.max(0, 10 + (p.lat - 45) * 100), dir: 270 }));
    const field = buildWindField(nearestHour(Date.UTC(2026, 5, 1, 10, 20)), specs, values);
    expect(field.t).toBe(Date.UTC(2026, 5, 1, 10));
    const south = sampleWind(field, 45, 5.05)!;
    const north = sampleWind(field, 45.1, 5.05)!;
    expect(north.u).toBeGreaterThan(south.u + 5);
    const far = sampleWind(field, 46.5, 5.05)!;
    expect(Number.isFinite(far.u)).toBe(true);
    const out = sampleWind(field, 80, 120)!;
    expect(Number.isFinite(out.v)).toBe(true);
    expect(sampleWind({ t: 0, grids: [] }, 45, 5)).toBeNull();
    const uni = sampleWind(uniformField(0, 30, 90), 10, 10)!;
    expect(uni.u).toBeCloseTo(-30);
  });

  it('réponse Open-Meteo : un ou plusieurs points, heure demandée, valeurs absurdes refusées', () => {
    const hour = Date.UTC(2026, 5, 1, 10);
    const item = (s: number, d: number) => ({ hourly: { time: [hour / 1000 - 3600, hour / 1000], wind_speed_10m: [1, s], wind_direction_10m: [0, d] } });
    expect(parseOpenMeteoWind([item(12, 200), item(15, 210)], 2, hour)).toEqual([
      { kmh: 12, dir: 200 },
      { kmh: 15, dir: 210 },
    ]);
    expect(parseOpenMeteoWind(item(7, 90), 1, hour)).toEqual([{ kmh: 7, dir: 90 }]);
    expect(parseOpenMeteoWind([item(12, 200)], 2, hour)).toBeNull();
    expect(parseOpenMeteoWind([item(-3, 200)], 1, hour)).toBeNull();
    expect(parseOpenMeteoWind({ error: true }, 1, hour)).toBeNull();
    const url = openMeteoWindUrl('https://api.open-meteo.com/', [{ lat: 45, lon: 5 }], hour);
    expect(url).toContain('start_hour=2026-06-01T10:00');
    expect(url).toContain('latitude=45.0000');
  });
});
