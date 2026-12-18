import { bearing, haversine, interpAt, lowerIndex, EARTH_RADIUS_M, toRad } from './geo';
import { SEGMENT_KIND_LABELS, type ClimbSuggestion, type GpxPoint, type RouteProfile, type SegmentKind, type SegmentStats } from './types';

export interface BuildProfileOptions {
  /** Pas de rééchantillonnage (m). */
  step?: number;
  /** Seuil d'hystérésis pour le cumul de dénivelé (m). */
  gainThreshold?: number;
  /** Tolérance de simplification pour l'affichage (m). */
  simplifyTolerance?: number;
}

/** Distances cumulées le long d'une liste de points. */
export function cumulativeDistances(points: { lat: number; lon: number }[]): number[] {
  const d = new Array<number>(points.length);
  d[0] = 0;
  for (let i = 1; i < points.length; i++) {
    d[i] = d[i - 1] + haversine(points[i - 1].lat, points[i - 1].lon, points[i].lat, points[i].lon);
  }
  return d;
}

/** Complète les altitudes manquantes par interpolation entre voisins connus (selon la distance). */
export function interpolateElevations(points: GpxPoint[], dist: number[]): number[] {
  const known: number[] = [];
  const knownDist: number[] = [];
  points.forEach((p, i) => {
    if (p.ele !== undefined && Number.isFinite(p.ele)) {
      known.push(p.ele);
      knownDist.push(dist[i]);
    }
  });
  if (known.length === 0) return points.map(() => 0);
  return points.map((p, i) => (p.ele !== undefined && Number.isFinite(p.ele) ? p.ele : interpAt(knownDist, known, dist[i])));
}

/** Moyenne glissante centrée (rayon en échantillons). */
export function movingAverage(values: number[], radius: number): number[] {
  const n = values.length;
  if (radius <= 0 || n === 0) return values.slice();
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + values[i];
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - radius);
    const b = Math.min(n - 1, i + radius);
    out[i] = (prefix[b + 1] - prefix[a]) / (b - a + 1);
  }
  return out;
}

/** Cumul de D+ / D- avec hystérésis, valeur cumulée en chaque point. */
export function cumulativeGainLoss(ele: number[], threshold: number): { gain: number[]; loss: number[] } {
  const n = ele.length;
  const gain = new Array<number>(n).fill(0);
  const loss = new Array<number>(n).fill(0);
  if (n === 0) return { gain, loss };
  let ref = ele[0];
  let g = 0;
  let l = 0;
  for (let i = 1; i < n; i++) {
    const e = ele[i];
    if (e - ref >= threshold) {
      g += e - ref;
      ref = e;
    } else if (ref - e >= threshold) {
      l += ref - e;
      ref = e;
    }
    gain[i] = g;
    loss[i] = l;
  }
  return { gain, loss };
}

/** Douglas-Peucker itératif sur des coordonnées projetées localement ; renvoie les indices gardés. */
export function simplifyIndices(lat: number[], lon: number[], toleranceM: number): number[] {
  const n = lat.length;
  if (n <= 2) return Array.from({ length: n }, (_, i) => i);
  const lat0 = lat[0];
  const kx = Math.cos(toRad(lat0)) * toRad(1) * EARTH_RADIUS_M;
  const ky = toRad(1) * EARTH_RADIUS_M;
  const x = lon.map((v) => v * kx);
  const y = lat.map((v) => v * ky);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  const tol2 = toleranceM * toleranceM;
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const dx = x[b] - x[a];
    const dy = y[b] - y[a];
    const len2 = dx * dx + dy * dy;
    let maxD = -1;
    let maxI = -1;
    for (let i = a + 1; i < b; i++) {
      let px = x[i] - x[a];
      let py = y[i] - y[a];
      if (len2 > 0) {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
        px -= t * dx;
        py -= t * dy;
      }
      const d2 = px * px + py * py;
      if (d2 > maxD) {
        maxD = d2;
        maxI = i;
      }
    }
    if (maxI >= 0 && maxD > tol2) {
      keep[maxI] = 1;
      stack.push([a, maxI], [maxI, b]);
    }
  }
  const out: number[] = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(i);
  return out;
}

