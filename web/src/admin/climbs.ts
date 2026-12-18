// Recherche des côtes autour d'un parcours (éditeur) : routes OpenStreetMap par morceaux de parcours,
// relief (IGN en France, Terrarium ailleurs), puis détection dans le navigateur. Résultat gardé en
// mémoire par parcours.
import {
  chainRoads,
  decodeElevationTile,
  decodePng,
  DEM_ZOOM,
  demTilesFor,
  emptyOsmData,
  findClimbs,
  IGN_ZOOM,
  IgnDem,
  ignTileFor,
  mergeOverpass,
  routeQueryLines,
  TerrariumDem,
  tileXY,
  type FoundClimb,
  type RouteProfile,
} from '@pixel-ride/shared';
import { ApiError } from '../lib/api';
import { adminApi } from './ui';

export interface ClimbProgress {
  step: 'routes' | 'ign' | 'relief' | 'calcul';
  done: number;
  total: number;
  /** Serveurs OpenStreetMap occupés : secondes avant le prochain essai, et numéro de cet essai. */
  wait?: number;
  attempt?: number;
}

/** Essais par morceau de parcours quand les serveurs OpenStreetMap sont occupés, et attente avant chacun (s). */
const ROAD_ATTEMPTS = 5;
const ROAD_WAITS = [15, 30, 45, 60];

export function progressText(p: ClimbProgress): string {
  if (p.step === 'routes') {
    const head = `Routes OpenStreetMap : ${p.done} morceaux reçus sur ${p.total}`;
    if (p.wait != null) return `${head}. Serveurs OpenStreetMap saturés : nouvel essai dans ${p.wait} s (essai ${p.attempt} sur ${ROAD_ATTEMPTS})…`;
    return `${head}…`;
  }
  if (p.step === 'ign') return `Relief IGN : ${p.done} tuiles sur ${p.total}…`;
  if (p.step === 'relief') return `Relief hors de France : ${p.done} tuiles sur ${p.total}…`;
  return `Calcul des côtes : ${p.total ? Math.round((p.done / p.total) * 100) : 0} %…`;
}

/** Au-delà, la zone est trop grande pour être chargée d'un coup (tuiles IGN ~3 fois plus petites). */
const MAX_TILES = 900;
const MAX_IGN_TILES = 2500;

export interface ClimbSearch {
  climbs: FoundClimb[];
  /** Tuiles IGN qui n'ont pas pu être lues (relief Terrarium à la place). */
  ignFailed: number;
}

const memo = new Map<string, ClimbSearch>();

export function climbsKey(routeId: string, p: RouteProfile, streets: boolean): string {
  const mid = p.lat.length >> 1;
  return `${routeId}:${Math.round(p.totalDist)}:${p.lat.length}:${p.lat[mid].toFixed(5)},${p.lon[mid].toFixed(5)}:${streets ? 'rues' : 'routes'}`;
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Recherche annulée.', 'AbortError'));
    const t = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(new DOMException('Recherche annulée.', 'AbortError'));
      },
      { once: true },
    );
  });
}

/** Routes d'un morceau de parcours ; serveurs saturés (502, 503, 504, 429, 52x, réseau) : nouvel essai un peu plus tard. */
async function loadRoads(line: [number, number][], streets: boolean, progress: (wait?: number, attempt?: number) => void, signal: AbortSignal) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await adminApi<unknown>('/terrain/roads', { body: { line, streets }, signal });
    } catch (e) {
      const busy = e instanceof ApiError && [0, 429, 502, 503, 504, 520, 521, 522, 523, 524].includes(e.status);
      if (!busy || attempt >= ROAD_ATTEMPTS) throw e;
      for (let s = ROAD_WAITS[attempt - 1]; s > 0; s--) {
        progress(s, attempt + 1);
        await sleep(1000, signal);
      }
      progress();
    }
  }
}

export function cachedClimbs(key: string): ClimbSearch | null {
  return memo.get(key) ?? null;
}

/** Dernière recherche gardée en mémoire pour ce parcours (avec ou sans les rues), s'il y en a une. */
export function latestClimbs(routeId: string): ClimbSearch | null {
  let hit: ClimbSearch | null = null;
  for (const [k, v] of memo) if (k.startsWith(`${routeId}:`)) hit = v;
  return hit;
}

/** Côtes enregistrées pour ce parcours (null s'il n'y en a pas). */
export async function loadSavedClimbs(routeId: string, signal?: AbortSignal): Promise<{ savedAt: number; streets: boolean; stale: boolean; climbs: FoundClimb[] } | null> {
  try {
    return await adminApi(`/routes/${encodeURIComponent(routeId)}/climbs`, { signal });
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }
}

function aborted(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('Recherche annulée.', 'AbortError');
}

