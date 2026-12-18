import { describe, expect, it } from 'vitest';
import { decodeTrack, encodeTrack } from '../src/compact';
import { fmtAgo, fmtChrono, fmtClock, fmtDistance, fmtDuration, fmtGrade, fmtMeters, fmtSpeed } from '../src/format';
import { inPrivacyZone } from '../src/privacy';
import { buildProfile } from '../src/profile';
import { TimelineBuilder } from '../src/replay';
import { parseOpenMeteo, weatherLabel } from '../src/weather';
import { relativeWind } from '../src/wind';
import { line, ride } from './helpers';

describe('vent relatif', () => {
  it('vent de face, de dos et de côté', () => {
    expect(relativeWind(0, 20, 0)).toMatchObject({ label: 'FACE', headKmh: 20 });
    expect(relativeWind(180, 20, 0)).toMatchObject({ label: 'DOS', headKmh: -20 });
    expect(relativeWind(90, 20, 0).label).toBe('CÔTÉ D');
    expect(relativeWind(270, 20, 0).label).toBe('CÔTÉ G');
    expect(relativeWind(350, 20, 10).label).toBe('FACE');
    expect(relativeWind(10, 2, 0).label).toBe('CALME');
    expect(relativeWind(0, 20, 0).arrowDeg).toBe(180);
  });
});

describe('trace compacte', () => {
  it('aller-retour sans perte significative', () => {
    const pts = ride(line(45.123456, 5.654321, 30, 2000, 20, (d) => 300 + d / 50), 6, 1_750_000_000_000);
    const c = encodeTrack(pts);
    const back = decodeTrack(JSON.parse(JSON.stringify(c)));
    expect(back).toHaveLength(pts.length);
    expect(back[100].t).toBe(pts[100].t);
    expect(back[100].lat).toBeCloseTo(pts[100].lat, 4);
    expect(back[100].lon).toBeCloseTo(pts[100].lon, 4);
    expect(back[100].ele!).toBeCloseTo(pts[100].ele!, 0);
    expect(back[100].spd!).toBeCloseTo(6, 1);
  });
});

describe('formats français', () => {
  it('formate les valeurs', () => {
    expect(fmtSpeed(12.44)).toBe('12,4');
    expect(fmtDistance(850)).toBe('850\u00a0m');
    expect(fmtDistance(12400)).toBe('12,4\u00a0km');
    expect(fmtMeters(1234)).toBe('1\u00a0234\u00a0m');
    expect(fmtGrade(6.84)).toBe('+6,8\u00a0%');
    expect(fmtGrade(-3)).toBe('−3,0\u00a0%');
    expect(fmtDuration(45)).toBe('45\u00a0s');
    expect(fmtDuration(3900)).toBe('1\u00a0h\u00a005');
    expect(fmtChrono(3909)).toBe('1:05:09');
    expect(fmtClock(Date.UTC(2026, 6, 1, 12, 5))).toBe('14\u00a0h\u00a005');
    expect(fmtAgo(8)).toBe('il y a 8\u00a0s');
  });
});

describe('météo', () => {
  it('lit la réponse Open-Meteo', () => {
    const w = parseOpenMeteo(
      { current: { temperature_2m: 18.2, apparent_temperature: 17, wind_speed_10m: 14, wind_direction_10m: 250, wind_gusts_10m: 30, weather_code: 3, precipitation: 0 } },
      1,
    );
    expect(w).toMatchObject({ tempC: 18.2, windKmh: 14, windDirDeg: 250, gustKmh: 30, code: 3 });
    expect(parseOpenMeteo({}, 0)).toBeNull();
    expect(weatherLabel(63)).toBe('Pluie');
  });
});

describe('zones de confidentialité', () => {
  it('détecte une position dans un cercle', () => {
    const z = [{ name: 'Maison', lat: 45, lon: 5, radiusM: 500 }];
    expect(inPrivacyZone(45.001, 5, z)).toBe(true);
    expect(inPrivacyZone(45.01, 5, z)).toBe(false);
  });
});

describe('chronologie de replay', () => {
  it('rejoue la trace et retrouve l\'état à un instant donné', () => {
    const route = line(45, 5, 0, 3000, 25);
    const profile = buildProfile(route);
    const pts = ride(route, 5, 1_000_000);
    const tl = new TimelineBuilder(profile, [], [], {}, 5000);
    tl.push(pts.slice(0, 300));
    tl.push(pts.slice(300));
    tl.finish();
    expect(tl.at(999_999)).toBeNull();
    const mid = tl.at(1_000_000 + 200_000)!;
    expect(mid.stats.distDoneM).toBeGreaterThan(950);
    expect(mid.stats.distDoneM).toBeLessThan(1010);
    expect(tl.at(Infinity)!.stats.distDoneM).toBeGreaterThan(2900);
  });

  it('applique les pauses manuelles', () => {
    const route = line(45, 5, 0, 3000, 25);
    const profile = buildProfile(route);
    const a = ride(route, 5, 1_000_000, 0, 1000);
    const tP = a[a.length - 1].t + 1000;
    const b = ride(route, 5, tP + 300_000, 1000, 2000);
    const tl = new TimelineBuilder(profile, [], [], {}, 5000);
    tl.addControls([{ t: tP, action: 'pause' }, { t: tP + 299_000, action: 'resume' }]);
    tl.push([...a, ...b]);
    tl.finish();
    expect(tl.at(Infinity)!.stats.pauseS).toBe(299);
  });
});
