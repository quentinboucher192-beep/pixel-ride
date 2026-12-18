import { describe, expect, it } from 'vitest';
import {
  buildProfile,
  decodeProfile,
  detectClimbs,
  difficultyStars,
  encodeProfile,
  profileAt,
  segmentStats,
  sampleForElevation,
  applySampledElevations,
} from '../src/profile';
import { line } from './helpers';

const climbEle = (d: number) => (d < 3000 ? 100 : d < 6000 ? 100 + (d - 3000) * 0.06 : 280);

describe('buildProfile', () => {
  const pts = line(45, 5, 0, 10000, 25, climbEle);
  const p = buildProfile(pts);

  it('rééchantillonne tous les 10 m sur toute la longueur', () => {
    expect(p.totalDist).toBeCloseTo(10000, -1);
    expect(p.dist[1] - p.dist[0]).toBeCloseTo(10, 5);
    expect(p.dist.length).toBeGreaterThan(990);
  });

  it('calcule le D+ et le D-', () => {
    expect(p.totalGain).toBeGreaterThan(170);
    expect(p.totalGain).toBeLessThan(190);
    expect(p.totalLoss).toBeLessThan(5);
  });

  it('calcule la pente locale', () => {
    expect(profileAt(p, 4500).grade).toBeCloseTo(6, 0);
    expect(Math.abs(profileAt(p, 1500).grade)).toBeLessThan(0.5);
  });

  it('simplifie une ligne droite à ses extrémités', () => {
    expect(p.simple.length).toBeLessThan(10);
    expect(p.simple[0]).toBe(0);
    expect(p.simple[p.simple.length - 1]).toBe(p.dist.length - 1);
  });

  it('se code et se décode de façon compacte', () => {
    const c = encodeProfile(p);
    const json = JSON.stringify(c);
    expect(json.length).toBeLessThan(40000);
    const back = decodeProfile(JSON.parse(json));
    expect(back.totalDist).toBeCloseTo(p.totalDist, 0);
    expect(back.totalGain).toBeCloseTo(p.totalGain, 0);
    expect(back.lat[500]).toBeCloseTo(p.lat[500], 4);
  });

  it('donne les statistiques d\'une portion', () => {
    const s = segmentStats(p, 3000, 6000);
    expect(s.lengthM).toBeCloseTo(3000, 0);
    expect(s.gainM).toBeGreaterThan(165);
    expect(s.avgGrade).toBeGreaterThan(5.4);
    expect(s.maxGrade).toBeGreaterThan(5.8);
  });

  it('détecte la montée et la désigne comme BOSS', () => {
    const climbs = detectClimbs(p);
    expect(climbs).toHaveLength(1);
    expect(climbs[0].kind).toBe('boss');
    expect(climbs[0].startM).toBeGreaterThan(2800);
    expect(climbs[0].startM).toBeLessThan(3200);
    expect(climbs[0].endM).toBeGreaterThan(5800);
    expect(climbs[0].endM).toBeLessThan(6200);
  });

  it('ignore les bosses trop courtes ou trop douces', () => {
    const bumpy = line(45, 5, 0, 5000, 25, (d) => 100 + 8 * Math.sin(d / 200));
    expect(detectClimbs(buildProfile(bumpy))).toHaveLength(0);
  });

  it('trouve deux montées séparées par une descente', () => {
    const twoClimbs = line(45, 5, 0, 12000, 25, (d) =>
      d < 2000 ? 100 + d * 0.05 : d < 4000 ? 200 - (d - 2000) * 0.05 : d < 7000 ? 100 + (d - 4000) * 0.08 : 340,
    );
    const climbs = detectClimbs(buildProfile(twoClimbs));
    expect(climbs).toHaveLength(2);
    expect(climbs[1].kind).toBe('boss');
    expect(climbs[0].kind).toBe('montee');
  });

  it('complète les altitudes manquantes', () => {
    const raw = line(45, 5, 0, 2000, 50, climbEle).map((q, i) => (i % 2 ? { lat: q.lat, lon: q.lon } : q));
    const prof = buildProfile(raw);
    expect(Number.isFinite(prof.totalGain)).toBe(true);
  });
});

describe('outils', () => {
  it('note la difficulté', () => {
    expect(difficultyStars(20000, 100)).toBe(1);
    expect(difficultyStars(60000, 800)).toBe(3);
    expect(difficultyStars(100000, 2000)).toBe(4);
    expect(difficultyStars(200000, 4000)).toBe(5);
  });

  it('échantillonne pour un service d\'altitude puis interpole', () => {
    const pts = line(45, 5, 0, 10000, 10).map(({ lat, lon }) => ({ lat, lon }));
    const { indices, dist } = sampleForElevation(pts, 50);
    expect(indices.length).toBeLessThanOrEqual(52);
    const filled = applySampledElevations(pts, indices, indices.map((i) => dist[i] / 100), dist);
    expect(filled[500].ele).toBeCloseTo(50, 0);
  });
});
