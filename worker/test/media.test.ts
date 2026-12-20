import { describe, expect, it } from 'vitest';
import { cleanJpeg, cleanMp4, parseRange, positionAt } from '../src/lib/media';
import { contains, fakeJpeg, fakeMp4 } from './mediaFixtures';

describe('photos et vidéos : nettoyage des fichiers', () => {
  it('JPEG : dimensions lues, Exif, IPTC et commentaire retirés, image intacte', () => {
    const src = fakeJpeg(1600, 1200);
    expect(contains(src, 'GPSLatitude')).toBe(true);
    const out = cleanJpeg(src)!;
    expect(out).toMatchObject({ w: 1600, h: 1200 });
    expect(contains(out.bytes, 'GPSLatitude')).toBe(false);
    expect(contains(out.bytes, 'Exif')).toBe(false);
    expect(contains(out.bytes, 'JFIF')).toBe(true);
    // Les données de l'image et la fin (FFD9) sont gardées telles quelles.
    expect([...out.bytes.slice(-8)]).toEqual([...src.slice(-8)]);
    expect(out.bytes.length).toBeLessThan(src.length);
    // Pas un JPEG, ou coupé avant l'image : refusé.
    expect(cleanJpeg(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeNull();
    expect(cleanJpeg(src.slice(0, 60))).toBeNull();
  });

  it('MP4 : métadonnées (lieu, clés, XMP) effacées sans décaler la vidéo ; durée et rotation lues', () => {
    const src = fakeMp4(1920, 1080, 12.5, true);
    const size = src.length;
    expect(contains(src, '+45.1234')).toBe(true);
    const info = cleanMp4(src)!;
    // Téléphone tenu droit : la vidéo s'affiche en portrait.
    expect(info).toEqual({ w: 1080, h: 1920, durS: 12.5 });
    expect(src.length).toBe(size);
    expect(contains(src, '+45.1234')).toBe(false);
    expect(contains(src, 'ISO6709')).toBe(false);
    expect(contains(src, 'XMP')).toBe(false);
    expect(contains(src, 'mdat')).toBe(true);
    expect(cleanMp4(fakeMp4(1280, 720, 5))).toEqual({ w: 1280, h: 720, durS: 5 });
    // Sans piste vidéo, ou pas un MP4 : refusé.
    expect(cleanMp4(fakeMp4(0, 0, 5))).toBeNull();
    expect(cleanMp4(fakeJpeg(10, 10))).toBeNull();
  });

  it('position : point de trace le plus proche (5 min au plus), rien dans une zone de confidentialité', () => {
    const pts = [
      { t: 1000, lat: 45, lon: 5, hidden: true },
      { t: 61_000, lat: 45.001, lon: 5.001, hidden: false },
      { t: 121_000, lat: 45.002, lon: 5.002, hidden: false },
    ];
    expect(positionAt(pts, 70_000)).toEqual({ lat: 45.001, lon: 5.001 });
    expect(positionAt(pts, 0)).toBeNull();
    expect(positionAt(pts, 121_000 + 6 * 60_000)).toBeNull();
    expect(positionAt([], 0)).toBeNull();
  });

  it('plages d’octets', () => {
    expect(parseRange('bytes=0-99')).toEqual({ offset: 0, length: 100 });
    expect(parseRange('bytes=100-')).toEqual({ offset: 100 });
    expect(parseRange('bytes=-500')).toEqual({ suffix: 500 });
    expect(parseRange('bytes=9-3')).toBeNull();
    expect(parseRange('octets=1-2')).toBeNull();
    expect(parseRange(undefined)).toBeNull();
  });
});
