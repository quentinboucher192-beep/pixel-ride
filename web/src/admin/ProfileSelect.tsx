// Profil de l'éditeur : glisser pour sélectionner une portion, survol = km, altitude et pente.
import { fmtGrade, fmtMeters, profileAt, type Checkpoint, type RouteProfile, type Segment } from '@pixel-ride/shared';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { C, CHECKPOINT_COLORS, gradeColor } from '../lib/palette';
import { drawFlag, pixelText, pixelTextWidth } from '../lib/pixels';
import { PixelSurface } from '../live/canvas';

/** Portion mise en évidence (montée proposée, segment) : bande colorée, début et fin repérés. */
export interface ProfileHighlight {
  startM: number;
  endM: number;
  color: string;
}

export interface ProfileSelectProps {
  profile: RouteProfile;
  checkpoints?: Checkpoint[];
  segments?: Segment[];
  selection: { startM: number; endM: number } | null;
  highlight?: ProfileHighlight | null;
  onSelect: (startM: number, endM: number) => void;
  /** Distance sous le curseur (null quand il quitte le profil), pour la suivre sur la carte. */
  onHover?: (distM: number | null) => void;
}

const PIX = 2;
const TOP = 16; // bandeau : repères de la portion (y 1-5), segments (y 9-12)

/** « 12,35 » (km, virgule française). */
export function kmLabel(m: number): string {
  return (m / 1000).toFixed(2).replace('.', ',');
}

