// Vue rétro « vue de dessus » : parcours en pixel art sur un fond de tuiles.
import { mercator, type Checkpoint, type RouteProfile, type Segment, type TrackPoint } from '@pixel-ride/shared';
import { useEffect, useRef } from 'preact/hooks';
import { C, CHECKPOINT_COLORS, WIND_TRACE_COLORS } from '../lib/palette';
import { drawFlag, drawRiderTop, line, pixelText, pixelTextWidth } from '../lib/pixels';
import { attachTwoFingerHint } from '../lib/touch';
import { PIX, PixelSurface, attachGestures, hash2, type ZoomControls } from './canvas';
import type { WindViewSource } from './WindFlow';

export interface RetroViewProps {
  profile: RouteProfile;
  checkpoints: Checkpoint[];
  segments: Segment[];
  routeColor: string;
  points: TrackPoint[];
  count: number;
  pos: { lat: number; lon: number } | null;
  heading: number | null;
  distOnRouteM: number;
  passed: Set<string>;
  controls: { current: ZoomControls | null };
  onFollowChange?: (follow: boolean) => void;
  /** Rempli par la vue : position et zoom, pour le calque des flux de vent. */
  windView?: WindViewSource;
  /** Classe de vent (dos → face) de chaque point du profil : la trace est alors colorée selon le vent. */
  windClasses?: Uint8Array | null;
}

interface Camera {
  x: number;
  y: number;
  zoom: number;
  follow: boolean;
}

const MIN_ZOOM = 8;
const MAX_ZOOM = 18.5;

export function RetroView(props: RetroViewProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const surfaceRef = useRef<PixelSurface | null>(null);
  const cam = useRef<Camera | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  const draw = () => {
    const surface = surfaceRef.current;
    if (!surface) return;
    surface.resize();
    const p = propsRef.current;
    const c = (cam.current ??= initialCamera(p.profile, surface));
    if (c.follow) {
      const target = p.pos ?? routePoint(p.profile, p.distOnRouteM);
      const m = mercator(target.lat, target.lon);
      c.x = m.x;
      c.y = m.y;
    }
    render(surface, p, c);
    surface.present();
  };

  useEffect(() => {
    const canvas = canvasRef.current!;
    const surface = new PixelSurface(canvas);
    surfaceRef.current = surface;
    const scale = () => (256 * 2 ** cam.current!.zoom) / PIX;
    const setFollow = (f: boolean) => {
      if (cam.current && cam.current.follow !== f) {
        cam.current.follow = f;
        propsRef.current.onFollowChange?.(f);
      }
    };
    const zoomAt = (factor: number, bx: number, by: number) => {
      const c = cam.current;
      if (!c) return;
      const before = scale();
      const z = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, c.zoom + Math.log2(factor)));
      if (!c.follow) {
        // Garde le point sous le curseur immobile.
        const wx = c.x + (bx - surface.width / 2) / before;
        const wy = c.y + (by - surface.height / 2) / before;
        c.zoom = z;
        const after = scale();
        c.x = wx - (bx - surface.width / 2) / after;
        c.y = wy - (by - surface.height / 2) / after;
      } else c.zoom = z;
      draw();
    };
    const detach = attachGestures(canvas, surface, {
      onPan: (dx, dy) => {
        const c = cam.current;
        if (!c) return;
        setFollow(false);
        c.x -= dx / scale();
        c.y -= dy / scale();
        draw();
      },
      onZoom: zoomAt,
      touch: 'two',
    });
    const detachHint = canvas.parentElement ? attachTwoFingerHint(canvas.parentElement, 'Deux doigts pour déplacer la vue') : () => {};
    props.controls.current = {
      zoomIn: () => zoomAt(2, surface.width / 2, surface.height / 2),
      zoomOut: () => zoomAt(0.5, surface.width / 2, surface.height / 2),
      recenter: () => {
        setFollow(true);
        draw();
      },
    };
    const windGetter = () => {
      const c = cam.current;
      return c ? { cx: c.x, cy: c.y, zoom: c.zoom } : null;
    };
    if (props.windView) props.windView.current = windGetter;
    const ro = new ResizeObserver(() => draw());
    ro.observe(canvas);
    draw();
    return () => {
      ro.disconnect();
      detach();
      detachHint();
      props.controls.current = null;
      if (props.windView?.current === windGetter) props.windView.current = null;
    };
  }, []);

  useEffect(draw);

  return (
    <canvas
      ref={canvasRef}
      data-wind-trace={windTraceSummary(props.windClasses)}
      role="img"
      aria-label="Vue rétro du parcours, vue de dessus. Glisser (deux doigts sur écran tactile) pour déplacer, molette ou pincement pour zoomer."
    />
  );
}

