// Photos et vidéos envoyées par la personne pendant sa sortie : vérification des fichiers, retrait
// des métadonnées (position GPS, appareil, date) et position tirée de la trace, jamais du fichier.
import { decodeTrack, type CompactTrack, type MessageMedia } from '@pixel-ride/shared';
import type { Env } from '../env';

/** Bornes d'un envoi. */
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_POSTER_BYTES = 1024 * 1024;
export const MAX_VIDEO_S = 60;
export const MAX_MEDIA_PER_SESSION = 60;
/** Une photo s'envoie pendant la sortie ou jusqu'à 48 h après (file d'attente du téléphone hors réseau). */
export const UPLOAD_AFTER_END_MS = 48 * 3_600_000;
/** Écart maximal entre la prise de vue et le point de trace qui la place sur la carte. */
export const POSITION_WINDOW_MS = 5 * 60_000;

export const mediaKey = (sessionId: string, messageId: string, kind: 'photo' | 'video') => `sessions/${sessionId}/media/${messageId}.${kind === 'photo' ? 'jpg' : 'mp4'}`;
export const posterKey = (sessionId: string, messageId: string) => `sessions/${sessionId}/media/${messageId}.poster.jpg`;

const be16 = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const be32 = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const ascii = (b: Uint8Array, i: number, n: number) => String.fromCharCode(...b.subarray(i, i + n));

export const isJpeg = (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
export const isMp4 = (b: Uint8Array) => b.length > 12 && ascii(b, 4, 4) === 'ftyp';

/**
 * JPEG nettoyé : on ne garde que l'image (JFIF, profil de couleurs, tables, données) ; Exif (GPS,
 * appareil, date), XMP, IPTC et commentaires sont retirés. null si le fichier n'est pas un JPEG valable.
 */
export function cleanJpeg(input: Uint8Array): { bytes: Uint8Array; w: number; h: number } | null {
  if (!isJpeg(input)) return null;
  const parts: Uint8Array[] = [input.subarray(0, 2)];
  let i = 2;
  let w = 0;
  let h = 0;
  while (i + 4 <= input.length) {
    if (input[i] !== 0xff) return null;
    let m = input[i + 1];
    // Octets de remplissage 0xFF avant le marqueur.
    while (m === 0xff && i + 2 < input.length) {
      i++;
      m = input[i + 1];
    }
    if (m === 0xd9) break; // fin d'image avant les données : invalide
    if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      parts.push(input.subarray(i, i + 2));
      i += 2;
      continue;
    }
    const len = be16(input, i + 2);
    if (len < 2 || i + 2 + len > input.length) return null;
    const seg = input.subarray(i, i + 2 + len);
    if (m === 0xda) {
      // Début des données de l'image : tout le reste est gardé tel quel.
      if (!w || !h) return null;
      parts.push(input.subarray(i));
      const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
      let o = 0;
      for (const p of parts) {
        out.set(p, o);
        o += p.length;
      }
      return { bytes: out, w, h };
    }
    const isSof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
    if (isSof) {
      if (len < 8) return null;
      h = be16(input, i + 5);
      w = be16(input, i + 7);
      if (!w || !h || w > 20000 || h > 20000) return null;
    }
    const app = m >= 0xe0 && m <= 0xef;
    const keep =
      !(app || m === 0xfe) ||
      m === 0xe0 || // JFIF
      (m === 0xe2 && ascii(input, i + 4, 11) === 'ICC_PROFILE') || // profil de couleurs
      (m === 0xee && ascii(input, i + 4, 5) === 'Adobe'); // transformation des couleurs
    if (keep) parts.push(seg);
    i += 2 + len;
  }
  return null;
}

interface Box {
  type: string;
  start: number;
  /** Début du contenu (après l'en-tête). */
  body: number;
  end: number;
}

function* boxes(b: Uint8Array, from: number, to: number): Generator<Box> {
  let i = from;
  while (i + 8 <= to) {
    let size = be32(b, i);
    const type = ascii(b, i + 4, 4);
    let body = i + 8;
    if (size === 1) {
      if (i + 16 > to) return;
      const hi = be32(b, i + 8);
      if (hi !== 0) return; // plus de 4 Go : impossible ici
      size = be32(b, i + 12);
      body = i + 16;
    } else if (size === 0) size = to - i;
    if (size < body - i || i + size > to) return;
    yield { type, start: i, body, end: i + size };
    i += size;
  }
}

/** Remplace une boîte par une boîte « free » de même taille, contenu effacé (rien ne se décale). */
function blank(b: Uint8Array, box: Box) {
  b.set([0x66, 0x72, 0x65, 0x65], box.start + 4); // 'free'
  b.fill(0, box.body, box.end);
}

/** Boîtes de métadonnées : udta (lieu ©xyz, appareil), meta (clés QuickTime, lieu ISO 6709), uuid (XMP). */
const META = new Set(['udta', 'meta', 'uuid']);

