import { describe, expect, it } from 'vitest';
import type { GpxPoint } from '../src/types';
import { destination, haversine } from '../src/geo';
import { parseGpx } from '../src/gpx';
import { buildProfile, cumulativeDistances } from '../src/profile';
import {
  buildRouteGpx,
  completeElevations,
  deleteInBox,
  deleteRange,
  deleteVertex,
  elevationsFromProfile,
  inBox,
  runsInBox,
  densify,
  extend,
  fromCompactPoints,
  indexRange,
  keepRange,
  relocateOnTrack,
  replaceRange,
  reverseTrack,
  softMove,
  toCompactPoints,
} from '../src/trackedit';
import { line } from './helpers';

const total = (pts: { lat: number; lon: number }[]) => {
  const d = cumulativeDistances(pts);
  return d[d.length - 1];
};

describe('édition du tracé', () => {
  const base = line(45, 5, 90, 10_000, 20, (d) => 100 + d / 100); // 10 km vers l'est, 501 points

  it('repère les points d\'une portion', () => {
    const dist = cumulativeDistances(base);
    expect(indexRange(dist, 990, 2010)).toEqual([50, 100]);
    expect(indexRange(dist, 2010, 990)).toEqual([50, 100]);
    expect(indexRange(dist, 1005, 1010)).toEqual([51, 51]);
  });

  it('garde seulement une portion (rogner)', () => {
    const kept = keepRange(base, 2000, 7000);
    expect(total(kept)).toBeCloseTo(5000, -1);
    expect(kept[0].ele).toBeCloseTo(120, 5);
  });

  it('supprime une portion et relie les deux bouts', () => {
    const cut = deleteRange(base, 2990, 4010);
    expect(cut.length).toBe(base.length - 51);
    // Les deux bouts (2 980 m et 4 020 m) sont reliés en ligne droite.
    expect(haversine(cut[149].lat, cut[149].lon, cut[150].lat, cut[150].lon)).toBeCloseTo(1040, -1);
    expect(cut[150].ele).toBeCloseTo(140.2, 5);
    expect(() => deleteRange(base, 0, 10_000)).toThrow(/deux points/);
  });

  it('redessine une portion par des points de passage (sans altitude, densifiés)', () => {
    const via = destination(base[100].lat, base[100].lon, 0, 1000); // détour de 1 km vers le nord
    const out = replaceRange(base, 1500, 2500, [via]);
    const added = out.filter((p) => p.ele === undefined);
    expect(added.length).toBeGreaterThan(30);
    for (let i = 1; i < out.length; i++) expect(haversine(out[i - 1].lat, out[i - 1].lon, out[i].lat, out[i].lon)).toBeLessThan(51);
    expect(total(out)).toBeGreaterThan(10_900);
  });

  it('prolonge au départ ou à l\'arrivée', () => {
    const end = destination(base[base.length - 1].lat, base[base.length - 1].lon, 90, 500);
    const longer = extend(base, [end], 'end');
    expect(total(longer)).toBeCloseTo(10_500, -1);
    expect(longer[longer.length - 1].lat).toBeCloseTo(end.lat, 9);
    const start = destination(base[0].lat, base[0].lon, 270, 300);
    const before = extend(base, [start], 'start');
    expect(before[0].lat).toBeCloseTo(start.lat, 9);
    expect(total(before)).toBeCloseTo(10_300, -1);
  });

  it('inverse le sens', () => {
    const r = reverseTrack(base);
    expect(r[0]).toBe(base[base.length - 1]);
    expect(base[0].ele).toBe(100);
  });

  it('déplace un point en entraînant ses voisins en douceur', () => {
    const target = destination(base[250].lat, base[250].lon, 0, 200);
    const moved = softMove(base, 250, target.lat, target.lon, 200, 300);
    expect(moved[250].lat).toBeCloseTo(target.lat, 9);
    expect(moved[250].ele).toBeUndefined(); // déplacé de 200 m : altitude à recalculer
    const half = haversine(base[225].lat, base[225].lon, moved[225].lat, moved[225].lon);
    expect(half).toBeGreaterThan(90);
    expect(half).toBeLessThan(110);
    expect(moved[200]).toBe(base[200]);
    expect(moved[300]).toBe(base[300]);
    expect(moved[199]).toBe(base[199]);
    // Un petit déplacement garde l'altitude.
    const nudge = destination(base[250].lat, base[250].lon, 0, 10);
    expect(softMove(base, 250, nudge.lat, nudge.lon, 200, 300)[250].ele).toBe(base[250].ele);
  });

  it('densifie les grands écarts', () => {
    const two = [base[0], base[base.length - 1]];
    const d = densify(two, 50);
    expect(d.length).toBeGreaterThanOrEqual(201);
    for (let i = 1; i < d.length; i++) expect(haversine(d[i - 1].lat, d[i - 1].lon, d[i].lat, d[i].lon)).toBeLessThanOrEqual(50);
  });

  it('format compact aller-retour', () => {
    const c = toCompactPoints([{ lat: 45.1234567, lon: 5.7654321, ele: 412.34 }, { lat: 45.2, lon: 5.8 }]);
    expect(c).toEqual({ lat: [45.123457, 45.2], lon: [5.765432, 5.8], ele: [412.3, null] });
    expect(fromCompactPoints(c)[1].ele).toBeUndefined();
  });

  it('exporte un GPX relisible, avec les checkpoints en waypoints', () => {
    const xml = buildRouteGpx('Col & "Pixel"', base.slice(0, 3), [{ lat: 45, lon: 5, name: 'Ravito <1>', desc: 'eau', type: 'Ravitaillement' }]);
    expect(xml).toContain('<wpt lat="45.000000" lon="5.000000"><name>Ravito &lt;1&gt;</name><desc>eau</desc><type>Ravitaillement</type></wpt>');
    const parsed = parseGpx(xml);
    expect(parsed.name).toBe('Col & "Pixel"');
    expect(parsed.points).toHaveLength(3);
    expect(parsed.points[0].ele).toBe(100);
  });

  it('complète les altitudes manquantes (interpolation ou profil enregistré)', () => {
    const holes = base.map((p, i) => (i > 10 && i < 20 ? { lat: p.lat, lon: p.lon } : p));
    const full = completeElevations(holes);
    expect(full[15].ele).toBeCloseTo(103, 5);
    expect(full[0]).toBe(holes[0]);
    const fromProfile = elevationsFromProfile(holes, buildProfile(base));
    expect(fromProfile[15].ele).toBeCloseTo(103, 0);
  });

  it('recale checkpoints et segments sur le nouveau tracé (position, sinon distance)', () => {
    const oldP = buildProfile(base);
    const cps = [
      { id: 'a', distM: 1000 },
      { id: 'b', distM: 9500 },
    ];
    const segs = [{ id: 's', startM: 2000, endM: 3000 }];
    // Départ rogné de 1 km : tout recule de 1 km, le checkpoint à 1 km devient le départ.
    const trimmed = buildProfile(keepRange(base, 1000, 10_000));
    const r = relocateOnTrack(oldP, trimmed, cps, segs);
    expect(r.checkpoints[0]).toMatchObject({ distM: 0, matched: true });
    expect(r.checkpoints[1].distM).toBeCloseTo(8500, -1);
    expect(r.segments[0]).toMatchObject({ startM: 1000, endM: 2000, matched: true });
    // Sens inversé : distances retournées, segment remis dans l'ordre.
    const rev = relocateOnTrack(oldP, buildProfile(reverseTrack(base)), cps, segs);
    expect(rev.checkpoints[0].distM).toBeCloseTo(9000, -1);
    expect(rev.segments[0]).toMatchObject({ startM: 7000, endM: 8000, matched: true });
    // Fin coupée : le checkpoint à 9,5 km est loin du tracé, il garde sa distance bornée.
    const short = relocateOnTrack(oldP, buildProfile(keepRange(base, 0, 5000)), cps, segs);
    expect(short.checkpoints[1]).toMatchObject({ distM: 5000, matched: false });
  });
});