/** Part de la trace dans chaque classe de vent (« dos:…,côté:…,face:… »), pour les tests et le débogage. */
function windTraceSummary(wc: Uint8Array | null | undefined): string | undefined {
  if (!wc) return undefined;
  const c = [0, 0, 0];
  for (const k of wc) c[k < 2 ? 0 : k === 2 ? 1 : 2]++;
  return `dos:${c[0]},côté:${c[1]},face:${c[2]}`;
}

function routePoint(profile: RouteProfile, d: number) {
  const i = Math.max(0, Math.min(profile.dist.length - 1, Math.round(d / profile.step)));
  return { lat: profile.lat[i], lon: profile.lon[i] };
}

function initialCamera(profile: RouteProfile, surface: PixelSurface): Camera {
  const [minLat, minLon, maxLat, maxLon] = profile.bbox;
  const a = mercator(maxLat, minLon);
  const b = mercator(minLat, maxLon);
  const spanX = Math.max(1e-9, b.x - a.x);
  const spanY = Math.max(1e-9, b.y - a.y);
  const fit = Math.log2(Math.min((surface.width * PIX * 0.85) / (256 * spanX), (surface.height * PIX * 0.85) / (256 * spanY)));
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, zoom: Math.max(MIN_ZOOM, Math.min(15.5, Math.max(fit, 14))), follow: true };
}

