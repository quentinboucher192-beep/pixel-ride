// Primitives « pixel » : on dessine sur un petit canvas puis on l'agrandit sans lissage.
// Partagées par le site (canvas) et le serveur (image d'aperçu des liens) : elles n'utilisent que
// fillStyle et fillRect.

import type { Sport } from './sport';

/** Palette maison (miroir des variables CSS du site). */
export const PIXEL_COLORS = {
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

const C = PIXEL_COLORS;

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

/** Ce dont les dessins ont besoin : un CanvasRenderingContext2D, ou une image en mémoire (serveur). */
export interface PixelCtx {
  fillStyle: unknown;
  fillRect(x: number, y: number, w: number, h: number): void;
}

type Ctx = PixelCtx;

export function px(ctx: Ctx, x: number, y: number, color: string) {
  ctx.fillStyle = color;
  ctx.fillRect(Math.round(x), Math.round(y), 1, 1);
}

/** Segment de Bresenham. */
export function line(ctx: Ctx, x0: number, y0: number, x1: number, y1: number, color: string) {
  ctx.fillStyle = color;
  let x = Math.round(x0);
  let y = Math.round(y0);
  const xe = Math.round(x1);
  const ye = Math.round(y1);
  const dx = Math.abs(xe - x);
  const dy = -Math.abs(ye - y);
  const sx = x < xe ? 1 : -1;
  const sy = y < ye ? 1 : -1;
  let err = dx + dy;
  for (let guard = 0; guard < 4096; guard++) {
    ctx.fillRect(x, y, 1, 1);
    if (x === xe && y === ye) break;
    const e2 = 2 * err;
    if (e2 >= dy) {
      err += dy;
      x += sx;
    }
    if (e2 <= dx) {
      err += dx;
      y += sy;
    }
  }
}

/** Cercle (contour) par l'algorithme du point milieu. */
export function circle(ctx: Ctx, cx: number, cy: number, r: number, color: string) {
  ctx.fillStyle = color;
  cx = Math.round(cx);
  cy = Math.round(cy);
  let x = r;
  let y = 0;
  let err = 1 - r;
  while (x >= y) {
    for (const [a, b] of [
      [x, y],
      [y, x],
      [-y, x],
      [-x, y],
      [-x, -y],
      [-y, -x],
      [y, -x],
      [x, -y],
    ]) {
      ctx.fillRect(cx + a, cy + b, 1, 1);
    }
    y++;
    if (err < 0) err += 2 * y + 1;
    else {
      x--;
      err += 2 * (y - x) + 1;
    }
  }
}

export function disc(ctx: Ctx, cx: number, cy: number, r: number, color: string) {
  ctx.fillStyle = color;
  cx = Math.round(cx);
  cy = Math.round(cy);
  for (let y = -r; y <= r; y++) {
    const w = Math.floor(Math.sqrt(r * r - y * y + r * 0.8));
    ctx.fillRect(cx - w, cy + y, 2 * w + 1, 1);
  }
}

/**
 * Cycliste vu de profil, roulant vers la droite. (x, y) = sol au milieu du vélo.
 * phase : angle du pédalier (radians). Dessin original, entièrement procédural.
 */
export function drawRiderSide(ctx: Ctx, x: number, y: number, phase: number, jersey: string = C.green) {
  x = Math.round(x);
  y = Math.round(y);
  const rear = { x: x - 6, y: y - 4 };
  const front = { x: x + 6, y: y - 4 };
  const bb = { x: x - 1, y: y - 4 };
  const seat = { x: x - 3, y: y - 10 };
  const head = { x: x + 4, y: y - 10 };
  // Roues
  circle(ctx, rear.x, rear.y, 4, C.snow);
  circle(ctx, front.x, front.y, 4, C.snow);
  const sp = phase * 0.7;
  for (const w of [rear, front]) {
    line(ctx, w.x - Math.round(3 * Math.cos(sp)), w.y - Math.round(3 * Math.sin(sp)), w.x + Math.round(3 * Math.cos(sp)), w.y + Math.round(3 * Math.sin(sp)), C.mist);
  }
  // Jambe arrière (plus sombre), sous le cadre
  const pedal = (a: number) => ({ x: bb.x + Math.round(3 * Math.cos(a)), y: bb.y + Math.round(3 * Math.sin(a)) });
  const hip = { x: seat.x, y: seat.y - 1 };
  const knee = (p: { x: number; y: number }) => ({ x: Math.round((hip.x + p.x) / 2) + 2, y: Math.round((hip.y + p.y) / 2) - 1 });
  const pb = pedal(phase + Math.PI);
  const kb = knee(pb);
  line(ctx, hip.x, hip.y, kb.x, kb.y, C.blue);
  line(ctx, kb.x, kb.y, pb.x, pb.y, C.skin);
  // Cadre
  line(ctx, rear.x, rear.y, bb.x, bb.y, C.red);
  line(ctx, bb.x, bb.y, seat.x, seat.y, C.red);
  line(ctx, seat.x, seat.y, rear.x, rear.y, C.red);
  line(ctx, bb.x, bb.y, head.x, head.y, C.red);
  line(ctx, seat.x, seat.y, head.x, head.y, C.red);
  line(ctx, head.x, head.y, front.x, front.y, C.mist);
  line(ctx, head.x, head.y - 1, head.x + 1, head.y - 1, C.mist);
  // Cycliste : buste penché, bras vers le guidon, tête casquée
  const shoulder = { x: x + 1, y: y - 15 };
  line(ctx, hip.x, hip.y, shoulder.x, shoulder.y, jersey);
  line(ctx, hip.x + 1, hip.y, shoulder.x + 1, shoulder.y, jersey);
  line(ctx, shoulder.x + 1, shoulder.y + 1, head.x + 1, head.y - 1, C.skin);
  disc(ctx, shoulder.x + 2, shoulder.y - 2, 1, C.skin);
  line(ctx, shoulder.x, shoulder.y - 4, shoulder.x + 3, shoulder.y - 4, C.sun);
  line(ctx, shoulder.x, shoulder.y - 3, shoulder.x + 3, shoulder.y - 3, C.sun);
  // Jambe avant
  const pf = pedal(phase);
  const kf = knee(pf);
  line(ctx, hip.x, hip.y, kf.x, kf.y, C.blue);
  line(ctx, kf.x, kf.y, pf.x, pf.y, C.skin);
  px(ctx, pf.x, pf.y, C.night);
}

type Pt = { x: number; y: number };

/**
 * Jambe vue de profil, vers la droite : cuisse puis tibia, chaussure au bout. `a` : angle du cycle
 * (la jambe avance quand cos(a) > 0, genou plié ; elle pousse au sol quand cos(a) < 0).
 * Le pied ne descend jamais sous le sol (yGround).
 */
function legSide(ctx: Ctx, hip: Pt, a: number, swing: number, bend: number, yGround: number, shorts: string, shoe: string) {
  const th = Math.sin(a) * swing;
  const knee = { x: hip.x + Math.round(4 * Math.sin(th)), y: hip.y + Math.round(4 * Math.cos(th)) };
  const sh = th - (0.12 + bend * Math.max(0, Math.cos(a)));
  const foot = { x: knee.x + Math.round(4 * Math.sin(sh)), y: Math.min(yGround, knee.y + Math.round(4 * Math.cos(sh))) };
  line(ctx, hip.x, hip.y, knee.x, knee.y, shorts);
  line(ctx, knee.x, knee.y, foot.x, foot.y, C.skin);
  line(ctx, foot.x, foot.y, foot.x + 1, foot.y, shoe);
  return foot;
}

/** Bras plié vu de profil (balancier opposé à la jambe du même côté) ; renvoie la main. */
function armSide(ctx: Ctx, shoulder: Pt, a: number, swing: number, sleeve: string): Pt {
  const s = Math.sin(a);
  const elbow = { x: shoulder.x + Math.round(swing * s), y: shoulder.y + 3 };
  const hand = { x: elbow.x + 2, y: elbow.y - (s > 0.3 ? 2 : 1) };
  line(ctx, shoulder.x, shoulder.y, elbow.x, elbow.y, sleeve);
  line(ctx, elbow.x, elbow.y, hand.x, hand.y, C.skin);
  return hand;
}

/**
 * Coureur (trail) vu de profil, courant vers la droite. (x, y) = sol sous le coureur.
 * phase : avancement de la foulée (radians). Même encombrement que le cycliste (19 px de haut).
 */
export function drawRunnerSide(ctx: Ctx, x: number, y: number, phase: number, jersey: string = C.green) {
  x = Math.round(x);
  y = Math.round(y);
  const hip = { x, y: y - 8 };
  const shoulder = { x: x + 2, y: y - 14 };
  // Côté éloigné d'abord (bras, puis jambe), le corps, puis le côté proche.
  armSide(ctx, shoulder, phase, 2.5, jersey);
  legSide(ctx, hip, phase + Math.PI, 0.7, 1.3, y, C.blue, C.snow);
  line(ctx, hip.x, hip.y, shoulder.x, shoulder.y, jersey);
  line(ctx, hip.x + 1, hip.y, shoulder.x + 1, shoulder.y, jersey);
  disc(ctx, x + 3, y - 16, 1, C.skin);
  // Casquette à visière
  line(ctx, x + 2, y - 18, x + 4, y - 18, C.sun);
  line(ctx, x + 2, y - 17, x + 5, y - 17, C.sun);
  legSide(ctx, hip, phase, 0.7, 1.3, y, C.blue, C.snow);
  armSide(ctx, shoulder, phase + Math.PI, 2.5, jersey);
}

/**
 * Randonneur vu de profil, marchant vers la droite : sac à dos, chapeau et bâton.
 * (x, y) = sol sous le marcheur ; phase : avancement du pas (radians, pas plus lent que la foulée).
 */
export function drawHikerSide(ctx: Ctx, x: number, y: number, phase: number, jersey: string = C.green) {
  x = Math.round(x);
  y = Math.round(y);
  const a = phase * 0.6;
  const hip = { x, y: y - 8 };
  const shoulder = { x: x + 1, y: y - 14 };
  legSide(ctx, hip, a + Math.PI, 0.45, 0.6, y, C.blue, C.night);
  // Sac à dos (rabat plus sombre)
  ctx.fillStyle = C.red;
  ctx.fillRect(x - 2, y - 15, 3, 6);
  ctx.fillStyle = C.brown;
  ctx.fillRect(x - 2, y - 16, 3, 1);
  line(ctx, hip.x, hip.y, shoulder.x, shoulder.y, jersey);
  line(ctx, hip.x + 1, hip.y, shoulder.x + 1, shoulder.y, jersey);
  disc(ctx, x + 2, y - 16, 1, C.skin);
  // Chapeau à bord
  line(ctx, x + 1, y - 18, x + 3, y - 18, C.sun);
  line(ctx, x, y - 17, x + 4, y - 17, C.sun);
  legSide(ctx, hip, a, 0.45, 0.6, y, C.blue, C.night);
  // Bras proche et bâton planté devant
  const hand = armSide(ctx, shoulder, a + Math.PI, 1.5, jersey);
  line(ctx, hand.x, hand.y, hand.x + 2 + Math.round(1.5 * Math.sin(a)), y, C.mist);
}

/** Sportif vu de profil selon le sport du parcours : cycliste, coureur ou randonneur. */
export function drawAthleteSide(ctx: Ctx, x: number, y: number, phase: number, sport?: Sport | null, jersey: string = C.green) {
  if (sport === 'trail') drawRunnerSide(ctx, x, y, phase, jersey);
  else if (sport === 'hike') drawHikerSide(ctx, x, y, phase, jersey);
  else drawRiderSide(ctx, x, y, phase, jersey);
}

/** Cycliste vu de dessus (marqueur), orienté selon le cap (degrés, 0 = nord). */
export function drawRiderTop(ctx: Ctx, x: number, y: number, headingDeg: number | null, jersey: string = C.green) {
  const a = ((headingDeg ?? 0) * Math.PI) / 180;
  const dx = Math.sin(a);
  const dy = -Math.cos(a);
  disc(ctx, x, y, 4, C.night);
  disc(ctx, x, y, 3, jersey);
  disc(ctx, x + dx, y + dy, 1, C.sun);
  if (headingDeg != null) {
    line(ctx, x + dx * 4, y + dy * 4, x + dx * 7, y + dy * 7, C.snow);
    px(ctx, x + dx * 6 - dy, y + dy * 6 + dx, C.snow);
    px(ctx, x + dx * 6 + dy, y + dy * 6 - dx, C.snow);
  }
}

/** Drapeau de checkpoint : mât + fanion. (x, y) = pied du mât. */
export function drawFlag(ctx: Ctx, x: number, y: number, color: string, passed: boolean) {
  x = Math.round(x);
  y = Math.round(y);
  line(ctx, x, y, x, y - 9, C.snow);
  ctx.fillStyle = passed ? C.mist : color;
  ctx.fillRect(x + 1, y - 9, 4, 1);
  ctx.fillRect(x + 1, y - 8, 3, 1);
  ctx.fillRect(x + 1, y - 7, 2, 1);
  ctx.fillRect(x + 1, y - 6, 1, 1);
  px(ctx, x, y + 1, C.night);
}

/** Petit nuage décoratif. */
export function drawCloud(ctx: Ctx, x: number, y: number) {
  ctx.fillStyle = C.snow;
  ctx.fillRect(Math.round(x) + 2, Math.round(y), 6, 1);
  ctx.fillRect(Math.round(x), Math.round(y) + 1, 11, 2);
  ctx.fillRect(Math.round(x) + 1, Math.round(y) + 3, 8, 1);
}

/**
 * Texte en pixels avec une mini-police 3×5 maison (chiffres, quelques lettres et signes),
 * pour les repères kilométriques dessinés dans le canvas.
 */
const GLYPHS: Record<string, string[]> = {
  '0': ['111', '101', '101', '101', '111'],
  '1': ['010', '110', '010', '010', '111'],
  '2': ['111', '001', '111', '100', '111'],
  '3': ['111', '001', '011', '001', '111'],
  '4': ['101', '101', '111', '001', '001'],
  '5': ['111', '100', '111', '001', '111'],
  '6': ['111', '100', '111', '101', '111'],
  '7': ['111', '001', '010', '010', '010'],
  '8': ['111', '101', '111', '101', '111'],
  '9': ['111', '101', '111', '001', '111'],
  k: ['100', '101', '110', '101', '101'],
  m: ['000', '110', '111', '101', '101'],
  ',': ['000', '000', '000', '010', '100'],
  ' ': ['000', '000', '000', '000', '000'],
  '+': ['000', '010', '111', '010', '000'],
  '-': ['000', '000', '111', '000', '000'],
  '%': ['101', '001', '010', '100', '101'],
  '!': ['010', '010', '010', '000', '010'],
  C: ['111', '100', '100', '100', '111'],
  D: ['110', '101', '101', '101', '110'],
  L: ['100', '100', '100', '100', '111'],
  M: ['101', '111', '111', '101', '101'],
  O: ['111', '101', '101', '101', '111'],
};

export function pixelText(ctx: Ctx, text: string, x: number, y: number, color: string) {
  ctx.fillStyle = color;
  let cx = Math.round(x);
  for (const ch of text) {
    const g = GLYPHS[ch];
    if (g) {
      for (let r = 0; r < 5; r++) for (let c = 0; c < 3; c++) if (g[r][c] === '1') ctx.fillRect(cx + c, Math.round(y) + r, 1, 1);
    }
    cx += 4;
  }
}

export function pixelTextWidth(text: string): number {
  return Math.max(0, text.length * 4 - 1);
}
