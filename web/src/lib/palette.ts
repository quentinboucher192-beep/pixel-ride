// Palette maison (miroir des variables CSS) pour les dessins sur Canvas.
import { CHECKPOINT_LABELS as SHARED_CHECKPOINT_LABELS } from '@pixel-ride/shared';
export const C = {
  night: '#14142b',
  deep: '#25254a',
  ink: '#3b3b6d',
  slate: '#5a6988',
  mist: '#94a3b8',
  snow: '#f2f0e6',
  sun: '#ffd23f',
  orange: '#ff8c42',
  red: '#e5484d',
  pink: '#ff5fa2',
  purple: '#8b5cf6',
  blue: '#3a86ff',
  cyan: '#4cc9f0',
  green: '#3ddc84',
  forest: '#1f7a4d',
  brown: '#8d5a3b',
  skin: '#f6c89f',
} as const;

/** Couleur de la pente (descente bleue, puis vert → jaune → orange → rouge → violet). */
export function gradeColor(pct: number): string {
  if (pct <= -4) return C.blue;
  if (pct < -1) return C.cyan;
  if (pct < 2) return C.green;
  if (pct < 5) return C.sun;
  if (pct < 8) return C.orange;
  if (pct < 12) return C.red;
  return C.purple;
}

export const CHECKPOINT_COLORS: Record<string, string> = {
  ravito: C.green,
  sommet: C.snow,
  ville: C.cyan,
  point_de_vue: C.pink,
  danger: C.red,
  autre: C.sun,
};

export const CHECKPOINT_LABELS: Record<string, string> = SHARED_CHECKPOINT_LABELS;

export const SEGMENT_LABELS: Record<string, string> = {
  montee: 'Montée',
  descente: 'Descente',
  plat: 'Plat',
  boss: 'BOSS',
};

/** Trace colorée selon le vent (classes de routeWindClasses) : dos fort, dos, côté, face, face forte. */
export const WIND_TRACE_COLORS = ['#2f6fe0', '#8fbfff', '#d8d2c2', '#ff9a8a', '#e5484d'] as const;