/**
 * Construit le profil d'un parcours : rééchantillonnage régulier, altitude lissée,
 * pente sur ~100 m, D+/D- cumulés, emprise et tracé simplifié.
 */
export function buildProfile(input: GpxPoint[], opts: BuildProfileOptions = {}): RouteProfile {
  const step = opts.step ?? 10;
  const threshold = opts.gainThreshold ?? 2;
  // Retire les doublons consécutifs.
  const pts: GpxPoint[] = [];
  for (const p of input) {
    const last = pts[pts.length - 1];
    if (!last || haversine(last.lat, last.lon, p.lat, p.lon) > 0.5) pts.push(p);
    // Copie plutôt que modification : les points d'origine peuvent être partagés (historique de l'éditeur).
    else if (last.ele === undefined && p.ele !== undefined) pts[pts.length - 1] = { ...last, ele: p.ele };
  }
  if (pts.length < 2) throw new Error('Parcours trop court.');
  const rawDist = cumulativeDistances(pts);
  const rawEle = interpolateElevations(pts, rawDist);
  const total = rawDist[rawDist.length - 1];
  if (total < 50) throw new Error('Parcours trop court (moins de 50 m).');

  const n = Math.max(2, Math.floor(total / step) + 1 + (total % step > 0.01 ? 1 : 0));
  const dist: number[] = new Array(n);
  const lat: number[] = new Array(n);
  const lon: number[] = new Array(n);
  const eleRaw: number[] = new Array(n);
  let j = 0;
  for (let i = 0; i < n; i++) {
    const d = i === n - 1 ? total : Math.min(total, i * step);
    while (j < rawDist.length - 2 && rawDist[j + 1] < d) j++;
    const d0 = rawDist[j];
    const d1 = rawDist[j + 1];
    const f = d1 > d0 ? Math.max(0, Math.min(1, (d - d0) / (d1 - d0))) : 0;
    dist[i] = d;
    lat[i] = pts[j].lat + (pts[j + 1].lat - pts[j].lat) * f;
    lon[i] = pts[j].lon + (pts[j + 1].lon - pts[j].lon) * f;
    eleRaw[i] = rawEle[j] + (rawEle[j + 1] - rawEle[j]) * f;
  }
  // Lissage ~60 m appliqué deux fois (proche d'un filtre gaussien).
  const r = Math.max(1, Math.round(30 / step));
  const ele = movingAverage(movingAverage(eleRaw, r), r);
  const grade = computeGrades(dist, ele, 50);
  const { gain, loss } = cumulativeGainLoss(ele, threshold);
  let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
  let minEle = Infinity, maxEle = -Infinity;
  for (let i = 0; i < n; i++) {
    if (lat[i] < minLat) minLat = lat[i];
    if (lat[i] > maxLat) maxLat = lat[i];
    if (lon[i] < minLon) minLon = lon[i];
    if (lon[i] > maxLon) maxLon = lon[i];
    if (ele[i] < minEle) minEle = ele[i];
    if (ele[i] > maxEle) maxEle = ele[i];
  }
  return {
    v: 1,
    step,
    dist,
    lat,
    lon,
    ele,
    grade,
    cumGain: gain,
    cumLoss: loss,
    totalDist: total,
    totalGain: gain[n - 1],
    totalLoss: loss[n - 1],
    minEle,
    maxEle,
    bbox: [minLat, minLon, maxLat, maxLon],
    simple: simplifyIndices(lat, lon, opts.simplifyTolerance ?? 8),
  };
}

/** Pente (%) en chaque point sur une fenêtre de ±halfWindow mètres. */
export function computeGrades(dist: number[], ele: number[], halfWindow: number): number[] {
  const n = dist.length;
  const out = new Array<number>(n);
  let a = 0;
  let b = 0;
  for (let i = 0; i < n; i++) {
    while (a < i && dist[i] - dist[a] > halfWindow) a++;
    if (b < i) b = i;
    while (b < n - 1 && dist[b + 1] - dist[i] <= halfWindow) b++;
    const dd = dist[b] - dist[a];
    const g = dd > 1 ? ((ele[b] - ele[a]) / dd) * 100 : 0;
    out[i] = Math.max(-35, Math.min(35, g));
  }
  return out;
}

