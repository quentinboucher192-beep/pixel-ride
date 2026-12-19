import { describe, expect, it } from 'vitest';
import { LiveEngine } from '../src/engine';
import { fmtPace, fmtPaceOrSpeed } from '../src/format';
import { buildProfile } from '../src/profile';
import { planRide } from '../src/simride';
import { SPORT_INFO, sportSpeedFactor } from '../src/sport';
import { stravaActivityName, stravaDescription } from '../src/strava';
import type { SessionSummary } from '../src/types';
import { line, ride } from './helpers';

const T0 = Date.UTC(2026, 5, 1, 7, 0, 0);
const flat = line(45, 5, 0, 10000, 25, () => 100);
const flatProfile = buildProfile(flat);
const steep = line(45, 5, 0, 3000, 25, (d) => 100 + d * 0.25);
const steepProfile = buildProfile(steep);

describe('Sports', () => {
  it('à pied, une montée raide à 2 km/h n’est pas une pause (à vélo, si)', () => {
    const pts = ride(steep, 2 / 3.6, T0, 0, 600);
    const hike = new LiveEngine(steepProfile, [], [], { sport: 'hike' });
    const bike = new LiveEngine(steepProfile, [], [], { sport: 'bike' });
    for (const p of pts) {
      hike.push(p);
      bike.push(p);
    }
    expect(hike.stats()!.pauseCount).toBe(0);
    expect(hike.stats()!.distDoneM).toBeGreaterThan(500);
    expect(bike.stats()!.pauseCount).toBeGreaterThan(0);
  });

  it('estime les kcal à pied : course plus coûteuse que marche, montée en plus', () => {
    const trail = new LiveEngine(flatProfile, [], [], { sport: 'trail', massKg: 70 });
    for (const p of ride(flat, 10 / 3.6, T0)) trail.push(p);
    const hike = new LiveEngine(flatProfile, [], [], { sport: 'hike', massKg: 70 });
    for (const p of ride(flat, 4.5 / 3.6, T0)) hike.push(p);
    // ≈ 1 kcal/kg/km en courant, ≈ 0,6 en marchant (sac compris).
    expect(trail.stats()!.kcal).toBeGreaterThan(560);
    expect(trail.stats()!.kcal).toBeLessThan(760);
    expect(hike.stats()!.kcal).toBeGreaterThan(330);
    expect(hike.stats()!.kcal).toBeLessThan(520);
    const up = new LiveEngine(steepProfile, [], [], { sport: 'hike', massKg: 70 });
    for (const p of ride(steep, 3 / 3.6, T0)) up.push(p);
    // 3 km et ~750 m de D+ : bien plus que 3 km à plat.
    expect(up.stats()!.kcal).toBeGreaterThan(hike.stats()!.kcal * 0.3 + 400);
  });

  it('ne compte pas un saut GPS comme vitesse max à pied', () => {
    const pts = ride(flat, 4 / 3.6, T0, 0, 2000);
    pts[500] = { ...pts[500], lat: pts[500].lat + 0.002, spd: undefined };
    const e = new LiveEngine(flatProfile, [], [], { sport: 'hike' });
    for (const p of pts) e.push(p);
    expect(e.stats()!.maxSpeedKmh).toBeLessThanOrEqual(SPORT_INFO.hike.maxSpeedKmh);
  });

  it('cycliste, traileur et randonneur virtuels : vitesse plausible et pente qui ralentit', () => {
    const dur = (sport: 'bike' | 'trail' | 'hike') => {
      const pts = planRide(flatProfile, [], 0, { sport, seed: 3 });
      return (pts.at(-1)!.t - pts[0].t) / 3600_000;
    };
    expect(dur('bike')).toBeGreaterThan(0.3);
    expect(dur('bike')).toBeLessThan(0.5);
    expect(dur('trail')).toBeGreaterThan(0.85);
    expect(dur('trail')).toBeLessThan(1.2);
    expect(dur('hike')).toBeGreaterThan(1.8);
    expect(dur('hike')).toBeLessThan(2.4);
    for (const sport of ['bike', 'trail', 'hike'] as const) {
      expect(sportSpeedFactor(sport, 15)).toBeLessThan(sportSpeedFactor(sport, 0));
      expect(sportSpeedFactor(sport, 15)).toBeGreaterThan(0.2);
    }
    // Tobler : une légère descente est la pente la plus rapide en marchant.
    expect(sportSpeedFactor('hike', -5)).toBeGreaterThan(sportSpeedFactor('hike', 0));
    expect(sportSpeedFactor('hike', -30)).toBeLessThan(sportSpeedFactor('hike', -5));
  });

  it('affiche l’allure en min/km', () => {
    expect(fmtPace(10)).toBe("6'00");
    expect(fmtPace(12.5)).toBe("4'48");
    expect(fmtPace(0)).toBe("–'–");
    expect(fmtPaceOrSpeed(10, true)).toEqual({ value: "6'00", unit: '/km' });
    expect(fmtPaceOrSpeed(10, false).unit).toBe('km/h');
  });

  it('décrit une sortie trail pour Strava avec l’allure', () => {
    const summary: SessionSummary = {
      distM: 21000,
      elapsedS: 3 * 3600,
      movingS: 2.8 * 3600,
      pauseS: 720,
      pauseCount: 2,
      avgMovingKmh: 7.5,
      avgTotalKmh: 7,
      maxSpeedKmh: 14,
      gainDoneM: 1200,
      arrived: true,
      kcal: 1500,
      messagesCount: 0,
      segments: [],
    } as unknown as SessionSummary;
    const text = stravaDescription({ routeName: 'Les crêtes', routeDistM: 21000, routeGainM: 1200, summary, simFactor: null, sport: 'trail' });
    expect(text).toContain("Allure moyenne : 8'00 /km");
    expect(text).not.toContain('km/h');
    const sim = stravaDescription({ routeName: 'Les crêtes', routeDistM: 21000, routeGainM: 1200, summary, simFactor: 60, sport: 'hike' });
    expect(sim).toContain('randonneur virtuel');
    expect(stravaActivityName('', null, 'hike')).toBe('Randonnée');
  });
});
