// Vraie carte (Leaflet) : fonds OSM / CyclOSM / OpenTopoMap, parcours prévu, trace réelle,
// position et checkpoints. Mode « suivre le cycliste » désactivé dès qu'on déplace la carte.
import { mercator, type Checkpoint, type RouteProfile, type Segment, type TrackPoint } from '@pixel-ride/shared';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import { useEffect, useRef } from 'preact/hooks';
import { C, CHECKPOINT_COLORS, CHECKPOINT_LABELS, WIND_TRACE_COLORS } from '../lib/palette';
import { drawFlag, drawRiderTop } from '../lib/pixels';
import type { ZoomControls } from './canvas';
import type { WindViewSource } from './WindFlow';
import { attachTwoFingerHint, isTouchOnly } from '../lib/touch';

export type LayerId = 'osm' | 'cyclosm' | 'topo';

export const LAYERS: Record<LayerId, { label: string; url: string; attribution: string; maxZoom: number; subdomains?: string }> = {
  osm: {
    label: 'OSM',
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '© <a href="https://www.openstreetmap.org/copyright">contributeurs OpenStreetMap</a>',
    maxZoom: 19,
  },
  cyclosm: {
    label: 'CyclOSM',
    url: 'https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png',
    attribution:
      '<a href="https://www.cyclosm.org">CyclOSM</a> | © <a href="https://www.openstreetmap.org/copyright">contributeurs OpenStreetMap</a>',
    maxZoom: 20,
    subdomains: 'abc',
  },
  topo: {
    label: 'Topo',
    url: 'https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png',
    attribution:
      '© <a href="https://www.openstreetmap.org/copyright">contributeurs OpenStreetMap</a>, SRTM | style <a href="https://opentopomap.org">OpenTopoMap</a> (CC-BY-SA)',
    maxZoom: 17,
    subdomains: 'abc',
  },
};

export function tileLayer(id: LayerId): L.TileLayer {
  const l = LAYERS[id];
  return L.tileLayer(l.url, {
    attribution: l.attribution,
    maxZoom: l.maxZoom,
    subdomains: l.subdomains ?? 'abc',
    // Les serveurs de tuiles demandent un Referer : on envoie seulement l'origine du site.
    referrerPolicy: 'strict-origin',
    crossOrigin: false,
  });
}

/** Texte brut pour les infobulles (jamais interprété comme du HTML). */
export function textEl(text: string): HTMLElement {
  const span = document.createElement('span');
  span.textContent = text;
  return span;
}

/** Icône pixel dessinée sur un petit canvas (aucune image externe). */
function pixelIcon(size: number, scale: number, paint: (ctx: CanvasRenderingContext2D) => void, anchor: [number, number]): L.DivIcon {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  paint(ctx);
  const url = c.toDataURL();
  return L.divIcon({
    className: 'pixel-marker',
    html: `<img src="${url}" width="${size * scale}" height="${size * scale}" style="image-rendering:pixelated" alt="">`,
    iconSize: [size * scale, size * scale],
    iconAnchor: [anchor[0] * scale, anchor[1] * scale],
  });
}

export function riderIcon(heading: number | null) {
  return pixelIcon(17, 3, (ctx) => drawRiderTop(ctx, 8, 8, heading), [8, 8]);
}

export function flagIcon(color: string, passed: boolean) {
  return pixelIcon(12, 3, (ctx) => drawFlag(ctx, 3, 10, color, passed), [3, 10]);
}

/** Petit appareil photo pixel (repère d'une photo ou d'une vidéo de la personne). */
function cameraIcon() {
  return pixelIcon(
    11,
    3,
    (ctx) => {
      ctx.fillStyle = C.night;
      ctx.fillRect(0, 2, 11, 8);
      ctx.fillRect(3, 0, 5, 3);
      ctx.fillStyle = C.snow;
      ctx.fillRect(1, 3, 9, 6);
      ctx.fillRect(4, 1, 3, 2);
      ctx.fillStyle = C.night;
      ctx.fillRect(3, 4, 5, 4);
      ctx.fillStyle = C.cyan;
      ctx.fillRect(4, 5, 3, 2);
      ctx.fillStyle = C.red;
      ctx.fillRect(8, 3, 1, 1);
    },
    [5, 10],
  );
}

/** Repère d'une photo ou d'une vidéo sur la carte. */
export interface MapMedia {
  id: string;
  lat: number;
  lon: number;
  label: string;
}

export function routeLatLngs(profile: RouteProfile): L.LatLngExpression[] {
  return profile.simple.map((i) => [profile.lat[i], profile.lon[i]] as [number, number]);
}

export function rangeLatLngs(profile: RouteProfile, startM: number, endM: number): L.LatLngExpression[] {
  const a = Math.max(0, Math.round(startM / profile.step));
  const b = Math.min(profile.dist.length - 1, Math.round(endM / profile.step));
  const out: [number, number][] = [];
  const stride = Math.max(1, Math.floor((b - a) / 600));
  for (let i = a; i <= b; i += stride) out.push([profile.lat[i], profile.lon[i]]);
  if (out.length && b > a) out.push([profile.lat[b], profile.lon[b]]);
  return out;
}

