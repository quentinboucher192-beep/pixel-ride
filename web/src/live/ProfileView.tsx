// Profil d'altitude qui défile façon jeu de plateforme, avec le cycliste qui monte et descend.
import { profileAt, type Checkpoint, type RouteProfile, type Segment, type Sport } from '@pixel-ride/shared';
import { useEffect, useRef } from 'preact/hooks';
import { C, CHECKPOINT_COLORS, gradeColor } from '../lib/palette';
import { drawAthleteSide, drawCloud, drawFlag, pixelText, pixelTextWidth } from '../lib/pixels';
import { PixelSurface, attachGestures, hash2, type ZoomControls } from './canvas';

export interface ProfileViewProps {
  profile: RouteProfile;
  checkpoints: Checkpoint[];
  segments: Segment[];
  routeColor: string;
  distOnRouteM: number;
  moving: boolean;
  passed: Set<string>;
  controls: { current: ZoomControls | null };
  /** Affiche tout le parcours (page d'un parcours) au lieu de suivre le cycliste. */
  fit?: boolean;
  showRider?: boolean;
  /** Sport du parcours : cycliste, coureur (trail) ou randonneur. */
  sport?: Sport;
}

interface View {
  span: number;
  center: number;
  follow: boolean;
}

export function ProfileView(props: ProfileViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const surfaceRef = useRef<PixelSurface | null>(null);
  const view = useRef<View>({ span: 4000, center: 0, follow: true });
  const phase = useRef(0);
  const propsRef = useRef(props);
  propsRef.current = props;

  const draw = () => {
    const s = surfaceRef.current;
    if (!s) return;
    s.resize();
    render(s, propsRef.current, view.current, phase.current);
    s.present();
  };

  useEffect(() => {
    const canvas = canvasRef.current!;
    const surface = new PixelSurface(canvas);
    surfaceRef.current = surface;
    const total = () => propsRef.current.profile.totalDist;
    const clampSpan = (v: number) => Math.max(400, Math.min(Math.max(1000, total() * 1.05), v));
    if (props.fit) {
      view.current.span = clampSpan(total() * 1.04);
      view.current.center = total() / 2;
      view.current.follow = false;
    } else view.current.span = clampSpan(Math.min(6000, total()));
    const detach = attachGestures(canvas, surface, {
      onPan: (dx) => {
        const v = view.current;
        if (v.follow) v.center = propsRef.current.distOnRouteM;
        v.follow = false;
        v.center = Math.max(0, Math.min(total(), v.center - (dx / surface.width) * v.span));
        draw();
      },
      onZoom: (f) => {
        view.current.span = clampSpan(view.current.span / f);
        draw();
      },
      // Au doigt : glisser à l'horizontale parcourt le profil, à la verticale fait défiler la page.
      touch: 'x',
    });
    props.controls.current = {
      zoomIn: () => {
        view.current.span = clampSpan(view.current.span / 2);
        draw();
      },
      zoomOut: () => {
        view.current.span = clampSpan(view.current.span * 2);
        draw();
      },
      recenter: () => {
        if (propsRef.current.fit) {
          view.current.span = clampSpan(total() * 1.04);
          view.current.center = total() / 2;
        } else view.current.follow = true;
        draw();
      },
    };
    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);
    // Animation du pédalage (désactivée si l'utilisateur préfère moins d'animations).
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const timer = setInterval(() => {
      if (reduced || !propsRef.current.moving || document.hidden) return;
      phase.current += 0.55;
      draw();
    }, 90);
    draw();
    return () => {
      clearInterval(timer);
      ro.disconnect();
      detach();
      props.controls.current = null;
    };
  }, []);

  useEffect(draw);

  return <canvas ref={canvasRef} role="img" aria-label="Profil d'altitude du parcours (altitudes à gauche) avec la position et l'altitude du sportif." />;
}

