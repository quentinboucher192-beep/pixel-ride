// Côtes autour d'un parcours (éditeur) : routes revêtues ouvertes aux vélos (OpenStreetMap, via Overpass),
// relief (tuiles d'altitude Terrarium), puis montées repérées comme dans le découpage automatique.
import { bearing, EARTH_RADIUS_M, haversine, normalizeDeg, signedDeg, toRad } from './geo';
import type { DecodedPng } from './png';
import { autoSegments, buildProfile, profileAt, simplifyIndices } from './profile';
import type { GpxPoint, RouteProfile, SegmentKind } from './types';

/** Rayon de recherche autour du parcours (m). */
export const CLIMB_SEARCH_RADIUS_M = 10_000;
/** Longueur et nombre de points maximaux d'un morceau de parcours envoyé à une requête. */
export const CLIMB_QUERY_CHUNK_M = 30_000;
export const CLIMB_QUERY_MAX_POINTS = 150;
/** Points gardés par morceau : le tracé simplifié à ~150 m près suffit pour un rayon de 10 km (requête plus légère). */
const QUERY_LINE_POINTS = 80;
/** Zoom des tuiles d'altitude (~25 m par pixel en France, la résolution des données). */
export const DEM_ZOOM = 12;

/** Routes ouvertes aux vélos ; les chemins (« track ») seulement s'ils sont revêtus. */
const ROAD_HIGHWAYS = [
  'primary',
  'primary_link',
  'secondary',
  'secondary_link',
  'tertiary',
  'tertiary_link',
  'unclassified',
  'cycleway',
];
/** Rues des villes et villages : très nombreuses en ville, seulement sur demande (recherche bien plus longue). */
const STREET_HIGHWAYS = ['residential', 'living_street'];
const PAVED = ['asphalt', 'paved', 'concrete', 'concrete:plates', 'concrete:lanes', 'chipseal', 'paving_stones', 'sett'];
const UNPAVED = new Set([
  'unpaved',
  'gravel',
  'fine_gravel',
  'compacted',
  'dirt',
  'earth',
  'ground',
  'grass',
  'grass_paver',
  'mud',
  'sand',
  'pebblestone',
  'rock',
  'woodchips',
  'shells',
]);
const PLACE_KINDS = ['city', 'town', 'village', 'hamlet'] as const;

const round5 = (v: number) => Math.round(v * 1e5) / 1e5;

/**
 * Requête Overpass (écrite côté serveur à partir d'une ligne validée) : routes à moins de radiusM de la ligne,
 * puis cols et lieux habités nommés un peu au-delà (pour nommer les côtes).
 */
export function overpassRoadsQuery(line: [number, number][], radiusM = CLIMB_SEARCH_RADIUS_M, opts: { streets?: boolean } = {}): string {
  const highways = opts.streets ? [...ROAD_HIGHWAYS, ...STREET_HIGHWAYS] : ROAD_HIGHWAYS;
  const coords = line.map(([la, lo]) => `${round5(la)},${round5(lo)}`).join(',');
  const around = `(around:${Math.round(radiusM)},${coords})`;
  const wide = `(around:${Math.round(radiusM + 3000)},${coords})`;
  return [
    '[out:json][timeout:90];',
    '(',
    `way[highway~"^(${highways.join('|')})$"]${around};`,
    `way[highway=track][surface~"^(${PAVED.join('|')})$"]${around};`,
    `way[highway=track][tracktype=grade1]${around};`,
    ');',
    'out tags geom qt;',
    '(',
    `node[place~"^(${PLACE_KINDS.join('|')})$"][name]${wide};`,
    `node[mountain_pass=yes][name]${wide};`,
    `node[natural=saddle][name]${wide};`,
    ');',
    'out qt;',
  ].join('\n');
}

/** Découpe le parcours en lignes simplifiées pour les requêtes (morceaux de ≤ maxLen m et ≤ maxPoints points). */
export function routeQueryLines(profile: RouteProfile, maxLen = CLIMB_QUERY_CHUNK_M, maxPoints = QUERY_LINE_POINTS): [number, number][][] {
  const kept = simplifyIndices(profile.lat, profile.lon, 150);
  // Un long tronçon droit garde des points intermédiaires, pour que chaque morceau reste court.
  const idx: number[] = [kept[0]];
  const gap = maxLen / 4;
  for (let k = 1; k < kept.length; k++) {
    const a = idx[idx.length - 1];
    const b = kept[k];
    for (let i = a + 1; i < b; i++) if (profile.dist[i] - profile.dist[idx[idx.length - 1]] >= gap) idx.push(i);
    idx.push(b);
  }
  const lines: number[][] = [];
  let cur = [idx[0]];
  for (let k = 1; k < idx.length; k++) {
    cur.push(idx[k]);
    if (profile.dist[idx[k]] - profile.dist[cur[0]] >= maxLen || cur.length >= maxPoints) {
      lines.push(cur);
      cur = [idx[k]];
    }
  }
  if (cur.length >= 2) lines.push(cur);
  return lines.map((l) => l.map((i) => [round5(profile.lat[i]), round5(profile.lon[i])] as [number, number]));
}

