import { describe, expect, it } from 'vitest';
import { decodeElevationTile, encodeElevationTile, IGN_ZOOM, IgnDem, ignTileFor, ignTileXY, readBilTile } from '../src/elevtile';

const N = 256 * 256;

/** Tuile BIL float32 comme celles de l'IGN, dans l'ordre d'octets demandé. */
function bil(values: (i: number) => number, little: boolean): ArrayBuffer {
  const buf = new ArrayBuffer(N * 4);
  const view = new DataView(buf);
  for (let i = 0; i < N; i++) view.setFloat32(i * 4, values(i), little);
  return buf;
}

describe('tuiles d’altitude de l’IGN', () => {
  it('situe un point dans la grille WGS84G et dans les limites de la couche', () => {
    // Puy de Dôme : la tuile du niveau 12 et ses bornes contiennent le point.
    const t = ignTileXY(45.7722, 2.964, IGN_ZOOM);
    const d = 180 / 2 ** IGN_ZOOM;
    expect(-180 + t.x * d).toBeLessThanOrEqual(2.964);
    expect(-180 + (t.x + 1) * d).toBeGreaterThan(2.964);
    expect(90 - t.y * d).toBeGreaterThanOrEqual(45.7722);
    expect(90 - (t.y + 1) * d).toBeLessThan(45.7722);
    expect(ignTileFor(45.7722, 2.964)).toEqual(t);
    // Montréal : hors de la couche.
    expect(ignTileFor(45.5, -73.6)).toBeNull();
  });

  it('lit le BIL dans les deux ordres d’octets et code la tuile au format compact', async () => {
    const relief = (i: number) => (i % 7 === 0 ? -99999 : 120 + (i % 256) * 0.37 + Math.floor(i / 256) * 1.13);
    for (const little of [true, false]) {
      const values = readBilTile(bil(relief, little))!;
      expect(values[1]).toBeCloseTo(relief(1), 3);
      expect(values[0]).toBe(-99999);
      const packed = await encodeElevationTile(values);
      // Relief régulier : bien plus léger que le BIL (256 Kio).
      expect(packed.length).toBeLessThan(80_000);
      const back = await decodeElevationTile(packed);
      expect(back.width).toBe(256);
      for (const i of [1, 2, 255, 257, 40_000, N - 1]) {
        if (i % 7 === 0) expect(back.values[i]).toBeNaN();
        else expect(Math.abs(back.values[i] - relief(i))).toBeLessThanOrEqual(0.051);
      }
      expect(back.values[7]).toBeNaN();
    }
    expect(readBilTile(new ArrayBuffer(1000))).toBeNull();
    await expect(decodeElevationTile(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]))).rejects.toThrow();
  });

  it('interpole d’une tuile à l’autre, et sans donnée hors de la couverture', async () => {
    const z = IGN_ZOOM;
    const t = ignTileXY(45, 5, z);
    // Altitude = 200 + colonne globale (m) ; la tuile de droite n'a des données que sur sa moitié gauche.
    const tile = (tx: number) => {
      const v = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        const x = i % 256;
        v[i] = tx > t.x && x >= 128 ? NaN : 200 + (tx - t.x) * 256 + x;
      }
      return v;
    };
    const dem = new IgnDem(z);
    dem.set(t.x, t.y, (await decodeElevationTile(await encodeElevationTile(tile(t.x)))).values);
    dem.set(t.x + 1, t.y, tile(t.x + 1));
    const px = (256 * 2 ** z) / 180;
    const lonAt = (gx: number) => gx / px - 180;
    const lat = 90 - (t.y * 256 + 100.5) / px;
    expect(dem.at(lat, lonAt(t.x * 256 + 10.5))).toBeCloseTo(210, 1);
    expect(dem.at(lat, lonAt(t.x * 256 + 256))).toBeCloseTo(455.5, 1);
    // Bord de la couverture : moyenne des voisins connus ; au-delà, rien.
    expect(dem.at(lat, lonAt(t.x * 256 + 256 + 128.2))).toBeCloseTo(583, 1);
    expect(dem.at(lat, lonAt(t.x * 256 + 256 + 140))).toBeNaN();
    expect(dem.at(lat, lonAt(t.x * 256 - 20))).toBeNaN();
  });
});
