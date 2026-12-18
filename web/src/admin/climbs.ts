// Recherche des côtes autour d'un parcours (éditeur) : routes OpenStreetMap par morceaux de parcours,
// tuiles d'altitude, puis détection dans le navigateur. Résultat gardé en mémoire par parcours.
import {
  chainRoads,
  decodePng,
  demTilesFor,
  emptyOsmData,
  findClimbs,
  mergeOverpass,
  routeQueryLines,
  TerrariumDem,
  type FoundClimb,
  type RouteProfile,
} from '@pixel-ride/shared';
import { ApiError } from '../lib/api';
import { adminApi } from './ui';

export interface ClimbProgress {
  step: 'routes' | 'relief' | 'calcul';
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
  if (p.step === 'relief') return `Relief : ${p.done} tuiles sur ${p.total}…`;
  return `Calcul des côtes : ${p.total ? Math.round((p.done / p.total) * 100) : 0} %…`;
}

/** Au-delà, la zone est trop grande pour être chargée d'un coup. */
const MAX_TILES = 900;
const memo = new Map<string, FoundClimb[]>();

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

export function cachedClimbs(key: string): FoundClimb[] | null {
  return memo.get(key) ?? null;
}

function aborted(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('Recherche annulée.', 'AbortError');
}

async function loadTile(z: number, x: number, y: number, signal: AbortSignal): Promise<Uint8Array | null> {
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await fetch(`/api/admin/terrain/dem/${z}/${x}/${y}`, { credentials: 'same-origin', signal });
    } catch (e) {
      if ((e as Error).name === 'AbortError') throw e;
      if (attempt >= 2) throw new ApiError(0, 'Pas de connexion au serveur. Vérifiez le réseau.');
      continue;
    }
    if (res.status === 404) return null;
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    // Erreur passagère du service d'altitudes : on réessaie deux fois.
    if (res.status >= 500 && attempt < 2) continue;
    throw new ApiError(res.status, data.error ?? `Erreur ${res.status}.`);
  }
}

export async function searchClimbs(
  key: string,
  profile: RouteProfile,
  streets: boolean,
  onProgress: (p: ClimbProgress) => void,
  signal: AbortSignal,
): Promise<FoundClimb[]> {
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
  const dem = new TerrariumDem();
  const tiles = demTilesFor(chains, dem.z);
  if (tiles.length > MAX_TILES) throw new Error('Zone trop grande pour chercher les côtes (parcours trop long).');
  let next = 0;
  let done = 0;
  onProgress({ step: 'relief', done: 0, total: tiles.length });
  const worker = async () => {
    while (next < tiles.length) {
      const t = tiles[next++];
      const bytes = await loadTile(dem.z, t.x, t.y, signal);
      let png = null;
      if (bytes) {
        try {
          png = await decodePng(bytes);
        } catch {
          png = null;
        }
      }
      dem.set(t.x, t.y, png);
      onProgress({ step: 'relief', done: ++done, total: tiles.length });
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, tiles.length) }, worker));
  aborted(signal);
  const climbs = await findClimbs(data, dem.at, profile, {
    chains,
    tick: async (d, total) => {
      onProgress({ step: 'calcul', done: d, total });
      await new Promise((r) => setTimeout(r, 0));
      aborted(signal);
    },
  });
  memo.set(key, climbs);
  return climbs;
}