/** Longueur d'une ligne [lat, lon][] (m). */
export function lineLength(line: [number, number][]): number {
  let d = 0;
  for (let i = 1; i < line.length; i++) d += haversine(line[i - 1][0], line[i - 1][1], line[i][0], line[i][1]);
  return d;
}

// ── Données OpenStreetMap ──

export interface OsmRoad {
  id: number;
  highway: string;
  name?: string;
  ref?: string;
  /** Sens unique pour les vélos (géométrie déjà dans le sens autorisé). */
  oneway: boolean;
  /** Pont ou tunnel : l'altitude du relief n'y vaut rien, elle est interpolée entre les extrémités. */
  structure: boolean;
  lat: number[];
  lon: number[];
}

export type PlaceKind = 'pass' | (typeof PLACE_KINDS)[number];

export interface OsmPlace {
  id: number;
  name: string;
  kind: PlaceKind;
  lat: number;
  lon: number;
}

export interface OsmData {
  roads: OsmRoad[];
  places: OsmPlace[];
  /** Éléments déjà vus (« w123 », « n456 ») : les morceaux de parcours se recouvrent. */
  seen: Set<string>;
}

export function emptyOsmData(): OsmData {
  return { roads: [], places: [], seen: new Set() };
}

type Tags = Record<string, string>;

function bikeRoad(t: Tags): boolean {
  const hw = t.highway;
  const paved = t.surface ? PAVED.includes(t.surface) : false;
  if (!ROAD_HIGHWAYS.includes(hw) && !STREET_HIGHWAYS.includes(hw) && !(hw === 'track' && (paved || t.tracktype === 'grade1'))) return false;
  if (t.surface && UNPAVED.has(t.surface)) return false;
  if (t.area === 'yes' || t.motorroad === 'yes') return false;
  if (['no', 'use_sidepath', 'dismount'].includes(t.bicycle)) return false;
  const bikeAllowed = ['yes', 'designated', 'permissive'].includes(t.bicycle);
  if (['private', 'no', 'agricultural', 'forestry', 'delivery', 'customers', 'military'].includes(t.access) && !bikeAllowed) return false;
  return true;
}

/** Ajoute une réponse Overpass (JSON) aux données ; les éléments déjà vus sont ignorés. */
export function mergeOverpass(data: OsmData, json: unknown): OsmData {
  const elements = (json as { elements?: unknown } | null)?.elements;
  if (!Array.isArray(elements)) throw new Error('Réponse OpenStreetMap illisible.');
  for (const el of elements) {
    if (!el || typeof el !== 'object') continue;
    const e = el as { type?: unknown; id?: unknown; tags?: unknown; geometry?: unknown; lat?: unknown; lon?: unknown };
    if (typeof e.id !== 'number') continue;
    const tags: Tags = {};
    if (e.tags && typeof e.tags === 'object') for (const [k, v] of Object.entries(e.tags)) if (typeof v === 'string') tags[k] = v.trim();
    if (e.type === 'way' && Array.isArray(e.geometry)) {
      const key = `w${e.id}`;
      if (data.seen.has(key)) continue;
      data.seen.add(key);
      if (!bikeRoad(tags)) continue;
      const lat: number[] = [];
      const lon: number[] = [];
      for (const g of e.geometry as { lat?: unknown; lon?: unknown }[]) {
        if (g && typeof g.lat === 'number' && typeof g.lon === 'number' && Math.abs(g.lat) <= 90 && Math.abs(g.lon) <= 180) {
          lat.push(g.lat);
          lon.push(g.lon);
        }
      }
      if (lat.length < 2) continue;
      const ow = tags.oneway;
      const roundabout = tags.junction === 'roundabout' || tags.junction === 'circular';
      let oneway = ow === 'yes' || ow === 'true' || ow === '1' || ow === '-1' || ow === 'reverse' || (roundabout && ow !== 'no');
      // Double sens cyclable : un sens unique pour les voitures ne l'est pas pour les vélos.
      if (tags['oneway:bicycle'] === 'no' || tags['cycleway'] === 'opposite' || tags['cycleway'] === 'opposite_lane') oneway = false;
      if (oneway && (ow === '-1' || ow === 'reverse')) {
        lat.reverse();
        lon.reverse();
      }
      data.roads.push({
        id: e.id,
        highway: tags.highway,
        name: tags.name || undefined,
        ref: tags.ref || undefined,
        oneway,
        structure: (!!tags.bridge && tags.bridge !== 'no') || (!!tags.tunnel && tags.tunnel !== 'no'),
        lat,
        lon,
      });
    } else if (e.type === 'node' && typeof e.lat === 'number' && typeof e.lon === 'number' && tags.name) {
      const key = `n${e.id}`;
      if (data.seen.has(key)) continue;
      data.seen.add(key);
      const kind: PlaceKind | null =
        tags.mountain_pass === 'yes' || tags.natural === 'saddle'
          ? 'pass'
          : (PLACE_KINDS as readonly string[]).includes(tags.place)
            ? (tags.place as PlaceKind)
            : null;
      if (kind) data.places.push({ id: e.id, name: tags.name.slice(0, 80), kind, lat: e.lat, lon: e.lon });
    }
  }
  return data;
}

