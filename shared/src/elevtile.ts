// Tuiles d'altitude de l'IGN (RGE ALTI, modèle de terrain sans les arbres ni les bâtiments) :
// grille WGS84G (2 × 1 tuiles de 180° au niveau 0, 256 × 256 pixels), lues par le serveur au format BIL
// (float32) puis renvoyées au navigateur dans un format compact (décimètres, différences, zlib).
import { deflateZlib, inflateZlib } from './png';

/** Niveau des tuiles IGN : ~19 m × 13 m par pixel en France. */
export const IGN_ZOOM = 12;
/** Tuiles de la couche à ce niveau (limites annoncées par l'IGN : métropole et outre-mer proche). */
const IGN_LIMITS = { minX: 3978, maxX: 5126, minY: 885, maxY: 2343 };
export const ELEV_TILE_SIZE = 256;
const MAGIC = [0x51, 0x44, 0x57, 0x45]; // « QDWE »

/** Tuile de la grille WGS84G contenant un point. */
export function ignTileXY(lat: number, lon: number, z = IGN_ZOOM): { x: number; y: number } {
  const d = 180 / 2 ** z;
  return { x: Math.floor((lon + 180) / d), y: Math.floor((90 - lat) / d) };
}

/** Tuile IGN (niveau IGN_ZOOM) d'un point, ou null hors des limites de la couche. */
export function ignTileFor(lat: number, lon: number): { x: number; y: number } | null {
  const t = ignTileXY(lat, lon, IGN_ZOOM);
  return t.x >= IGN_LIMITS.minX && t.x <= IGN_LIMITS.maxX && t.y >= IGN_LIMITS.minY && t.y <= IGN_LIMITS.maxY ? t : null;
}

/** Altitude plausible (m) ; sinon pas de donnée (l'IGN marque l'absence par -99999). */
const valid = (v: number) => Number.isFinite(v) && v > -500 && v < 6000;

/** Prédiction d'un pixel à partir de ses voisins déjà connus (gauche, haut, haut-gauche). */
function predict(q: Uint16Array, i: number, width: number): number {
  const x = i % width;
  if (i < width) return x === 0 ? 0 : q[i - 1];
  if (x === 0) return q[i - width];
  return (q[i - 1] + q[i - width] - q[i - width - 1]) & 0xffff;
}

/**
 * Format compact : « QDWE », version, réservé, largeur et hauteur (u16), puis, compressées (zlib),
 * les altitudes en décimètres + 5000 (u16, 0 = pas de donnée), chaque valeur codée par son écart
 * à la prédiction tirée de ses voisins (relief régulier : petits écarts, bien compressés).
 */
export async function encodeElevationTile(values: Float32Array, width = ELEV_TILE_SIZE, height = ELEV_TILE_SIZE): Promise<Uint8Array> {
  const q = new Uint16Array(width * height);
  for (let i = 0; i < q.length; i++) {
    const v = values[i];
    q[i] = valid(v) ? Math.max(1, Math.min(65535, Math.round((v + 500) * 10))) : 0;
  }
  const d = new Uint16Array(q.length);
  for (let i = 0; i < q.length; i++) d[i] = (q[i] - predict(q, i, width)) & 0xffff;
  const bytes = new Uint8Array(d.length * 2);
  for (let i = 0; i < d.length; i++) {
    bytes[i * 2] = d[i] & 255;
    bytes[i * 2 + 1] = d[i] >> 8;
  }
  const z = await deflateZlib(bytes);
  const out = new Uint8Array(10 + z.length);
  out.set(MAGIC, 0);
  out[4] = 1;
  out[6] = width & 255;
  out[7] = width >> 8;
  out[8] = height & 255;
  out[9] = height >> 8;
  out.set(z, 10);
  return out;
}

