// Image d'aperçu des liens partagés (WhatsApp, Messenger, Telegram…) : un écran pixel-art
// 400 × 210 agrandi 3 fois (1200 × 630), encodé en PNG à palette, sans bibliothèque.
import { drawAthleteSide, drawFlag, gradeColor, PIXEL_COLORS as C, type PixelCtx, type Sport } from '@pixel-ride/shared';

export const OG_W = 400;
export const OG_H = 210;
export const OG_SCALE = 3;

/** Image en mémoire : un index de palette par pixel. Se dessine comme un canvas (fillStyle + fillRect). */
export class PixelImage implements PixelCtx {
  fillStyle: unknown = C.night;
  readonly data: Uint8Array;
  readonly palette: string[] = [];
  private readonly index = new Map<string, number>();

  constructor(
    readonly w: number,
    readonly h: number,
  ) {
    this.data = new Uint8Array(w * h);
    this.colorIndex(C.night);
  }

  private colorIndex(color: string): number {
    const key = color.toLowerCase();
    let i = this.index.get(key);
    if (i === undefined) {
      i = this.palette.length < 256 ? this.palette.length : 0;
      if (this.palette.length < 256) {
        this.palette.push(key);
        this.index.set(key, i);
      }
    }
    return i;
  }

  fillRect(x: number, y: number, w: number, h: number) {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.w, Math.round(x + w));
    const y1 = Math.min(this.h, Math.round(y + h));
    if (x1 <= x0 || y1 <= y0) return;
    const c = this.colorIndex(typeof this.fillStyle === 'string' ? this.fillStyle : C.night);
    for (let yy = y0; yy < y1; yy++) this.data.fill(c, yy * this.w + x0, yy * this.w + x1);
  }
}

// ── Police 5 × 7 maison (capitales, chiffres, ponctuation ; accents ajoutés au-dessus) ──

const G: Record<string, string> = {
  A: '01110 10001 10001 11111 10001 10001 10001',
  B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110',
  D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111',
  F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111',
  H: '10001 10001 10001 11111 10001 10001 10001',
  I: '01110 00100 00100 00100 00100 00100 01110',
  J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001',
  L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001',
  N: '10001 10001 11001 10101 10011 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110',
  P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101',
  R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110',
  T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110',
  V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 10101 01010',
  X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 10001 01010 00100 00100 00100',
  Z: '11111 00001 00010 00100 01000 10000 11111',
  '0': '01110 10001 10011 10101 11001 10001 01110',
  '1': '00100 01100 00100 00100 00100 00100 01110',
  '2': '01110 10001 00001 00010 00100 01000 11111',
  '3': '11111 00010 00100 00010 00001 10001 01110',
  '4': '00010 00110 01010 10010 11111 00010 00010',
  '5': '11111 10000 11110 00001 00001 10001 01110',
  '6': '00110 01000 10000 11110 10001 10001 01110',
  '7': '11111 00001 00010 00100 01000 01000 01000',
  '8': '01110 10001 10001 01110 10001 10001 01110',
  '9': '01110 10001 10001 01111 00001 00010 01100',
  ' ': '00000 00000 00000 00000 00000 00000 00000',
  '.': '00000 00000 00000 00000 00000 01100 01100',
  ',': '00000 00000 00000 00000 01100 00100 01000',
  ':': '00000 01100 01100 00000 01100 01100 00000',
  ';': '00000 01100 01100 00000 01100 00100 01000',
  '!': '00100 00100 00100 00100 00100 00000 00100',
  '?': '01110 10001 00001 00010 00100 00000 00100',
  "'": '00100 00100 01000 00000 00000 00000 00000',
  '"': '01010 01010 00000 00000 00000 00000 00000',
  '-': '00000 00000 00000 01110 00000 00000 00000',
  '+': '00000 00100 00100 11111 00100 00100 00000',
  '=': '00000 00000 11111 00000 11111 00000 00000',
  '/': '00001 00001 00010 00100 01000 10000 10000',
  '(': '00010 00100 01000 01000 01000 00100 00010',
  ')': '01000 00100 00010 00010 00010 00100 01000',
  '%': '11000 11001 00010 00100 01000 10011 00011',
  '&': '01100 10010 10100 01000 10101 10010 01101',
  '#': '01010 01010 11111 01010 11111 01010 01010',
  '*': '00000 00100 10101 01110 10101 00100 00000',
  '·': '00000 00000 00000 01100 01100 00000 00000',
  '×': '00000 10001 01010 00100 01010 10001 00000',
  '→': '00000 00100 00010 11111 00010 00100 00000',
  '…': '00000 00000 00000 00000 00000 00000 10101',
  _: '00000 00000 00000 00000 00000 00000 11111',
};
const GLYPHS: Record<string, number[][]> = Object.fromEntries(
  Object.entries(G).map(([k, v]) => [k, v.split(' ').map((row) => [...row].map((b) => +b))]),
);