// ── Routes mises bout à bout ──

export interface RoadChain {
  lat: number[];
  lon: number[];
  /** Pour chaque tronçon (i → i+1) : pont ou tunnel. */
  structure: boolean[];
  /** Pour chaque tronçon : indice de la voie d'origine (dans OsmData.roads). */
  way: number[];
  oneway: boolean;
}

/**
 * Met les voies OSM bout à bout : une route est découpée en plusieurs voies (carrefours, ponts,
 * changements de limitation…). On continue à travers un nœud où seules deux voies se touchent,
 * et à un carrefour par la voie de même numéro (ou de même nom), sinon par la seule qui va tout droit.
 * Les sens uniques ne se raccordent qu'entre eux, dans leur sens.
 */
export function chainRoads(roads: OsmRoad[]): RoadChain[] {
  const keyOf = (la: number, lo: number) => `${Math.round(la * 1e7)}:${Math.round(lo * 1e7)}`;
  const ends = new Map<string, { w: number; start: boolean }[]>();
  const addEnd = (k: string, v: { w: number; start: boolean }) => {
    const list = ends.get(k);
    if (list) list.push(v);
    else ends.set(k, [v]);
  };
  roads.forEach((r, w) => {
    addEnd(keyOf(r.lat[0], r.lon[0]), { w, start: true });
    addEnd(keyOf(r.lat[r.lat.length - 1], r.lon[r.lon.length - 1]), { w, start: false });
  });
  const used = new Uint8Array(roads.length);
  type Step = { w: number; rev: boolean };
  /** k-ième point d'une voie dans le sens où la chaîne la parcourt. */
  const pt = (s: Step, k: number): [number, number] => {
    const r = roads[s.w];
    const i = s.rev ? r.lat.length - 1 - k : k;
    return [r.lat[i], r.lon[i]];
  };
  const headingOf = (a: [number, number], b: [number, number]) => bearing(a[0], a[1], b[0], b[1]);

  const pick = (node: string, travel: number, current: OsmRoad, oneway: boolean, atTail: boolean): Step | null => {
    const list = ends.get(node) ?? [];
    const cands: { step: Step; turn: number; road: OsmRoad }[] = [];
    for (const e of list) {
      if (used[e.w]) continue;
      const r = roads[e.w];
      if (r.oneway !== oneway) continue;
      // En queue, la voie doit partir de ce nœud ; en tête, y arriver.
      const rev = atTail ? !e.start : e.start;
      if (oneway && rev) continue;
      const step = { w: e.w, rev };
      const n = r.lat.length;
      const h = atTail ? headingOf(pt(step, 0), pt(step, 1)) : headingOf(pt(step, n - 2), pt(step, n - 1));
      cands.push({ step, turn: Math.abs(signedDeg(h - travel)), road: r });
    }
    if (!cands.length) return null;
    if (list.length === 2) return cands[0].step;
    const same = (f: (r: OsmRoad) => string | undefined) => {
      const v = f(current);
      return v ? cands.filter((c) => f(c.road) === v && c.turn <= 70) : [];
    };
    let pool = same((r) => r.ref);
    if (!pool.length) pool = same((r) => r.name);
    if (pool.length) return pool.sort((a, b) => a.turn - b.turn)[0].step;
    const straight = cands.filter((c) => c.road.highway === current.highway && c.turn <= 30).sort((a, b) => a.turn - b.turn);
    if (straight.length === 1 || (straight.length > 1 && straight[1].turn - straight[0].turn >= 20)) return straight[0].step;
    return null;
  };

  const chains: RoadChain[] = [];
  for (let i = 0; i < roads.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    const oneway = roads[i].oneway;
    const steps: Step[] = [{ w: i, rev: false }];
    for (;;) {
      const s = steps[steps.length - 1];
      const n = roads[s.w].lat.length;
      const end = pt(s, n - 1);
      const next = pick(keyOf(end[0], end[1]), headingOf(pt(s, n - 2), end), roads[s.w], oneway, true);
      if (!next) break;
      used[next.w] = 1;
      steps.push(next);
    }
    for (;;) {
      const s = steps[0];
      const start = pt(s, 0);
      const prev = pick(keyOf(start[0], start[1]), headingOf(start, pt(s, 1)), roads[s.w], oneway, false);
      if (!prev) break;
      used[prev.w] = 1;
      steps.unshift(prev);
    }
    const c: RoadChain = { lat: [], lon: [], structure: [], way: [], oneway };
    steps.forEach((s, k) => {
      const r = roads[s.w];
      for (let j = k === 0 ? 0 : 1; j < r.lat.length; j++) {
        const [la, lo] = pt(s, j);
        c.lat.push(la);
        c.lon.push(lo);
        if (c.lat.length > 1) {
          c.structure.push(r.structure);
          c.way.push(s.w);
        }
      }
    });
    chains.push(c);
  }
  return chains;
}

// ── Relief : tuiles Terrarium (altitude = R × 256 + V + B / 256 − 32768) ──