function render(surface: PixelSurface, p: RetroViewProps, cam: Camera) {
  const ctx = surface.ctx;
  const W = surface.width;
  const H = surface.height;
  const scale = (256 * 2 ** cam.zoom) / PIX;
  const toX = (mx: number) => (mx - cam.x) * scale + W / 2;
  const toY = (my: number) => (my - cam.y) * scale + H / 2;

  // Fond : herbe en tuiles de 8 px alignées sur le monde (elles défilent avec la carte).
  const T = 8;
  const ox = Math.floor(cam.x * scale - W / 2);
  const oy = Math.floor(cam.y * scale - H / 2);
  for (let ty = Math.floor(oy / T); ty * T < oy + H; ty++) {
    for (let tx = Math.floor(ox / T); tx * T < ox + W; tx++) {
      const sx = tx * T - ox;
      const sy = ty * T - oy;
      ctx.fillStyle = (tx + ty) & 1 ? '#1d7149' : C.forest;
      ctx.fillRect(sx, sy, T, T);
      const r = hash2(tx, ty);
      if (r < 0.18) {
        ctx.fillStyle = r < 0.04 ? C.sun : r < 0.08 ? C.pink : '#2a8f5c';
        ctx.fillRect(sx + Math.floor(r * 37) % 7, sy + Math.floor(r * 91) % 7, 1, 1);
      }
    }
  }

  // Projection du parcours (points espacés d'au moins ~1 px).
  const prof = p.profile;
  const n = prof.dist.length;
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const m = mercator(prof.lat[i], prof.lon[i]);
    xs[i] = toX(m.x);
    ys[i] = toY(m.y);
  }
  const visible = (x: number, y: number) => x > -40 && y > -40 && x < W + 40 && y < H + 40;
  const pathRange = (from: number, to: number, color: string, width: number) => {
    ctx.fillStyle = color;
    let lx = xs[from];
    let ly = ys[from];
    const half = Math.floor(width / 2);
    for (let i = from + 1; i <= to && i < n; i++) {
      const x = xs[i];
      const y = ys[i];
      if (Math.abs(x - lx) + Math.abs(y - ly) < 1 && i < to) continue;
      if (visible(x, y) || visible(lx, ly)) {
        const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x - lx), Math.abs(y - ly))));
        for (let s = 0; s <= steps; s++) {
          const k = s / steps;
          ctx.fillRect(Math.round(lx + (x - lx) * k) - half, Math.round(ly + (y - ly) * k) - half, width, width);
        }
      }
      lx = x;
      ly = y;
    }
  };
  const idx = (d: number) => Math.max(0, Math.min(n - 1, Math.round(d / prof.step)));

  // Chemin de terre avec bordure, segments colorés, partie parcourue ;
  // ou, quand le vent est affiché, trace colorée selon le vent (dos bleu → face rouge).
  pathRange(0, n - 1, C.night, 5);
  const wc = p.windClasses && p.windClasses.length === n ? p.windClasses : null;
  if (wc) {
    let start = 0;
    for (let i = 1; i <= n; i++) {
      if (i === n || wc[i] !== wc[start]) {
        pathRange(start, Math.min(n - 1, i), WIND_TRACE_COLORS[wc[start]], 3);
        start = i;
      }
    }
  } else {
    pathRange(0, n - 1, C.brown, 3);
    for (const s of p.segments) pathRange(idx(s.startM), idx(s.endM), s.color, 3);
    pathRange(0, n - 1, '#b07a4f', 1);
    if (p.distOnRouteM > 0) pathRange(0, idx(p.distOnRouteM), p.routeColor, 1);
  }

  // Trace réelle (utile hors piste).
  ctx.globalAlpha = 0.9;
  let prev: { x: number; y: number } | null = null;
  const stride = Math.max(1, Math.floor(p.count / 4000));
  for (let i = 0; i < p.count; i += stride) {
    const pt = p.points[i];
    const m = mercator(pt.lat, pt.lon);
    const cur = { x: toX(m.x), y: toY(m.y) };
    if (prev && (visible(cur.x, cur.y) || visible(prev.x, prev.y)) && Math.hypot(cur.x - prev.x, cur.y - prev.y) < 60) {
      line(ctx, prev.x, prev.y, cur.x, cur.y, C.snow);
    }
    prev = cur;
  }
  ctx.globalAlpha = 1;

  // Repères kilométriques.
  const kmStep = niceKmStep(scale);
  for (let km = kmStep; km * 1000 < prof.totalDist; km += kmStep) {
    const i = idx(km * 1000);
    const x = Math.round(xs[i]);
    const y = Math.round(ys[i]);
    if (!visible(x, y)) continue;
    const label = String(km);
    const w = pixelTextWidth(label) + 2;
    ctx.fillStyle = C.night;
    ctx.fillRect(x + 3, y - 4, w, 7);
    pixelText(ctx, label, x + 4, y - 3, C.snow);
  }

  // Départ et arrivée (damiers), drapeaux des checkpoints.
  checker(ctx, Math.round(xs[0]) - 2, Math.round(ys[0]) - 2);
  checker(ctx, Math.round(xs[n - 1]) - 2, Math.round(ys[n - 1]) - 2);
  for (const cp of p.checkpoints) {
    const m = mercator(cp.lat, cp.lon);
    const x = toX(m.x);
    const y = toY(m.y);
    if (visible(x, y)) drawFlag(ctx, x, y, CHECKPOINT_COLORS[cp.kind] ?? C.sun, p.passed.has(cp.id));
  }

  // Cycliste.
  if (p.pos) {
    const m = mercator(p.pos.lat, p.pos.lon);
    drawRiderTop(ctx, toX(m.x), toY(m.y), p.heading);
  }
}

function checker(ctx: CanvasRenderingContext2D, x: number, y: number) {
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      ctx.fillStyle = (i + j) & 1 ? C.night : C.snow;
      ctx.fillRect(x + i, y + j, 1, 1);
    }
  }
}

/** Écart des repères kilométriques selon l'échelle (≥ 40 px tampon entre deux repères). */
function niceKmStep(scale: number): number {
  // scale : pixels tampon par unité Mercator ; 1 km ≈ 1 / 40 075 unité à l'équateur (approximation suffisante).
  const pxPerKm = scale / 40075 / 0.7;
  for (const s of [1, 2, 5, 10, 20, 50, 100]) if (s * pxPerKm >= 40) return s;
  return 200;
}
