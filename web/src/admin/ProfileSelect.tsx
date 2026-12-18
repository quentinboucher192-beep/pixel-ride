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
  /** Commandes du zoom (ex. « VOIR » une montée : le profil s'étire sur elle). */
  apiRef?: { current: ProfileSelectApi | null };
}

export interface ProfileSelectApi {
  /** Étire le profil sur [startM, endM] (avec une petite marge). */
  zoomTo(startM: number, endM: number): void;
  /** Revient au parcours entier. */
  fit(): void;
}

/** Portion affichée : départ et longueur (m). Le zoom n'étire que l'axe horizontal. */
interface Win {
  v0: number;
  span: number;
}

const MIN_SPAN = 300;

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
  const win = useRef<Win | null>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const overSurf = useRef<PixelSurface | null>(null);
  const range = useRef<HTMLSpanElement>(null);

  /** Fenêtre affichée, ramenée dans le parcours (le tracé a pu changer de longueur). */
  const view = (): Win => {
    const total = propsRef.current.profile.totalDist;
    const w = win.current ?? { v0: 0, span: total };
    const span = Math.max(Math.min(MIN_SPAN, total), Math.min(total, w.span));
    const v0 = Math.max(0, Math.min(total - span, w.v0));
    win.current = { v0, span };
    return win.current;
  };
  /** Change l'échelle en gardant la distance `anchor` au même endroit (fraction `f` de la largeur). */
  const zoomAt = (factor: number, anchor: number, f: number) => {
    const v = view();
    const total = propsRef.current.profile.totalDist;
    const span = Math.max(Math.min(MIN_SPAN, total), Math.min(total, v.span / factor));
    win.current = { v0: anchor - f * span, span };
    view();
    draw();
  };
  const panBy = (meters: number) => {
    const v = view();
    win.current = { v0: v.v0 + meters, span: v.span };
    view();
    draw();
  };
  const zoomCenter = (factor: number) => {
    const v = view();
    // Au clavier, le zoom suit le curseur s'il est visible ; sinon le milieu.
    const h = hover.current;
    const anchor = h != null && h >= v.v0 && h <= v.v0 + v.span ? h : v.v0 + v.span / 2;
    zoomAt(factor, anchor, (anchor - v.v0) / v.span);
  };
  const fit = () => {
    win.current = null;
    draw();
  };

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
    const v = view();
    // Échelle verticale sur la portion affichée : un zoom fait aussi ressortir le relief.
    let lo = Infinity;
    let hi = -Infinity;
    for (let x = 0; x < W; x++) {
      const e = profileAt(prof, v.v0 + (x / (W - 1)) * v.span).ele;
      if (e < lo) lo = e;
      if (e > hi) hi = e;
    }
    if (hi - lo < 30) {
      const mid = (hi + lo) / 2;
      lo = mid - 15;
      hi = mid + 15;
    }
    const xAt = (d: number) => ((d - v.v0) / v.span) * (W - 1);
    const yAt = (e: number) => bottom - ((e - lo) / (hi - lo)) * (bottom - TOP);
    ctx.fillStyle = C.night;
    ctx.fillRect(0, 0, W, H);
    const sel = drag.current ? { startM: Math.min(drag.current.a, drag.current.b), endM: Math.max(drag.current.a, drag.current.b) } : p.selection;
    const hl = p.highlight ?? null;
    for (let x = 0; x < W; x++) {
      const d = v.v0 + (x / (W - 1)) * v.span;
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
      const xa = Math.max(0, Math.round(xAt(seg.startM)));
      const xb = Math.min(W, Math.round(xAt(seg.endM)));
      if (xb < 0 || xa > W) continue;
      ctx.fillStyle = seg.color;
      ctx.fillRect(xa, 9, Math.max(1, xb - xa), 4);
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
      // Bouts hors de la portion zoomée : leurs km restent lisibles au bord.
      la = Math.max(0, Math.min(W - wa, la));
      lb = Math.max(0, Math.min(W - wb, lb));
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
    const step = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100].find((k) => (k * 1000 * W) / v.span >= 30) ?? 200;
    const end = Math.min(prof.totalDist, v.v0 + v.span);
    for (let i = Math.ceil(v.v0 / 1000 / step - 1e-9); i * step * 1000 <= end + 1e-6; i++) {
      const km = Math.round(i * step * 10) / 10;
      const label = String(km).replace('.', ',');
      const x = Math.round(xAt(km * 1000));
      pixelText(ctx, label, Math.max(0, Math.min(W - pixelTextWidth(label), x)), H - 6, C.mist);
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
    drawOverview();
  };

  /** Mini-profil du parcours entier sous le profil : la portion affichée y est encadrée. */
  const drawOverview = () => {
    const s = overSurf.current;
    const canvas = over.current;
    if (!s || !canvas) return;
    s.resize();
    const prof = propsRef.current.profile;
    const ctx = s.ctx;
    const W = s.width;
    const H = s.height;
    const v = view();
    const lo = prof.minEle;
    const hi = Math.max(prof.maxEle, prof.minEle + 30);
    const xAt = (d: number) => (d / prof.totalDist) * (W - 1);
    const xa = Math.round(xAt(v.v0));
    const xb = Math.max(xa + 2, Math.round(xAt(v.v0 + v.span)));
    ctx.fillStyle = C.night;
    ctx.fillRect(0, 0, W, H);
    for (let x = 0; x < W; x++) {
      const e = profileAt(prof, (x / (W - 1)) * prof.totalDist).ele;
      const y = Math.round(H - 1 - ((e - lo) / (hi - lo)) * (H - 3));
      ctx.fillStyle = x >= xa && x <= xb ? C.mist : C.deep;
      ctx.fillRect(x, y, 1, H - y);
    }
    // Cadre de la portion affichée.
    ctx.fillStyle = C.sun;
    ctx.fillRect(xa, 0, xb - xa + 1, 1);
    ctx.fillRect(xa, H - 1, xb - xa + 1, 1);
    ctx.fillRect(xa, 0, 1, H);
    ctx.fillRect(xb, 0, 1, H);
    s.present();
    const whole = v.span >= prof.totalDist - 0.5;
    const text = whole ? `tout le parcours · ${kmLabel(prof.totalDist)} km` : `km ${kmLabel(v.v0)} → ${kmLabel(v.v0 + v.span)}`;
    if (range.current) range.current.textContent = text;
    canvas.setAttribute('aria-valuenow', String(Math.round(v.v0 + v.span / 2)));
    canvas.setAttribute('aria-valuemax', String(Math.round(prof.totalDist)));
    canvas.setAttribute('aria-valuetext', text);
    canvas.dataset.span = String(Math.round(v.span));
    canvas.dataset.start = String(Math.round(v.v0));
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
    const v = view();
    const x = ((d - v.v0) / v.span) * W;
    const w = el.offsetWidth;
    // À droite du curseur, ou à gauche s'il n'y a pas la place ; jamais hors du cadre.
    const left = x + 8 + w <= W ? x + 8 : Math.max(0, x - 8 - w);
    el.style.left = `${Math.round(left)}px`;
  };

  useEffect(() => {
    const canvas = ref.current!;
    surf.current = new PixelSurface(canvas, PIX);
    overSurf.current = new PixelSurface(over.current!, PIX);
    const frac = (clientX: number) => {
      const r = canvas.getBoundingClientRect();
      return Math.max(0, Math.min(1, (clientX - r.left) / r.width));
    };
    const toDist = (clientX: number) => {
      const v = view();
      return v.v0 + frac(clientX) * v.span;
    };
    // Doigts posés (pincer pour zoomer) et déplacement de la portion (Maj ou bouton du milieu).
    const touches = new Map<number, number>();
    let pinch: { dist0: number; span0: number; anchor: number } | null = null;
    let pan: { x: number; v0: number } | null = null;
    const pinchState = () => {
      const xs = [...touches.values()];
      return { dist: Math.max(8, Math.abs(xs[0] - xs[1])), mid: (xs[0] + xs[1]) / 2 };
    };
    const setHover = (d: number | null) => {
      hover.current = d;
      propsRef.current.onHover?.(d);
    };
    const down = (e: PointerEvent) => {
      canvas.setPointerCapture(e.pointerId);
      touches.set(e.pointerId, e.clientX);
      if (touches.size === 2) {
        // Deuxième doigt : on pince, la sélection en cours est abandonnée.
        drag.current = null;
        pan = null;
        const { dist, mid } = pinchState();
        pinch = { dist0: dist, span0: view().span, anchor: toDist(mid) };
        draw();
        return;
      }
      if (touches.size > 2) return;
      if (e.shiftKey || e.button === 1) {
        e.preventDefault();
        pan = { x: e.clientX, v0: view().v0 };
        return;
      }
      const d = toDist(e.clientX);
      drag.current = { a: d, b: d };
      draw();
    };
    const move = (e: PointerEvent) => {
      if (touches.has(e.pointerId)) touches.set(e.pointerId, e.clientX);
      if (pinch && touches.size >= 2) {
        const { dist, mid } = pinchState();
        const total = propsRef.current.profile.totalDist;
        const span = Math.max(Math.min(MIN_SPAN, total), Math.min(total, (pinch.span0 * pinch.dist0) / dist));
        win.current = { v0: pinch.anchor - frac(mid) * span, span };
        view();
        draw();
        return;
      }
      if (pan) {
        const r = canvas.getBoundingClientRect();
        win.current = { v0: pan.v0 - ((e.clientX - pan.x) / r.width) * view().span, span: view().span };
        view();
        draw();
        return;
      }
      setHover(toDist(e.clientX));
      if (drag.current) drag.current.b = hover.current!;
      draw();
    };
    const up = (e: PointerEvent) => {
      touches.delete(e.pointerId);
      if (pinch) {
        if (touches.size < 2) pinch = null;
        return;
      }
      if (pan) {
        pan = null;
        return;
      }
      const g = drag.current;
      drag.current = null;
      // Geste repris par le navigateur (défilement de la page au doigt) : pas de sélection.
      if (e.type === 'pointercancel') {
        draw();
        return;
      }
      if (g && Math.abs(g.b - g.a) >= 50) propsRef.current.onSelect(Math.min(g.a, g.b), Math.max(g.a, g.b));
      draw();
    };
    // Molette : zoom autour du curseur ; molette horizontale ou Maj + molette : déplacement.
    const wheel = (e: WheelEvent) => {
      const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1;
      const dx = e.deltaX * unit;
      const dy = e.deltaY * unit;
      const before = view();
      const prev = `${before.v0}:${before.span}`;
      if (e.shiftKey || Math.abs(dx) > Math.abs(dy)) {
        const r = canvas.getBoundingClientRect();
        panBy(((e.shiftKey && !dx ? dy : dx) / r.width) * before.span);
      } else {
        zoomAt(Math.exp(-dy * 0.0025), toDist(e.clientX), frac(e.clientX));
      }
      const after = view();
      // Le profil ne bloque le défilement de la page que s'il a vraiment bougé.
      if (`${after.v0}:${after.span}` !== prev) e.preventDefault();
    };
    const dbl = (e: MouseEvent) => zoomAt(2, toDist(e.clientX), frac(e.clientX));
    const leave = () => {
      if (drag.current) return;
      setHover(null);
      draw();
    };
    // Clavier : flèches pour déplacer le curseur (Maj : pas ×10), Entrée deux fois pour sélectionner.
    const key = (e: KeyboardEvent) => {
      const total = propsRef.current.profile.totalDist;
      const cur = hover.current ?? view().v0;
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        zoomCenter(2);
        return;
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        zoomCenter(0.5);
        return;
      } else if (e.key === '0') {
        e.preventDefault();
        fit();
        return;
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const v = view();
        const next = Math.max(0, Math.min(total, cur + (e.key === 'ArrowLeft' ? -1 : 1) * Math.max(10, v.span / 200) * (e.shiftKey ? 10 : 1)));
        setHover(next);
        // Le curseur sort de la portion zoomée : elle le suit.
        if (next < v.v0) panBy(next - v.v0);
        else if (next > v.v0 + v.span) panBy(next - v.v0 - v.span);
      } else if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        setHover(e.key === 'Home' ? 0 : total);
        panBy(e.key === 'Home' ? -total : total);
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
    canvas.addEventListener('wheel', wheel, { passive: false });
    canvas.addEventListener('dblclick', dbl);
    // Mini-profil : glisser (ou cliquer) déplace la portion affichée ; flèches au clavier.
    const ov = over.current!;
    let ovDrag: { grab: number } | null = null;
    const ovDist = (clientX: number) => {
      const r = ov.getBoundingClientRect();
      return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * propsRef.current.profile.totalDist;
    };
    const ovDown = (e: PointerEvent) => {
      ov.setPointerCapture(e.pointerId);
      const v = view();
      const d = ovDist(e.clientX);
      // Prise dans le cadre : il suit le pointeur ; ailleurs, il se centre sur le clic.
      ovDrag = { grab: d >= v.v0 && d <= v.v0 + v.span ? d - v.v0 : v.span / 2 };
      win.current = { v0: d - ovDrag.grab, span: v.span };
      view();
      draw();
    };
    const ovMove = (e: PointerEvent) => {
      if (!ovDrag) return;
      win.current = { v0: ovDist(e.clientX) - ovDrag.grab, span: view().span };
      view();
      draw();
    };
    const ovUp = () => {
      ovDrag = null;
    };
    const ovKey = (e: KeyboardEvent) => {
      const v = view();
      const total = propsRef.current.profile.totalDist;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') panBy((e.key === 'ArrowLeft' ? -1 : 1) * v.span * (e.shiftKey ? 0.5 : 0.1));
      else if (e.key === 'PageUp' || e.key === 'PageDown') panBy((e.key === 'PageUp' ? -1 : 1) * v.span);
      else if (e.key === 'Home' || e.key === 'End') panBy(e.key === 'Home' ? -total : total);
      else if (e.key === '+' || e.key === '=') zoomCenter(2);
      else if (e.key === '-' || e.key === '_') zoomCenter(0.5);
      else if (e.key === '0') fit();
      else return;
      e.preventDefault();
    };
    ov.addEventListener('pointerdown', ovDown);
    ov.addEventListener('pointermove', ovMove);
    ov.addEventListener('pointerup', ovUp);
    ov.addEventListener('pointercancel', ovUp);
    ov.addEventListener('keydown', ovKey);
    ov.addEventListener('wheel', wheel, { passive: false });
    if (propsRef.current.apiRef) {
      propsRef.current.apiRef.current = {
        zoomTo: (a, b) => {
          const total = propsRef.current.profile.totalDist;
          const len = Math.max(MIN_SPAN, Math.abs(b - a));
          const span = Math.min(total, len * 1.3);
          win.current = { v0: (a + b) / 2 - span / 2, span };
          view();
          draw();
        },
        fit,
      };
    }
    const ro = new ResizeObserver(draw);
    ro.observe(canvas);
    ro.observe(ov);
    return () => {
      ro.disconnect();
      if (propsRef.current.apiRef) propsRef.current.apiRef.current = null;
      canvas.removeEventListener('wheel', wheel);
      canvas.removeEventListener('dblclick', dbl);
      ov.removeEventListener('pointerdown', ovDown);
      ov.removeEventListener('pointermove', ovMove);
      ov.removeEventListener('pointerup', ovUp);
      ov.removeEventListener('pointercancel', ovUp);
      ov.removeEventListener('keydown', ovKey);
      ov.removeEventListener('wheel', wheel);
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
      <div class="admin-profile">
        <canvas
          ref={ref}
          tabIndex={0}
          role="img"
          aria-label="Profil : survol ou flèches pour lire km, altitude et pente ; glisser (ou Entrée deux fois) pour sélectionner une portion ; molette, double-clic ou + et − pour zoomer, Maj + glisser pour déplacer."
        />
        <div ref={tip} class="profile-tip" role="status" hidden />
      </div>
      <div class="profile-zoom">
        <div class="profile-zoom-btns">
          <button type="button" class="btn icon small secondary" onClick={() => zoomCenter(0.5)} aria-label="Dézoomer le profil" title="Dézoomer (−)">
            −
          </button>
          <button type="button" class="btn icon small secondary" onClick={() => zoomCenter(2)} aria-label="Zoomer le profil" title="Zoomer (+), aussi à la molette ou au double-clic">
            +
          </button>
          <button type="button" class="btn small secondary" onClick={fit} title="Tout le parcours (0)">
            TOUT
          </button>
        </div>
        <canvas
          ref={over}
          class="profile-overview"
          tabIndex={0}
          role="slider"
          aria-label="Portion du profil affichée : glisser ou flèches pour la déplacer"
          aria-valuemin={0}
          title="Glissez le cadre pour déplacer la portion affichée"
        />
        <span ref={range} class="profile-range" aria-hidden="true" />
      </div>
    </>
  );
}
