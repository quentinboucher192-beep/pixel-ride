// Flux de vent animés au-dessus de la vue rétro ou de la vraie carte : des particules suivent
// le champ de vent réel (interpolé entre les points de prévision) et laissent une traînée,
// colorée selon la force du vent. Elles sont ancrées à la carte (déplacement, zoom) et leur
// nombre suit la taille de la vue ; à faible zoom on voit le vent changer d'une région à l'autre.
// Si le système demande moins d'animations, des lignes de courant fixes remplacent les particules.
import { sampleWind, type WindField } from '@pixel-ride/shared';
import { useEffect, useRef } from 'preact/hooks';

export interface WindView {
  /** Centre de la vue en coordonnées Mercator (0 à 1). */
  cx: number;
  cy: number;
  /** Zoom façon Leaflet : le monde mesure 256 × 2^zoom pixels CSS. */
  zoom: number;
}

/** Fournie par la vue affichée : où elle regarde et à quel zoom. */
export type WindViewSource = { current: (() => WindView | null) | null };

/** Couleur des traînées selon la vitesse du vent (km/h). */
export const WIND_RAMP: [number, string][] = [
  [0, '#e8f6ff'],
  [10, '#a5e8ff'],
  [20, '#bdf5a0'],
  [30, '#ffe066'],
  [40, '#ffa94d'],
  [55, '#ff6b6b'],
];

/** Vitesse à l'écran : pixels CSS par image (30 images/s) et par km/h. */
const SPEED = 0.055;
const FADE = 0.92;
const HALO = 'rgba(20, 20, 43, 0.55)';

const toLat = (my: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * my))) * 180) / Math.PI;
const bucketOf = (kmh: number) => {
  let b = 0;
  while (b + 1 < WIND_RAMP.length && kmh >= WIND_RAMP[b + 1][0]) b++;
  return b;
};

