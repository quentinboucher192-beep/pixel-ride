// Calque des flèches de vent, posé au-dessus de la vue rétro ou de la vraie carte.
// Il lit la position de la vue à chaque image (déplacement, zoom) et anime une dérive
// lente des flèches dans le sens du vent (figée si le système demande moins d'animations).
import type { Weather } from '@pixel-ride/shared';
import { useEffect, useRef } from 'preact/hooks';
import { drawWind, type WindView } from '../lib/wind';
import { PIX, PixelSurface } from './canvas';

/** Fournie par la vue affichée : où elle regarde et à quel zoom. */
export type WindViewSource = { current: (() => WindView | null) | null };

export function WindLayer({ weather, source }: { weather: Weather; source: WindViewSource }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const weatherRef = useRef(weather);
  weatherRef.current = weather;
  useEffect(() => {
    const canvas = ref.current!;
    const surface = new PixelSurface(canvas, PIX);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const t0 = performance.now();
    let raf = 0;
    let last = 0;
    let lastKey = '';
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < 66) return;
      const v = source.current?.() ?? null;
      const w = weatherRef.current;
      const resized = surface.resize();
      const key = v ? `${v.cx}|${v.cy}|${v.zoom}|${w.windDirDeg}|${w.windKmh}` : '';
      // Sans animation, on ne redessine que si la vue ou le vent change.
      if (reduced && key === lastKey && !resized) return;
      last = now;
      lastKey = key;
      const ctx = surface.ctx;
      ctx.clearRect(0, 0, surface.width, surface.height);
      const n = v ? drawWind(ctx, surface.width, surface.height, PIX, v, w.windDirDeg, w.windKmh, reduced ? null : (now - t0) / 1000) : 0;
      canvas.dataset.arrows = String(n);
      if (v) canvas.dataset.zoom = String(v.zoom);
      surface.present();
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} class="wind-layer" aria-hidden="true" />;
}
