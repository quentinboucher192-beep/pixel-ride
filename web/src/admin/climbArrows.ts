// Petites flèches le long des côtes de l'éditeur, dans le sens de la montée (du pied vers le sommet).
// Dessinées sur un canvas au-dessus de la carte, redessinées après chaque déplacement ou zoom :
// toujours le même écart à l'écran, quel que soit le zoom.
import L from 'leaflet';
import { C } from '../lib/palette';

export interface ArrowPath {
  path: [number, number][];
  /** Côte choisie : flèches plus grandes et plus serrées. */
  selected?: boolean;
}

/** Écart entre deux flèches à l'écran (px), et longueur minimale d'une côte pour en recevoir une. */
const SPACING = 70;
const SPACING_SELECTED = 45;
const MIN_PX = 18;

export class ClimbArrowsLayer extends L.Layer {
  private canvas = document.createElement('canvas');
  private paths: { p: ArrowPath; bounds: L.LatLngBounds }[] = [];
  private drawn = 0;

  constructor(private paneName: string) {
    super();
    this.canvas.className = 'climb-arrows';
    Object.assign(this.canvas.style, { position: 'absolute', pointerEvents: 'none' });
  }

  setPaths(paths: ArrowPath[]) {
    this.paths = paths.filter((p) => p.path.length > 1).map((p) => ({ p, bounds: L.latLngBounds(p.path) }));
    this.redraw();
  }

  override onAdd(map: L.Map) {
    map.getPane(this.paneName)!.appendChild(this.canvas);
    map.on('moveend zoomend resize viewreset', this.redraw, this);
    map.on('zoomstart', this.hide, this);
    this.redraw();
    return this;
  }

  override onRemove(map: L.Map) {
    this.canvas.remove();
    map.off('moveend zoomend resize viewreset', this.redraw, this);
    map.off('zoomstart', this.hide, this);
    return this;
  }

  private hide() {
    this.canvas.style.visibility = 'hidden';
  }

  redraw() {
    const map = (this as unknown as { _map?: L.Map })._map;
    if (!map) return;
    const size = map.getSize();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const cv = this.canvas;
    cv.width = Math.round(size.x * dpr);
    cv.height = Math.round(size.y * dpr);
    cv.style.width = `${size.x}px`;
    cv.style.height = `${size.y}px`;
    L.DomUtil.setPosition(cv, map.containerPointToLayerPoint([0, 0]));
    cv.style.visibility = '';
    const ctx = cv.getContext('2d');
    this.drawn = 0;
    if (!ctx) return;
    ctx.clearRect(0, 0, size.x, size.y);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    const view = map.getBounds().pad(0.1);
    // Côte choisie dessinée en dernier, par-dessus les autres.
    const order = [...this.paths].sort((a, b) => Number(!!a.p.selected) - Number(!!b.p.selected));
    for (const { p, bounds } of order) {
      if (!view.intersects(bounds)) continue;
      const pts = p.path.map((ll) => map.latLngToContainerPoint(ll));
      let total = 0;
      for (let i = 1; i < pts.length; i++) total += pts[i].distanceTo(pts[i - 1]);
      if (total < MIN_PX) continue;
      const spacing = p.selected ? SPACING_SELECTED : SPACING;
      // Une flèche au milieu des côtes courtes, sinon régulièrement espacées et centrées.
      const n = Math.max(1, Math.floor(total / spacing));
      const first = (total - (n - 1) * spacing) / 2;
      let seg = 1;
      let acc = 0;
      for (let k = 0; k < n; k++) {
        const at = first + k * spacing;
        while (seg < pts.length - 1 && acc + pts[seg].distanceTo(pts[seg - 1]) < at) {
          acc += pts[seg].distanceTo(pts[seg - 1]);
          seg++;
        }
        const a = pts[seg - 1];
        const b = pts[seg];
        const len = b.distanceTo(a) || 1;
        const f = Math.max(0, Math.min(1, (at - acc) / len));
        this.chevron(ctx, a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f, Math.atan2(b.y - a.y, b.x - a.x), !!p.selected);
      }
    }
    // Nombre de flèches visibles, lisible sur la carte (tests).
    map.getContainer().dataset.climbArrows = String(this.drawn);
  }

  /** Chevron « > » pointant dans le sens de la montée : contour sombre, cœur clair. */
  private chevron(ctx: CanvasRenderingContext2D, x: number, y: number, angle: number, big: boolean) {
    const s = big ? 4.5 : 3.5;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(-s * 0.6, -s);
    ctx.lineTo(s * 0.6, 0);
    ctx.lineTo(-s * 0.6, s);
    ctx.strokeStyle = C.night;
    ctx.lineWidth = big ? 4.5 : 3.5;
    ctx.stroke();
    ctx.strokeStyle = C.snow;
    ctx.lineWidth = big ? 2 : 1.5;
    ctx.stroke();
    ctx.restore();
    this.drawn++;
  }
}