export function ProfileSelect(props: ProfileSelectProps) {
  const ref = useRef<HTMLCanvasElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  const surf = useRef<PixelSurface | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const drag = useRef<{ a: number; b: number } | null>(null);
  const hover = useRef<number | null>(null);
  const keyAnchor = useRef<number | null>(null);

  const draw = () => {
    const s = surf.current;
    if (!s) return;
    s.resize();
    const p = propsRef.current;
    const prof = p.profile;
    const ctx = s.ctx;
    const W = s.width;
    const H = s.height;
    const bottom = H - 9;
    const lo = prof.minEle;
    const hi = Math.max(prof.maxEle, prof.minEle + 30);
    const xAt = (d: number) => (d / prof.totalDist) * (W - 1);
    const yAt = (e: number) => bottom - ((e - lo) / (hi - lo)) * (bottom - TOP);
    ctx.fillStyle = C.night;
    ctx.fillRect(0, 0, W, H);
    const sel = drag.current ? { startM: Math.min(drag.current.a, drag.current.b), endM: Math.max(drag.current.a, drag.current.b) } : p.selection;
    const hl = p.highlight ?? null;
    for (let x = 0; x < W; x++) {
      const d = (x / (W - 1)) * prof.totalDist;
      const at = profileAt(prof, d);
      const y = Math.round(yAt(at.ele));
      const inSel = sel && d >= sel.startM && d <= sel.endM;
      ctx.fillStyle = inSel ? '#5b2a55' : C.deep;
      ctx.fillRect(x, y + 1, 1, bottom - y);
      if (hl && !inSel && d >= hl.startM && d <= hl.endM) {
        ctx.globalAlpha = 0.45;
        ctx.fillStyle = hl.color;
        ctx.fillRect(x, y + 1, 1, bottom - y);
        ctx.globalAlpha = 1;
      }
      ctx.fillStyle = gradeColor(at.grade);
      ctx.fillRect(x, y, 1, 1);
    }
    for (const seg of p.segments ?? []) {
      ctx.fillStyle = seg.color;
      ctx.fillRect(Math.round(xAt(seg.startM)), 9, Math.max(1, Math.round(xAt(seg.endM) - xAt(seg.startM))), 4);
    }
    if (hl) {
      // Début et fin : traits pleine hauteur, km écrits de part et d'autre (sans se chevaucher).
      const xa = Math.round(xAt(hl.startM));
      const xb = Math.max(xa + 1, Math.round(xAt(hl.endM)));
      ctx.fillStyle = hl.color;
      ctx.fillRect(xa, 0, 1, bottom + 1);
      ctx.fillRect(xb, 0, 1, bottom + 1);
      const ta = kmLabel(hl.startM);
      const tb = kmLabel(hl.endM);
      const wa = pixelTextWidth(ta);
      const wb = pixelTextWidth(tb);
      let la = xa - 2 - wa; // à gauche du début
      let lb = xb + 2; // à droite de la fin
      if (la < 0) la = Math.min(xa + 2, W - wa);
      if (lb + wb > W) lb = Math.max(0, xb - 2 - wb);
      ctx.fillStyle = C.night;
      if (la + wa + 3 > lb && lb + wb + 3 > la) {
        // Trop serrés : la fin descend d'une ligne, sur un fond qui masque le relief.
        const ya = 1;
        const yb = TOP - 1;
        ctx.fillRect(lb - 1, yb - 1, wb + 2, 7);
        pixelText(ctx, ta, la, ya, C.snow);
        pixelText(ctx, tb, lb, yb, C.snow);
      } else {
        pixelText(ctx, ta, la, 1, C.snow);
        pixelText(ctx, tb, lb, 1, C.snow);
      }
    }
    if (sel) {
      ctx.fillStyle = C.pink;
      ctx.fillRect(Math.round(xAt(sel.startM)), 0, 1, H);
      ctx.fillRect(Math.round(xAt(sel.endM)), 0, 1, H);
    }
    for (const cp of p.checkpoints ?? []) drawFlag(ctx, xAt(cp.distM), Math.round(yAt(profileAt(prof, cp.distM).ele)), CHECKPOINT_COLORS[cp.kind] ?? C.sun, false);
    const step = [1, 2, 5, 10, 20, 50, 100].find((k) => (k * 1000 * W) / prof.totalDist >= 30) ?? 200;
    for (let km = 0; km * 1000 <= prof.totalDist; km += step) {
      const x = Math.round(xAt(km * 1000));
      pixelText(ctx, String(km), Math.min(W - pixelTextWidth(String(km)), x), H - 6, C.mist);
    }
    if (keyAnchor.current != null) {
      ctx.fillStyle = C.pink;
      ctx.fillRect(Math.round(xAt(keyAnchor.current)), TOP - 4, 1, bottom - TOP + 4);
    }
    if (hover.current != null) {
      const x = Math.round(xAt(hover.current));
      ctx.fillStyle = C.snow;
      ctx.fillRect(x, TOP - 4, 1, bottom - TOP + 4);
    }
    s.present();
    placeTip();
  };

  /** Infobulle à côté du curseur : km, altitude et pente, toujours entière dans le cadre du profil. */
  const placeTip = () => {
    const el = tip.current;
    const canvas = ref.current;
    if (!el || !canvas) return;
    const d = hover.current;
    if (d == null) {
      el.hidden = true;
      return;
    }
    const at = profileAt(propsRef.current.profile, d);
    el.textContent = `km ${kmLabel(d)} · ${fmtMeters(at.ele)} · ${fmtGrade(at.grade)}`;
    el.hidden = false;
    const W = canvas.clientWidth;
    const x = (d / propsRef.current.profile.totalDist) * W;
    const w = el.offsetWidth;
    // À droite du curseur, ou à gauche s'il n'y a pas la place ; jamais hors du cadre.
    const left = x + 8 + w <= W ? x + 8 : Math.max(0, x - 8 - w);
    el.style.left = `${Math.round(left)}px`;
  };

  useEffect(() => {
    const canvas = ref.current!;
    surf.current = new PixelSurface(canvas, PIX);
    const toDist = (clientX: number) => {
      const r = canvas.getBoundingClientRect();
      const f = Math.max(0, Math.min(1, (clientX - r.left) / r.width));
      return f * propsRef.current.profile.totalDist;
    };
    const setHover = (d: number | null) => {
      hover.current = d;
      propsRef.current.onHover?.(d);
    };
    const down = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      const d = toDist(e.clientX);
      drag.current = { a: d, b: d };
      draw();
    };
    const move = (e: PointerEvent) => {
      setHover(toDist(e.clientX));
      if (drag.current) drag.current.b = hover.current!;
      draw();
    };
    const up = () => {
      const g = drag.current;
      drag.current = null;
      if (g && Math.abs(g.b - g.a) >= 50) propsRef.current.onSelect(Math.min(g.a, g.b), Math.max(g.a, g.b));
      draw();
    };
    const leave = () => {
      if (drag.current) return;
      setHover(null);
      draw();
    };
    // Clavier : flèches pour déplacer le curseur (Maj : pas ×10), Entrée deux fois pour sélectionner.
    const key = (e: KeyboardEvent) => {
      const total = propsRef.current.profile.totalDist;
      const stepM = Math.max(10, total / 200) * (e.shiftKey ? 10 : 1);
      const cur = hover.current ?? 0;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        setHover(Math.max(0, Math.min(total, cur + (e.key === 'ArrowLeft' ? -stepM : stepM))));
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        setHover(e.key === 'Home' ? 0 : total);
      } else if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        if (keyAnchor.current == null) keyAnchor.current = cur;
        else {
          const a = keyAnchor.current;
          keyAnchor.current = null;
          if (Math.abs(cur - a) >= 50) propsRef.current.onSelect(Math.min(a, cur), Math.max(a, cur));
        }
      } else if (e.key === 'Escape') {
        keyAnchor.current = null;
        setHover(null);
      } else return;
      draw();
    };
    const blur = () => {
      keyAnchor.current = null;
      if (!drag.current) setHover(null);
      draw();
    };
    canvas.addEventListener('pointerdown', down);
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerup', up);
    canvas.addEventListener('pointercancel', up);
    canvas.addEventListener('pointerleave', leave);
    canvas.addEventListener('keydown', key);
    canvas.addEventListener('blur', blur);
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    return () => {
      ro.disconnect();
      canvas.removeEventListener('pointerdown', down);
      canvas.removeEventListener('pointermove', move);
      canvas.removeEventListener('pointerup', up);
      canvas.removeEventListener('pointercancel', up);
      canvas.removeEventListener('pointerleave', leave);
      canvas.removeEventListener('keydown', key);
      canvas.removeEventListener('blur', blur);
    };
  }, []);

  useLayoutEffect(draw);

  return (
    <>
      <canvas
        ref={ref}
        tabIndex={0}
        role="img"
        aria-label="Profil : survol ou flèches pour lire km, altitude et pente ; glisser (ou Entrée deux fois) pour sélectionner une portion."
      />
      <div ref={tip} class="profile-tip" role="status" hidden />
    </>
  );
}
