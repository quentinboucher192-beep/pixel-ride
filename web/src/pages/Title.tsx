// Écran titre « PRESS START » : un grimpeur enchaîne les cols sans jamais redescendre
// (dessin procédural original, montée sans fin).
import { useEffect, useRef } from 'preact/hooks';
import { PixelSurface, hash2 } from '../live/canvas';
import { altitudeAt, altitudeM, drawClimber, gradePct, landmarks, M_PER_PX, slopeAt, SUMMIT_U } from '../lib/climb';
import { C, gradeColor } from '../lib/palette';
import { pixelText, pixelTextWidth } from '../lib/pixels';
import { personPath, type PublicAthlete } from '../lib/athletes';
import { linkProps, navigate } from '../lib/router';
import { sfx } from '../lib/sound';
import { AlertsButton } from '../live/Alerts';
import { MusicButton, SoundButton } from './Layout';
import { Upcoming } from './Upcoming';
import type { Announcement } from '@pixel-ride/shared';

type Ctx = CanvasRenderingContext2D;

/** Crête de montagnes : hauteurs aléatoires reliées en ligne brisée. */
function ridge(xw: number, spacing: number, lo: number, hi: number, seed: number): number {
  const k = Math.floor(xw / spacing);
  const f = xw / spacing - k;
  const h0 = lo + (hi - lo) * hash2(k, seed);
  const h1 = lo + (hi - lo) * hash2(k + 1, seed);
  return h0 + (h1 - h0) * f;
}

/** Texte sur un cache sombre, pour rester lisible au-dessus du décor. */
function tag(ctx: Ctx, text: string, x: number, y: number, color: string) {
  const w = pixelTextWidth(text);
  ctx.fillStyle = C.night;
  ctx.fillRect(Math.round(x) - 1, Math.round(y) - 1, w + 2, 7);
  pixelText(ctx, text, x, y, color);
}

/** Petits dessins des panneaux, faits une fois puis réutilisés. */
interface Sprite {
  c: HTMLCanvasElement;
  /** Colonne du pied (posé sur la route). */
  ax: number;
}
const sprites = new Map<string, Sprite>();
function sprite(key: string, w: number, h: number, ax: number, draw: (ctx: Ctx) => void): Sprite {
  let s = sprites.get(key);
  if (!s) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    draw(c.getContext('2d')!);
    s = { c, ax };
    sprites.set(key, s);
    if (sprites.size > 40) sprites.delete(sprites.keys().next().value!);
  }
  return s;
}

/** Colle un panneau incliné comme la route : chaque colonne est décalée selon la pente, le pied reste au sol. */
function blitTilted(ctx: Ctx, s: Sprite, x: number, ground: number, slope: number) {
  const left = Math.round(x) - s.ax;
  const h = s.c.height;
  for (let cx = 0; cx < s.c.width; cx++) {
    const dy = Math.round((cx - s.ax) * slope);
    ctx.drawImage(s.c, cx, 0, 1, h, left + cx, Math.round(ground) - h - dy, 1, h);
  }
}

/** Texte posé sur un panneau incliné : chaque lettre suit la pente, sans être déformée. */
function tiltedText(ctx: Ctx, str: string, left: number, top: number, cx: number, ty: number, ax: number, slope: number, color: string) {
  for (const ch of str) {
    const dy = Math.round((cx + 1 - ax) * slope);
    pixelText(ctx, ch, left + cx, top + ty - dy, color);
    cx += 4;
  }
}

/** Panneau du col : « COL » et l'altitude, sur un poteau planté au bord de la route, incliné comme elle. */
function summitSign(ctx: Ctx, x: number, ground: number, slope: number, altM: number) {
  const alt = `${altM}M`;
  const w = Math.max(pixelTextWidth('COL'), pixelTextWidth(alt)) + 4;
  const ax = Math.round(w / 2) + 1;
  const s = sprite(`col:${w}`, w + 2, 21, ax, (g) => {
    g.fillStyle = C.night;
    g.fillRect(0, 0, w + 2, 17);
    g.fillStyle = C.brown;
    g.fillRect(1, 1, w, 15);
    g.fillStyle = C.mist;
    g.fillRect(ax, 17, 1, 4);
  });
  blitTilted(ctx, s, x, ground, slope);
  const left = Math.round(x) - ax;
  const top = Math.round(ground) - 21;
  tiltedText(ctx, 'COL', left, top, 1 + Math.round((w - pixelTextWidth('COL')) / 2), 3, ax, slope, C.snow);
  tiltedText(ctx, alt, left, top, 1 + Math.round((w - pixelTextWidth(alt)) / 2), 9, ax, slope, C.sun);
}