/** Accents (2 rangées au-dessus de la lettre) et cédille (sous la lettre). */
const ACUTE = ['00010', '00100'];
const GRAVE = ['01000', '00100'];
const CIRC = ['00100', '01010'];
const TREMA = ['00000', '01010'];
const ACCENTED: Record<string, [string, string[] | null]> = {
  É: ['E', ACUTE],
  È: ['E', GRAVE],
  Ê: ['E', CIRC],
  Ë: ['E', TREMA],
  À: ['A', GRAVE],
  Â: ['A', CIRC],
  Ä: ['A', TREMA],
  Î: ['I', CIRC],
  Ï: ['I', TREMA],
  Ô: ['O', CIRC],
  Ö: ['O', TREMA],
  Ù: ['U', GRAVE],
  Û: ['U', CIRC],
  Ü: ['U', TREMA],
  Ÿ: ['Y', TREMA],
  Ç: ['C', null],
};
const ALIASES: Record<string, string> = { '\u00a0': ' ', '\u202f': ' ', '’': "'", '‘': "'", '«': '"', '»': '"', '“': '"', '”': '"', '−': '-', '–': '-', '—': '-' };

/** Texte prêt à dessiner : capitales, ligatures défaites, caractères inconnus remplacés. */
function normalize(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.replace(/Œ/g, 'OE').replace(/œ/g, 'oe').replace(/Æ/g, 'AE').replace(/æ/g, 'ae')) {
    const ch = ALIASES[raw] ?? raw.toUpperCase();
    for (const c of ch) {
      if (GLYPHS[c] || ACCENTED[c]) out.push(c);
      else {
        const base = c.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
        out.push(GLYPHS[base] ? base : '?');
      }
    }
  }
  return out;
}

/** Largeur (px) d'un texte dessiné à l'échelle s. */
export function textWidth(text: string, s = 1): number {
  const n = normalize(text).length;
  return n ? n * 6 * s - s : 0;
}

/** Coupe le texte (avec « … ») pour qu'il tienne dans maxW pixels à l'échelle s. */
export function fitText(text: string, maxW: number, s = 1): string {
  const chars = normalize(text.trim());
  const max = Math.floor((maxW + s) / (6 * s));
  if (chars.length <= max) return chars.join('');
  return `${chars.slice(0, Math.max(0, max - 1)).join('').trimEnd()}…`;
}

/** Dessine le texte ; (x, y) = coin haut gauche des capitales (les accents débordent de 2·s au-dessus). */
export function drawText(img: PixelCtx, text: string, x: number, y: number, color: string, s = 1) {
  img.fillStyle = color;
  let cx = Math.round(x);
  const dot = (gx: number, gy: number) => img.fillRect(cx + gx * s, Math.round(y) + gy * s, s, s);
  for (const ch of normalize(text)) {
    const acc = ACCENTED[ch];
    const g = GLYPHS[acc ? acc[0] : ch];
    for (let r = 0; r < 7; r++) for (let c = 0; c < 5; c++) if (g[r][c]) dot(c, r);
    if (acc?.[1]) acc[1].forEach((row, r) => [...row].forEach((b, c) => b === '1' && dot(c, r - 2)));
    if (ch === 'Ç') {
      dot(2, 7);
      dot(1, 8);
    }
    cx += 6 * s;
  }
}

// ── Dessin de l'écran ──

export type OgBadge = 'live' | 'sim' | 'replay' | null;

export interface OgScene {
  /** Grande ligne sous le logo (nom du parcours, ou accroche). */
  headline: string;
  /** Ligne d'infos (distance, D+…). */
  info: string;
  badge: OgBadge;
  /** Profil : distances (m) et altitudes (m), même longueur. Absent : profil « que des cols ». */
  profile?: { dist: ArrayLike<number>; ele: ArrayLike<number> } | null;
  /** Sport du parcours : cycliste (par défaut), coureur ou randonneur. */
  sport?: Sport;
}