export function tileXY(lat: number, lon: number, z: number): { x: number; y: number } {
  const n = 2 ** z;
  const s = Math.sin(toRad(Math.max(-85, Math.min(85, lat))));
  return {
    x: Math.floor(((lon + 180) / 360) * n),
    y: Math.floor((0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n),
  };
}

/** Tuiles nécessaires pour couvrir les routes (un point tous les ~150 m). */
export function demTilesFor(chains: RoadChain[], z = DEM_ZOOM, tileOf: (lat: number, lon: number, z: number) => { x: number; y: number } | null = tileXY): { x: number; y: number }[] {
  const keys = new Map<string, { x: number; y: number }>();
  const add = (la: number, lo: number) => {
    const t = tileOf(la, lo, z);
    if (t) keys.set(`${t.x}/${t.y}`, t);
  };
  for (const c of chains) {
    for (let i = 0; i < c.lat.length; i++) {
      add(c.lat[i], c.lon[i]);
      if (i + 1 < c.lat.length) {
        const d = haversine(c.lat[i], c.lon[i], c.lat[i + 1], c.lon[i + 1]);
        for (let k = 1, parts = Math.ceil(d / 150); k < parts; k++) {
          const f = k / parts;
          add(c.lat[i] + (c.lat[i + 1] - c.lat[i]) * f, c.lon[i] + (c.lon[i + 1] - c.lon[i]) * f);
        }
      }
    }
  }
  return [...keys.values()];
}

/** Altitudes lues dans des tuiles Terrarium, interpolées (bilinéaire) d'une tuile à l'autre. */
export class TerrariumDem {
  private tiles = new Map<string, Float32Array | null>();
  constructor(readonly z = DEM_ZOOM) {}

  /** Tuile lue (ou absente : null). */
  set(x: number, y: number, png: DecodedPng | null) {
    if (!png || png.width !== 256 || png.height !== 256) {
      this.tiles.set(`${x}/${y}`, null);
      return;
    }
    const f = new Float32Array(256 * 256);
    const p = png.rgb;
    for (let i = 0; i < f.length; i++) f[i] = p[i * 3] * 256 + p[i * 3 + 1] + p[i * 3 + 2] / 256 - 32768;
    this.tiles.set(`${x}/${y}`, f);
  }

  get size() {
    return this.tiles.size;
  }

  private px(gx: number, gy: number): number {
    const tx = Math.floor(gx / 256);
    const ty = Math.floor(gy / 256);
    const t = this.tiles.get(`${tx}/${ty}`);
    if (!t) return NaN;
    return t[(gy - ty * 256) * 256 + (gx - tx * 256)];
  }

  /** Altitude (m) ou NaN si la tuile manque. */
  at = (lat: number, lon: number): number => {
    const n = 2 ** this.z * 256;
    const s = Math.sin(toRad(Math.max(-85, Math.min(85, lat))));
    const u = ((lon + 180) / 360) * n - 0.5;
    const v = (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n - 0.5;
    const x0 = Math.floor(u);
    const y0 = Math.floor(v);
    const fx = u - x0;
    const fy = v - y0;
    const a = this.px(x0, y0);
    const b = this.px(x0 + 1, y0);
    const c = this.px(x0, y0 + 1);
    const d = this.px(x0 + 1, y0 + 1);
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  };
}

// ── Distance au parcours ──

/** Index du parcours pour trouver vite le point le plus proche (grille de 1 km, projection locale). */
export class RouteIndex {
  private kx: number;
  private ky: number;
  private x: number[] = [];
  private y: number[] = [];
  private along: number[] = [];
  private cells = new Map<number, number[]>();
  private readonly cell = 1000;

  constructor(route: RouteProfile, stepM = 40) {
    const lat0 = (route.bbox[0] + route.bbox[2]) / 2;
    this.kx = Math.cos(toRad(lat0)) * toRad(1) * EARTH_RADIUS_M;
    this.ky = toRad(1) * EARTH_RADIUS_M;
    const every = Math.max(1, Math.round(stepM / route.step));
    const n = route.lat.length;
    for (let i = 0; i < n; i += every) this.push(route, i);
    if ((n - 1) % every !== 0) this.push(route, n - 1);
    for (let k = 0; k + 1 < this.x.length; k++) {
      for (const j of [k, k + 1]) {
        const key = this.key(Math.floor(this.x[j] / this.cell), Math.floor(this.y[j] / this.cell));
        const list = this.cells.get(key);
        if (!list) this.cells.set(key, [k]);
        else if (list[list.length - 1] !== k) list.push(k);
      }
    }
  }

  private push(route: RouteProfile, i: number) {
    this.x.push(route.lon[i] * this.kx);
    this.y.push(route.lat[i] * this.ky);
    this.along.push(route.dist[i]);
  }

  private key(cx: number, cy: number) {
    return (cx + 1_000_000) * 2_000_000 + (cy + 1_000_000);
  }

  /** Point du parcours le plus proche : distance (m) et position le long du parcours (m), ou null au-delà de maxM. */
  nearest(lat: number, lon: number, maxM: number): { d: number; along: number } | null {
    const px = lon * this.kx;
    const py = lat * this.ky;
    const cx = Math.floor(px / this.cell);
    const cy = Math.floor(py / this.cell);
    let best = Infinity;
    let bestAlong = 0;
    const visit = (gx: number, gy: number) => {
      const list = this.cells.get(this.key(gx, gy));
      if (!list) return;
      for (const k of list) {
        const ax = this.x[k];
        const ay = this.y[k];
        const dx = this.x[k + 1] - ax;
        const dy = this.y[k + 1] - ay;
        const len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2)) : 0;
        const ex = ax + t * dx - px;
        const ey = ay + t * dy - py;
        const d = Math.sqrt(ex * ex + ey * ey);
        if (d < best) {
          best = d;
          bestAlong = this.along[k] + t * (this.along[k + 1] - this.along[k]);
        }
      }
    };
    const maxR = Math.ceil(maxM / this.cell) + 1;
    for (let r = 0; r <= maxR; r++) {
      if (r === 0) visit(cx, cy);
      else {
        for (let d = -r; d <= r; d++) {
          visit(cx + d, cy - r);
          visit(cx + d, cy + r);
        }
        for (let d = -r + 1; d <= r - 1; d++) {
          visit(cx - r, cy + d);
          visit(cx + r, cy + d);
        }
      }
      if (best <= r * this.cell) break;
    }
    return best <= maxM ? { d: best, along: bestAlong } : null;
  }
}