export function WindFlow({ field, source, halo }: { field: WindField; source: WindViewSource; halo: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const fieldRef = useRef(field);
  fieldRef.current = field;
  const haloRef = useRef(halo);
  haloRef.current = halo;

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    const tmp = document.createElement('canvas');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let W = 0;
    let H = 0;
    let dpr = 1;
    let n = 0;
    let mx = new Float64Array(0);
    let my = new Float64Array(0);
    let age = new Int16Array(0);
    let life = new Int16Array(0);
    let lastView: WindView | null = null;
    let lastField: WindField | null = null;
    let lastHalo = haloRef.current;
    let raf = 0;
    let last = 0;
    const segs: number[][] = WIND_RAMP.map(() => []);

    const spawn = (i: number, v: WindView, wp: number) => {
      mx[i] = v.cx + (Math.random() * W - W / 2) / wp;
      my[i] = v.cy + (Math.random() * H - H / 2) / wp;
      life[i] = 30 + Math.floor(Math.random() * 60);
      age[i] = Math.floor(Math.random() * life[i]);
    };
    const clear = () => {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
    const wind = (f: WindField, x: number, y: number) => sampleWind(f, toLat(y), x * 360 - 180);

    const stroke = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = 'round';
      const passes: [boolean, number][] = haloRef.current ? [[true, 2.8], [false, 1.3]] : [[false, 1.4]];
      for (const [isHalo, width] of passes) {
        ctx.lineWidth = width;
        for (let b = 0; b < segs.length; b++) {
          const s = segs[b];
          if (!s.length) continue;
          ctx.strokeStyle = isHalo ? HALO : WIND_RAMP[b][1];
          ctx.beginPath();
          for (let k = 0; k < s.length; k += 4) {
            ctx.moveTo(s[k], s[k + 1]);
            ctx.lineTo(s[k + 2], s[k + 3]);
          }
          ctx.stroke();
        }
      }
      for (const s of segs) s.length = 0;
    };

    /** Lignes de courant fixes (moins d'animations). */
    const drawStatic = (v: WindView, f: WindField, wp: number) => {
      clear();
      const seeds = Math.round(n / 5);
      for (let s = 0; s < seeds; s++) {
        let x = v.cx + (((s * 0.618034) % 1) * W - W / 2) / wp;
        let y = v.cy + (((s * 0.381966 + 0.13) % 1) * H - H / 2) / wp;
        for (let k = 0; k < 14; k++) {
          const w = wind(f, x, y);
          if (!w) break;
          const sp = Math.hypot(w.u, w.v);
          if (sp < 0.5) break;
          const sx = (x - v.cx) * wp + W / 2;
          const sy = (y - v.cy) * wp + H / 2;
          const dx = (w.u / sp) * 3;
          const dy = (-w.v / sp) * 3;
          segs[bucketOf(sp)].push(sx, sy, sx + dx, sy + dy);
          x += dx / wp;
          y += dy / wp;
        }
      }
      stroke();
    };

    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < 33) return;
      last = now;
      const v = source.current?.() ?? null;
      const f = fieldRef.current;
      const r = canvas.getBoundingClientRect();
      const w = Math.max(1, Math.round(r.width));
      const h = Math.max(1, Math.round(r.height));
      let reset = false;
      if (w !== W || h !== H) {
        W = w;
        H = h;
        dpr = Math.min(2, window.devicePixelRatio || 1);
        canvas.width = Math.round(W * dpr);
        canvas.height = Math.round(H * dpr);
        n = Math.max(120, Math.min(1800, Math.round((W * H) / 900)));
        mx = new Float64Array(n);
        my = new Float64Array(n);
        age = new Int16Array(n);
        life = new Int16Array(n);
        reset = true;
      }
      if (!v) {
        clear();
        canvas.dataset.particles = '0';
        lastView = null;
        return;
      }
      const wp = 256 * 2 ** v.zoom;
      const moved = !lastView || lastView.cx !== v.cx || lastView.cy !== v.cy;
      if (reset || !lastView || lastView.zoom !== v.zoom || f !== lastField || lastHalo !== haloRef.current) {
        // Nouveau zoom, nouvelle heure ou nouvelle taille : traînées effacées, particules redistribuées.
        clear();
        for (let i = 0; i < n; i++) spawn(i, v, wp);
        reset = true;
      } else if (moved) {
        // Carte déplacée : les traînées suivent.
        const dx = Math.round((lastView.cx - v.cx) * wp * dpr);
        const dy = Math.round((lastView.cy - v.cy) * wp * dpr);
        tmp.width = canvas.width;
        tmp.height = canvas.height;
        tmp.getContext('2d')!.drawImage(canvas, 0, 0);
        clear();
        ctx.drawImage(tmp, dx, dy);
      }
      lastView = v;
      lastField = f;
      lastHalo = haloRef.current;
      const center = wind(f, v.cx, v.cy);
      canvas.dataset.particles = String(n);
      canvas.dataset.zoom = String(v.zoom);
      canvas.dataset.center = center ? String(Math.round(Math.hypot(center.u, center.v))) : '';
      if (reduced) {
        if (reset || moved) drawStatic(v, f, wp);
        return;
      }
      // Les anciennes traînées s'estompent.
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'destination-in';
      ctx.fillStyle = `rgba(0, 0, 0, ${FADE})`;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.globalCompositeOperation = 'source-over';
      for (let i = 0; i < n; i++) {
        if (++age[i] > life[i]) {
          spawn(i, v, wp);
          age[i] = 0;
          continue;
        }
        const wv = wind(f, mx[i], my[i]);
        if (!wv) continue;
        const sx = (mx[i] - v.cx) * wp + W / 2;
        const sy = (my[i] - v.cy) * wp + H / 2;
        const dx = wv.u * SPEED;
        const dy = -wv.v * SPEED;
        mx[i] += dx / wp;
        my[i] += dy / wp;
        if (sx < -4 || sy < -4 || sx > W + 4 || sy > H + 4) {
          spawn(i, v, wp);
          age[i] = 0;
          continue;
        }
        segs[bucketOf(Math.hypot(wv.u, wv.v))].push(sx, sy, sx + dx, sy + dy);
      }
      stroke();
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  return <canvas ref={ref} class="wind-layer" aria-hidden="true" />;
}