export const BADGES: Record<Exclude<OgBadge, null>, { text: string; bg: string; fg: string }> = {
  live: { text: 'EN DIRECT', bg: C.red, fg: C.snow },
  sim: { text: 'SIMULATION', bg: C.purple, fg: C.snow },
  replay: { text: 'REPLAY', bg: C.cyan, fg: C.night },
};

/** Petit générateur pseudo-aléatoire déterministe (étoiles). */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

/** Profil d'accueil : ça ne fait que monter (des pentes de 4 à 21 %), jamais de descente. */
function climbsOnlyProfile(n: number): { dist: number[]; ele: number[] } {
  const dist: number[] = [];
  const ele: number[] = [];
  let e = 0;
  for (let i = 0; i < n; i++) {
    dist.push(i * 50);
    ele.push(e);
    const ramp = Math.floor(i / 18) % 4;
    e += 50 * [0.04, 0.11, 0.21, 0.07][ramp];
  }
  return { dist, ele };
}

/** Altitude interpolée à la distance d (profil trié par distance). */
function eleAt(p: { dist: ArrayLike<number>; ele: ArrayLike<number> }, d: number, hint: { i: number }): number {
  const n = p.dist.length;
  if (n === 0) return 0;
  if (d <= p.dist[0]) return p.ele[0];
  if (d >= p.dist[n - 1]) return p.ele[n - 1];
  let i = Math.min(Math.max(0, hint.i), n - 2);
  while (i < n - 2 && p.dist[i + 1] < d) i++;
  while (i > 0 && p.dist[i] > d) i--;
  hint.i = i;
  const d0 = p.dist[i];
  const d1 = p.dist[i + 1];
  const t = d1 > d0 ? (d - d0) / (d1 - d0) : 0;
  return p.ele[i] + (p.ele[i + 1] - p.ele[i]) * t;
}

export function renderOgScene(scene: OgScene): PixelImage {
  const img = new PixelImage(OG_W, OG_H);
  // Ciel étoilé
  const rand = rng(0x5eed);
  for (let i = 0; i < 70; i++) {
    img.fillStyle = rand() < 0.3 ? C.mist : C.ink;
    img.fillRect(Math.floor(rand() * OG_W), Math.floor(rand() * 120), 1, 1);
  }

  // Logo avec ombre portée
  const M = 12;
  drawText(img, 'QUE DES WATTS', M + 2, M + 2, C.red, 3);
  drawText(img, 'QUE DES WATTS', M, M, C.sun, 3);
  const logoRight = M + textWidth('QUE DES WATTS', 3) + 2;

  // Badge (EN DIRECT, SIMULATION, REPLAY) en haut à droite, avec une pastille : à l'échelle 2 s'il tient
  // à droite du logo, sinon à l'échelle 1 (jamais omis, jamais sur le logo).
  if (scene.badge) {
    const b = BADGES[scene.badge];
    const room = OG_W - M - (logoRight + 4);
    const layout = (k: number) => {
      const pad = 2 * k;
      const dot = 3 * k;
      const tw = textWidth(b.text, k);
      return { k, pad, dot, w: pad + dot + pad + tw + pad, h: 11 * k };
    };
    const L = layout(2).w <= room ? layout(2) : layout(1);
    const x = OG_W - M - L.w;
    const y = M + Math.round((21 - L.h) / 2);
    img.fillStyle = b.bg;
    img.fillRect(x, y, L.w, L.h);
    img.fillStyle = b.fg;
    img.fillRect(x + L.pad, y + Math.round((L.h - L.dot) / 2), L.dot, L.dot);
    drawText(img, b.text, x + L.pad + L.dot + L.pad, y + 2 * L.k, b.fg, L.k);
  }

  // Titre et infos (mesurés et coupés pour tenir dans la largeur)
  const textW = OG_W - 2 * M;
  drawText(img, fitText(scene.headline, textW, 2), M, 48, C.snow, 2);
  if (scene.info) drawText(img, fitText(scene.info, textW, 2), M, 68, C.mist, 2);
  const textBottom = 68 + 14;

  // Profil : colonnes de 2 px colorées selon la pente, corps de la montagne tramé
  const prof = scene.profile && scene.profile.dist.length >= 2 ? scene.profile : climbsOnlyProfile(400);
  const n = prof.dist.length;
  const total = prof.dist[n - 1] - prof.dist[0];
  const x0 = M;
  const x1 = OG_W - M;
  const bottom = OG_H - 8;
  // Le point le plus haut laisse la place du cycliste (34 px à l'échelle 2) sous le texte.
  const top = textBottom + 8 + 36;
  let minE = Infinity;
  let maxE = -Infinity;
  for (let i = 0; i < n; i++) {
    minE = Math.min(minE, prof.ele[i]);
    maxE = Math.max(maxE, prof.ele[i]);
  }
  const range = Math.max(60, maxE - minE);
  const base = minE - range * 0.08;
  const yOf = (e: number) => Math.round(bottom - 6 - ((e - base) / (range * 1.08)) * (bottom - 6 - top));
  const hint = { i: 0 };
  const col = 2;
  let summit = { x: x0, y: bottom };
  for (let x = x0; x < x1; x += col) {
    const da = prof.dist[0] + ((x - x0) / (x1 - x0)) * total;
    const db = prof.dist[0] + ((x + col - x0) / (x1 - x0)) * total;
    const ea = eleAt(prof, da, hint);
    const eb = eleAt(prof, db, hint);
    const grade = db > da ? ((eb - ea) / (db - da)) * 100 : 0;
    const y = yOf((ea + eb) / 2);
    img.fillStyle = gradeColor(grade);
    img.fillRect(x, y, col, 3);
    for (let yy = y + 3; yy < bottom; yy++) {
      img.fillStyle = (yy + x / col) % 4 === 0 ? C.ink : C.deep;
      img.fillRect(x, yy, col, 1);
    }
    if (y < summit.y) summit = { x: x + 1, y };
  }
  // Sol
  img.fillStyle = C.ink;
  img.fillRect(0, bottom, OG_W, OG_H - bottom);
  img.fillStyle = C.forest;
  img.fillRect(0, bottom, OG_W, 2);
  // Drapeau d'arrivée, et sportif (agrandi 2 fois) au sommet, ou aux trois quarts si le sommet est l'arrivée
  const yEnd = yOf(eleAt(prof, prof.dist[n - 1], hint));
  drawFlag(img, x1 - 2, yEnd - 1, C.sun, false);
  let rx = summit.x;
  let ry = summit.y;
  if (rx > x1 - 40) {
    rx = Math.round(x0 + (x1 - x0) * 0.72);
    ry = yOf(eleAt(prof, prof.dist[0] + 0.72 * total, hint));
  }
  rx = Math.min(x1 - 40, Math.max(x0 + 14, rx));
  drawAthleteSide(scaled(img, rx, ry, 2), 0, 0, 1.2, scene.sport);
  return img;
}