export function profileAt(profile: RouteProfile, distM: number) {
  const d = Math.max(0, Math.min(profile.totalDist, distM));
  const i = lowerIndex(profile.dist, d);
  const i1 = Math.min(profile.dist.length - 1, i + 1);
  const d0 = profile.dist[i];
  const d1 = profile.dist[i1];
  const f = d1 > d0 ? (d - d0) / (d1 - d0) : 0;
  const lerp = (arr: number[]) => arr[i] + (arr[i1] - arr[i]) * f;
  return {
    index: i,
    lat: lerp(profile.lat),
    lon: lerp(profile.lon),
    ele: lerp(profile.ele),
    grade: lerp(profile.grade),
    cumGain: lerp(profile.cumGain),
    cumLoss: lerp(profile.cumLoss),
  };
}

/** Cap du parcours à une distance donnée (sur ~30 m). */
export function routeHeadingAt(profile: RouteProfile, distM: number): number {
  const a = profileAt(profile, Math.max(0, distM - 15));
  const b = profileAt(profile, Math.min(profile.totalDist, distM + 15));
  if (a.lat === b.lat && a.lon === b.lon) return 0;
  return bearing(a.lat, a.lon, b.lat, b.lon);
}

/** Statistiques d'une portion [startM, endM] du parcours. */
export function segmentStats(profile: RouteProfile, startM: number, endM: number): SegmentStats {
  const s = Math.max(0, Math.min(startM, endM));
  const e = Math.min(profile.totalDist, Math.max(startM, endM));
  const a = profileAt(profile, s);
  const b = profileAt(profile, e);
  const lengthM = Math.max(0, e - s);
  let maxGrade = -Infinity;
  const i0 = lowerIndex(profile.dist, s);
  const i1 = lowerIndex(profile.dist, e);
  for (let i = i0; i <= i1; i++) if (profile.grade[i] > maxGrade) maxGrade = profile.grade[i];
  if (!Number.isFinite(maxGrade)) maxGrade = 0;
  return {
    lengthM,
    gainM: Math.max(0, b.cumGain - a.cumGain),
    lossM: Math.max(0, b.cumLoss - a.cumLoss),
    avgGrade: lengthM > 0 ? ((b.ele - a.ele) / lengthM) * 100 : 0,
    maxGrade,
  };
}

/**
 * Propose les montées du parcours : au moins minLength mètres et minGrade % de moyenne,
 * les replats et petites descentes (< dropTolerance m) étant fusionnés.
 * La montée la plus difficile reçoit le type « boss ».
 */
export function detectClimbs(
  profile: RouteProfile,
  { minLength = 500, minGrade = 3, dropTolerance = 15 }: { minLength?: number; minGrade?: number; dropTolerance?: number } = {},
): ClimbSuggestion[] {
  const { ele, dist } = profile;
  const n = ele.length;
  const found: { s: number; e: number }[] = [];
  const EPS = 0.05;
  const samples200 = Math.max(2, Math.round(200 / profile.step));
  const gradeBetween = (a: number, b: number) => (dist[b] > dist[a] ? ((ele[b] - ele[a]) / (dist[b] - dist[a])) * 100 : 0);
  let i = 0;
  while (i < n - 1) {
    let start = i;
    let top = i;
    let j = i;
    while (j < n - 1) {
      j++;
      if (top === start && ele[j] <= ele[start] + EPS) {
        // Encore en descente ou à plat avant la montée : le pied avance.
        start = j;
        top = j;
        continue;
      }
      if (ele[j] > ele[top] + EPS) {
        top = j;
        continue;
      }
      const drop = ele[top] - ele[j];
      const flat = dist[j] - dist[top];
      if (drop > dropTolerance || (flat > 500 && drop > 5) || flat > 1000) break;
    }
    // Resserre la montée : retire les faux plats (< minGrade / 2) au pied et au sommet.
    let s0 = start;
    let e0 = top;
    while (s0 + samples200 < e0 && gradeBetween(s0, s0 + samples200) < minGrade / 2) s0++;
    while (e0 - samples200 > s0 && gradeBetween(e0 - samples200, e0) < minGrade / 2) e0--;
    if (e0 > s0) {
      const len = dist[e0] - dist[s0];
      const gain = ele[e0] - ele[s0];
      if (len >= minLength && (gain / len) * 100 >= minGrade) found.push({ s: s0, e: e0 });
    }
    if (j >= n - 1) break;
    i = Math.max(top, i + 1);
  }
  const climbs: ClimbSuggestion[] = found.map((c, k) => {
    const st = segmentStats(profile, dist[c.s], dist[c.e]);
    return {
      ...st,
      name: `Montée ${k + 1} (km ${(dist[c.s] / 1000).toFixed(1).replace('.', ',')})`,
      kind: 'montee',
      startM: Math.round(dist[c.s]),
      endM: Math.round(dist[c.e]),
    };
  });
  let best = -1;
  let bestScore = 0;
  climbs.forEach((c, k) => {
    const score = c.gainM * Math.max(0, c.avgGrade);
    if (score > bestScore) {
      bestScore = score;
      best = k;
    }
  });
  if (best >= 0) climbs[best].kind = 'boss';
  return climbs;
}

