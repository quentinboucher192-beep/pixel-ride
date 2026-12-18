// Carte de l'éditeur : clic pour placer, glisser un drapeau le long du tracé, portion mise en évidence.
import {
  profileAt,
  RouteMatcher,
  type Checkpoint,
  type FoundClimb,
  type PrivacyZone,
  type RouteProfile,
  type Segment,
} from '@pixel-ride/shared';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { MutableRef } from 'preact/hooks';
import { useEffect, useRef } from 'preact/hooks';
import { flagIcon, rangeLatLngs, routeLatLngs, textEl, tileLayer } from '../live/RealMap';
import { C, CHECKPOINT_COLORS } from '../lib/palette';
import { kmLabel, type ProfileHighlight } from './ProfileSelect';
import { attachTwoFingerHint, isTouchOnly } from '../lib/touch';
import { ClimbOverlay } from './climbOverlay';

/** Commandes directes (sans nouveau rendu) : curseur du profil, zoom sur une portion. */
export interface EditorMapApi {
  setHover(distM: number | null): void;
  fitRange(startM: number, endM: number): void;
  /** Cadre la carte sur un tracé [lat, lon][] (côte choisie). */
  fitPath(path: [number, number][]): void;
}

export interface EditorMapProps {
  profile: RouteProfile | null;
  color?: string;
  checkpoints?: Checkpoint[];
  segments?: Segment[];
  /** Point provisoire (checkpoint en cours de création). */
  draft?: { lat: number; lon: number } | null;
  /** Portion provisoire (segment en cours de création). */
  draftRange?: { startM: number; endM: number } | null;
  /** Portion mise en évidence (montée, segment) ; `labels` : début et fin écrits sur la carte. */
  highlight?: (ProfileHighlight & { labels?: boolean }) | null;
  zones?: PrivacyZone[];
  onClick?: (lat: number, lon: number) => void;
  onMoveCheckpoint?: (cp: Checkpoint, distM: number) => void;
  apiRef?: MutableRef<EditorMapApi | null>;
  /** Côtes autour du parcours, cliquables (sauf `climbsInert` : outil de placement en cours). */
  climbs?: FoundClimb[] | null;
  selectedClimb?: FoundClimb | null;
  onSelectClimb?: (c: FoundClimb) => void;
  climbsInert?: boolean;
}

