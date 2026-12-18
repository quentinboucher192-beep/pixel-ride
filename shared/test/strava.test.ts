import { describe, expect, it } from 'vitest';
import { buildGpx, shiftTrackToEnd, stravaActivityName, stravaDescription, STRAVA_DESCRIPTION_MAX, type SessionSummary } from '../src';

const summary = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  distM: 84_200,
  elapsedS: 3 * 3600 + 600,
  movingS: 3 * 3600,
  pauseS: 600,
  pauseCount: 2,
  avgMovingKmh: 28.07,
  avgTotalKmh: 26.6,
  maxSpeedKmh: 61.3,
  gainDoneM: 1240,
  kcal: 2150,
  arrived: true,
  passes: [],
  segments: [
    { segmentId: 'a', name: 'Col du Test', kind: 'grosse_montee', startedAt: 0, endedAt: 1, durationS: 1520, avgSpeedKmh: 14.2 },
    { segmentId: 'b', name: 'Plaine', kind: 'plat', startedAt: 0, endedAt: 1, durationS: 900, avgSpeedKmh: 33 },
    { segmentId: 'c', name: 'Le mur', kind: 'raidard', startedAt: 0, endedAt: 1, durationS: 95, avgSpeedKmh: 9.8 },
  ],
  messagesCount: 7,
  ...over,
});

describe('activité Strava', () => {
  it('nom : préfixe SIMULATION pour une simulation', () => {
    expect(stravaActivityName('Tour du lac', null)).toBe('Tour du lac');
    expect(stravaActivityName('Tour du lac', 60)).toBe('SIMULATION · Tour du lac');
    expect(stravaActivityName('  ', null)).toBe('Sortie vélo');
  });

  it('description : parcours, temps, vitesses, pauses, énergie, montées seulement, messages, replay', () => {
    const d = stravaDescription({ routeName: 'Tour du lac', routeDistM: 85_000, routeGainM: 1300, summary: summary(), simFactor: null, replayUrl: 'https://x.test/replay/s_1' });
    const n = (s: string) => s.replace(/\u00a0/g, ' ');
    expect(n(d)).toContain('Parcours « Tour du lac » : 85,0 km · D+ 1 300 m');
    expect(n(d)).toContain('Réalisé : 84,2 km · D+ 1 240 m · arrivée atteinte');
    expect(n(d)).toContain('Temps en mouvement : 3 h 00 (total 3 h 10)');
    expect(n(d)).toContain('Vitesse moyenne : 28,1 km/h · max 61,3 km/h');
    expect(n(d)).toContain('Pauses : 2 (10 min)');
    expect(n(d)).toContain('Énergie estimée : 2 150 kcal');
    expect(n(d)).toContain('• Col du Test (grosse montée) : 25 min à 14,2 km/h');
    expect(n(d)).toContain('• Le mur (raidard) : 1 min à 9,8 km/h');
    expect(d).not.toContain('Plaine');
    expect(d).toContain('7 messages des amis');
    expect(d).toContain('Replay : https://x.test/replay/s_1');
    expect(d).not.toContain('SIMULÉE');
    const sim = stravaDescription({ routeName: 'Tour du lac', routeDistM: 85_000, routeGainM: 1300, summary: summary({ pauseCount: 0, messagesCount: 1, segments: [] }), simFactor: 120 });
    expect(sim.startsWith('Sortie SIMULÉE par Que des watts (cycliste virtuel, temps ×120)')).toBe(true);
    expect(sim).not.toContain('Pauses');
    expect(sim).not.toContain('Montées');
    expect(sim).toContain('1 message des amis');
    expect(sim).not.toContain('Replay');
    const long = stravaDescription({ routeName: 'x'.repeat(3000), routeDistM: 1, routeGainM: 1, summary: summary(), simFactor: null });
    expect(long.length).toBe(STRAVA_DESCRIPTION_MAX);
  });

  it('trace d’une simulation décalée pour finir à l’heure de fin ; GPX avec le sport', () => {
    const pts = [0, 4000, 8000].map((dt, i) => ({ t: 1_000_000 + dt, lat: 45 + i * 0.001, lon: 5, ele: 200 + i }));
    const shifted = shiftTrackToEnd(pts, 500_000);
    expect(shifted.map((p) => p.t)).toEqual([492_000, 496_000, 500_000]);
    expect(shifted[1].lat).toBe(pts[1].lat);
    expect(shiftTrackToEnd([], 5)).toEqual([]);
    const xml = buildGpx('Sortie', shifted, { type: 'cycling' });
    expect(xml).toContain('<trk><name>Sortie</name><type>cycling</type><trkseg>');
    expect(buildGpx('Sortie', shifted)).not.toContain('<type>');
  });
});
