import { describe, expect, it } from 'vitest';
import { buildGpx, GpxError, parseGpx } from '../src/gpx';
import { line, toGpx } from './helpers';

describe('parseGpx', () => {
  it('lit une trace trk/trkseg avec altitude', () => {
    const pts = line(45, 5, 0, 1000, 100, (d) => 100 + d / 10);
    const g = parseGpx(toGpx(pts, { name: 'Col test' }));
    expect(g.name).toBe('Col test');
    expect(g.points).toHaveLength(pts.length);
    expect(g.hasElevation).toBe(true);
    expect(g.points[3].ele).toBeCloseTo(130, 5);
  });

  it('concatène plusieurs segments et plusieurs traces', () => {
    const xml = `<gpx><trk><trkseg><trkpt lat="45" lon="5"/><trkpt lat="45.001" lon="5"/></trkseg>
      <trkseg><trkpt lat="45.002" lon="5"/></trkseg></trk><trk><trkseg><trkpt lat="45.003" lon="5"/></trkseg></trk></gpx>`;
    const g = parseGpx(xml);
    expect(g.points.map((p) => p.lat)).toEqual([45, 45.001, 45.002, 45.003]);
    expect(g.hasElevation).toBe(false);
  });

  it('lit une route rte/rtept', () => {
    const pts = line(44, 6, 90, 500, 50);
    const g = parseGpx(toGpx(pts, { route: true, name: 'Route' }));
    expect(g.points).toHaveLength(pts.length);
    expect(g.name).toBe('Route');
  });

  it('gère les préfixes d\'espace de noms', () => {
    const xml = `<gpx:gpx xmlns:gpx="http://www.topografix.com/GPX/1/1"><gpx:trk><gpx:trkseg>
      <gpx:trkpt lat="45" lon="5"><gpx:ele>12</gpx:ele></gpx:trkpt><gpx:trkpt lat="45.01" lon="5"><gpx:ele>13</gpx:ele></gpx:trkpt>
      </gpx:trkseg></gpx:trk></gpx:gpx>`;
    expect(parseGpx(xml).points).toHaveLength(2);
  });

  it('refuse les fichiers vides, invalides ou dangereux', () => {
    expect(() => parseGpx('')).toThrow(GpxError);
    expect(() => parseGpx('<html></html>')).toThrow(/pas un GPX/);
    expect(() => parseGpx('<gpx><trk><trkseg><trkpt lat="45" lon="5"/></trkseg></trk></gpx>')).toThrow(/aucun tracé/);
    expect(() => parseGpx('<!DOCTYPE x [<!ENTITY a "b">]><gpx></gpx>')).toThrow(/entités/);
    expect(() => parseGpx('<gpx><trk><trkseg><trkpt lat="200" lon="5"/><trkpt lat="91" lon="5"/></trkseg></trk></gpx>')).toThrow(GpxError);
  });

  it('exporte un GPX relisible', () => {
    const xml = buildGpx('Sortie <test> & co', [
      { t: Date.UTC(2026, 5, 1, 8), lat: 45, lon: 5, ele: 100 },
      { t: Date.UTC(2026, 5, 1, 8, 0, 5), lat: 45.0005, lon: 5, ele: null },
    ]);
    const g = parseGpx(xml);
    expect(g.name).toBe('Sortie <test> & co');
    expect(g.points).toHaveLength(2);
    expect(xml).toContain('<time>2026-06-01T08:00:05.000Z</time>');
  });
});
