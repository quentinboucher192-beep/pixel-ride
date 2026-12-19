import { describe, expect, it } from 'vitest';
import { drawAthleteSide, drawHikerSide, drawRiderSide, drawRunnerSide, type PixelCtx } from '../src/pixels';

/** Contexte factice : garde les pixels peints (x, y, couleur). */
function recorder() {
  const pixels: { x: number; y: number; c: string }[] = [];
  const ctx: PixelCtx & { pixels: typeof pixels } = {
    fillStyle: '',
    fillRect(x: number, y: number, w: number, h: number) {
      for (let i = 0; i < w; i++) for (let j = 0; j < h; j++) pixels.push({ x: x + i, y: y + j, c: String(this.fillStyle) });
    },
    pixels,
  } as PixelCtx & { pixels: typeof pixels };
  return ctx;
}

function box(draw: (ctx: PixelCtx, phase: number) => void) {
  let minX = Infinity,
    maxX = -Infinity,
    minY = Infinity,
    maxY = -Infinity;
  for (let i = 0; i < 64; i++) {
    const ctx = recorder();
    draw(ctx, (i / 64) * Math.PI * 4);
    for (const p of ctx.pixels) {
      minX = Math.min(minX, p.x);
      maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y);
      maxY = Math.max(maxY, p.y);
    }
  }
  return { minX, maxX, minY, maxY };
}

describe('sportifs vus de profil', () => {
  const rider = box((ctx, ph) => drawRiderSide(ctx, 100, 50, ph));

  it('coureur et randonneur tiennent dans la place du cycliste, pieds au sol', () => {
    for (const draw of [drawRunnerSide, drawHikerSide]) {
      const b = box((ctx, ph) => draw(ctx, 100, 50, ph));
      expect(b.minY).toBeGreaterThanOrEqual(rider.minY);
      expect(b.maxY).toBe(50);
      expect(b.minX).toBeGreaterThanOrEqual(rider.minX);
      expect(b.maxX).toBeLessThanOrEqual(rider.maxX);
    }
  });

  it('le dessin suit le sport', () => {
    const pixels = (sport: Parameters<typeof drawAthleteSide>[4]) => {
      const ctx = recorder();
      drawAthleteSide(ctx, 100, 50, 1, sport);
      return JSON.stringify(ctx.pixels);
    };
    const bike = pixels('bike');
    expect(pixels(undefined)).toBe(bike);
    expect(pixels('trail')).not.toBe(bike);
    expect(pixels('hike')).not.toBe(bike);
    expect(pixels('hike')).not.toBe(pixels('trail'));
  });
});
