import { describe, expect, it } from 'vitest';
import { fmtCountdown, fmtWhen, parisParts, parisTime } from '../src/format';

const NB = '\u00a0';

describe('heure de Paris des sorties annoncées', () => {
  it('passe de la date de Paris à l’instant, heure d’hiver et d’été', () => {
    expect(parisTime(2026, 12, 19, 19)).toBe(Date.UTC(2026, 11, 19, 18)); // UTC+1
    expect(parisTime(2026, 7, 4, 9, 30)).toBe(Date.UTC(2026, 6, 4, 7, 30)); // UTC+2
    // Jour du changement d'heure (29 mars 2026, 2 h → 3 h).
    expect(parisTime(2026, 3, 29, 9)).toBe(Date.UTC(2026, 2, 29, 7));
    expect(parisParts(Date.UTC(2026, 11, 31, 23, 30))).toEqual({ y: 2027, m: 1, d: 1, h: 0, mi: 30 });
  });

  it('écrit le jour et le compte à rebours', () => {
    const now = parisTime(2026, 12, 19, 10); // samedi
    expect(fmtWhen(parisTime(2026, 12, 19, 15, 5), now)).toBe(`aujourd'hui à 15${NB}h${NB}05`);
    expect(fmtWhen(parisTime(2026, 12, 20, 9), now)).toBe(`demain à 09${NB}h${NB}00`);
    expect(fmtWhen(parisTime(2026, 12, 26, 9), now)).toBe(`samedi 26 décembre à 09${NB}h${NB}00`);
    expect(fmtCountdown(now + 12 * 60_000, now)).toBe(`dans 12${NB}min`);
    expect(fmtCountdown(now + 3 * 3600_000 + 10 * 60_000, now)).toBe(`dans 3${NB}h${NB}10`);
    expect(fmtCountdown(now + 2 * 86_400_000 + 5 * 3600_000, now)).toBe(`dans 2${NB}j${NB}5${NB}h`);
    expect(fmtCountdown(now - 1000, now)).toBe('maintenant');
  });
});