/** Dessine dans img à l'échelle k, l'origine (0, 0) placée en (ox, oy). */
function scaled(img: PixelCtx, ox: number, oy: number, k: number): PixelCtx {
  return {
    get fillStyle() {
      return img.fillStyle;
    },
    set fillStyle(v: unknown) {
      img.fillStyle = v;
    },
    fillRect(x: number, y: number, w: number, h: number) {
      img.fillRect(ox + x * k, oy + y * k, w * k, h * k);
    },
  };
}

// ── PNG ──

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC_TABLE[(c ^ p[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  const t = new TextEncoder().encode(type);
  out.set(t, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32([t, data]));
  return out;
}

async function zlibDeflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** PNG à palette, chaque pixel agrandi `scale` fois (rangées répétées encodées en filtre « Up »). */
export async function encodePng(img: PixelImage, scale = OG_SCALE): Promise<Uint8Array> {
  const W = img.w * scale;
  const H = img.h * scale;
  const raw = new Uint8Array((W + 1) * H);
  for (let y = 0; y < img.h; y++) {
    const o = y * scale * (W + 1);
    raw[o] = 0;
    const src = y * img.w;
    for (let x = 0, d = o + 1; x < img.w; x++) {
      const v = img.data[src + x];
      for (let k = 0; k < scale; k++) raw[d++] = v;
    }
    // Rangées répétées : filtre 2 (« Up ») et octets nuls.
    for (let r = 1; r < scale; r++) raw[o + r * (W + 1)] = 2;
  }
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, W);
  v.setUint32(4, H);
  ihdr[8] = 8; // 8 bits par index
  ihdr[9] = 3; // couleurs indexées
  const plte = new Uint8Array(img.palette.length * 3);
  img.palette.forEach((hex, i) => {
    plte[i * 3] = parseInt(hex.slice(1, 3), 16);
    plte[i * 3 + 1] = parseInt(hex.slice(3, 5), 16);
    plte[i * 3 + 2] = parseInt(hex.slice(5, 7), 16);
  });
  const parts = [
    new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('PLTE', plte),
    chunk('IDAT', await zlibDeflate(raw)),
    chunk('IEND', new Uint8Array(0)),
  ];
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}
