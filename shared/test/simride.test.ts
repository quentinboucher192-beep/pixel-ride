import { describe, expect, it } from 'vitest';
import { LiveEngine } from '../src/engine';
import { buildProfile } from '../src/profile';
import { planRide } from '../src/simride';
import type { Checkpoint } from '../src/types';
import { line } from './helpers';

describe('cycliste virtuel (mode simulation)', () => {
  const profile = buildProfile(line(45, 5, 0, 10_000, 20, (d) => (d < 4000 ? 100 : d < 6000 ? 100 + (d - 4000) * 0.08 : 260)));
  const cps: Checkpoint[] = [
    { id: 'r', name: 'Ravito', kind: 'ravito', lat: 0, lon: 0, distM: 3000, note: '' },
    { id: 's', name: 'Sommet', kind: 'sommet', lat: 0, lon: 0, distM: 6000, note: '' },
  ];

  it('roule tout le parcours, plus lentement en montée, avec ses arrêts', () => {
    const t0 = 1_700_000_000_000;
    const pts = planRide(profile, cps, t0, { flatKmh: 25 });
    for (let i = 1; i < pts.length; i++) expect(pts[i].t).toBeGreaterThan(pts[i - 1].t);
    const durS = (pts[pts.length - 1].t - t0) / 1000;
    // 8 km de plat à 25 km/h (~19 min), 2 km à 8 % (~10 km/h, ~12 min), 5 min de ravito, 1 min au sommet.
    expect(durS).toBeGreaterThan(30 * 60);
    expect(durS).toBeLessThan(42 * 60);

    // Rejouée dans le moteur du direct : arrivée, deux pauses détectées, checkpoints franchis.
    const engine = new LiveEngine(profile, cps, [], {});
    for (const p of pts) engine.push(p);
    const st = engine.stats()!;
    expect(st.arrived).toBe(true);
    expect(st.pauseCount).toBe(2);
    expect(engine.passes.map((p) => p.checkpointId)).toEqual(['r', 's']);
    expect(st.avgMovingKmh).toBeGreaterThan(18);
    expect(st.avgMovingKmh).toBeLessThan(26);
  });

  it('est reproductible pour une même graine', () => {
    const a = planRide(profile, [], 0, { seed: 7 });
    const b = planRide(profile, [], 0, { seed: 7 });
    expect(b).toEqual(a);
    expect(planRide(profile, [], 0, { seed: 8 })).not.toEqual(a);
  });
});