/** Réglages du découpage automatique (valeurs par défaut adaptées aux routes vallonnées). */
export interface AutoSegmentOptions {
  /** En dessous de cette pente (%), en plus ou en moins, c'est du plat. */
  flatGrade: number;
  /** Une montée qui gagne au moins autant de mètres est une grosse montée. */
  bigClimbGain: number;
  /** Une montée courte (au plus steepMaxLength m) au moins aussi raide (%) est un raidard. */
  steepGrade: number;
  steepMaxLength: number;
}

export const AUTO_SEGMENT_DEFAULTS: AutoSegmentOptions = { flatGrade: 2, bigClimbGain: 100, steepGrade: 6, steepMaxLength: 1200 };

/** Morceau de parcours proposé par le découpage automatique. */
export interface AutoSegment extends SegmentStats {
  name: string;
  kind: SegmentKind;
  startM: number;
  endM: number;
}

/**
 * Découpe tout le parcours, bout à bout, en plats, montées, grosses montées, raidards et descentes.
 * 1. pente sur 200 m en chaque point → montée / plat / descente ;
 * 2. les morceaux trop courts rejoignent un voisin (un court passage raide reste à part) ;
 * 3. un court replat ou une petite contre-pente (≤ 10 m) au milieu d'une montée (ou d'une descente) est englobé ;
 * 4. une bosse ou un creux de moins de 20 m compte comme du plat ;
 * 5. chaque limite est recalée sur le pied ou le sommet le plus proche (± 100 m) ;
 * 6. les montées sont classées : raidard (courte et raide), grosse montée (D+), sinon montée.
 */