export interface RealMapProps {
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
  layer: LayerId;
  retro: boolean;
  controls: { current: ZoomControls | null };
  onFollowChange?: (follow: boolean) => void;
  /** Rempli par la carte : position et zoom, pour le calque des flux de vent. */
  windView?: WindViewSource;
  /** Classe de vent (dos → face) de chaque point du profil : la trace est alors colorée selon le vent. */
  windClasses?: Uint8Array | null;
  /** Photos et vidéos placées sur la trace ; un clic (ou Entrée) les ouvre. */
  media?: MapMedia[];
  onMediaOpen?: (id: string) => void;
}

export default function RealMap(props: RealMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const state = useRef<{
    map: L.Map;
    base: L.TileLayer;
    layerId: LayerId;
    track: L.Polyline;
    done: L.Polyline;
    rider: L.Marker;
    flags: Map<string, { marker: L.Marker; passed: boolean }>;
    follow: boolean;
    trackCount: number;
    heading: number | null;
    wind: L.LayerGroup;
    windClasses: Uint8Array | null;
    photos: Map<string, L.Marker>;
  } | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;

  useEffect(() => {
    const p = propsRef.current;
    // Téléphone, tablette : un doigt fait défiler la page, deux doigts déplacent et zooment la carte.
    const touchOnly = isTouchOnly();
    const map = L.map(el.current!, { zoomControl: false, attributionControl: true, preferCanvas: true, zoomSnap: 0.5, dragging: !touchOnly });
    const detachHint = touchOnly ? attachTwoFingerHint(el.current!, 'Deux doigts pour déplacer la carte') : () => {};
    map.attributionControl.setPrefix(false);
    const base = tileLayer(p.layer).addTo(map);
    L.polyline(routeLatLngs(p.profile), { color: C.night, weight: 8, opacity: 0.9, interactive: false }).addTo(map);
    L.polyline(routeLatLngs(p.profile), { color: C.brown, weight: 5, opacity: 1, interactive: false }).addTo(map);
    for (const s of p.segments) {
      L.polyline(rangeLatLngs(p.profile, s.startM, s.endM), { color: s.color, weight: 5, opacity: 1 })
        .bindTooltip(textEl(s.name))
        .addTo(map);
    }
    const done = L.polyline([], { color: p.routeColor, weight: 3, opacity: 1, interactive: false }).addTo(map);
    const track = L.polyline([], { color: C.snow, weight: 2, opacity: 0.9, dashArray: '4 4', interactive: false }).addTo(map);
    const flags = new Map<string, { marker: L.Marker; passed: boolean }>();
    for (const cp of p.checkpoints) {
      const passed = p.passed.has(cp.id);
      const marker = L.marker([cp.lat, cp.lon], { icon: flagIcon(CHECKPOINT_COLORS[cp.kind] ?? C.sun, passed), keyboard: false })
        .bindTooltip(textEl(`${cp.name} — ${CHECKPOINT_LABELS[cp.kind] ?? ''} — km ${(cp.distM / 1000).toFixed(1).replace('.', ',')}`))
        .addTo(map);
      flags.set(cp.id, { marker, passed });
    }
    const rider = L.marker([p.profile.lat[0], p.profile.lon[0]], { icon: riderIcon(p.heading), keyboard: false, zIndexOffset: 1000 });
    const [minLat, minLon, maxLat, maxLon] = p.profile.bbox;
    map.fitBounds([
      [minLat, minLon],
      [maxLat, maxLon],
    ], { padding: [20, 20] });
    // Niveau de zoom exposé sur l'élément (utile aux tests et au débogage).
    const showZoom = () => el.current?.setAttribute('data-zoom', String(map.getZoom()));
    map.on('zoomend', showZoom);
    showZoom();
    const wind = L.layerGroup().addTo(map);
    const st = {
      map,
      base,
      layerId: p.layer,
      track,
      done,
      rider,
      flags,
      follow: true,
      trackCount: 0,
      heading: p.heading,
      wind,
      windClasses: null as Uint8Array | null,
      photos: new Map<string, L.Marker>(),
    };
    state.current = st;
    const stopFollow = () => {
      if (st.follow) {
        st.follow = false;
        propsRef.current.onFollowChange?.(false);
      }
    };
    map.on('dragstart', stopFollow);
    // Deux doigts posés sur la carte : on la déplace soi-même, elle ne suit plus le cycliste.
    const twoFingers = (e: TouchEvent) => {
      if (e.touches.length >= 2) stopFollow();
    };
    el.current!.addEventListener('touchstart', twoFingers, { passive: true });
    const mapEl = el.current!;
    p.controls.current = {
      zoomIn: () => map.zoomIn(1),
      zoomOut: () => map.zoomOut(1),
      recenter: () => {
        st.follow = true;
        propsRef.current.onFollowChange?.(true);
        const cur = propsRef.current.pos;
        if (cur) map.setView([cur.lat, cur.lon], Math.max(map.getZoom(), 14));
      },
    };
    const windGetter = () => {
      const c = map.getCenter();
      const m = mercator(c.lat, c.lng);
      return { cx: m.x, cy: m.y, zoom: map.getZoom() };
    };
    if (p.windView) p.windView.current = windGetter;
    const ro = new ResizeObserver(() => map.invalidateSize());
    ro.observe(el.current!);
    return () => {
      ro.disconnect();
      mapEl.removeEventListener('touchstart', twoFingers);
      detachHint();
      p.controls.current = null;
      if (p.windView?.current === windGetter) p.windView.current = null;
      map.remove();
      state.current = null;
    };
  }, []);

  useEffect(() => {
    const st = state.current;
    if (!st) return;
    const p = props;
    if (st.layerId !== p.layer) {
      st.base.remove();
      st.base = tileLayer(p.layer).addTo(st.map);
      st.layerId = p.layer;
    }
    // Trace colorée selon le vent (au-dessus du chemin et des segments, sous la trace réelle).
    const wc = p.windClasses && p.windClasses.length === p.profile.lat.length ? p.windClasses : null;
    if (st.windClasses !== wc) {
      st.wind.clearLayers();
      st.windClasses = wc;
      let runs = 0;
      if (wc) {
        const n = wc.length;
        let start = 0;
        for (let i = 1; i <= n; i++) {
          if (i === n || wc[i] !== wc[start]) {
            const pts: [number, number][] = [];
            for (let k = start; k <= Math.min(n - 1, i); k++) pts.push([p.profile.lat[k], p.profile.lon[k]]);
            L.polyline(pts, { color: WIND_TRACE_COLORS[wc[start]], weight: 5, opacity: 1, interactive: false }).addTo(st.wind);
            runs++;
            start = i;
          }
        }
        st.done.bringToFront();
        st.track.bringToFront();
      }
      el.current?.setAttribute('data-wind-runs', String(runs));
      st.done.setStyle({ opacity: wc ? 0 : 1 });
    }
    // Trace réelle jusqu'à l'instant affiché.
    if (st.trackCount !== p.count) {
      const pts: [number, number][] = [];
      const stride = Math.max(1, Math.floor(p.count / 3000));
      for (let i = 0; i < p.count; i += stride) pts.push([p.points[i].lat, p.points[i].lon]);
      if (p.count) pts.push([p.points[p.count - 1].lat, p.points[p.count - 1].lon]);
      st.track.setLatLngs(pts);
      st.trackCount = p.count;
    }
    st.done.setLatLngs(p.distOnRouteM > 0 ? rangeLatLngs(p.profile, 0, p.distOnRouteM) : []);
    for (const cp of p.checkpoints) {
      const f = st.flags.get(cp.id);
      const passed = p.passed.has(cp.id);
      if (f && f.passed !== passed) {
        f.marker.setIcon(flagIcon(CHECKPOINT_COLORS[cp.kind] ?? C.sun, passed));
        f.passed = passed;
      }
    }
    // Photos : un repère par photo affichée, retiré quand elle ne l'est plus (rembobinage, modération).
    const want = new Map((p.media ?? []).map((m) => [m.id, m]));
    for (const [id, marker] of st.photos) {
      if (!want.has(id)) {
        marker.remove();
        st.photos.delete(id);
      }
    }
    for (const m of want.values()) {
      if (st.photos.has(m.id)) continue;
      const marker = L.marker([m.lat, m.lon], { icon: cameraIcon(), keyboard: true, zIndexOffset: 500 })
        .bindTooltip(textEl(m.label))
        .on('click', () => propsRef.current.onMediaOpen?.(m.id))
        .addTo(st.map);
      const elm = marker.getElement();
      elm?.setAttribute('role', 'button');
      elm?.setAttribute('aria-label', `${m.label} (ouvrir)`);
      elm?.setAttribute('data-media-marker', m.id);
      // Clavier : Entrée ou Espace sur le repère l'ouvre (avant les raccourcis du lecteur).
      elm?.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        propsRef.current.onMediaOpen?.(m.id);
      });
      st.photos.set(m.id, marker);
    }
    el.current?.setAttribute('data-photos', String(st.photos.size));
    if (p.pos) {
      st.rider.setLatLng([p.pos.lat, p.pos.lon]);
      if (st.heading !== p.heading) {
        st.rider.setIcon(riderIcon(p.heading));
        st.heading = p.heading;
      }
      if (!st.map.hasLayer(st.rider)) {
        st.rider.addTo(st.map);
        if (st.follow) st.map.setView([p.pos.lat, p.pos.lon], Math.max(st.map.getZoom(), 14), { animate: false });
      } else if (st.follow) st.map.panTo([p.pos.lat, p.pos.lon], { animate: true, duration: 0.5 });
    } else if (st.map.hasLayer(st.rider)) st.rider.remove();
  });

  return <div ref={el} class={`map${props.retro ? ' retro' : ''}`} aria-label="Carte réelle du parcours" />;
}
