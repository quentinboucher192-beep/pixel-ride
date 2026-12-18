// Lecture d'une image PNG en octets bruts (8 bits, non entrelacée : RVB, RVBA, niveaux de gris ou palette).
// Sert aux tuiles d'altitude : les octets doivent être lus tels quels, sans passer par un canevas
// (gestion des couleurs ou protections anti-pistage du navigateur qui modifient les pixels).

export interface DecodedPng {
  width: number;
  height: number;
  /** Pixels RVB (3 octets par pixel), ligne par ligne. */
  rgb: Uint8Array;
}

/** Décompresse des données zlib (« deflate » des Compression Streams). */
export async function inflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data.slice()]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Compresse au format zlib (« deflate » des Compression Streams). */
export async function deflateZlib(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data.slice()]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

const SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

export function isPng(bytes: Uint8Array): boolean {
  return bytes.length > 8 && SIGNATURE.every((b, i) => bytes[i] === b);
}

export async function decodePng(bytes: Uint8Array, inflate: (d: Uint8Array) => Promise<Uint8Array> = inflateZlib): Promise<DecodedPng> {
  if (!isPng(bytes)) throw new Error('Image PNG invalide.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let width = 0;
  let height = 0;
  let colorType = -1;
  let palette: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let pos = 8;
  while (pos + 8 <= bytes.length) {
    const len = view.getUint32(pos);
    const type = String.fromCharCode(bytes[pos + 4], bytes[pos + 5], bytes[pos + 6], bytes[pos + 7]);
    const start = pos + 8;
    if (start + len > bytes.length) throw new Error('Image PNG tronquée.');
    const chunk = bytes.subarray(start, start + len);
    if (type === 'IHDR') {
      width = view.getUint32(start);
      height = view.getUint32(start + 4);
      const depth = bytes[start + 8];
      colorType = bytes[start + 9];
      const interlace = bytes[start + 12];
      if (depth !== 8 || interlace !== 0 || ![0, 2, 3, 4, 6].includes(colorType)) throw new Error('Format PNG non pris en charge.');
      if (width < 1 || height < 1 || width * height > 4096 * 4096) throw new Error('Image PNG trop grande.');
    } else if (type === 'PLTE') palette = chunk;
    else if (type === 'IDAT') idat.push(chunk);
    else if (type === 'IEND') break;
    pos = start + len + 4;
  }
  if (!width || !idat.length) throw new Error('Image PNG incomplète.');
  if (colorType === 3 && !palette) throw new Error('Palette PNG manquante.');
  const total = idat.reduce((s, c) => s + c.length, 0);
  const packed = new Uint8Array(total);
  let o = 0;
  for (const c of idat) {
    packed.set(c, o);
    o += c.length;
  }
  const raw = await inflate(packed);
  const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 4 ? 2 : 1;
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) throw new Error('Image PNG tronquée.');
  const px = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const x = raw[src + i];
      const a = i >= channels ? px[dst + i - channels] : 0;
      const b = y > 0 ? px[dst - stride + i] : 0;
      const c = y > 0 && i >= channels ? px[dst - stride + i - channels] : 0;
      let v: number;
      switch (filter) {
        case 0:
          v = x;
          break;
        case 1:
          v = x + a;
          break;
        case 2:
          v = x + b;
          break;
        case 3:
          v = x + ((a + b) >> 1);
          break;
        case 4: {
          const p = a + b - c;
          const pa = Math.abs(p - a);
          const pb = Math.abs(p - b);
          const pc = Math.abs(p - c);
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
          break;
        }
        default:
          throw new Error('Image PNG invalide (filtre).');
      }
      px[dst + i] = v & 255;
    }
  }
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0, n = width * height; i < n; i++) {
    if (colorType === 2 || colorType === 6) {
      rgb[i * 3] = px[i * channels];
      rgb[i * 3 + 1] = px[i * channels + 1];
      rgb[i * 3 + 2] = px[i * channels + 2];
    } else if (colorType === 3) {
      const k = px[i] * 3;
      rgb[i * 3] = palette![k] ?? 0;
      rgb[i * 3 + 1] = palette![k + 1] ?? 0;
      rgb[i * 3 + 2] = palette![k + 2] ?? 0;
    } else {
      const g = px[i * channels];
      rgb[i * 3] = rgb[i * 3 + 1] = rgb[i * 3 + 2] = g;
    }
  }
  return { width, height, rgb };
}
