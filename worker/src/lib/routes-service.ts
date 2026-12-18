import {
  buildProfile,
  encodeProfile,
  GpxError,
  parseGpx,
  type RouteProfile,
} from '@pixel-ride/shared';
import type { Env } from '../env';
import { listCheckpoints, listSegments } from './db';
import { fillElevations } from './openmeteo';
import { fail } from './util';

export const MAX_GPX_BYTES = 15 * 1024 * 1024;

export interface ImportedGpx {
  profile: RouteProfile;
  gpxText: string;
  warning: string | null;
  name?: string;
}

/** Lit un fichier GPX envoyé, complète l'altitude si besoin et calcule le profil. */
export async function importGpx(env: Env, file: unknown): Promise<ImportedGpx> {
  if (!(file instanceof File) && !(file instanceof Blob)) fail(400, 'Fichier GPX manquant.');
  const blob = file as Blob;
  if (blob.size > MAX_GPX_BYTES) fail(413, 'Fichier trop gros (15 Mo maximum).');
  if (blob.size === 0) fail(400, 'Fichier vide.');
  const gpxText = await blob.text();
  let parsed;
  try {
    parsed = parseGpx(gpxText);
  } catch (e) {
    if (e instanceof GpxError) fail(400, e.message);
    throw e;
  }
  let points = parsed.points;
  let warning: string | null = null;
  if (!parsed.hasElevation) {
    const filled = await fillElevations(env, points);
    if (filled) {
      points = filled;
      warning = 'Altitudes absentes du GPX : elles ont été complétées avec un modèle de terrain.';
    } else {
      warning = "Altitudes absentes du GPX et service d'altitude injoignable : le profil sera plat.";
    }
  }
  let profile: RouteProfile;
  try {
    profile = buildProfile(points);
  } catch (e) {
    fail(400, e instanceof Error ? e.message : 'Parcours invalide.');
  }
  return { profile, gpxText, warning, name: parsed.name };
}

export async function storeProfile(env: Env, routeId: string, imported: ImportedGpx) {
  const stamp = Date.now();
  const gpxKey = `routes/${routeId}/original-${stamp}.gpx`;
  const profileKey = `routes/${routeId}/profile-${stamp}.json`;
  await env.BUCKET.put(gpxKey, imported.gpxText, { httpMetadata: { contentType: 'application/gpx+xml' } });
  await env.BUCKET.put(profileKey, JSON.stringify(encodeProfile(imported.profile)), {
    httpMetadata: { contentType: 'application/json' },
  });
  return { gpxKey, profileKey };
}

export async function deletePrefix(env: Env, prefix: string) {
  let cursor: string | undefined;
  do {
    const list = await env.BUCKET.list({ prefix, cursor });
    if (list.objects.length) await env.BUCKET.delete(list.objects.map((o) => o.key));
    cursor = list.truncated ? list.cursor : undefined;
  } while (cursor);
}

/** Recharge checkpoints et segments dans le direct en cours sur ce parcours. */
export async function notifyLiveRoute(env: Env, routeId: string) {
  const active = await env.DB.prepare("SELECT id FROM sessions WHERE route_id = ? AND status IN ('live', 'paused')")
    .bind(routeId)
    .first<{ id: string }>();
  if (!active) return;
  const [cps, segs] = await Promise.all([listCheckpoints(env, routeId), listSegments(env, routeId)]);
  await env.LIVE.get(env.LIVE.idFromName(active.id)).reloadRoute(cps, segs);
}

export async function uniqueSlug(env: Env, base: string, exceptId?: string): Promise<string> {
  const { results } = await env.DB.prepare('SELECT slug, id FROM routes WHERE slug = ? OR slug LIKE ?')
    .bind(base, `${base}-%`)
    .all<{ slug: string; id: string }>();
  const taken = new Set(results.filter((r) => r.id !== exceptId).map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}
