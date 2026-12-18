// Carte statique d'un parcours (page du parcours) : tracé, segments et checkpoints.
import type { Checkpoint, RouteProfile, Segment } from '@pixel-ride/shared';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'preact/hooks';
import { C, CHECKPOINT_COLORS, CHECKPOINT_LABELS } from '../lib/palette';
import { flagIcon, rangeLatLngs, routeLatLngs, textEl, tileLayer } from './RealMap';
import { attachTwoFingerHint, isTouchOnly } from '../lib/touch';

export interface RouteMapProps {
  profile: RouteProfile;
  checkpoints: Checkpoint[];
  segments: Segment[];
  color: string;
}

export default function RouteMap({ profile, checkpoints, segments, color }: RouteMapProps) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Téléphone, tablette : un doigt fait défiler la page, deux doigts déplacent et zooment la carte.
    const touchOnly = isTouchOnly();
    const map = L.map(el.current!, { zoomSnap: 0.5, scrollWheelZoom: false, dragging: !touchOnly });
    const detachHint = touchOnly ? attachTwoFingerHint(el.current!, 'Deux doigts pour déplacer la carte') : () => {};
    map.attributionControl.setPrefix(false);
    tileLayer('cyclosm').addTo(map);
    L.polyline(routeLatLngs(profile), { color: C.night, weight: 7, interactive: false }).addTo(map);
    L.polyline(routeLatLngs(profile), { color, weight: 4, interactive: false }).addTo(map);
    for (const s of segments) {
      L.polyline(rangeLatLngs(profile, s.startM, s.endM), { color: s.color, weight: 5 }).bindTooltip(textEl(s.name)).addTo(map);
    }
    for (const cp of checkpoints) {
      L.marker([cp.lat, cp.lon], { icon: flagIcon(CHECKPOINT_COLORS[cp.kind] ?? C.sun, false), keyboard: false })
        .bindTooltip(textEl(`${cp.name} — ${CHECKPOINT_LABELS[cp.kind] ?? ''}`))
        .addTo(map);
    }
    const [a, b, c, d] = profile.bbox;
    map.fitBounds([
      [a, b],
      [c, d],
    ], { padding: [16, 16] });
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(el.current!);
    return () => {
      ro.disconnect();
      detachHint();
      map.remove();
    };
  }, [profile]);
  return <div ref={el} class="map" style={{ height: '100%', width: '100%' }} aria-label="Carte du parcours" />;
}
