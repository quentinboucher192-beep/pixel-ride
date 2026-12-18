// Profil de l'éditeur : glisser pour sélectionner une portion (création de segment).
import { profileAt, type Checkpoint, type RouteProfile, type Segment } from '@pixel-ride/shared';
import { useEffect, useRef } from 'preact/hooks';
import { C, CHECKPOINT_COLORS, gradeColor } from '../lib/palette';
import { drawFlag, pixelText, pixelTextWidth } from '../lib/pixels';
import { PixelSurface } from '../live/canvas';

export interface ProfileSelectProps {
  profile: RouteProfile;
  checkpoints: Checkpoint[];
  segments: Segment[];
  selection: { startM: number; endM: number } | null;
  onSelect: (startM: number, endM: number) => void;
}

const PIX = 2;

export function ProfileSelect(props: ProfileSelectProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const surf = useRef<PixelSurface | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const drag = useRef<{ a: number; b: number } | null>(null);
  const hover = useRef<number | null>(null);

  const draw = () => {
    const s = surf.current;
    if (!s) return;
    s.resize();
    const p = propsRef.current;
    const prof = p.profile;
    const ctx = s.ctx;
    const W = s.width;
    const H = s.height;
    const top = 12;
    const bottom = H - 9;
    const lo = prof.minEle;
    const hi = Math.max(prof.maxEle, prof.minEle + 30);
    const xAt = (d: number) => (d / prof.totalDist) * (W - 1);
    const yAt = (e: number) => bottom - ((e - lo) / (hi - lo)) * (bottom - top);
    ctx.fillStyle = C.night;
    ctx.fillRect(0, 0, W, H);
    const sel = drag.current ? { startM: Math.min(drag.current.a, drag.current.b), endM: Math.max(drag.current.a, drag.current.b) } : p.selection;
    for (let x = 0; x < W; x++) {
      const d = (x / (W - 1)) * prof.totalDist;
      const at = profileAt(prof, d);
      const y = Math.round(yAt(at.ele));
      const inSel = sel && d >= sel.startM && d <= sel.endM;
      ctx.fillStyle = inSel ? '#5b2a55' : C.deep;
      ctx.fillRect(x, y + 1, 1, bottom - y);
      ctx.fillStyle = gradeColor(at.grade);
      ctx.fillRect(x, y, 1, 1);
    }
    for (const seg of p.segments) {
      ctx.fillStyle = seg.color;
      ctx.fillRect(Math.round(xAt(seg.startM)), 3, Math.max(1, Math.round(xAt(seg.endM) - xAt(seg.startM))), 4);
    }
    if (sel) {
      ctx.fillStyle = C.pink;
      ctx.fillRect(Math.round(xAt(sel.startM)), 0, 1, H);
      ctx.fillRect(Math.round(xAt(sel.endM)), 0, 1, H);
    }
    for (const cp of p.checkpoints) drawFlag(ctx, xAt(cp.distM), Math.round(yAt(profileAt(prof, cp.distM).ele)), CHECKPOINT_COLORS[cp.kind] ?? C.sun, false);
    const step = [1, 2, 5, 10, 20, 50, 100].find((k) => (k * 1000 * W) / prof.totalDist >= 30) ?? 200;
    for (let km = 0; km * 1000 <= prof.totalDist; km += step) {
      const x = Math.round(xAt(km * 1000));
      pixelText(ctx, String(km), Math.min(W - pixelTextWidth(String(km)), x), H - 6, C.mist);
    }
    if (hover.current != null) {
      const x = Math.round(xAt(hover.current));
      ctx.fillStyle = C.snow;
      ctx.fillRect(x, top - 4, 1, bottom - top + 4);
    }
    s.present();
  };

  useEffect(() => {
    const canvas = ref.current!;
    surf.current = new PixelSurface(canvas, PIX);
    const toDist = (clientX: number) => {
      const r = canvas.getBoundingClientRect();
      const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
      return f * propsRef.current.profile.totalDist;
    };
    const down = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      const d = toDist(e.clientX);
      drag.current = { a: d, b: d };
      draw();
    };
    const move = (e: PointerEvent) => {
      hover.current = toDist(e.clientX);
      if (drag.current) drag.current.b = hover.current;
      draw();
    };
    const up = () => {
      const g = drag.current;
      drag.current = null;
      if (g && Math.abs(g.b - g.a) >= 50) propsRef.current.onSelect(Math.min(g.a, g.b), Math.max(g.a, g.b));
      draw();
    };
    const leave = () => {
      hover.current = null;
      draw();
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', leave);
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => {
      ro.disconnect();
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('pointerleave', leave);
    };
  }, []);

  useEffect(draw);

  return <canvas ref={ref} role="img" aria-label="Profil : glisser horizontalement pour sélectionner une portion du parcours." />;
}
