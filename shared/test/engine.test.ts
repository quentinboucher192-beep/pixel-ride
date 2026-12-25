import { describe, expect, it } from 'vitest';
import { LiveEngine } from '../src/engine';
import { destination } from '../src/geo';
import { buildProfile } from '../src/profile';
import type { Checkpoint, EngineEvent, Segment, TrackPoint } from '../src/types';
import { line, ride, stay } from './helpers';

const climbEle = (d: number) => (d < 3000 ? 100 : d < 6000 ? 100 + (d - 3000) * 0.06 : 280);
const routePts = line(45, 5, 0, 10000, 25, climbEle);
const profile = buildProfile(routePts);
const T0 = Date.UTC(2026, 5, 1, 7, 0, 0);

const checkpoints: Checkpoint[] = [
  { id: 'cp1', name: 'Pied du col', kind: 'ville', lat: 0, lon: 0, distM: 3000, note: '' },
  { id: 'cp2', name: 'Sommet', kind: 'sommet', lat: 0, lon: 0, distM: 6000, note: '' },
];
const segments: Segment[] = [
  { id: 's1', name: 'Le col', kind: 'boss', color: '#e04040', startM: 3000, endM: 6000, gainM: 180, avgGrade: 6, maxGrade: 6.2 },
];

function feed(engine: LiveEngine, pts: TrackPoint[]): EngineEvent[] {
  return pts.flatMap((p) => engine.push(p));
}

