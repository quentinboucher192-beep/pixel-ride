// Côtes sur une carte Leaflet de l'éditeur (carte du parcours et carte de modification du tracé) :
// contour sombre et couleur du type (pointillés pour les montées du tracé lui-même), survol : nom et pente,
// clic : la côte est choisie ; côte choisie surlignée avec ses repères PIED / SOMMET ; petites flèches
// dans le sens de la montée.
import { fmtDistance, fmtGrade, fmtMeters, SEGMENT_KIND_COLORS, type FoundClimb } from '@pixel-ride/shared';
import L from 'leaflet';
import { textEl } from '../live/RealMap';
import { C } from '../lib/palette';
import { ClimbArrowsLayer, type ArrowPath } from './climbArrows';

export class ClimbOverlay {
  private renderer: L.Canvas;
  private group = L.layerGroup();
  private selGroup = L.layerGroup();
  private arrows: ClimbArrowsLayer;
  private climbs: FoundClimb[] = [];
  private selected: FoundClimb | null = null;

  constructor(
    private map: L.Map,
    private onSelect: (c: FoundClimb) => void,
  ) {
    // Côtes au-dessus du tracé (elles peuvent l'emprunter), la côte choisie au-dessus des autres, puis les
    // flèches (sans gêner les clics). Dessinées sur un canevas : des centaines de côtes restent fluides,
    // clic toléré à quelques pixels du trait. Les poignées et repères (marqueurs) restent au-dessus.
    map.createPane('climbs').style.zIndex = '405';
    map.createPane('climbSel').style.zIndex = '406';
    const arrowPane = map.createPane('climbArrows');
    arrowPane.style.zIndex = '407';
    arrowPane.style.pointerEvents = 'none';
    this.renderer = L.canvas({ pane: 'climbs', tolerance: 6 });
    this.group.addTo(map);
    this.selGroup.addTo(map);
    this.arrows = new ClimbArrowsLayer('climbArrows').addTo(map);
  }

  /** Côtes affichées ; non interactives pendant un outil de placement (les clics vont à la carte). */
  setClimbs(climbs: FoundClimb[] | null, interactive: boolean) {
    this.climbs = climbs ?? [];
    this.group.clearLayers();
    const renderer = this.renderer;
    for (const c of this.climbs) {
      const fg = L.featureGroup([
        L.polyline(c.path, { renderer, color: C.night, weight: 8, opacity: 0.9, interactive }),
        L.polyline(c.path, { renderer, color: SEGMENT_KIND_COLORS[c.kind], weight: 4, interactive, dashArray: c.source === 'route' ? '7 6' : undefined }),
      ]);
      if (interactive) {
        fg.bindTooltip(textEl(`${c.name} · ${fmtDistance(c.lengthM)} à ${fmtGrade(c.avgGrade)}`), { sticky: true });
        fg.on('click', (e: L.LeafletMouseEvent) => {
          L.DomEvent.stopPropagation(e);
          this.onSelect(c);
        });
      }
      fg.addTo(this.group);
    }
    this.map.getContainer().dataset.climbs = String(this.climbs.length);
    this.updateArrows();
  }

  setSelected(c: FoundClimb | null) {
    this.selected = c && c.path.length > 1 ? c : null;
    const g = this.selGroup;
    g.clearLayers();
    this.updateArrows();
    if (!this.selected) return;
    const s = this.selected;
    const color = SEGMENT_KIND_COLORS[s.kind];
    L.polyline(s.path, { pane: 'climbSel', color: C.snow, weight: 12, interactive: false }).addTo(g);
    L.polyline(s.path, { pane: 'climbSel', color, weight: 6, interactive: false }).addTo(g);
    const foot = s.path[0];
    const top = s.path[s.path.length - 1];
    // Étiquettes de part et d'autre, du côté opposé à l'autre bout : elles ne se chevauchent pas.
    const footLeft = foot[1] <= top[1];
    const ends: [[number, number], string, boolean, string][] = [
      [foot, `PIED ${fmtMeters(s.footEle)}`, footLeft, C.snow],
      [top, `SOMMET ${fmtMeters(s.topEle)}`, !footLeft, color],
    ];
    for (const [at, label, left, fill] of ends) {
      L.circleMarker(at, { pane: 'climbSel', radius: 6, color: C.night, weight: 3, fillColor: fill, fillOpacity: 1, interactive: false, className: 'climb-end' })
        .bindTooltip(textEl(label), { permanent: true, direction: left ? 'left' : 'right', offset: left ? [-8, 0] : [8, 0], pane: 'tooltipPane' })
        .addTo(g);
    }
  }

  /** Cadre la carte sur une côte. */
  fitPath(path: [number, number][]) {
    if (path.length < 2) return;
    this.map.fitBounds(L.latLngBounds(path), { padding: [120, 40], maxZoom: 15 });
  }

  // Flèches : du pied vers le sommet de chaque côte ; plus grandes sur la côte choisie.
  private updateArrows() {
    const sel = this.selected;
    const paths: ArrowPath[] = this.climbs.filter((c) => c.id !== sel?.id).map((c) => ({ path: c.path }));
    if (sel) paths.push({ path: sel.path, selected: true });
    this.arrows.setPaths(paths);
  }
}
