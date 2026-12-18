import { describe, expect, it } from 'vitest';
import { destination } from '../src/geo';
import { RouteMatcher } from '../src/matcher';
import { buildProfile } from '../src/profile';
import { line, outAndBack } from './helpers';

describe('RouteMatcher', () => {
  it('projette un point décalé sur une ligne droite', () => {
    const p = buildProfile(line(45, 5, 0, 5000, 50));
    const m = new RouteMatcher(p);
    const q = destination(45, 5, 0, 2000);
    const off = destination(q.lat, q.lon, 90, 30);
    const r = m.match(off.lat, off.lon, null);
    expect(r.dist).toBeCloseTo(2000, -1);
    expect(r.offset).toBeCloseTo(30, 0);
  });

  it('distingue l\'aller et le retour grâce à la distance précédente', () => {
    const p = buildProfile(outAndBack(3000));
    const m = new RouteMatcher(p);
    const q = destination(45, 5, 0, 1000);
    expect(m.match(q.lat, q.lon, null).dist).toBeCloseTo(1000, -1);
    expect(m.match(q.lat, q.lon, 900).dist).toBeCloseTo(1000, -1);
    // Au retour (~5 000 m le long du parcours), le même lieu se projette sur la partie retour.
    const r = m.match(q.lat, q.lon, 4900);
    expect(r.dist).toBeGreaterThan(4800);
    expect(r.dist).toBeLessThan(5200);
  });

  it('se raccroche au parcours après un détour', () => {
    const p = buildProfile(line(45, 5, 0, 10000, 50));
    const m = new RouteMatcher(p);
    const q = destination(45, 5, 0, 8000);
    const r = m.match(q.lat, q.lon, 1000);
    expect(r.dist).toBeCloseTo(8000, -1);
  });
});
