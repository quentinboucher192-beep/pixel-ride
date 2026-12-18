// Outils communs aux vues Canvas : tampon basse résolution agrandi sans lissage,
// gestes (glisser, molette, pincement).

export const PIX = 3;

export class PixelSurface {
  readonly buffer: HTMLCanvasElement;
  readonly ctx: CanvasRenderingContext2D;
  width = 1;
  height = 1;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly pix = PIX,
  ) {
    this.buffer = document.createElement('canvas');
    this.ctx = this.buffer.getContext('2d')!;
  }

  /** Adapte les tailles ; renvoie vrai si quelque chose a changé. */
  resize(): boolean {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    const cw = Math.max(1, Math.round(rect.width * dpr));
    const ch = Math.max(1, Math.round(rect.height * dpr));
    const bw = Math.max(1, Math.ceil(rect.width / this.pix));
    const bh = Math.max(1, Math.ceil(rect.height / this.pix));
    let changed = false;
    if (this.canvas.width !== cw || this.canvas.height !== ch) {
      this.canvas.width = cw;
      this.canvas.height = ch;
      changed = true;
    }
    if (this.buffer.width !== bw || this.buffer.height !== bh) {
      this.buffer.width = bw;
      this.buffer.height = bh;
      changed = true;
    }
    this.width = bw;
    this.height = bh;
    return changed;
  }

  /** Copie le tampon sur le canvas visible, agrandi pixel par pixel. */
  present() {
    const out = this.canvas.getContext('2d')!;
    out.imageSmoothingEnabled = false;
    const sx = this.canvas.width / (this.width * this.pix);
    const sy = this.canvas.height / (this.height * this.pix);
    out.clearRect(0, 0, this.canvas.width, this.canvas.height);
    out.drawImage(this.buffer, 0, 0, this.width * this.pix * sx, this.height * this.pix * sy);
  }

  /** Coordonnées tampon d'un événement souris/tactile. */
  toBuffer(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.canvas.getBoundingClientRect();
    return { x: (clientX - rect.left) / this.pix, y: (clientY - rect.top) / this.pix };
  }
}

export interface GestureHandlers {
  /** Déplacement en pixels tampon. */
  onPan(dx: number, dy: number): void;
  /** Facteur de zoom (> 1 : rapprocher) autour d'un point tampon. */
  onZoom(factor: number, x: number, y: number): void;
  onStart?(): void;
  /**
   * Au doigt (la souris et le stylet glissent toujours) :
   * - 'two' (défaut) : un doigt laisse défiler la page, deux doigts déplacent et zooment ;
   * - 'x' : un doigt déplace seulement à l'horizontale (la page défile à la verticale), deux doigts zooment.
   * À accorder avec le touch-action CSS de l'élément (pan-x pan-y, ou pan-y).
   */
  touch?: 'two' | 'x';
}

/** Glisser, molette et pincement sur un élément. Renvoie la fonction de nettoyage. */
export function attachGestures(el: HTMLElement, surface: PixelSurface, h: GestureHandlers): () => void {
  const pointers = new Map<number, { x: number; y: number; touch: boolean }>();
  const touchMode = h.touch ?? 'two';
  let pinchDist = 0;

  const pair = () => {
    const [a, b] = [...pointers.values()];
    return { mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(a.x - b.x, a.y - b.y) };
  };
  const down = (e: PointerEvent) => {
    el.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, touch: e.pointerType === 'touch' });
    if (pointers.size === 2) pinchDist = pair().dist;
    h.onStart?.();
  };
  const move = (e: PointerEvent) => {
    const prev = pointers.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY, touch: prev.touch };
    if (pointers.size === 1) {
      pointers.set(e.pointerId, cur);
      // Un seul doigt : la page défile (mode 'two'), ou seul le déplacement horizontal compte ('x').
      if (prev.touch && touchMode === 'two') return;
      const a = surface.toBuffer(prev.x, prev.y);
      const b = surface.toBuffer(cur.x, cur.y);
      h.onPan(b.x - a.x, prev.touch ? 0 : b.y - a.y);
      return;
    }
    if (pointers.size !== 2) {
      pointers.set(e.pointerId, cur);
      return;
    }
    // Deux doigts : déplacement du milieu, et zoom selon l'écart.
    const before = pair();
    pointers.set(e.pointerId, cur);
    const after = pair();
    const a = surface.toBuffer(before.mid.x, before.mid.y);
    const b = surface.toBuffer(after.mid.x, after.mid.y);
    if (b.x !== a.x || b.y !== a.y) h.onPan(b.x - a.x, touchMode === 'x' ? 0 : b.y - a.y);
    if (pinchDist > 0 && after.dist > 0) h.onZoom(after.dist / pinchDist, b.x, b.y);
    pinchDist = after.dist;
  };
  const up = (e: PointerEvent) => {
    pointers.delete(e.pointerId);
    pinchDist = 0;
  };
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const p = surface.toBuffer(e.clientX, e.clientY);
    h.onZoom(Math.exp(-e.deltaY * 0.0015), p.x, p.y);
  };
  el.addEventListener('pointerdown', down);
  el.addEventListener('pointermove', move);
  el.addEventListener('pointerup', up);
  el.addEventListener('pointercancel', up);
  el.addEventListener('wheel', wheel, { passive: false });
  return () => {
    el.removeEventListener('pointerdown', down);
    el.removeEventListener('pointermove', move);
    el.removeEventListener('pointerup', up);
    el.removeEventListener('pointercancel', up);
    el.removeEventListener('wheel', wheel);
  };
}

/** Petit générateur pseudo-aléatoire déterministe (décor stable d'une image à l'autre). */
export function hash2(x: number, y: number): number {
  let h = (x * 374761393 + y * 668265263) | 0;
  h = (h ^ (h >>> 13)) * 1274126177;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export interface ZoomControls {
  zoomIn(): void;
  zoomOut(): void;
  recenter(): void;
}