/** Tuile d'altitude relayée par le serveur ; null si elle n'existe pas (404). */
async function loadTile(path: string, signal: AbortSignal): Promise<Uint8Array | null> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`/api/admin/terrain/${path}`, { credentials: 'same-origin', signal });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      if (attempt >= 2) throw new ApiError(0, 'Pas de connexion au serveur. Vérifiez le réseau.');
      await sleep(1000 * (attempt + 1), signal);
      continue;
    }
    if (res.status === 404) return null;
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    // Erreur passagère du service d'altitudes : on réessaie deux fois, un peu plus tard.
    if ((res.status >= 500 || res.status === 429) && attempt < 2) {
      await sleep(1000 * (attempt + 1), signal);
      continue;
    }
    throw new ApiError(res.status, data.error ?? `Erreur ${res.status}.`);
  }
}

/** Traite des éléments à plusieurs à la fois. */
async function pool<T>(items: T[], size: number, run: (item: T) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) await run(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

export async function searchClimbs(
  key: string,
  profile: RouteProfile,
  streets: boolean,
  onProgress: (p: ClimbProgress) => void,
  signal: AbortSignal,
): Promise<ClimbSearch> {
  const hit = memo.get(key);
  if (hit) return hit;
  const lines = routeQueryLines(profile);
  const data = emptyOsmData();
  // Deux morceaux à la fois : chaque réponse peut prendre une minute, et un serveur refuse vite trop de requêtes.
  let nextLine = 0;
  let received = 0;
  const progress = (wait?: number, attempt?: number) => onProgress({ step: 'routes', done: received, total: lines.length, wait, attempt });
  progress();
  const fetcher = async () => {
    while (nextLine < lines.length) {
      const line = lines[nextLine++];
      const json = await loadRoads(line, streets, progress, signal);
      mergeOverpass(data, json);
      received++;
      progress();
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, lines.length) }, fetcher));
  aborted(signal);
  const chains = chainRoads(data.roads);

  // 1. Relief de l'IGN (modèle de terrain sans les arbres) partout où il existe.
  const ign = new IgnDem(IGN_ZOOM);
  const ignTiles = demTilesFor(chains, IGN_ZOOM, (la, lo) => ignTileFor(la, lo));
  if (ignTiles.length > MAX_IGN_TILES) throw new Error('Zone trop grande pour chercher les côtes (parcours trop long).');
  let done = 0;
  let ignFailed = 0;
  onProgress({ step: 'ign', done: 0, total: ignTiles.length });
  await pool(ignTiles, 6, async (t) => {
    let values: Float32Array | null = null;
    try {
      const bytes = await loadTile(`ign/${IGN_ZOOM}/${t.x}/${t.y}`, signal);
      if (bytes) values = (await decodeElevationTile(bytes)).values;
    } catch (e) {
      // Service de l'IGN indisponible : le relief Terrarium prend le relais sur cette tuile.
      if ((e as Error).name === 'AbortError') throw e;
      ignFailed++;
    }
    ign.set(t.x, t.y, values);
    onProgress({ step: 'ign', done: ++done, total: ignTiles.length });
  });
  aborted(signal);
  const hasIgn = (la: number, lo: number) => Number.isFinite(ign.at(la, lo));

  // 2. Ailleurs (hors de France, tuile IGN manquante) : tuiles Terrarium.
  const ter = new TerrariumDem(DEM_ZOOM);
  const terTiles = demTilesFor(chains, DEM_ZOOM, (la, lo, z) => (hasIgn(la, lo) ? null : tileXY(la, lo, z)));
  if (terTiles.length > MAX_TILES) throw new Error('Zone trop grande pour chercher les côtes (parcours trop long).');
  done = 0;
  if (terTiles.length) onProgress({ step: 'relief', done: 0, total: terTiles.length });
  await pool(terTiles, 6, async (t) => {
    const bytes = await loadTile(`dem/${DEM_ZOOM}/${t.x}/${t.y}`, signal);
    let png = null;
    if (bytes) {
      try {
        png = await decodePng(bytes);
      } catch {
        png = null;
      }
    }
    ter.set(t.x, t.y, png);
    onProgress({ step: 'relief', done: ++done, total: terTiles.length });
  });
  aborted(signal);

  const eleAt = (la: number, lo: number) => {
    const v = ign.at(la, lo);
    return Number.isFinite(v) ? v : ter.at(la, lo);
  };
  const climbs = await findClimbs(data, eleAt, profile, {
    chains,
    preciseAt: hasIgn,
    tick: async (d, total) => {
      onProgress({ step: 'calcul', done: d, total });
      await new Promise((r) => setTimeout(r, 0));
      aborted(signal);
    },
  });
  const result = { climbs, ignFailed };
  // Relief incomplet : pas gardé en mémoire, une nouvelle recherche redemandera les tuiles de l'IGN.
  if (!ignFailed) memo.set(key, result);
  return result;
}