// ── Côtes ──

export type ClimbCategory = 'HC' | '1' | '2' | '3' | '4';

export const CLIMB_CATEGORY_LABELS: Record<ClimbCategory, string> = {
  HC: 'hors catégorie',
  '1': '1re catégorie',
  '2': '2e catégorie',
  '3': '3e catégorie',
  '4': '4e catégorie',
};

/** Cotation des montées (barème usuel : longueur en m × pente moyenne en %). */
export function climbCategory(lengthM: number, avgGrade: number): ClimbCategory | null {
  if (avgGrade < 3) return null;
  const s = lengthM * avgGrade;
  return s >= 80_000 ? 'HC' : s >= 64_000 ? '1' : s >= 32_000 ? '2' : s >= 16_000 ? '3' : s >= 8_000 ? '4' : null;
}

export interface ClimbStats {
  lengthM: number;
  gainM: number;
  avgGrade: number;
  maxGrade: number;
  footEle: number;
  topEle: number;
  category: ClimbCategory | null;
}

/**
 * Statistiques d'une côte selon les altitudes du parcours (de footM à topM, dans le sens de la montée,
 * même si le parcours la descend) : pour comparer avec celles du relief.
 */
export function routeClimbStats(route: RouteProfile, footM: number, topM: number, windowM = 200): ClimbStats {
  const lengthM = Math.abs(topM - footM);
  const n = Math.max(1, Math.round(lengthM / STEP));
  const ele: number[] = [];
  for (let k = 0; k <= n; k++) ele.push(profileAt(route, footM + ((topM - footM) * k) / n).ele);
  const step = lengthM / n;
  let gainM = 0;
  for (let k = 1; k <= n; k++) gainM += Math.max(0, ele[k] - ele[k - 1]);
  const avgGrade = lengthM > 0 ? ((ele[n] - ele[0]) / lengthM) * 100 : 0;
  const win = Math.max(1, Math.min(n, Math.round(windowM / Math.max(1, step))));
  let maxGrade = -Infinity;
  for (let k = 0; k + win <= n; k++) maxGrade = Math.max(maxGrade, ((ele[k + win] - ele[k]) / (win * step || 1)) * 100);
  return {
    lengthM,
    gainM,
    avgGrade,
    maxGrade: Number.isFinite(maxGrade) ? maxGrade : avgGrade,
    footEle: ele[0],
    topEle: ele[n],
    category: climbCategory(lengthM, avgGrade),
  };
}

/**
 * Montées du parcours lui-même (découpage automatique du tracé), au même format que les côtes trouvées
 * autour : statistiques selon les altitudes du tracé, pente max sur 100 m.
 */