describe('LiveEngine', () => {
  it('départ en cours de parcours : D+ fait compté depuis le point de départ, pas depuis le début', () => {
    // Départ au km 4,5, en pleine montée (90 m de D+ déjà derrière sur le parcours).
    const e = new LiveEngine(profile, checkpoints, segments);
    feed(e, ride(routePts, 25 / 3.6, T0, 4500, 4510));
    expect(e.stats()!.gainDoneM).toBe(0);
    expect(e.stats()!.distDoneM).toBeLessThan(20);
    // Jusqu'au sommet (km 6) : 90 m de D+ faits, pas 180.
    feed(e, ride(routePts, 25 / 3.6, T0 + 2000, 4510, 6500));
    const s = e.stats()!;
    expect(s.gainDoneM).toBeGreaterThan(85);
    expect(s.gainDoneM).toBeLessThan(95);
    expect(s.gainRemainingM).toBe(0);
  });

  it('calcule distances, vitesses, D+ restant et passages', () => {
    const e = new LiveEngine(profile, checkpoints, segments);
    const pts = ride(routePts, 25 / 3.6, T0, 0, 4500);
    const ev = feed(e, pts);
    const s = e.stats()!;
    expect(s.distDoneM).toBeGreaterThan(4400);
    expect(s.distDoneM).toBeLessThan(4600);
    expect(s.distOnRouteM).toBeCloseTo(4500, -2);
    expect(s.speedKmh).toBeCloseTo(25, 0);
    expect(s.avgMovingKmh).toBeCloseTo(25, 0);
    expect(s.pauseCount).toBe(0);
    expect(s.gainRemainingM).toBeGreaterThan(80);
    expect(s.gainRemainingM).toBeLessThan(100);
    expect(s.gradePct).toBeCloseTo(6, 0);
    expect(s.nextCheckpoint?.id).toBe('cp2');
    expect(s.nextCheckpoint?.distM).toBeCloseTo(1500, -2);
    expect(s.segment?.id).toBe('s1');
    expect(s.segment?.progress).toBeCloseTo(0.5, 1);
    expect(s.eta).not.toBeNull();
    expect(s.battery).toBe(80);
    expect(ev.filter((x) => x.type === 'checkpoint')).toHaveLength(1);
    expect(ev.find((x) => x.type === 'segment_start')).toBeTruthy();
  });

  it('détecte une pause automatique et la reprise', () => {
    const e = new LiveEngine(profile, [], [], { pauseDelayS: 20, pauseSpeedKmh: 3 });
    const a = ride(routePts, 20 / 3.6, T0, 0, 1000);
    const stop = stay(a[a.length - 1], 120);
    const b = ride(routePts, 20 / 3.6, stop[stop.length - 1].t + 1000, 1000, 2000);
    const ev = feed(e, [...a, ...stop, ...b]);
    const s = e.stats()!;
    expect(ev.filter((x) => x.type === 'pause')).toHaveLength(1);
    expect(ev.filter((x) => x.type === 'resume')).toHaveLength(1);
    expect(s.pauseCount).toBe(1);
    expect(s.pauseS).toBeGreaterThanOrEqual(115);
    expect(s.pauseS).toBeLessThanOrEqual(125);
    expect(s.avgMovingKmh).toBeCloseTo(20, 0);
    expect(s.avgTotalKmh).toBeLessThan(15.5);
    expect(s.avgTotalKmh).toBeGreaterThan(14);
    expect(s.paused).toBe(false);
  });

  it('compte un trou immobile comme une pause et un trou en mouvement comme du roulage', () => {
    const e = new LiveEngine(profile);
    const a = ride(routePts, 20 / 3.6, T0, 0, 500);
    const last = a[a.length - 1];
    // Trou de 5 minutes sans bouger.
    const still = { ...last, t: last.t + 300_000 };
    // Puis trou de 2 minutes en roulant (tunnel) : ~667 m.
    const far = ride(routePts, 20 / 3.6, still.t + 120_000, 500 + 667, 1300);
    feed(e, [...a, still, ...far]);
    const s = e.stats()!;
    expect(s.pauseCount).toBe(1);
    expect(s.pauseS).toBeGreaterThanOrEqual(299);
    expect(s.distDoneM).toBeGreaterThan(1250);
    expect(s.paused).toBe(false);
  });

  it('gère la pause manuelle sans double comptage', () => {
    const e = new LiveEngine(profile);
    const a = ride(routePts, 20 / 3.6, T0, 0, 500);
    feed(e, a);
    const tPause = a[a.length - 1].t + 1000;
    expect(e.control(tPause, 'pause')[0]).toMatchObject({ type: 'pause', manual: true });
    e.tick(tPause + 60_000);
    expect(e.stats()!.pauseCurrentS).toBe(60);
    const ev = e.control(tPause + 600_000, 'resume');
    expect(ev[0]).toMatchObject({ type: 'resume', pauseS: 600 });
    const b = ride(routePts, 20 / 3.6, tPause + 601_000, 500, 1000);
    feed(e, b);
    const s = e.stats()!;
    expect(s.pauseCount).toBe(1);
    expect(s.pauseS).toBe(600);
    expect(s.avgMovingKmh).toBeGreaterThan(18);
  });

  it('signale une sortie de parcours puis le retour', () => {
    const e = new LiveEngine(profile, [], [], { offRouteM: 50, offRouteDelayS: 20 });
    const a = ride(routePts, 20 / 3.6, T0, 0, 1000);
    feed(e, a);
    const last = a[a.length - 1];
    const off: TrackPoint[] = [];
    for (let i = 1; i <= 40; i++) {
      const q = destination(last.lat, last.lon, 90, 150 + i);
      off.push({ t: last.t + i * 1000, lat: q.lat, lon: q.lon, ele: 120, spd: 5 });
    }
    const ev = feed(e, off);
    expect(ev.find((x) => x.type === 'off_route' && x.on)).toBeTruthy();
    expect(e.stats()!.offRoute).toBe(true);
    const back = ride(routePts, 20 / 3.6, off[off.length - 1].t + 1000, 1100, 1200);
    const ev2 = feed(e, back);
    expect(ev2.find((x) => x.type === 'off_route' && !x.on)).toBeTruthy();
  });

  it('chronomètre le segment et détecte l\'arrivée', () => {
    const e = new LiveEngine(profile, checkpoints, segments);
    const ev = feed(e, ride(routePts, 18 / 3.6, T0));
    const end = ev.find((x) => x.type === 'segment_end');
    expect(end && end.type === 'segment_end' && end.result.avgSpeedKmh).toBeCloseTo(18, 0);
    expect(ev.find((x) => x.type === 'arrived')).toBeTruthy();
    const s = e.stats()!;
    expect(s.arrived).toBe(true);
    expect(s.distRemainingM).toBeLessThan(50);
    expect(s.gainRemainingM).toBe(0);
    expect(e.passes.map((p) => p.checkpointId)).toEqual(['cp1', 'cp2']);
    expect(e.results).toHaveLength(1);
  });

  it('boucle à l\'arrivée un segment qui finit au bout du parcours (découpage complet)', () => {
    const cut: Segment[] = [
      { id: 'a', name: 'Plat 1', kind: 'plat', color: '#9be564', startM: 0, endM: 3000, gainM: 0, avgGrade: 0, maxGrade: 0 },
      { id: 'b', name: 'Grosse montée 1', kind: 'grosse_montee', color: '#e5484d', startM: 3000, endM: 6000, gainM: 180, avgGrade: 6, maxGrade: 6.2 },
      { id: 'c', name: 'Plat 2', kind: 'plat', color: '#9be564', startM: 6000, endM: Math.round(profile.totalDist), gainM: 0, avgGrade: 0, maxGrade: 0 },
    ];
    const e = new LiveEngine(profile, [], cut);
    const ev = feed(e, ride(routePts, 18 / 3.6, T0));
    expect(e.results.map((r) => r.segmentId)).toEqual(['a', 'b', 'c']);
    // Le dernier segment est bouclé juste avant l'annonce de l'arrivée.
    const order = ev.filter((x) => x.type === 'segment_end' || x.type === 'arrived').map((x) => x.type);
    expect(order.slice(-2)).toEqual(['segment_end', 'arrived']);
    expect(e.results[2].avgSpeedKmh).toBeGreaterThan(15);
  });

  it('annonce la prochaine montée (pas les plats ni les descentes)', () => {
    const cut: Segment[] = [
      { id: 'a', name: 'Plat 1', kind: 'plat', color: '#9be564', startM: 0, endM: 3000, gainM: 0, avgGrade: 0, maxGrade: 0 },
      { id: 'b', name: 'Grosse montée 1', kind: 'grosse_montee', color: '#e5484d', startM: 3000, endM: 6000, gainM: 180, avgGrade: 6, maxGrade: 6.2 },
      { id: 'c', name: 'Descente 1', kind: 'descente', color: '#2ec4b6', startM: 6000, endM: 7000, gainM: 0, avgGrade: -3, maxGrade: 0 },
      { id: 'd', name: 'Raidard 1', kind: 'raidard', color: '#b15cff', startM: 7000, endM: 7800, gainM: 60, avgGrade: 7.5, maxGrade: 11 },
      { id: 'e', name: 'Plat 2', kind: 'plat', color: '#9be564', startM: 7800, endM: Math.round(profile.totalDist), gainM: 0, avgGrade: 0, maxGrade: 0 },
    ];
    const e = new LiveEngine(profile, [], cut);
    const pts = ride(routePts, 20 / 3.6, T0);
    let i = 0;
    const at = (d: number) => {
      while (i < pts.length && (e.stats()?.distOnRouteM ?? 0) < d) e.push(pts[i++]);
      return e.stats()!;
    };
    // Au départ : la grosse montée, à 3 km du pied, avec son heure estimée une fois le rythme connu.
    let s = at(1500);
    expect(s.nextClimb).toMatchObject({ id: 'b', kind: 'grosse_montee', lengthM: 3000, gainM: 180, avgGrade: 6 });
    expect(s.nextClimb!.distM).toBeGreaterThan(1400);
    expect(s.nextClimb!.distM).toBeLessThan(1600);
    expect(s.nextClimb!.eta).toBeGreaterThan(s.t);
    // Dans la grosse montée : la suivante est le raidard (la descente est sautée).
    s = at(4000);
    expect(s.segment?.id).toBe('b');
    expect(s.nextClimb?.id).toBe('d');
    // Après le raidard : plus aucune montée.
    s = at(8500);
    expect(s.nextClimb).toBeNull();
  });

  it('masque la position sur demande', () => {
    const e = new LiveEngine(profile);
    feed(e, ride(routePts, 5, T0, 0, 100));
    const s = e.stats({ hidden: true })!;
    expect(s.lat).toBeNull();
    expect(s.hidden).toBe(true);
  });

  it('ignore les points en double ou dans le désordre', () => {
    const e = new LiveEngine(profile);
    const a = ride(routePts, 5, T0, 0, 200);
    feed(e, a);
    const before = e.stats()!;
    feed(e, a.slice(0, 10));
    expect(e.stats()!.distDoneM).toBe(before.distDoneM);
  });
});

