// Carte commune des directs en cours : le parcours de chacun dans sa couleur et sa position.
import type { SessionInfo } from '@pixel-ride/shared';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'preact/hooks';
import { C } from '../lib/palette';
import { attachTwoFingerHint, isTouchOnly } from '../lib/touch';
import type { LiveFeed } from './multiLive';
import { routeLatLngs, textEl, tileLayer } from './RealMap';

export interface MultiMapProps {
  sessions: SessionInfo[];
  feeds: Record<string, LiveFeed>;
  onPick: (s: SessionInfo) => void;
}

export default function MultiMap({ sessions, feeds, onPick }: MultiMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const layer = useRef<L.LayerGroup | null>(null);
  const framed = useRef('');

  useEffect(() => {
    const touchOnly = isTouchOnly();
    const m = L.map(el.current!, { zoomSnap: 0.5, scrollWheelZoom: false, dragging: !touchOnly });
    const detachHint = touchOnly ? attachTwoFingerHint(el.current!, 'Deux doigts pour déplacer la carte') : () => {};
    m.attributionControl.setPrefix(false);
    tileLayer('cyclosm').addTo(m);
    m.setView([46.6, 2.5], 5);
    map.current = m;
    layer.current = L.layerGroup().addTo(m);
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current!);
    return () => {
      ro.disconnect();
      detachHint();
      m.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    const g = layer.current;
    if (!m || !g) return;
    g.clearLayers();
    const bounds = L.latLngBounds([]);
    for (const s of sessions) {
      const f = feeds[s.id];
      const color = s.athleteColor || C.sun;
      const name = s.athleteName || 'En direct';
      if (f?.profile) {
        const line = routeLatLngs(f.profile);
        L.polyline(line, { color: C.night, weight: 7, interactive: false }).addTo(g);
        L.polyline(line, { color, weight: 4, opacity: 0.85 })
          .bindTooltip(textEl(`${name} · ${s.routeName}`))
          .on('click', () => onPick(s))
          .addTo(g);
        const [a, b, c, d] = f.profile.bbox;
        bounds.extend([a, b]).extend([c, d]);
      }
      const st = f?.stats;
      if (st && st.lat != null && st.lon != null) {
        L.circleMarker([st.lat, st.lon], { radius: 9, color: C.night, weight: 3, fillColor: color, fillOpacity: 1 })
          .bindTooltip(textEl(name), { direction: 'top', offset: [0, -8] })
          .on('click', () => onPick(s))
          .addTo(g);
        bounds.extend([st.lat, st.lon]);
      }
    }
    // Cadrage une fois que tous les parcours sont connus (puis la carte reste où on l'a mise).
    const key = sessions.map((s) => `${s.id}:${feeds[s.id]?.profile ? 1 : 0}`).join(',');
    if (bounds.isValid() && key !== framed.current) {
      framed.current = key;
      m.fitBounds(bounds, { padding: [20, 20], maxZoom: 14 });
    }
  }, [sessions, feeds]);

  return <div ref={el} class="map" style={{ height: '100%', width: '100%' }} aria-label="Carte des directs en cours" />;
}