export function routeClimbs(route: RouteProfile, opts: { minGain?: number; minGrade?: number } = {}): FoundClimb[] {
  const minGain = opts.minGain ?? 20;
  const minGrade = opts.minGrade ?? 2.5;
  const out: FoundClimb[] = [];
  for (const s of autoSegments(route)) {
    if (s.kind !== 'montee' && s.kind !== 'grosse_montee' && s.kind !== 'raidard') continue;
    if (s.gainM < minGain || s.avgGrade < minGrade) continue;
    const st = routeClimbStats(route, s.startM, s.endM, 100);
    const a = profileAt(route, s.startM);
    const b = profileAt(route, s.endM);
    const lat = [a.lat];
    const lon = [a.lon];
    for (let i = a.index + 1; i < route.dist.length && route.dist[i] < s.endM; i++) {
      lat.push(route.lat[i]);
      lon.push(route.lon[i]);
    }
    lat.push(b.lat);
    lon.push(b.lon);
    const n = Math.max(1, Math.min(150, Math.round(st.lengthM / STEP)));
    const prof = { d: [] as number[], e: [] as number[] };
    for (let k = 0; k <= n; k++) {
      const d = (st.lengthM * k) / n;
      prof.d.push(Math.round(d));
      prof.e.push(Math.round(profileAt(route, s.startM + d).ele * 10) / 10);
    }
    const km = (m: number) => (m / 1000).toFixed(1).replace('.', ',');
    out.push({
      id: `route:${Math.round(s.startM)}-${Math.round(s.endM)}`,
      name: `Montée du tracé (km ${km(s.startM)} → ${km(s.endM)})`,
      kind: s.kind,
      road: '',
      ...st,
      face: FACES[Math.round(normalizeDeg(bearing(a.lat, a.lon, b.lat, b.lon) + 180) / 45) % 8],
      path: simplifyIndices(lat, lon, 4).map((k) => [round5(lat[k]), round5(lon[k])] as [number, number]),
      profile: prof,
      distM: 0,
      routeAtM: s.startM,
      onRoute: { footM: s.startM, topM: s.endM },
      preciseRelief: false,
      maxGradeWindowM: 100,
      source: 'route',
    });
  }
  return out;
}

/**
 * Côte trouvée autour qui correspond à une montée du tracé : montée par le parcours dans le même sens,
 * sur au moins la moitié de la plus longue des deux.
 */
export function matchingClimb(rc: FoundClimb, found: FoundClimb[]): FoundClimb | null {
  if (!rc.onRoute) return null;
  const a0 = Math.min(rc.onRoute.footM, rc.onRoute.topM);
  const a1 = Math.max(rc.onRoute.footM, rc.onRoute.topM);
  let best: FoundClimb | null = null;
  let bestShare = 0.5;
  for (const c of found) {
    if (c.source === 'route' || !c.onRoute || c.onRoute.footM >= c.onRoute.topM) continue;
    const inter = Math.min(a1, c.onRoute.topM) - Math.max(a0, c.onRoute.footM);
    const share = inter / Math.max(a1 - a0, c.onRoute.topM - c.onRoute.footM, 1);
    if (share >= bestShare) {
      bestShare = share;
      best = c;
    }
  }
  return best;
}

