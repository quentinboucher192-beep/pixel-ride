// Flèches de vent légères, dessinées en pixels au-dessus de la carte.
// Elles sont ancrées au monde (elles suivent la carte quand on la déplace) et leur
// densité s'adapte au zoom : une grille géographique emboîtée garde un écart de
// SPACING à 2 × SPACING pixels à l'écran ; en zoomant, de nouvelles flèches
// apparaissent en fondu entre les anciennes, qui restent en place.
import { C } from './palette';
import { line } from './pixels';

type Ctx = CanvasRenderingContext2D;

/** Écart minimal entre deux flèches, en pixels tampon. */
export const WIND_SPACING = 26;
/** En dessous, le vent est calme : pas de flèches. */
export const WIND_CALM_KMH = 2;

export interface WindView {
  /** Centre de la vue en coordonnées Mercator (0 à 1). */
  cx: number;
  cy: number;
  /** Zoom façon Leaflet : le monde mesure 256 × 2^zoom pixels CSS. */
  zoom: number;
}

const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

function hashInt(a: number, b: number): number {
  let h = (a * 374761393 + b * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/**
 * Dessine les flèches ; renvoie le nombre de flèches visibles.
 * dirDeg : direction d'où vient le vent (convention météo) ; les flèches montrent où il va.
 * timeS : horloge de l'animation (dérive lente le long du vent), figée si null.
 */
export function drawWind(
  ctx: Ctx,
  W: number,
  H: number,
  pix: number,
  view: WindView,
  dirDeg: number,
  kmh: number,
  timeS: number | null,
): number {
  if (!(kmh >= WIND_CALM_KMH)) return 0;
  const worldPx = (256 * 2 ** view.zoom) / pix;
  const ox = view.cx * worldPx - W / 2;
  const oy = view.cy * worldPx - H / 2;
  // Niveau de grille : cellule entre SPACING et 2 × SPACING.
  const lv = Math.log2(worldPx / WIND_SPACING);
  const level = Math.floor(lv);
  const cell = worldPx / 2 ** level;
  const fadeIn = smooth((lv - level) * 1.6);
  // Sens du vent (vers où il souffle), à l'écran : nord en haut.
  const to = ((dirDeg + 180) * Math.PI) / 180;
  const ux = Math.sin(to);
  const uy = -Math.cos(to);
  const strength = Math.min(1, kmh / 40);
  // Taille : selon la force du vent, un peu plus grande quand on zoome (sans saut d'un niveau à l'autre).
  const len = Math.max(5, Math.min(15, (6 + strength * 8) * (0.85 + 0.03 * Math.max(-5, Math.min(6, view.zoom - 13)))));
  const head = Math.max(3, Math.round(len / 3));
  const baseAlpha = 0.4 + 0.35 * strength;
  const drift = cell * 0.45;
  const speed = 3 + kmh * 0.3; // pixels tampon par seconde
  let count = 0;
  const i0 = Math.floor((ox - len) / cell);
  const i1 = Math.ceil((ox + W + len) / cell);
  const j0 = Math.floor((oy - len) / cell);
  const j1 = Math.ceil((oy + H + len) / cell);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      // Les points de la grille plus grossière restent pleinement visibles ; les nouveaux apparaissent en fondu.
      const coarse = (i & 1) === 0 && (j & 1) === 0;
      const levelAlpha = coarse ? 1 : fadeIn;
      if (levelAlpha <= 0.02) continue;
      // Clé stable d'un niveau à l'autre : le même point du monde garde la même phase.
      let a2 = i;
      let b2 = j;
      let l2 = level;
      while (((a2 | b2) & 1) === 0 && l2 > 0) {
        a2 >>= 1;
        b2 >>= 1;
        l2--;
      }
      const r = hashInt(a2 * 31 + l2, b2);
      let k = 0.5;
      let env = 1;
      if (timeS != null) {
        k = (timeS * speed / drift + r) % 1;
        env = Math.sin(Math.PI * k);
      }
      const shift = (k - 0.5) * drift;
      const cx = i * cell - ox + ux * shift;
      const cy = j * cell - oy + uy * shift;
      const tx = cx - (ux * len) / 2;
      const ty = cy - (uy * len) / 2;
      const hx = cx + (ux * len) / 2;
      const hy = cy + (uy * len) / 2;
      if (hx < -2 && tx < -2) continue;
      if (hx > W + 2 && tx > W + 2) continue;
      if (hy < -2 && ty < -2) continue;
      if (hy > H + 2 && ty > H + 2) continue;
      const a = baseAlpha * levelAlpha * (0.35 + 0.65 * env);
      // Pointe : deux barbes à ±35° vers l'arrière.
      const b1x = hx - head * (ux * Math.cos(0.6) - uy * Math.sin(0.6));
      const b1y = hy - head * (uy * Math.cos(0.6) + ux * Math.sin(0.6));
      const b2x = hx - head * (ux * Math.cos(0.6) + uy * Math.sin(0.6));
      const b2y = hy - head * (uy * Math.cos(0.6) - ux * Math.sin(0.6));
      // Ombre sombre décalée d'un pixel (lisible sur fond clair), puis trait clair.
      for (const [col, d, alpha] of [
        [C.night, 1, a * 0.55],
        [C.snow, 0, a],
      ] as const) {
        ctx.globalAlpha = alpha;
        line(ctx, tx + d, ty + d, hx + d, hy + d, col);
        line(ctx, hx + d, hy + d, b1x + d, b1y + d, col);
        line(ctx, hx + d, hy + d, b2x + d, b2y + d, col);
      }
      count++;
    }
  }
  ctx.globalAlpha = 1;
  return count;
}