export function autoSegments(profile: RouteProfile, options: Partial<AutoSegmentOptions> = {}): AutoSegment[] {
  const o = { ...AUTO_SEGMENT_DEFAULTS, ...options };
  const { dist, ele } = profile;
  const n = dist.length;
  if (n < 2) return [];
  const half = Math.max(1, Math.round(100 / profile.step));
  type Run = { a: number; b: number; c: number };
  let runs: Run[] = [];
  for (let i = 0; i < n - 1; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n - 1, i + half);
    const g = dist[b] > dist[a] ? ((ele[b] - ele[a]) / (dist[b] - dist[a])) * 100 : 0;
    const c = g >= o.flatGrade ? 1 : g <= -o.flatGrade ? -1 : 0;
    const last = runs[runs.length - 1];
    if (last && last.c === c) last.b = i + 1;
    else runs.push({ a: i, b: i + 1, c });
  }
  const len = (r: Run) => dist[r.b] - dist[r.a];
  const rise = (r: Run) => ele[r.b] - ele[r.a];
  const steep = (r: Run) => r.c > 0 && len(r) <= o.steepMaxLength && (rise(r) / Math.max(1, len(r))) * 100 >= o.steepGrade;
  const coalesce = () => {
    const out: Run[] = [];
    for (const r of runs) {
      const last = out[out.length - 1];
      if (last && last.c === r.c) last.b = r.b;
      else out.push({ ...r });
    }
    runs = out;
  };
  /** Le plus court morceau qui vérifie `small` rejoint le voisin qui lui ressemble le plus ; jusqu'à épuisement. */
  const absorb = (small: (r: Run) => boolean) => {
    for (let guard = 0; guard < 100000 && runs.length > 1; guard++) {
      let k = -1;
      for (let i = 0; i < runs.length; i++) if (small(runs[i]) && (k < 0 || len(runs[i]) < len(runs[k]))) k = i;
      if (k < 0) return;
      const r = runs[k];
      const L = runs[k - 1];
      const R = runs[k + 1];
      let target: Run;
      if (!L) target = R;
      else if (!R) target = L;
      else if (L.c === R.c) target = L;
      else {
        const g = (rise(r) / Math.max(1, len(r))) * 100;
        const c = g >= o.flatGrade ? 1 : g <= -o.flatGrade ? -1 : 0;
        target = L.c === c ? L : R.c === c ? R : len(L) >= len(R) ? L : R;
      }
      r.c = target.c;
      coalesce();
    }
  };
  // 2. Morceaux de moins de 400 m (sauf un passage raide d'au moins 150 m et 15 m de dénivelé).
  absorb((r) => len(r) < 400 && !(r.c !== 0 && Math.abs(rise(r)) >= 15 && len(r) >= 150));
  // 3. Replat ou contre-pente courte entre deux montées (ou deux descentes).
  for (let changed = true; changed; ) {
    changed = false;
    for (let k = 1; k < runs.length - 1; k++) {
      const L = runs[k - 1];
      const M = runs[k];
      const R = runs[k + 1];
      if (L.c === 0 || L.c !== R.c || M.c === L.c || len(M) > 800) continue;
      let reverse = 0;
      for (let i = M.a; i <= M.b; i++) reverse = Math.max(reverse, L.c * (ele[M.a] - ele[i]));
      if (reverse <= 10) {
        M.c = L.c;
        coalesce();
        changed = true;
        break;
      }
    }
  }
  // 4. Petites bosses et petits creux : du plat (sauf un raidard).
  for (const r of runs) if (r.c !== 0 && Math.abs(rise(r)) < 20 && !steep(r)) r.c = 0;
  coalesce();
  // 5. Limites recalées : sommet (fin de montée, début de descente) ou pied (l'inverse).
  for (let k = 0; k < runs.length - 1; k++) {
    const X = runs[k];
    const Y = runs[k + 1];
    const top = X.c > 0 || Y.c < 0;
    const lo = Math.max(X.a + 1, X.b - half);
    const hi = Math.min(Y.b - 1, X.b + half);
    let best = X.b;
    for (let i = lo; i <= hi; i++) if (top ? ele[i] > ele[best] : ele[i] < ele[best]) best = i;
    X.b = best;
    Y.a = best;
  }
  // Un bout devenu minuscule (< 150 m) rejoint son voisin.
  absorb((r) => len(r) < 150);
  // 6. Types et noms (numérotés par type, avec le km du début).
  const counts: Partial<Record<SegmentKind, number>> = {};
  return runs.map((r) => {
    const startM = Math.round(dist[r.a]);
    const endM = Math.round(dist[r.b]);
    const net = rise(r);
    const avg = (net / Math.max(1, len(r))) * 100;
    let kind: SegmentKind = 'plat';
    if (r.c > 0 && avg >= o.flatGrade / 2) kind = steep(r) ? 'raidard' : net >= o.bigClimbGain ? 'grosse_montee' : 'montee';
    else if (r.c < 0 && avg <= -o.flatGrade / 2) kind = 'descente';
    const k = (counts[kind] = (counts[kind] ?? 0) + 1);
    return {
      ...segmentStats(profile, startM, endM),
      name: `${SEGMENT_KIND_LABELS[kind]} ${k} (km ${(startM / 1000).toFixed(1).replace('.', ',')})`,
      kind,
      startM,
      endM,
    };
  });
}

/** Difficulté de 1 à 5 étoiles (« km-effort » : 100 m de D+ ≈ 1 km). */
export function difficultyStars(distM: number, gainM: number): number {
  const effort = distM / 1000 + gainM / 100;
  if (effort < 25) return 1;
  if (effort < 50) return 2;
  if (effort < 90) return 3;
  if (effort < 140) return 4;
  return 5;
}