/**
 * Vidéo MP4 nettoyée sur place : les métadonnées (lieu, appareil) deviennent des boîtes vides de même
 * taille, la vidéo reste lisible sans rien recalculer. Renvoie dimensions (rotation comprise) et durée,
 * ou null si le fichier n'est pas une vidéo MP4 valable.
 */
export function cleanMp4(b: Uint8Array): { w: number; h: number; durS: number } | null {
  if (!isMp4(b)) return null;
  let moov: Box | null = null;
  let mdat = false;
  for (const box of boxes(b, 0, b.length)) {
    if (box.type === 'moov') moov = box;
    else if (box.type === 'mdat') mdat = true;
    else if (META.has(box.type)) blank(b, box);
  }
  if (!moov || !mdat) return null;
  let durS = 0;
  let w = 0;
  let h = 0;
  for (const box of boxes(b, moov.body, moov.end)) {
    if (box.type === 'mvhd') {
      const v = b[box.body];
      const scale = be32(b, box.body + (v === 1 ? 20 : 12));
      const dur = v === 1 ? be32(b, box.body + 24) * 2 ** 32 + be32(b, box.body + 28) : be32(b, box.body + 16);
      if (scale > 0) durS = dur / scale;
    } else if (box.type === 'trak') {
      for (const t of boxes(b, box.body, box.end)) {
        if (META.has(t.type)) blank(b, t);
        if (t.type !== 'tkhd') continue;
        const v = b[t.body];
        const base = t.body + 4 + (v === 1 ? 32 : 20) + 8 + 8; // après durée, réservé, couche, volume
        if (base + 44 > t.end) continue;
        const tw = be32(b, base + 36) >>> 16;
        const th = be32(b, base + 40) >>> 16;
        if (!tw || !th || w) continue; // piste son, ou deuxième piste vidéo
        // Matrice : a = 0 et b ≠ 0 → vidéo tournée d'un quart de tour (téléphone tenu droit).
        const turned = be32(b, base) === 0 && be32(b, base + 4) !== 0;
        w = turned ? th : tw;
        h = turned ? tw : th;
      }
    } else if (META.has(box.type)) blank(b, box);
  }
  if (!w || !h || !(durS > 0) || w > 8000 || h > 8000) return null;
  return { w, h, durS: Math.round(durS * 10) / 10 };
}

/** Point de trace utilisé pour placer une photo. */
export interface TracePoint {
  t: number;
  lat: number;
  lon: number;
  hidden: boolean;
}

/**
 * Position d'une prise de vue : le point de trace le plus proche dans le temps (5 min au plus).
 * Dans une zone de confidentialité (point masqué), aucune position.
 */
export function positionAt(points: TracePoint[], t: number): { lat: number; lon: number } | null {
  let best: TracePoint | null = null;
  for (const p of points) if (!best || Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
  if (!best || best.hidden || Math.abs(best.t - t) > POSITION_WINDOW_MS) return null;
  return { lat: Math.round(best.lat * 1e5) / 1e5, lon: Math.round(best.lon * 1e5) / 1e5 };
}

/** Position d'une prise de vue d'une sortie terminée : trace archivée (points masqués exclus). */
export async function archivedPosition(env: Env, trackKey: string | null, t: number): Promise<{ lat: number; lon: number } | null> {
  if (!trackKey) return null;
  const [full, pub] = await Promise.all([env.BUCKET.get(`${trackKey}full.json`), env.BUCKET.get(`${trackKey}public.json`)]);
  if (!full || !pub) return null;
  const near = (track: CompactTrack) => decodeTrack(track).filter((p) => Math.abs(p.t - t) <= POSITION_WINDOW_MS);
  const all = near((await full.json<{ track: CompactTrack }>()).track);
  const visible = new Set(near((await pub.json<{ track: CompactTrack }>()).track).map((p) => p.t));
  return positionAt(
    all.map((p) => ({ t: p.t, lat: p.lat, lon: p.lon, hidden: !visible.has(p.t) })),
    t,
  );
}

/** Supprime les fichiers d'une photo ou d'une vidéo. */
export async function deleteMediaFiles(env: Env, sessionId: string, messageId: string, media: Pick<MessageMedia, 'kind'>) {
  await env.BUCKET.delete([mediaKey(sessionId, messageId, media.kind), posterKey(sessionId, messageId)]);
}

/** Plage demandée (« bytes=0-99 », « bytes=100- », « bytes=-500 ») ; null si absente ou illisible. */
export function parseRange(header: string | undefined): R2Range | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!m || (!m[1] && !m[2])) return null;
  if (!m[1]) return { suffix: Number(m[2]) };
  const offset = Number(m[1]);
  if (!m[2]) return { offset };
  const end = Number(m[2]);
  return end >= offset ? { offset, length: end - offset + 1 } : null;
}