/** « Côte de … » avec les élisions du français (du, des, de la, de l’, d’). */
export function climbNameFrom(place: string): string {
  const p = place.trim();
  let m: RegExpExecArray | null;
  if ((m = /^le\s+(.+)$/i.exec(p))) return `Côte du ${m[1]}`;
  if ((m = /^les\s+(.+)$/i.exec(p))) return `Côte des ${m[1]}`;
  if ((m = /^la\s+(.+)$/i.exec(p))) return `Côte de la ${m[1]}`;
  if ((m = /^l['’]\s*(.+)$/i.exec(p))) return `Côte de l’${m[1]}`;
  if (/^[aeiouyàâäéèêëîïôöùûüœæ]/i.test(p)) return `Côte d’${p}`;
  return `Côte de ${p}`;
}

const FACES = ['nord', 'nord-est', 'est', 'sud-est', 'sud', 'sud-ouest', 'ouest', 'nord-ouest'];

export interface FoundClimb {
  id: string;
  name: string;
  kind: SegmentKind;
  /** Numéro et nom de la route (« D 512 · Route du Col »), vide si elle n'en a pas. */
  road: string;
  lengthM: number;
  gainM: number;
  avgGrade: number;
  maxGrade: number;
  footEle: number;
  topEle: number;
  category: ClimbCategory | null;
  /** Versant : une montée vers le nord est sur le versant sud. */
  face: string;
  /** Tracé simplifié, du pied au sommet. */
  path: [number, number][];
  /** Profil : distance depuis le pied (m) et altitude (m). */
  profile: { d: number[]; e: number[] };
  /** Distance la plus courte au parcours (m) et position du parcours la plus proche (m depuis le départ). */
  distM: number;
  routeAtM: number;
  /** Côte empruntée par le parcours : position du pied et du sommet sur le parcours (m). */
  onRoute: { footM: number; topM: number } | null;
  /** Lieux les plus proches du pied et du sommet. */
  footPlace?: string;
  topPlace?: string;
  /** Relief précis sur toute la côte (voir ClimbSearchOptions.preciseAt) et fenêtre de la pente max (m). */
  preciseRelief: boolean;
  maxGradeWindowM: number;
  /** 'route' : montée du parcours lui-même, mesurée avec les altitudes du tracé (GPX). */
  source?: 'route';
}

export interface ClimbSearchOptions {
  radiusM?: number;
  /** D+ minimal (m) et pente moyenne minimale (%) d'une côte. */
  minGain?: number;
  minGrade?: number;
  /**
   * Relief précis à cet endroit (modèle de terrain fin, sans les arbres) : la pente max d'une côte
   * entièrement couverte se mesure sur 100 m, sinon sur 200 m (relief grossier trop bruité pour 100 m).
   */
  preciseAt?: (lat: number, lon: number) => boolean;
  /** Appelée régulièrement pendant le calcul (pour laisser la page respirer et suivre l'avancement). */
  tick?: (done: number, total: number) => Promise<void> | void;
  /** Routes déjà mises bout à bout (sinon calculé ici). */
  chains?: RoadChain[];
}

export type ElevationAt = (lat: number, lon: number) => number;

const STEP = 20;

/** Points tous les ~20 m le long d'une chaîne, avec l'altitude du relief (sauf sur les ponts et dans les tunnels). */
function sampleChain(c: RoadChain, eleAt: ElevationAt): { pts: GpxPoint[]; vertexDist: number[] } {
  const pts: GpxPoint[] = [];
  const vertexDist: number[] = [0];
  let acc = 0;
  const sample = (la: number, lo: number, skip: boolean) => {
    let ele: number | undefined;
    if (!skip) {
      const e = eleAt(la, lo);
      if (Number.isFinite(e)) ele = e;
    }
    pts.push({ lat: la, lon: lo, ele });
  };
  const n = c.lat.length;
  for (let i = 0; i < n - 1; i++) {
    const len = haversine(c.lat[i], c.lon[i], c.lat[i + 1], c.lon[i + 1]);
    const parts = Math.max(1, Math.ceil(len / STEP));
    for (let k = 0; k < parts; k++) {
      const f = k / parts;
      const skip = k > 0 ? c.structure[i] : i > 0 && c.structure[i - 1] && c.structure[i];
      sample(c.lat[i] + (c.lat[i + 1] - c.lat[i]) * f, c.lon[i] + (c.lon[i + 1] - c.lon[i]) * f, skip);
    }
    acc += len;
    vertexDist.push(acc);
  }
  sample(c.lat[n - 1], c.lon[n - 1], false);
  return { pts, vertexDist };
}

function nearestPlace(places: OsmPlace[], lat: number, lon: number, maxM: number, kinds: (k: PlaceKind) => boolean): OsmPlace | null {
  let best: OsmPlace | null = null;
  let bestD = maxM;
  for (const p of places) {
    if (!kinds(p.kind)) continue;
    const d = haversine(lat, lon, p.lat, p.lon);
    if (d <= bestD) {
      bestD = d;
      best = p;
    }
  }
  return best;
}

/** Nom et numéro de la route sur la portion [a, b] d'une chaîne (ceux qui couvrent la plus grande longueur). */
function roadLabel(c: RoadChain, vertexDist: number[], roads: OsmRoad[], a: number, b: number): string {
  const byRef = new Map<string, number>();
  const byName = new Map<string, number>();
  for (let i = 0; i < c.way.length; i++) {
    const overlap = Math.min(b, vertexDist[i + 1]) - Math.max(a, vertexDist[i]);
    if (overlap <= 0) continue;
    const r = roads[c.way[i]];
    if (r.ref) byRef.set(r.ref, (byRef.get(r.ref) ?? 0) + overlap);
    if (r.name) byName.set(r.name, (byName.get(r.name) ?? 0) + overlap);
  }
  const top = (m: Map<string, number>) => [...m.entries()].sort((x, y) => y[1] - x[1])[0]?.[0];
  return [top(byRef), top(byName)].filter(Boolean).join(' · ');
}

/**
 * Côtes des routes autour du parcours : chaque chaîne de routes est profilée (dans les deux sens
 * hors sens unique) et découpée comme le parcours ; on garde montées, grosses montées et raidards
 * dont une partie est à moins de radiusM du parcours.
 */
export async function findClimbs(data: OsmData, eleAt: ElevationAt, route: RouteProfile, opts: ClimbSearchOptions = {}): Promise<FoundClimb[]> {
  const radiusM = opts.radiusM ?? CLIMB_SEARCH_RADIUS_M;
  const minGain = opts.minGain ?? 20;
  const minGrade = opts.minGrade ?? 2.5;
  const index = new RouteIndex(route);
  const chains = opts.chains ?? chainRoads(data.roads);
  const out: FoundClimb[] = [];
  const ids = new Set<string>();
  for (let ci = 0; ci < chains.length; ci++) {
    if (opts.tick && ci % 40 === 0) await opts.tick(ci, chains.length);
    const c = chains[ci];
    const { pts, vertexDist } = sampleChain(c, eleAt);
    const total = vertexDist[vertexDist.length - 1];
    if (total < 300 || !pts.some((p) => p.ele !== undefined)) continue;
    for (const reversed of c.oneway ? [false] : [false, true]) {
      let profile: RouteProfile;
      try {
        profile = buildProfile(reversed ? [...pts].reverse() : pts, { step: STEP, simplifyTolerance: 1e9 });
      } catch {
        continue;
      }
      for (const s of autoSegments(profile)) {
        if (s.kind !== 'montee' && s.kind !== 'grosse_montee' && s.kind !== 'raidard') continue;
        if (s.gainM < minGain || s.avgGrade < minGrade) continue;
        const i0 = Math.round(s.startM / STEP);
        const i1 = Math.min(profile.dist.length - 1, Math.round(s.endM / STEP));
        if (i1 - i0 < 2) continue;
        const lat = profile.lat.slice(i0, i1 + 1);
        const lon = profile.lon.slice(i0, i1 + 1);
        const preciseAt = opts.preciseAt;
        let precise = !!preciseAt && preciseAt(lat[lat.length - 1], lon[lon.length - 1]);
        for (let k = 0; precise && preciseAt && k < lat.length; k += 5) precise = preciseAt(lat[k], lon[k]);
        // Pente max sur une fenêtre glissante : 100 m avec un relief précis, sinon 200 m.
        const windowM = precise ? 100 : 200;
        const win = Math.round(windowM / STEP);
        let maxGrade = -Infinity;
        for (let i = i0; i + win <= i1; i++) {
          maxGrade = Math.max(maxGrade, ((profile.ele[i + win] - profile.ele[i]) / Math.max(1, profile.dist[i + win] - profile.dist[i])) * 100);
        }
        if (!Number.isFinite(maxGrade)) maxGrade = s.avgGrade;
        // Proximité du parcours : un point tous les ~100 m.
        let dMin = Infinity;
        let atMin = 0;
        let near = 0;
        let samples = 0;
        const nearAt: number[] = [];
        for (let k = 0; k < lat.length; k += 5) {
          const r = index.nearest(lat[k], lon[k], radiusM);
          samples++;
          if (!r) continue;
          if (r.d < dMin) {
            dMin = r.d;
            atMin = r.along;
          }
          if (r.d <= 35) {
            near++;
            nearAt.push(r.along);
          }
        }
        if (!Number.isFinite(dMin)) continue;
        const first = { lat: lat[0], lon: lon[0] };
        const last = { lat: lat[lat.length - 1], lon: lon[lon.length - 1] };
        const id = `${first.lat.toFixed(5)},${first.lon.toFixed(5)}>${last.lat.toFixed(5)},${last.lon.toFixed(5)}`;
        if (ids.has(id)) continue;
        ids.add(id);
        let onRoute: FoundClimb['onRoute'] = null;
        if (near >= Math.max(2, 0.8 * samples)) {
          const foot = index.nearest(first.lat, first.lon, 60);
          const top = index.nearest(last.lat, last.lon, 60);
          onRoute = { footM: foot?.along ?? nearAt[0], topM: top?.along ?? nearAt[nearAt.length - 1] };
        }
        const keep = simplifyIndices(lat, lon, 4);
        const every = Math.max(1, Math.ceil((i1 - i0 + 1) / 150));
        const prof = { d: [] as number[], e: [] as number[] };
        for (let i = i0; i <= i1; i += every) {
          prof.d.push(Math.round(profile.dist[i] - profile.dist[i0]));
          prof.e.push(Math.round(profile.ele[i] * 10) / 10);
        }
        if (prof.d[prof.d.length - 1] !== Math.round(profile.dist[i1] - profile.dist[i0])) {
          prof.d.push(Math.round(profile.dist[i1] - profile.dist[i0]));
          prof.e.push(Math.round(profile.ele[i1] * 10) / 10);
        }
        const a = reversed ? total - s.endM : s.startM;
        const b = reversed ? total - s.startM : s.endM;
        const pass = nearestPlace(data.places, last.lat, last.lon, 400, (k) => k === 'pass');
        const topPlace = nearestPlace(data.places, last.lat, last.lon, 3000, (k) => k !== 'pass');
        const footPlace = nearestPlace(data.places, first.lat, first.lon, 3000, (k) => k !== 'pass');
        const road = roadLabel(c, vertexDist, data.roads, a, b);
        const travel = bearing(first.lat, first.lon, last.lat, last.lon);
        out.push({
          id,
          name: pass ? pass.name : topPlace ? climbNameFrom(topPlace.name) : road ? `Côte (${road})` : 'Côte sans nom',
          kind: s.kind,
          road,
          lengthM: s.lengthM,
          gainM: s.gainM,
          avgGrade: s.avgGrade,
          maxGrade,
          footEle: profile.ele[i0],
          topEle: profile.ele[i1],
          category: climbCategory(s.lengthM, s.avgGrade),
          face: FACES[Math.round(normalizeDeg(travel + 180) / 45) % 8],
          path: keep.map((k) => [round5(lat[k]), round5(lon[k])] as [number, number]),
          profile: prof,
          distM: dMin,
          routeAtM: atMin,
          onRoute,
          footPlace: footPlace?.name,
          topPlace: pass?.name ?? topPlace?.name,
          preciseRelief: precise,
          maxGradeWindowM: windowM,
        });
      }
    }
  }
  // Noms en double : on précise le versant, puis un numéro.
  const groups = new Map<string, FoundClimb[]>();
  for (const c of out) groups.set(c.name, [...(groups.get(c.name) ?? []), c]);
  for (const [name, list] of groups) {
    if (list.length < 2) continue;
    const seen = new Map<string, number>();
    for (const c of list) {
      const base = `${name} (versant ${c.face})`;
      const k = (seen.get(base) ?? 0) + 1;
      seen.set(base, k);
      c.name = k === 1 ? base : `${base} ${k}`;
    }
  }
  if (opts.tick) await opts.tick(chains.length, chains.length);
  return out.sort((x, y) => y.lengthM * y.avgGrade - x.lengthM * x.avgGrade);
}