/** Borne de col « sommet à N km » : chapeau jaune, corps blanc, chiffre sombre ; inclinée comme la route. */
function borne(ctx: Ctx, x: number, ground: number, slope: number, km: number) {
  const s = sprite('borne', 5, 9, 2, (g) => {
    g.fillStyle = C.sun;
    g.fillRect(1, 0, 3, 1);
    g.fillRect(0, 1, 5, 1);
    g.fillStyle = C.snow;
    g.fillRect(0, 2, 5, 7);
  });
  blitTilted(ctx, s, x, ground, slope);
  tiltedText(ctx, String(km), Math.round(x) - 2, Math.round(ground) - 9, 1, 3, 2, slope, C.night);
}

/** Sapin (sous la limite des arbres). */
function pine(ctx: Ctx, x: number, y: number, h: number) {
  x = Math.round(x);
  y = Math.round(y);
  ctx.fillStyle = C.brown;
  ctx.fillRect(x, y - 1, 1, 1);
  for (let r = 0; r < h; r++) {
    const half = Math.floor(((h - r) * 2) / h + (r % 2 === 0 ? 0.5 : 0));
    ctx.fillStyle = r === h - 1 ? C.green : C.forest;
    ctx.fillRect(x - half, y - 2 - r, 2 * half + 1, 1);
  }
}

function TitleScene() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let surface: PixelSurface | null = null;
    let pix = 0;
    // On part juste avant un sommet : le panneau est visible dès l'arrivée.
    const d0 = SUMMIT_U - 100;
    let dr = d0;
    let phase = 0;
    let frameNo = 0;
    let lastAlt = altitudeAt(dr);
    let dMinus = 0;
    let raf = 0;
    let last = 0;
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      if (now - last < 60) return;
      last = now;
      // Environ 180 pixels de large quelle que soit la taille de l'écran.
      const want = Math.max(2, Math.min(4, Math.round(canvas.getBoundingClientRect().width / 180)));
      if (!surface || want !== pix) {
        pix = want;
        surface = new PixelSurface(canvas, pix);
      }
      const s = surface;
      s.resize();
      const ctx = s.ctx;
      const W = s.width;
      const H = s.height;
      const drI = Math.floor(dr);
      const camAlt = Math.round(altitudeAt(dr));
      const rx = Math.round(W * 0.32);
      const ry = Math.round(H * 0.76);
      const roadY = (d: number) => Math.round(ry + camAlt - altitudeAt(d));

      // Ciel, étoiles qui scintillent, lune.
      ctx.fillStyle = C.night;
      ctx.fillRect(0, 0, W, H);
      for (let i = 0; i < 40; i++) {
        if (hash2(i, Math.floor(frameNo / 9)) > 0.93) continue;
        const sx = Math.floor(hash2(i, 3) * W * 5 - drI * 0.05);
        ctx.fillStyle = hash2(i, 4) < 0.2 ? C.sun : C.mist;
        ctx.fillRect(((sx % W) + W) % W, Math.floor(hash2(i, 9) * H * 0.55), 1, 1);
      }
      const mx = Math.round(W * 0.7);
      ctx.fillStyle = C.snow;
      for (let yy = -3; yy <= 3; yy++) {
        const w = Math.round(Math.sqrt(12 - yy * yy));
        ctx.fillRect(mx - w, 10 + yy, 2 * w + 1, 1);
      }
      ctx.fillStyle = C.mist;
      ctx.fillRect(mx + 1, 9, 1, 1);
      ctx.fillRect(mx - 1, 11, 2, 1);

      // Chaînes de montagnes au loin (parallaxe), neige sur les plus hauts sommets.
      for (let x = 0; x < W; x++) {
        const hf = ridge(x + drI * 0.15, 24, H * 0.3, H * 0.68, 21);
        const top = Math.round(H - hf);
        ctx.fillStyle = C.ink;
        ctx.fillRect(x, top, 1, H - top);
        if (hf > H * 0.52) {
          ctx.fillStyle = C.mist;
          ctx.fillRect(x, top, 1, Math.min(3, Math.round((hf - H * 0.52) / 2) + 1));
        }
        const hm = ridge(x + drI * 0.4, 15, H * 0.14, H * 0.36, 22);
        const topM = Math.round(H - hm);
        ctx.fillStyle = C.deep;
        ctx.fillRect(x, topM, 1, H - topM);
      }

      // La montagne du grimpeur : route colorée selon la pente, herbe → rochers → neige avec l'altitude.
      for (let x = 0; x < W; x++) {
        const d = dr + (x - rx);
        const dw = drI + (x - rx);
        const y = roadY(d);
        if (y >= H) continue;
        const alt = altitudeM(d);
        const edge = alt < 1900 ? [C.green, C.forest] : alt < 2700 ? [C.mist, C.slate] : [C.snow, C.mist];
        ctx.fillStyle = gradeColor(gradePct(slopeAt(d)));
        ctx.fillRect(x, y, 1, 1);
        ctx.fillStyle = C.night;
        ctx.fillRect(x, y + 1, 1, 1);
        ctx.fillStyle = edge[0];
        ctx.fillRect(x, y + 2, 1, 1);
        ctx.fillStyle = edge[1];
        ctx.fillRect(x, y + 3, 1, 1);
        for (let yy = Math.max(0, y + 4); yy < H; yy++) {
          const r = hash2(dw, yy - ry - camAlt);
          ctx.fillStyle = r < 0.03 ? C.brown : r < 0.12 ? '#54382a' : '#3a2820';
          ctx.fillRect(x, yy, 1, 1);
        }
        if (alt < 1700 && dw % 7 === 0 && hash2(dw, 5) < 0.4) pine(ctx, x, y, 4 + Math.floor(hash2(dw, 6) * 4));
      }

      // Bornes « sommet à N km » et panneau de chaque col.
      const marks = landmarks(dr - rx - 20, dr + (W - rx) + 20);
      for (const b of marks.bornes) borne(ctx, rx + (b.d - dr), roadY(b.d), slopeAt(b.d), b.km);
      for (const m of marks.summits) summitSign(ctx, rx + (m.d - dr), roadY(m.d), slopeAt(m.d), m.altM);

      // Le grimpeur : moins vite quand ça monte fort, en danseuse au-dessus de 18 %.
      const slope = slopeAt(dr);
      const pct = gradePct(slope);
      const standing = pct > 18;
      const sweatT = pct >= 8 ? (frameNo % 22) / 6 : -1;
      drawClimber(ctx, rx, roadY(dr) - 1, phase, slope, standing, sweatT);

      // Compteurs : le dénivelé positif grimpe, le négatif reste à zéro (on ne descend jamais).
      const alt = altitudeAt(dr);
      if (alt < lastAlt) dMinus += (lastAlt - alt) * M_PER_PX;
      lastAlt = alt;
      const dPlus = Math.round((alt - altitudeAt(d0)) * M_PER_PX);
      const right = `D- ${Math.round(dMinus)}M`;
      tag(ctx, `D+ ${dPlus}M`, 2, 2, C.green);
      tag(ctx, right, W - 2 - pixelTextWidth(right), 2, C.mist);
      // Pente sous les roues, en haut au centre (couleur de la route) : jamais sous le panneau du col.
      const g = `${pct}%`;
      tag(ctx, g, Math.round((W - pixelTextWidth(g)) / 2), 2, gradeColor(pct));
      canvas.dataset.dplus = String(dPlus);
      canvas.dataset.dminus = String(Math.round(dMinus));
      s.present();
      if (!reduced) {
        dr += Math.max(0.4, 1.45 - slope * 1.6);
        phase += 0.75 - Math.min(0.4, slope * 0.6);
        frameNo++;
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} class="title-canvas" aria-hidden="true" />;
}