export function EditorMap(props: EditorMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layers = useRef<L.LayerGroup | null>(null);
  const hlLayer = useRef<L.LayerGroup | null>(null);
  const climbOverlay = useRef<ClimbOverlay | null>(null);
  const hoverMarker = useRef<L.CircleMarker | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const fitted = useRef(false);

  useEffect(() => {
    // Téléphone, tablette : un doigt fait défiler la page, deux doigts déplacent et zooment la carte
    // (les repères se glissent toujours d'un doigt).
    const touchOnly = isTouchOnly();
    const m = L.map(el.current!, { zoomSnap: 0.5, dragging: !touchOnly });
    const detachHint = touchOnly ? attachTwoFingerHint(el.current!, 'Deux doigts pour déplacer la carte') : () => {};
    m.attributionControl.setPrefix(false);
    tileLayer('cyclosm').addTo(m);
    m.setView([46.6, 2.4], 6);
    layers.current = L.layerGroup().addTo(m);
    hlLayer.current = L.layerGroup().addTo(m);
    climbOverlay.current = new ClimbOverlay(m, (c) => propsRef.current.onSelectClimb?.(c));
    m.on('click', (e: L.LeafletMouseEvent) => propsRef.current.onClick?.(e.latlng.lat, e.latlng.lng));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current!);
    if (props.apiRef) {
      props.apiRef.current = {
        setHover(distM) {
          const p = propsRef.current.profile;
          if (distM == null || !p) {
            hoverMarker.current?.remove();
            hoverMarker.current = null;
            return;
          }
          const at = profileAt(p, distM);
          if (!hoverMarker.current) {
            hoverMarker.current = L.circleMarker([at.lat, at.lon], {
              radius: 7,
              color: C.night,
              weight: 3,
              fillColor: C.snow,
              fillOpacity: 1,
              interactive: false,
            }).addTo(m);
          } else hoverMarker.current.setLatLng([at.lat, at.lon]);
          hoverMarker.current.bringToFront();
        },
        fitRange(startM, endM) {
          const p = propsRef.current.profile;
          if (!p) return;
          m.fitBounds(L.latLngBounds(rangeLatLngs(p, startM, endM) as L.LatLngTuple[]), { padding: [40, 40], maxZoom: 16 });
        },
        fitPath(path) {
          // Marge horizontale assez large pour les étiquettes PIED et SOMMET, de part et d'autre.
          climbOverlay.current?.fitPath(path);
        },
      };
    }
    return () => {
      ro.disconnect();
      if (props.apiRef) props.apiRef.current = null;
      detachHint();
      m.remove();
      map.current = null;
      hoverMarker.current = null;
    };
  }, []);

  const { profile, color, checkpoints, segments, draft, draftRange, zones, onMoveCheckpoint } = props;
  const canMove = !!onMoveCheckpoint;
  useEffect(() => {
    const m = map.current;
    const g = layers.current;
    if (!m || !g) return;
    g.clearLayers();
    const p = profile;
    if (p) {
      L.polyline(routeLatLngs(p), { color: C.night, weight: 7, interactive: false }).addTo(g);
      L.polyline(routeLatLngs(p), { color: color ?? C.sun, weight: 4, interactive: false }).addTo(g);
      for (const s of segments ?? []) {
        L.polyline(rangeLatLngs(p, s.startM, s.endM), { color: s.color, weight: 6, interactive: false }).addTo(g);
      }
      if (draftRange) {
        L.polyline(rangeLatLngs(p, draftRange.startM, draftRange.endM), { color: C.pink, weight: 8, opacity: 0.85, interactive: false }).addTo(g);
      }
      const matcher = new RouteMatcher(p);
      for (const cp of checkpoints ?? []) {
        const mk = L.marker([cp.lat, cp.lon], { icon: flagIcon(CHECKPOINT_COLORS[cp.kind] ?? C.sun, false), draggable: canMove })
          .bindTooltip(textEl(cp.name))
          .addTo(g);
        // Pendant le glisser, le drapeau reste collé au tracé.
        mk.on('drag', () => {
          const ll = mk.getLatLng();
          const d = matcher.global(ll.lat, ll.lng, null).dist;
          const at = profileAt(p, d);
          mk.setLatLng([at.lat, at.lon]);
        });
        mk.on('dragend', () => {
          const ll = mk.getLatLng();
          propsRef.current.onMoveCheckpoint?.(cp, matcher.global(ll.lat, ll.lng, null).dist);
        });
      }
      if (!fitted.current) {
        const [a, b, c, d] = p.bbox;
        m.fitBounds([
          [a, b],
          [c, d],
        ], { padding: [20, 20] });
        fitted.current = true;
      }
    }
    if (draft) L.marker([draft.lat, draft.lon], { icon: flagIcon(C.pink, false), interactive: false }).addTo(g);
    for (const z of zones ?? []) {
      L.circle([z.lat, z.lon], { radius: z.radiusM, color: C.red, weight: 2, fillOpacity: 0.15 }).bindTooltip(textEl(z.name || 'Zone')).addTo(g);
    }
    if (!p && zones?.length && !fitted.current) {
      m.fitBounds(L.latLngBounds(zones.map((z) => [z.lat, z.lon] as [number, number])).pad(0.5));
      fitted.current = true;
    }
  }, [profile, color, checkpoints, segments, draft, draftRange, zones, canMove]);

  // Portion mise en évidence : couche à part, redessinée seule (survol des listes).
  const hl = props.highlight ?? null;
  useEffect(() => {
    const g = hlLayer.current;
    if (!g) return;
    g.clearLayers();
    const p = profile;
    if (!p || !hl) return;
    const pts = rangeLatLngs(p, hl.startM, hl.endM);
    L.polyline(pts, { color: C.night, weight: 11, interactive: false }).addTo(g);
    L.polyline(pts, { color: hl.color, weight: 7, interactive: false }).addTo(g);
    const ends: [number, string, 'left' | 'right'][] = [
      [hl.startM, `DÉBUT km ${kmLabel(hl.startM)}`, 'left'],
      [hl.endM, `FIN km ${kmLabel(hl.endM)}`, 'right'],
    ];
    for (const [d, label, direction] of ends) {
      const at = profileAt(p, d);
      const mk = L.circleMarker([at.lat, at.lon], { radius: 6, color: C.night, weight: 3, fillColor: hl.color, fillOpacity: 1 }).addTo(g);
      // Libellés seulement après un zoom sur la portion : début et fin sont alors bien séparés.
      if (hl.labels) mk.bindTooltip(textEl(label), { permanent: true, direction, offset: direction === 'left' ? [-8, 0] : [8, 0] });
      else mk.bindTooltip(textEl(label), { direction });
    }
  }, [profile, hl?.startM, hl?.endM, hl?.color, hl?.labels]);

  // Côtes : voir ClimbOverlay.
  const { climbs, selectedClimb, climbsInert } = props;
  useEffect(() => climbOverlay.current?.setClimbs(climbs ?? null, !climbsInert), [climbs, climbsInert]);
  useEffect(() => climbOverlay.current?.setSelected(selectedClimb ?? null), [selectedClimb]);

  return <div ref={el} class="map" aria-label="Carte de l'éditeur" />;
}
