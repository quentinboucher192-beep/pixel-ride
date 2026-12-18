// Palette maison (miroir des variables CSS) pour les dessins sur Canvas.
import { CHECKPOINT_LABELS as SHARED_CHECKPOINT_LABELS, PIXEL_COLORS, SEGMENT_KIND_LABELS, gradeColor } from '@pixel-ride/shared';
export const C = PIXEL_COLORS;
export { gradeColor };

export const CHECKPOINT_COLORS: Record<string, string> = {
  ravito: C.green,
  sommet: C.snow,
  ville: C.cyan,
  point_de_vue: C.pink,
  danger: C.red,
  autre: C.sun,
};

export const CHECKPOINT_LABELS: Record<string, string> = SHARED_CHECKPOINT_LABELS;

export const SEGMENT_LABELS: Record<string, string> = SEGMENT_KIND_LABELS;

/** Trace colorée selon le vent (classes de routeWindClasses) : dos fort, dos, côté, face, face forte. */
export const WIND_TRACE_COLORS = ['#2f6fe0', '#8fbfff', '#d8d2c2', '#ff9a8a', '#e5484d'] as const;
