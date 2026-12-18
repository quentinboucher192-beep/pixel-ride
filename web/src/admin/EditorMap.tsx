// Carte de l'éditeur : clic pour placer, glisser un drapeau le long du tracé.
import { RouteMatcher, profileAt, type Checkpoint, type PrivacyZone, type RouteProfile, type Segment } from '@pixel-ride/shared';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'preact/hooks';
import { flagIcon, rangeLatLngs, routeLatLngs, textEl, tileLayer } from '../live/RealMap';
import { C, CHECKPOINT_COLORS } from '../lib/palette';

export interface EditorMapProps {
  profile: RouteProfile | null;
  color?: string;
  checkpoints?: Checkpoint[];
  segments?: Segment[];
  /** Point provisoire (checkpoint en cours de création). */
  draft?: { lat: number; lon: number } | null;
  /** Portion provisoire (segment en cours de création). */
  draftRange?: { startM: number; endM: number } | null;
  zones?: PrivacyZone[];
  onClick?: (lat: number, lon: number) => void;
  onMoveCheckpoint?: (cp: Checkpoint, distM: number) => void;
}

export function EditorMap(props: EditorMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layers = useRef<L.LayerGroup | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const fitted = useRef(false);

  useEffect(() => {
    const m = L.map(el.current!, { zoomSnap: 0.5 });
    m.attributionControl.setPrefix(false);
    tileLayer('cyclosm').addTo(m);
    m.setView([46.6, 2.4], 6);
    layers.current = L.layerGroup().addTo(m);
    m.on('click', (e: L.LeafletMouseEvent) => propsRef.current.onClick?.(e.latlng.lat, e.latlng.lng));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current!);
    return () => {
      ro.disconnect();
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const g = layers.current;
    if (!m || !g) return;
    g.clearLayers();
    const p = props.profile;
    if (p) {
      L.polyline(routeLatLngs(p), { color: C.night, weight: 7, interactive: false }).addTo(g);
      L.polyline(routeLatLngs(p), { color: props.color ?? C.sun, weight: 4, interactive: false }).addTo(g);
      for (const s of props.segments ?? []) {
        L.polyline(rangeLatLngs(p, s.startM, s.endM), { color: s.color, weight: 6, interactive: false }).addTo(g);
      }
      if (props.draftRange) {
        L.polyline(rangeLatLngs(p, props.draftRange.startM, props.draftRange.endM), { color: C.pink, weight: 8, opacity: 0.85, interactive: false }).addTo(g);
      }
      const matcher = new RouteMatcher(p);
      for (const cp of props.checkpoints ?? []) {
        const mk = L.marker([cp.lat, cp.lon], { icon: flagIcon(CHECKPOINT_COLORS[cp.kind] ?? C.sun, false), draggable: !!props.onMoveCheckpoint })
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
    if (props.draft) L.marker([props.draft.lat, props.draft.lon], { icon: flagIcon(C.pink, false), interactive: false }).addTo(g);
    for (const z of props.zones ?? []) {
      L.circle([z.lat, z.lon], { radius: z.radiusM, color: C.red, weight: 2, fillOpacity: 0.15 }).bindTooltip(textEl(z.name || 'Zone')).addTo(g);
    }
    if (!p && props.zones?.length && !fitted.current) {
      m.fitBounds(L.latLngBounds(props.zones.map((z) => [z.lat, z.lon] as [number, number])).pad(0.5));
      fitted.current = true;
    }
  });

  return <div ref={el} class="map" aria-label="Carte de l'éditeur" />;
}