// ---------- Stockage compact ----------

export interface CompactProfile {
  v: 1;
  step: number;
  /** Distances en m (deltas entiers ×10, soit des décimètres). */
  d: number[];
  la: number[];
  lo: number[];
  /** Altitude en dm (deltas). */
  e: number[];
  s: number[];
}

function deltaEncode(values: number[], scale: number): number[] {
  const out = new Array<number>(values.length);
  let prev = 0;
  for (let i = 0; i < values.length; i++) {
    const q = Math.round(values[i] * scale);
    out[i] = q - prev;
    prev = q;
  }
  return out;
}

function deltaDecode(values: number[], scale: number): number[] {
  const out = new Array<number>(values.length);
  let acc = 0;
  for (let i = 0; i < values.length; i++) {
    acc += values[i];
    out[i] = acc / scale;
  }
  return out;
}

export function encodeProfile(p: RouteProfile): CompactProfile {
  return {
    v: 1,
    step: p.step,
    d: deltaEncode(p.dist, 10),
    la: deltaEncode(p.lat, 1e5),
    lo: deltaEncode(p.lon, 1e5),
    e: deltaEncode(p.ele, 10),
    s: p.simple,
  };
}

/** Reconstruit un profil complet (pentes et cumuls recalculés de façon déterministe). */
export function decodeProfile(c: CompactProfile, gainThreshold = 2): RouteProfile {
  const dist = deltaDecode(c.d, 10);
  const lat = deltaDecode(c.la, 1e5);
  const lon = deltaDecode(c.lo, 1e5);
  const ele = deltaDecode(c.e, 10);
  const grade = computeGrades(dist, ele, 50);
  const { gain, loss } = cumulativeGainLoss(ele, gainThreshold);
  let minLat = Infinity, minLon = Infinity, maxLat = -Infinity, maxLon = -Infinity;
  let minEle = Infinity, maxEle = -Infinity;
  for (let i = 0; i < lat.length; i++) {
    minLat = Math.min(minLat, lat[i]);
    maxLat = Math.max(maxLat, lat[i]);
    minLon = Math.min(minLon, lon[i]);
    maxLon = Math.max(maxLon, lon[i]);
    minEle = Math.min(minEle, ele[i]);
    maxEle = Math.max(maxEle, ele[i]);
  }
  const n = dist.length;
  return {
    v: 1,
    step: c.step,
    dist,
    lat,
    lon,
    ele,
    grade,
    cumGain: gain,
    cumLoss: loss,
    totalDist: dist[n - 1],
    totalGain: gain[n - 1],
    totalLoss: loss[n - 1],
    minEle,
    maxEle,
    bbox: [minLat, minLon, maxLat, maxLon],
    simple: c.s,
  };
}

/** Indices régulièrement espacés (au moins spacing m) pour interroger un service d'altitude. */
export function sampleForElevation(points: GpxPoint[], maxSamples: number): { indices: number[]; dist: number[] } {
  const dist = cumulativeDistances(points);
  const total = dist[dist.length - 1];
  const spacing = Math.max(100, total / Math.max(2, maxSamples - 1));
  const indices: number[] = [0];
  let next = spacing;
  for (let i = 1; i < points.length - 1; i++) {
    if (dist[i] >= next) {
      indices.push(i);
      next = dist[i] + spacing;
    }
  }
  indices.push(points.length - 1);
  return { indices, dist };
}

/** Applique des altitudes échantillonnées (indices → valeurs) à tous les points par interpolation. */
export function applySampledElevations(points: GpxPoint[], indices: number[], values: number[], dist: number[]): GpxPoint[] {
  const xs = indices.map((i) => dist[i]);
  return points.map((p, i) => ({ ...p, ele: interpAt(xs, values, dist[i]) }));
}

/** Altitudes échantillonnées régulièrement (mètres entiers) pour un mini-profil. */
export function miniProfile(p: RouteProfile, samples = 64): number[] {
  const out: number[] = [];
  for (let i = 0; i < samples; i++) {
    const d = (p.totalDist * i) / Math.max(1, samples - 1);
    out.push(Math.round(profileAt(p, d).ele));
  }
  return out;
}
