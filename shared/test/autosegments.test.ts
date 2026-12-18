import { describe, expect, it } from 'vitest';
import { autoSegments, buildProfile } from '../src/profile';
import { line } from './helpers';

/** Altitude par morceaux : [longueur (m), pente (%)] bout à bout, départ à 100 m. */
function piecewise(parts: [number, number][]) {
  return (d: number) => {
    let e = 100;
    let at = 0;
    for (const [len, pct] of parts) {
      const x = Math.min(len, Math.max(0, d - at));
      e += (x * pct) / 100;
      at += len;
      if (d <= at) break;
    }
    return e;
  };
}

describe('autoSegments', () => {
  // Plat 4 km, grosse montée 3 km à 5 % (150 m), plat 2 km, raidard 400 m à 10 %, descente 2 km à −4 %,
  // plat 2 km, petite montée 1,5 km à 3 % (45 m), plat 2 km avec une bosse de 5 m.
  const parts: [number, number][] = [
    [4000, 0],
    [3000, 5],
    [2000, 0],
    [400, 10],
    [2000, -4],
    [2000, 0],
    [1500, 3],
    [1000, 0.5],
    [1000, -0.5],
  ];
  const total = parts.reduce((s, [l]) => s + l, 0);
  const p = buildProfile(line(45, 5, 0, total, 20, piecewise(parts)));
  const segs = autoSegments(p);

  it('couvre tout le parcours, bout à bout, sans trou', () => {
    expect(segs[0].startM).toBe(0);
    expect(segs[segs.length - 1].endM).toBe(Math.round(p.totalDist));
    for (let i = 1; i < segs.length; i++) expect(segs[i].startM).toBe(segs[i - 1].endM);
  });

  it('reconnaît plats, grosse montée, raidard, descente et montée, dans l’ordre', () => {
    expect(segs.map((s) => s.kind)).toEqual(['plat', 'grosse_montee', 'plat', 'raidard', 'descente', 'plat', 'montee', 'plat']);
  });

  it('place les limites au pied et au sommet (à 150 m près)', () => {
    const big = segs.find((s) => s.kind === 'grosse_montee')!;
    expect(Math.abs(big.startM - 4000)).toBeLessThan(150);
    expect(Math.abs(big.endM - 7000)).toBeLessThan(150);
    expect(big.gainM).toBeGreaterThan(130);
    const wall = segs.find((s) => s.kind === 'raidard')!;
    expect(Math.abs(wall.startM - 9000)).toBeLessThan(150);
    expect(wall.avgGrade).toBeGreaterThan(7);
  });

  it('nomme chaque segment avec son type, son numéro et son km de départ', () => {
    expect(segs[1].name).toMatch(/^Grosse montée 1 \(km [34],\d\)$/);
    expect(segs[0].name).toBe('Plat 1 (km 0,0)');
  });

  it('suit les réglages : seuil de grosse montée et de raidard', () => {
    const strict = autoSegments(p, { bigClimbGain: 200, steepGrade: 12 });
    expect(strict.some((s) => s.kind === 'grosse_montee')).toBe(false);
    expect(strict.some((s) => s.kind === 'raidard')).toBe(false);
    expect(strict.filter((s) => s.kind === 'montee')).toHaveLength(3);
  });

  it('un parcours tout plat (petites bosses comprises) ne fait qu’un plat', () => {
    const flat = buildProfile(line(45, 5, 0, 8000, 25, (d) => 100 + 4 * Math.sin(d / 300)));
    const s = autoSegments(flat);
    expect(s).toHaveLength(1);
    expect(s[0].kind).toBe('plat');
  });
});
