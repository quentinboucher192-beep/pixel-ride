// Écran titre « PRESS START » avec une petite scène animée (dessin procédural original).
import { useEffect, useRef } from 'preact/hooks';
import { PixelSurface, hash2 } from '../live/canvas';
import { C } from '../lib/palette';
import { drawCloud, drawFlag, drawRiderSide } from '../lib/pixels';
import { navigate } from '../lib/router';
import { sfx } from '../lib/sound';
import { MusicButton } from './Layout';

function TitleScene() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const s = new PixelSurface(canvas, 4);
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let t = 0;
    let raf = 0;
    let last = 0;
    const hill = (x: number) => 26 + Math.sin(x / 23) * 5 + Math.sin(x / 9) * 2;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < 80) return;
      last = now;
      s.resize();
      const ctx = s.ctx;
      const W = s.width;
      const H = s.height;
      ctx.fillStyle = C.night;
      ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 40; i++) {
        const r = hash2(i, 3);
        ctx.fillStyle = r < 0.2 ? C.sun : C.mist;
        ctx.fillRect(Math.floor(r * W * 7) % W, Math.floor(hash2(i, 9) * H * 0.5), 1, 1);
      }
      for (let k = -1; k < W / 40 + 2; k++) drawCloud(ctx, k * 40 - ((t * 0.3) % 40), 4 + (k & 1) * 4);
      for (let x = 0; x < W; x++) {
        const wx = x + t;
        const y = Math.round(hill(wx));
        ctx.fillStyle = C.green;
        ctx.fillRect(x, y, 1, 1);
        for (let yy = y + 1; yy < H; yy++) {
          ctx.fillStyle = ((Math.floor(yy / 3) + Math.floor(wx / 6)) & 1) === 0 ? '#6f4730' : C.brown;
          ctx.fillRect(x, yy, 1, 1);
        }
      }
      const flagX = 120 - (t % 160);
      if (flagX > -6 && flagX < W) drawFlag(ctx, flagX, Math.round(hill(flagX + t)), C.sun, false);
      const rx = Math.round(W * 0.35);
      drawRiderSide(ctx, rx, Math.round(hill(rx + t)) + 1, t * 0.6);
      s.present();
      if (!reduced) t += 1;
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} class="title-canvas" aria-hidden="true" />;
}

export function TitleScreen() {
  const start = () => {
    sfx.start();
    navigate('/niveaux');
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Entrée / espace sur un autre bouton (MUSIQUE) : c'est ce bouton qui répond.
      if ((e.target as HTMLElement | null)?.closest?.('button:not(.press)')) return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        start();
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  return (
    <main class="title-screen">
      <h1 class="logo-big">
        PIXEL
        <br />
        RIDE
      </h1>
      <TitleScene />
      <button class="press blink" onClick={start} autofocus>
        PRESS START
      </button>
      <p class="muted">Aucun direct en cours. Choisissez un niveau pour voir les parcours et les replays.</p>
      <MusicButton />
    </main>
  );
}