describe('sélection au carré, suppression d’une poignée', () => {
  // Aller-retour : d'ouest en est sur le 45e parallèle, puis retour un peu plus au nord.
  const pts: GpxPoint[] = [
    ...Array.from({ length: 11 }, (_, i) => ({ lat: 45, lon: 5 + i * 0.001, ele: 100 + i })),
    ...Array.from({ length: 11 }, (_, i) => ({ lat: 45.001, lon: 5.01 - i * 0.001, ele: 110 - i })),
  ];
  // Carré autour de lon 5,004 → 5,006, sur les deux passages.
  const box = { south: 44.9995, north: 45.0015, west: 5.0035, east: 5.0065 };

  it('repère les portions dans le carré, les supprime et relie les trous en ligne droite', () => {
    const runs = runsInBox(pts, box);
    expect(runs).toEqual([
      [4, 6],
      [15, 17],
    ]);
    const out = deleteInBox(pts, box);
    // Plus aucun point d'origine dans le carré (la ligne droite qui relie les trous peut le traverser).
    expect(out.some((p) => p.ele !== undefined && inBox(p, box))).toBe(false);
    // Les points gardés sont dans le même ordre ; les trous (~315 m) reçoivent des points sans altitude.
    const kept = out.filter((p) => p.ele !== undefined);
    expect(kept).toEqual([...pts.slice(0, 4), ...pts.slice(7, 15), ...pts.slice(18)]);
    const added = out.filter((p) => p.ele === undefined);
    expect(added.length).toBe(12);
    expect(added.every((p) => p.lat === 45 || p.lat === 45.001)).toBe(true);
    // Rien dans le carré : tracé inchangé.
    expect(deleteInBox(pts, { south: 46, north: 46.1, west: 5, east: 5.1 })).toBe(pts);
  });

  it('au départ ou à l’arrivée, le tracé est raccourci ; tout supprimer est refusé', () => {
    const start = deleteInBox(pts, { south: 44.999, north: 45.0005, west: 4.999, east: 5.0025 });
    expect(start[0]).toEqual(pts[3]);
    expect(start.at(-1)).toEqual(pts.at(-1));
    expect(() => deleteInBox(pts, { south: 44, north: 46, west: 4, east: 6 })).toThrow('au moins deux points');
  });

  it('supprime une poignée : ligne droite entre ses voisines, ou départ / arrivée raccourcis', () => {
    const mid = deleteVertex(pts, 5, 2, 8);
    expect(mid.slice(0, 3)).toEqual(pts.slice(0, 3));
    expect(mid.filter((p) => p.ele !== undefined)).toEqual([...pts.slice(0, 3), ...pts.slice(8)]);
    expect(mid.some((p) => p.ele === undefined)).toBe(true);
    expect(deleteVertex(pts, 0, 0, 4)[0]).toEqual(pts[4]);
    expect(deleteVertex(pts, 21, 17, 21).at(-1)).toEqual(pts[17]);
  });
});