/** Altitudes (m) d'une tuile compacte ; NaN là où il n'y a pas de donnée. */
export async function decodeElevationTile(bytes: Uint8Array): Promise<{ width: number; height: number; values: Float32Array }> {
  if (bytes.length < 10 || !MAGIC.every((b, i) => bytes[i] === b) || bytes[4] !== 1) throw new Error('Tuile d’altitude invalide.');
  const width = bytes[6] | (bytes[7] << 8);
  const height = bytes[8] | (bytes[9] << 8);
  const raw = await inflateZlib(bytes.subarray(10));
  if (!width || !height || raw.length !== width * height * 2) throw new Error('Tuile d’altitude invalide.');
  const values = new Float32Array(width * height);
  const q = new Uint16Array(width * height);
  for (let i = 0; i < values.length; i++) {
    q[i] = ((raw[i * 2] | (raw[i * 2 + 1] << 8)) + predict(q, i, width)) & 0xffff;
    values[i] = q[i] === 0 ? NaN : q[i] / 10 - 500;
  }
  return { width, height, values };
}

/**
 * Lit une tuile BIL float32 de l'IGN (256 × 256 valeurs). L'ordre des octets n'est pas documenté :
 * on garde celui qui donne des altitudes plausibles (ou la valeur « pas de donnée » -99999).
 */
export function readBilTile(buf: ArrayBuffer): Float32Array | null {
  if (buf.byteLength !== ELEV_TILE_SIZE * ELEV_TILE_SIZE * 4) return null;
  const view = new DataView(buf);
  const n = ELEV_TILE_SIZE * ELEV_TILE_SIZE;
  const plausible = (little: boolean) => {
    let ok = 0;
    for (let i = 0; i < n; i += 97) {
      const v = view.getFloat32(i * 4, little);
      // Lu dans le mauvais ordre, un flottant donne souvent un nombre minuscule : on l'écarte.
      if ((valid(v) && (v === 0 || Math.abs(v) >= 0.01)) || v === -99999) ok++;
    }
    return ok;
  };
  const little = plausible(true) >= plausible(false);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = view.getFloat32(i * 4, little);
  return out;
}

/** Altitudes IGN, interpolées (bilinéaire) d'une tuile à l'autre ; NaN hors de la couverture. */
export class IgnDem {
  private tiles = new Map<string, Float32Array | null>();
  constructor(readonly z = IGN_ZOOM) {}

  set(x: number, y: number, values: Float32Array | null) {
    this.tiles.set(`${x}/${y}`, values && values.length === ELEV_TILE_SIZE * ELEV_TILE_SIZE ? values : null);
  }

  private px(gx: number, gy: number): number {
    const tx = Math.floor(gx / ELEV_TILE_SIZE);
    const ty = Math.floor(gy / ELEV_TILE_SIZE);
    const t = this.tiles.get(`${tx}/${ty}`);
    if (!t) return NaN;
    return t[(gy - ty * ELEV_TILE_SIZE) * ELEV_TILE_SIZE + (gx - tx * ELEV_TILE_SIZE)];
  }

  at = (lat: number, lon: number): number => {
    const n = (ELEV_TILE_SIZE * 2 ** this.z) / 180;
    const u = (lon + 180) * n - 0.5;
    const v = (90 - lat) * n - 0.5;
    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const fx = u - x0;
    const fy = v - y0;
    // Bilinéaire ; au bord de la couverture (voisin sans donnée), moyenne des voisins connus.
    let sum = 0;
    let wsum = 0;
    const add = (v: number, w: number) => {
      if (w > 0 && Number.isFinite(v)) {
        sum += v * w;
        wsum += w;
      }
    };
    add(this.px(x0, y0), (1 - fx) * (1 - fy));
    add(this.px(x0 + 1, y0), fx * (1 - fy));
    add(this.px(x0, y0 + 1), (1 - fx) * fy);
    add(this.px(x0 + 1, y0 + 1), fx * fy);
    return wsum > 0.2 ? sum / wsum : NaN;
  };
}
