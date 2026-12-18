import { signedDeg, normalizeDeg } from './geo';

export type WindLabel = 'FACE' | 'DOS' | 'CÔTÉ G' | 'CÔTÉ D' | 'CALME';

export interface RelativeWind {
  /** Composante de face (km/h) : positive = vent de face, négative = vent de dos. */
  headKmh: number;
  /** Composante latérale (km/h) : positive = vent venant de la droite. */
  crossKmh: number;
  label: WindLabel;
  /** Angle (degrés) de la flèche « où va le vent » par rapport au sens de marche (0 = pousse vers l'avant). */
  arrowDeg: number;
}

/**
 * Vent relatif au cycliste.
 * windFromDeg : direction d'où vient le vent (convention météo) ; headingDeg : cap du cycliste.
 */
export function relativeWind(windFromDeg: number, windKmh: number, headingDeg: number | null): RelativeWind {
  if (headingDeg == null) {
    return { headKmh: 0, crossKmh: 0, label: windKmh < 3 ? 'CALME' : 'CÔTÉ D', arrowDeg: normalizeDeg(windFromDeg + 180) };
  }
  const rel = signedDeg(windFromDeg - headingDeg);
  const rad = (rel * Math.PI) / 180;
  const headKmh = Math.round(windKmh * Math.cos(rad) * 10) / 10;
  const crossKmh = Math.round(windKmh * Math.sin(rad) * 10) / 10;
  let label: WindLabel;
  if (windKmh < 3) label = 'CALME';
  else if (Math.abs(rel) <= 45) label = 'FACE';
  else if (Math.abs(rel) >= 135) label = 'DOS';
  else label = rel > 0 ? 'CÔTÉ D' : 'CÔTÉ G';
  return { headKmh, crossKmh, label, arrowDeg: normalizeDeg(rel + 180) };
}

const COMPASS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'];
export function compassLabel(deg: number): string {
  return COMPASS[Math.round(normalizeDeg(deg) / 45) % 8];
}
