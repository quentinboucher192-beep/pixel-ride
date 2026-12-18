// Montée sans fin de l'écran titre : une suite de cols qui ne redescend jamais.
// Tout est calculé en « pixels monde » : d = distance horizontale, altitude = hauteur.
import { hash2 } from '../live/canvas';
import { C } from './palette';
import { circle, disc, line, px } from './pixels';

type Ctx = CanvasRenderingContext2D;
type P2 = { x: number; y: number };

/** Longueur d'un col (distance entre deux sommets). */
export const COL_LEN = 280;
/** Position du panneau COL dans le col (la route continue de monter après). */
export const SUMMIT_U = COL_LEN - 24;
/** Mètres affichés par pixel de dénivelé, et altitude de départ (vallée). */
export const M_PER_PX = 10;
export const BASE_ALT = 400;
/** Pente la plus forte, atteinte par un « mur » dans chaque col. */
export const MAX_PCT = 21;
/** Échelle du décor : pente en % = pente à l'écran (px/px) × PCT_PER_SLOPE. */
const PCT_PER_SLOPE = 30;
/** Espacement des bornes « sommet à N km » avant chaque col. */
const BORNE_STEP = 68;

/** Raccord entre deux cols et pente minimale : la route ne s'aplatit jamais. */
const JOIN_PCT = 6;
const MIN_PCT = 4;
const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** Bosse douce : 1 au centre, 0 au-delà de ±1. */
const bump = (x: number) => (Math.abs(x) >= 1 ? 0 : (1 - x * x) ** 2);

/** Pente de fond du col i (en %) : 4 à 11 %. */
function basePct(i: number, u: number): number {
  const a = hash2(i, 11) * 6.283;
  const b = hash2(i, 12) * 6.283;
  return 7.5 + 2.5 * Math.sin(u / 17 + a) + 1.2 * Math.sin(u / 7.3 + b);
}

/** Pente (en %, jamais moins de 4 %) du col i à la position u : deux murs dont un à 21 %, aucun replat. */
function rawPct(i: number, u: number): number {
  const c1 = 50 + hash2(i, 13) * 70;
  const c2 = c1 + 55 + hash2(i, 14) * 45;
  const w1 = 11 + hash2(i, 15) * 5;
  const w2 = 9 + hash2(i, 16) * 5;
  const peak2 = 13 + hash2(i, 17) * 6;
  let pct = basePct(i, u);
  pct += (MAX_PCT - basePct(i, c1)) * bump((u - c1) / w1);
  pct += Math.max(0, peak2 - basePct(i, c2)) * bump((u - c2) / w2);
  pct = Math.min(MAX_PCT, pct);
  const k = Math.min(smooth(u / 24), 1 - smooth((u - (COL_LEN - 30)) / 30));
  return Math.max(MIN_PCT, JOIN_PCT + (pct - JOIN_PCT) * k);
}

/** Profil cumulé (en pixels de hauteur) de chaque col. */
const cache = new Map<number, Float64Array>();
function profile(i: number): Float64Array {
  let p = cache.get(i);
  if (p) return p;
  p = new Float64Array(COL_LEN + 1);
  for (let u = 0; u < COL_LEN; u++) p[u + 1] = p[u] + rawPct(i, u + 0.5) / PCT_PER_SLOPE;
  cache.set(i, p);
  // Seuls les cols proches de l'écran servent : on oublie les anciens.
  for (const key of cache.keys()) if (key < i - 3) cache.delete(key);
  return p;
}

/** Altitude (pixels) au pied de chaque col : somme des dénivelés précédents. */
const bases = [0];
function colBase(i: number): number {
  if (i <= 0) return 0;
  while (bases.length <= i) {
    const k = bases.length - 1;
    bases.push(bases[k] + profile(k)[COL_LEN]);
  }
  return bases[i];
}

/** Altitude (pixels) à la distance d : ne décroît jamais. */
export function altitudeAt(d: number): number {
  if (d < 0) return (d * JOIN_PCT) / PCT_PER_SLOPE;
  const i = Math.floor(d / COL_LEN);
  const u = d - i * COL_LEN;
  const p = profile(i);
  const u0 = Math.min(COL_LEN - 1, Math.floor(u));
  const f = u - u0;
  return colBase(i) + p[u0] + (p[u0 + 1] - p[u0]) * f;
}

/** Pente locale (pixels de hauteur par pixel parcouru), toujours ≥ 0. */
export function slopeAt(d: number): number {
  if (d < 0) return JOIN_PCT / PCT_PER_SLOPE;
  const i = Math.floor(d / COL_LEN);
  const u0 = Math.min(COL_LEN - 1, Math.floor(d - i * COL_LEN));
  const p = profile(i);
  return p[u0 + 1] - p[u0];
}

/** Pente affichée, en %. */
export const gradePct = (slope: number) => Math.round(slope * PCT_PER_SLOPE);

/** Altitude affichée (m) à la distance d. */
export const altitudeM = (d: number) => BASE_ALT + altitudeAt(d) * M_PER_PX;

/** Sommets et bornes kilométriques présents entre d0 et d1. */
export function landmarks(d0: number, d1: number) {
  const summits: { d: number; altM: number }[] = [];
  const bornes: { d: number; km: number }[] = [];
  for (let i = Math.floor(d0 / COL_LEN) - 1; i <= Math.floor(d1 / COL_LEN) + 1; i++) {
    const ds = i * COL_LEN + SUMMIT_U;
    if (ds >= d0 && ds <= d1) summits.push({ d: ds, altM: Math.round(altitudeM(ds)) });
    for (let km = 1; km <= 3; km++) {
      const db = ds - km * BORNE_STEP;
      if (db >= d0 && db <= d1) bornes.push({ d: db, km });
    }
  }
  return { summits, bornes };
}