describe('vitesse max et énergie', () => {
  const flat = line(45, 5, 0, 10000, 25, () => 100);
  const flatProfile = buildProfile(flat);

  it('vitesse max juste avec des points espacés de 4 ou 5 s (simulation, GPS économe)', () => {
    for (const every of [4, 5]) {
      const e = new LiveEngine(flatProfile);
      const pts = ride(flat, 25 / 3.6, T0, 0, 6000).filter((_, i) => i % every === 0);
      feed(e, pts);
      expect(e.stats()!.maxSpeedKmh).toBeCloseTo(25, 0);
    }
  });

  it('un pic GPS isolé ne fait pas la vitesse max', () => {
    const e = new LiveEngine(flatProfile);
    const pts = ride(flat, 25 / 3.6, T0, 0, 3000);
    pts[200] = { ...pts[200], spd: 25 }; // 90 km/h pendant une seconde
    feed(e, pts);
    const max = e.stats()!.maxSpeedKmh;
    expect(max).toBeGreaterThanOrEqual(25);
    expect(max).toBeLessThan(45);
  });

  it('estime les kcal : ~140 kcal pour 10 km à 25 km/h sur le plat, bien plus avec un col', () => {
    const e = new LiveEngine(flatProfile, [], [], { massKg: 85 });
    feed(e, ride(flat, 25 / 3.6, T0));
    const flatKcal = e.stats()!.kcal;
    expect(flatKcal).toBeGreaterThan(115);
    expect(flatKcal).toBeLessThan(170);

    const climb = new LiveEngine(profile, [], [], { massKg: 85 });
    feed(climb, ride(routePts, 15 / 3.6, T0));
    // 180 m de montée × 85 kg ≈ 150 kJ de plus, à 15 km/h (moins d'air).
    const climbKcal = climb.stats()!.kcal;
    expect(climbKcal).toBeGreaterThan(flatKcal + 60);

    // Plus lourd : plus de kcal ; en pause : rien de plus.
    const heavy = new LiveEngine(flatProfile, [], [], { massKg: 110 });
    feed(heavy, ride(flat, 25 / 3.6, T0));
    expect(heavy.stats()!.kcal).toBeGreaterThan(flatKcal);
    const last = ride(flat, 25 / 3.6, T0).at(-1)!;
    feed(e, stay(last, 120));
    expect(e.stats()!.kcal).toBeLessThanOrEqual(flatKcal + 1);
  });
});