/** Personnes suivies (s'il y en a plusieurs) : un lien vers la page de chacune. */
function PeopleLinks({ athletes }: { athletes: PublicAthlete[] }) {
  if (athletes.length < 2) return null;
  return (
    <nav class="people-chips" aria-label="Personnes suivies">
      {athletes.map((a) => (
        <a key={a.id} class="btn small secondary" {...linkProps(personPath(a.slug))}>
          <span class="swatch" style={{ background: a.color }} aria-hidden="true" /> {a.name}
        </a>
      ))}
    </nav>
  );
}

export function TitleScreen({ athletes = [], upcoming = [] }: { athletes?: PublicAthlete[]; upcoming?: Announcement[] }) {
  const start = () => {
    sfx.start();
    navigate('/niveaux');
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Entrée / espace sur un autre bouton (MUSIQUE) ou un lien (personne) : c'est lui qui répond.
      if ((e.target as HTMLElement | null)?.closest?.('button:not(.press), a')) return;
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
        QUE DES
        <br />
        WATTS
      </h1>
      <TitleScene />
      <button class="press blink" onClick={start} autofocus data-sfx="none">
        PRESS START
      </button>
      <p class="muted">Aucun direct en cours. Choisissez un niveau pour voir les parcours et les replays.</p>
      <Upcoming items={upcoming} showPerson={athletes.length > 1} class="title-upcoming" />
      <PeopleLinks athletes={athletes} />
      <div class="title-sound">
        <AlertsButton />
        <SoundButton />
        <MusicButton />
      </div>
    </main>
  );
}