/** Genou d'une jambe (cinématique inverse à deux segments), plié vers l'avant. */
function knee(hip: P2, foot: P2, l1: number, l2: number): P2 {
  const dx = foot.x - hip.x;
  const dy = foot.y - hip.y;
  const d = Math.max(0.001, Math.hypot(dx, dy));
  const dd = Math.min(d, l1 + l2 - 0.01);
  const a = (l1 * l1 - l2 * l2 + dd * dd) / (2 * dd);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));
  const ux = dx / d;
  const uy = dy / d;
  return { x: hip.x + ux * a + uy * h, y: hip.y + uy * a - ux * h };
}

/**
 * Grimpeur en maillot à pois, vu de profil et incliné selon la pente.
 * (x, y) = sol sous le pédalier ; phase = angle des manivelles ; standing = en danseuse.
 * Dessin original, entièrement procédural.
 */
export function drawClimber(ctx: Ctx, x: number, y: number, phase: number, slope: number, standing: boolean, sweat: number) {
  const th = Math.atan(slope);
  const c = Math.cos(th);
  const s = Math.sin(th);
  // Repère local (x vers l'avant, y vers le bas) tourné selon la pente.
  const T = (p: P2): P2 => ({ x: x + p.x * c + p.y * s, y: y - p.x * s + p.y * c });
  const seg = (a: P2, b: P2, col: string) => {
    const A = T(a);
    const B = T(b);
    line(ctx, A.x, A.y, B.x, B.y, col);
  };
  const rear = { x: -6, y: -4 };
  const front = { x: 6, y: -4 };
  const bb = { x: -1, y: -4 };
  const seat = { x: -3, y: -10 };
  const headTube = { x: 4, y: -10 };
  const hands = { x: 6, y: -11 };
  const hip = standing ? { x: 0, y: -14 } : { x: -3, y: -12 };
  const shoulder = standing ? { x: 4, y: -18 } : { x: 1, y: -17 };
  const elbow = standing ? { x: 6, y: -15 } : { x: 4, y: -14 };
  const head = standing ? { x: 6, y: -20 } : { x: 3, y: -19 };
  const leg = standing ? 6.6 : 6;
  const pedal = (a: number): P2 => ({ x: bb.x + 3 * Math.cos(a), y: bb.y + 3 * Math.sin(a) });

  // Jambe du fond, plus sombre.
  const pb = pedal(phase + Math.PI);
  const kb = knee(hip, pb, leg, leg);
  seg(hip, kb, '#2a5db0');
  seg(kb, pb, '#c99b74');
  // Roues et rayons qui tournent.
  for (const w of [rear, front]) {
    const W = T(w);
    circle(ctx, W.x, W.y, 4, C.snow);
    const r = phase * 0.7;
    line(ctx, W.x - 3 * Math.cos(r), W.y - 3 * Math.sin(r), W.x + 3 * Math.cos(r), W.y + 3 * Math.sin(r), C.mist);
  }
  // Cadre.
  seg(rear, bb, C.red);
  seg(bb, seat, C.red);
  seg(seat, rear, C.red);
  seg(bb, headTube, C.red);
  seg(seat, headTube, C.red);
  seg(headTube, front, C.mist);
  seg(headTube, { x: 5, y: -11 }, C.mist);
  seg({ x: 5, y: -11 }, { x: 6, y: -10 }, C.mist);
  seg({ x: -5, y: -11 }, { x: -2, y: -11 }, C.slate);
  const BB = T(bb);
  px(ctx, BB.x, BB.y, C.mist);
  // Jambe de devant.
  const pf = pedal(phase);
  const kf = knee(hip, pf, leg, leg);
  seg(hip, kf, C.blue);
  seg(kf, pf, C.skin);
  const PF = T(pf);
  px(ctx, PF.x, PF.y, C.night);
  // Buste en maillot blanc à pois rouges.
  seg(hip, shoulder, C.snow);
  seg({ x: hip.x + 1, y: hip.y }, { x: shoulder.x + 1, y: shoulder.y }, C.snow);
  for (const f of [0.3, 0.7]) {
    const d = T({ x: hip.x + (shoulder.x - hip.x) * f + (f < 0.5 ? 1 : 0), y: hip.y + (shoulder.y - hip.y) * f });
    px(ctx, d.x, d.y, C.red);
  }
  // Bras : manche blanche, avant-bras jusqu'aux cocottes.
  seg(shoulder, elbow, C.snow);
  seg(elbow, hands, C.skin);
  // Tête et casque.
  const H = T(head);
  disc(ctx, H.x, H.y, 1, C.skin);
  ctx.fillStyle = C.sun;
  ctx.fillRect(Math.round(H.x) - 1, Math.round(H.y) - 2, 3, 1);
  ctx.fillRect(Math.round(H.x) - 2, Math.round(H.y) - 1, 3, 1);
  // Gouttes de sueur qui s'envolent vers l'arrière (sweat : 0 → 1, négatif = aucune).
  if (sweat >= 0 && sweat <= 1) {
    px(ctx, H.x - 2 - sweat * 6, H.y - 1 + sweat * sweat * 6, C.cyan);
    if (sweat > 0.3) px(ctx, H.x - 1 - sweat * 4, H.y - 2 + sweat * sweat * 4, C.cyan);
  }
}
