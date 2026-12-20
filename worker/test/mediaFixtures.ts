// Fichiers de test : un JPEG et un MP4 minimaux qui portent des métadonnées à retirer (GPS, commentaire).

const latin1 = (s: string) => [...s].map((c) => c.charCodeAt(0) & 255);
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** JPEG à l'en-tête complet (JFIF, Exif avec position, commentaire, tables, SOF, données). */
export function fakeJpeg(w: number, h: number, secret = 'GPSLatitude 45.1234'): Uint8Array {
  const seg = (marker: number, payload: number[]) => [0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 255, ...payload];
  return new Uint8Array([
    0xff,
    0xd8,
    ...seg(0xe0, latin1('JFIF\0\x01\x01\0\0\x01\0\x01\0\0')),
    ...seg(0xe1, latin1(`Exif\0\0${secret}`)),
    ...seg(0xed, latin1(`Photoshop 3.0\0${secret}`)),
    ...seg(0xfe, latin1(`commentaire ${secret}`)),
    ...seg(0xdb, new Array(65).fill(1)),
    ...seg(0xc0, [8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
    ...seg(0xda, [3, 1, 0, 2, 0x11, 3, 0x11, 0, 0x3f, 0]),
    1,
    2,
    3,
    0xff,
    0x00,
    4,
    0xff,
    0xd9,
  ]);
}

function box(type: string, ...parts: (Uint8Array | number[])[]): Uint8Array {
  const body = parts.flatMap((p) => [...p]);
  return new Uint8Array([...u32(8 + body.length), ...latin1(type), ...body]);
}

function tkhd(w: number, h: number, durMs: number, rotate: boolean): Uint8Array {
  const matrix = rotate ? [0, 0x10000, 0, 0xffff0000, 0, 0, 0, 0, 0x40000000] : [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000];
  return box('tkhd', [
    0,
    0,
    0,
    3,
    ...u32(0),
    ...u32(0),
    ...u32(1),
    ...u32(0),
    ...u32(durMs),
    ...new Array(8).fill(0),
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    0,
    ...matrix.flatMap(u32),
    ...u32(w * 65536),
    ...u32(h * 65536),
  ]);
}

/** MP4 : ftyp, moov (mvhd, piste vidéo, piste son, udta avec la position ©xyz), mdat. */
export function fakeMp4(w: number, h: number, durS: number, rotate = false, secret = '+45.1234+005.6789/'): Uint8Array {
  const durMs = Math.round(durS * 1000);
  const mvhd = box('mvhd', [0, 0, 0, 0, ...u32(0), ...u32(0), ...u32(1000), ...u32(durMs), ...new Array(80).fill(0)]);
  const video = box('trak', tkhd(w, h, durMs, rotate), box('mdia', new Array(8).fill(0)));
  const audio = box('trak', tkhd(0, 0, durMs, false), box('udta', box('name', latin1(secret))));
  const udta = box('udta', box('\xa9xyz', [0, 18, 0x15, 0xc7, ...latin1(secret)]));
  const meta = box('meta', [0, 0, 0, 0], box('keys', latin1(`com.apple.quicktime.location.ISO6709 ${secret}`)));
  return new Uint8Array([
    ...box('ftyp', latin1('isom\0\0\0\0isomavc1')),
    ...box('moov', mvhd, video, audio, udta, meta),
    ...box('uuid', latin1(`XMP ${secret}`)),
    ...box('mdat', new Array(2000).fill(7)),
  ]);
}

/** Le texte se trouve-t-il dans les octets ? */
export const contains = (bytes: Uint8Array, text: string) => String.fromCharCode(...bytes).includes(text);