function render(surface: PixelSurface, p: ProfileViewProps, v: View, phase: number) {
  const ctx = surface.ctx;
  const W = surface.width;
  const H = surface.height;
  const prof = p.profile;
  const rider = Math.max(0, Math.min(prof.totalDist, p.distOnRouteM));
  const span = v.span;
  const center = v.follow ? rider + span * 0.15 : v.center;
  const d0 = center - span / 2;
  const dAt = (x: number) => d0 + (x / W) * span;
  const xAt = (d: number) => ((d - d0) / span) * W;

  // Échelle verticale adaptée à la fenêtre, avec une amplitude minimale de 40 m.
  let lo = Infinity;
  let hi = -Infinity;
  for (let x = 0; x <= W; x += 2) {
    const d = dAt(x);
    if (d < 0 || d > prof.totalDist) continue;
    const e = profileAt(prof, d).ele;
    lo = Math.min(lo, e);
    hi = Math.max(hi, e);
  }
  if (!Number.isFinite(lo)) {
    lo = prof.minEle;
    hi = prof.maxEle;
  }
  if (hi - lo < 40) {
    const mid = (hi + lo) / 2;
    lo = mid - 20;
    hi = mid + 20;
  }
  const top = 14;
  const bottom = H - 8;
  const yAt = (e: number) => bottom - ((e - lo) / (hi - lo)) * (bottom - top);

  // Ciel en bandes + nuages en parallaxe.
  const bands = [C.night, '#1b1b3a', C.deep, '#2f2f5c'];
  for (let i = 0; i < bands.length; i++) {
    ctx.fillStyle = bands[i];
    ctx.fillRect(0, Math.floor((H * i) / bands.length), W, Math.ceil(H / bands.length) + 1);
  }
  const par = d0 / 40;
  for (let k = Math.floor(par / 60) - 1; k < Math.floor(par / 60) + Math.ceil(W / 60) + 2; k++) {
    const r = hash2(k, 7);
    if (r < 0.55) drawCloud(ctx, k * 60 - par + r * 30, 3 + Math.floor(r * 10));
  }

  // Terrain colonne par colonne : surface colorée selon la pente, terre en damier.
  for (let x = 0; x < W; x++) {
    const d = dAt(x + 0.5);
    if (d < 0 || d > prof.totalDist) continue;
    const at = profileAt(prof, d);
    const y = Math.round(yAt(at.ele));
    const block = Math.floor(d / 40);
    for (let yy = y + 2; yy < H; yy++) {
      const dark = ((Math.floor(yy / 4) + block) & 1) === 0;
      ctx.fillStyle = yy > H - 3 ? C.ink : dark ? '#6f4730' : C.brown;
      ctx.fillRect(x, yy, 1, 1);
    }
    ctx.fillStyle = d <= rider ? p.routeColor : gradeColor(at.grade);
    ctx.fillRect(x, y, 1, 2);
  }

  // Segments : barres au-dessus du terrain.
  for (const s of p.segments) {
    const x0 = Math.max(0, Math.round(xAt(s.startM)));
    const x1 = Math.min(W, Math.round(xAt(s.endM)));
    if (x1 <= 0 || x0 >= W || x1 <= x0) continue;
    ctx.fillStyle = C.night;
    ctx.fillRect(x0, 4, x1 - x0, 5);
    ctx.fillStyle = s.color;
    ctx.fillRect(x0, 5, x1 - x0, 3);
    if (s.kind === 'boss' && x1 - x0 > 8) {
      const bx = Math.max(x0 + 1, Math.min(x1 - 6, Math.round((x0 + x1) / 2) - 2));
      ctx.fillStyle = C.night;
      ctx.fillRect(bx - 1, 3, 5, 7);
      pixelText(ctx, '!', bx, 4, C.red);
    }
  }

  // Drapeaux, départ / arrivée.
  for (const cp of p.checkpoints) {
    const x = xAt(cp.distM);
    if (x < -6 || x > W + 6) continue;
    drawFlag(ctx, x, Math.round(yAt(profileAt(prof, cp.distM).ele)), CHECKPOINT_COLORS[cp.kind] ?? C.sun, p.passed.has(cp.id));
  }
  for (const d of [0, prof.totalDist]) {
    const x = Math.round(xAt(d));
    if (x < -4 || x > W + 4) continue;
    const y = Math.round(yAt(profileAt(prof, d).ele));
    for (let i = 0; i < 3; i++) for (let j = 0; j < 8; j++) {
      ctx.fillStyle = (i + j) & 1 ? C.night : C.snow;
      ctx.fillRect(x - 1 + i, y - 8 + j, 1, 1);
    }
  }

  // Repères kilométriques en bas.
  const kmStep = [0.5, 1, 2, 5, 10, 20, 50].find((s) => (s * 1000 * W) / span >= 28) ?? 100;
  for (let km = Math.ceil(Math.max(0, d0) / 1000 / kmStep) * kmStep; km * 1000 <= Math.min(prof.totalDist, d0 + span); km += kmStep) {
    const label = String(km).replace('.', ',');
    const x = Math.round(xAt(km * 1000));
    const w = pixelTextWidth(label);
    ctx.fillStyle = C.night;
    ctx.fillRect(x - 1, H - 7, w + 2, 7);
    pixelText(ctx, label, x, H - 6, C.mist);
  }

  // Cycliste posé sur le terrain, son altitude au-dessus de lui.
  const rx = xAt(rider);
  const showRider = p.showRider !== false && rx > -10 && rx < W + 10;
  type Box = { x: number; y: number; w: number; h: number };
  const boxes: Box[] = [];
  const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
  let riderTag: { box: Box; label: string } | null = null;
  if (showRider) {
    const ry = Math.round(yAt(profileAt(prof, rider).ele));
    const label = `${Math.round(profileAt(prof, rider).ele)} m`;
    const w = pixelTextWidth(label) + 4;
    const x = Math.max(0, Math.min(W - w, Math.round(rx) - Math.floor(w / 2)));
    const y = Math.max(11, Math.min(H - 16, ry - 20));
    riderTag = { box: { x, y, w, h: 7 }, label };
    boxes.push(riderTag.box);
  }

  // Échelle d'altitude : quelques lignes pointillées, valeurs à gauche (sans recouvrir l'étiquette du cycliste).
  const altStep = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000].find((st) => ((bottom - top) * st) / (hi - lo) >= 16) ?? 2000;
  for (let e = Math.ceil(lo / altStep) * altStep; e <= hi; e += altStep) {
    const y = Math.round(yAt(e));
    if (y < 12 || y > H - 12) continue;
    const label = `${e} m`;
    const box = { x: 0, y: y - 3, w: pixelTextWidth(label) + 3, h: 7 };
    ctx.fillStyle = 'rgba(244, 244, 255, 0.28)';
    for (let x = box.w + 1; x < W; x += 4) ctx.fillRect(x, y, 2, 1);
    if (boxes.some((b) => overlaps(b, box))) continue;
    boxes.push(box);
    ctx.fillStyle = C.night;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    pixelText(ctx, label, 1, y - 2, C.mist);
  }

  if (showRider) {
    drawAthleteSide(ctx, rx, Math.round(yAt(profileAt(prof, rider).ele)) + 1, phase, p.sport);
    if (riderTag) {
      const b = riderTag.box;
      ctx.fillStyle = C.night;
      ctx.fillRect(b.x, b.y, b.w, b.h);
      pixelText(ctx, riderTag.label, b.x + 2, b.y + 1, C.sun);
    }
  }
}
