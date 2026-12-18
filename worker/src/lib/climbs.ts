// Côtes enregistrées depuis l'éditeur : résultat d'une recherche gardé par parcours, dans R2
// (routes/<id>/climbs.json, effacé avec le parcours). Réservé à l'admin : aucune route publique ne le lit.
// Validation faite à la main (rapide sur des milliers de points), sans rien garder d'inconnu.
import type { FoundClimb } from '@pixel-ride/shared';
import { fail } from './util';

export const MAX_CLIMBS_BYTES = 8_000_000;
const MAX_CLIMBS = 5000;
const KINDS = new Set(['montee', 'grosse_montee', 'raidard']);
const CATEGORIES = new Set(['HC', '1', '2', '3', '4']);

export interface SavedClimbs {
  v: 1;
  savedAt: number;
  /** Rues des villes et villages comprises dans la recherche. */
  streets: boolean;
  /** Tracé au moment de l'enregistrement : s'il a changé depuis, les positions sur le parcours ont pu bouger. */
  profileKey: string;
  climbs: FoundClimb[];
}

type Obj = Record<string, unknown>;

function bad(what: string): never {
  fail(400, `Côtes invalides (${what}).`);
}
function num(o: Obj, k: string, min: number, max: number): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) bad(k);
  return v;
}
function str(o: Obj, k: string, max: number, optional = false): string | undefined {
  const v = o[k];
  if (v === undefined && optional) return undefined;
  if (typeof v !== 'string' || v.length > max) bad(k);
  return v;
}
function numbers(v: unknown, max: number, min: number, hi: number, what: string): number[] {
  if (!Array.isArray(v) || v.length < 1 || v.length > max) bad(what);
  for (const x of v) if (typeof x !== 'number' || !Number.isFinite(x) || x < min || x > hi) bad(what);
  return v as number[];
}

function climb(raw: unknown): FoundClimb {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) bad('côte');
  const o = raw as Obj;
  const kind = str(o, 'kind', 20)!;
  if (!KINDS.has(kind)) bad('kind');
  const category = o.category;
  if (category !== null && !(typeof category === 'string' && CATEGORIES.has(category))) bad('category');
  const path = o.path;
  if (!Array.isArray(path) || path.length < 2 || path.length > 5000) bad('path');
  for (const p of path) {
    if (!Array.isArray(p) || p.length !== 2) bad('path');
    const [la, lo] = p as unknown[];
    if (typeof la !== 'number' || typeof lo !== 'number' || !(Math.abs(la) <= 90) || !(Math.abs(lo) <= 180)) bad('path');
  }
  const prof = o.profile as Obj | undefined;
  if (!prof || typeof prof !== 'object') bad('profile');
  const d = numbers(prof.d, 1000, 0, 500_000, 'profile');
  const e = numbers(prof.e, 1000, -500, 9000, 'profile');
  if (d.length !== e.length) bad('profile');
  let onRoute: FoundClimb['onRoute'] = null;
  if (o.onRoute !== null) {
    const r = o.onRoute as Obj | undefined;
    if (!r || typeof r !== 'object') bad('onRoute');
    onRoute = { footM: num(r, 'footM', 0, 5_000_000), topM: num(r, 'topM', 0, 5_000_000) };
  }
  if (typeof o.preciseRelief !== 'boolean') bad('preciseRelief');
  return {
    id: str(o, 'id', 120)!,
    name: str(o, 'name', 200)!,
    kind: kind as FoundClimb['kind'],
    road: str(o, 'road', 300)!,
    lengthM: num(o, 'lengthM', 0, 500_000),
    gainM: num(o, 'gainM', 0, 9000),
    avgGrade: num(o, 'avgGrade', -100, 100),
    maxGrade: num(o, 'maxGrade', -100, 100),
    footEle: num(o, 'footEle', -500, 9000),
    topEle: num(o, 'topEle', -500, 9000),
    category: category as FoundClimb['category'],
    face: str(o, 'face', 30)!,
    path: (path as [number, number][]).map(([la, lo]) => [la, lo]),
    profile: { d, e },
    distM: num(o, 'distM', 0, 100_000),
    routeAtM: num(o, 'routeAtM', 0, 5_000_000),
    onRoute,
    footPlace: str(o, 'footPlace', 200, true),
    topPlace: str(o, 'topPlace', 200, true),
    preciseRelief: o.preciseRelief as boolean,
    maxGradeWindowM: num(o, 'maxGradeWindowM', 1, 2000),
  };
}

/** Corps d'un enregistrement : { streets, climbs }. */
export function parseClimbsBody(body: unknown): { streets: boolean; climbs: FoundClimb[] } {
  if (!body || typeof body !== 'object') bad('corps');
  const o = body as Obj;
  if (typeof o.streets !== 'boolean') bad('streets');
  if (!Array.isArray(o.climbs) || o.climbs.length > MAX_CLIMBS) bad(`au plus ${MAX_CLIMBS} côtes`);
  const climbs = o.climbs.map(climb);
  if (new Set(climbs.map((c) => c.id)).size !== climbs.length) bad('côte en double');
  return { streets: o.streets, climbs };
}

export const climbsKey = (routeId: string) => `routes/${routeId}/climbs.json`;
