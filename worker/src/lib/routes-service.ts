import {
  buildProfile,
  buildRouteGpx,
  CHECKPOINT_LABELS,
  completeElevations,
  elevationsFromProfile,
  encodeProfile,
  GpxError,
  miniProfile,
  parseGpx,
  profileAt,
  relocateOnTrack,
  segmentStats,
  type CompactTrackPoints,
  type GpxPoint,
  type RouteProfile,
} from '@pixel-ride/shared';
import type { Env } from '../env';
import { forgetProfile, getRoute, listCheckpoints, listSegments, loadProfile, routeSummary, type RouteRow } from './db';
import { fillElevations, fillMissingElevations } from './openmeteo';
import { fail } from './util';

export const MAX_GPX_BYTES = 15 * 1024 * 1024;
/** Tracé envoyé par l'éditeur : 200 000 points au plus (~8 Mo en JSON). */
export const MAX_TRACK_POINTS = 200_000;
export const MAX_TRACK_BYTES = 12 * 1024 * 1024;

export interface ImportedGpx {
  profile: RouteProfile;
  gpxText: string;
  warning: string | null;
  name?: string;
  /** Préfixe du fichier enregistré : GPX importé tel quel ou tracé modifié dans l'éditeur. */
  kind?: 'original' | 'edited';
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
  return { profile: profileOrFail(points), gpxText, warning, name: parsed.name };
}

function profileOrFail(points: GpxPoint[]): RouteProfile {
  try {
    return buildProfile(points);
  } catch (e) {
    fail(400, e instanceof Error ? e.message : 'Parcours invalide.');
  }
}

/**
 * Valide un tracé envoyé par l'éditeur (JSON compact). Ne fait confiance à rien :
 * tableaux de même longueur, bornes lat/lon, altitudes plausibles ou vides.
 */
export function parseTrackBody(body: unknown): GpxPoint[] {
  if (!body || typeof body !== 'object') fail(400, 'Tracé manquant.');
  const { lat, lon, ele } = body as Partial<Record<keyof CompactTrackPoints, unknown>>;
  if (!Array.isArray(lat) || !Array.isArray(lon) || !Array.isArray(ele)) fail(400, 'Tracé invalide (lat, lon et ele attendus).');
  const n = lat.length;
  if (lon.length !== n || ele.length !== n) fail(400, 'Tracé invalide (tableaux de longueurs différentes).');
  if (n < 2) fail(400, 'Le tracé doit garder au moins deux points.');
  if (n > MAX_TRACK_POINTS) fail(413, 'Tracé trop long (200 000 points maximum).');
  const points = new Array<GpxPoint>(n);
  for (let i = 0; i < n; i++) {
    const la = lat[i];
    const lo = lon[i];
    const e = ele[i];
    if (typeof la !== 'number' || !Number.isFinite(la) || la < -90 || la > 90) fail(400, `Latitude invalide au point ${i + 1}.`);
    if (typeof lo !== 'number' || !Number.isFinite(lo) || lo < -180 || lo > 180) fail(400, `Longitude invalide au point ${i + 1}.`);
    const p: GpxPoint = { lat: la, lon: lo };
    if (e !== null) {
      if (typeof e !== 'number' || !Number.isFinite(e) || e < -500 || e > 9000) fail(400, `Altitude invalide au point ${i + 1}.`);
      p.ele = e;
    }
    points[i] = p;
  }
  return points;
}

/** Tracé modifié dans l'éditeur : altitudes manquantes complétées, profil et GPX reconstruits. */
export async function importPoints(env: Env, route: RouteRow, input: GpxPoint[]): Promise<ImportedGpx> {
  let points = input;
  let warning: string | null = null;
  const filled = await fillMissingElevations(env, points);
  if (filled) points = filled.points;
  else warning = "Service d'altitude injoignable : l'altitude des portions modifiées a été interpolée entre leurs extrémités.";
  points = completeElevations(points);
  const profile = profileOrFail(points);
  const gpxText = buildRouteGpx(route.name, points, [], route.description);
  return { profile, gpxText, warning, kind: 'edited' };
}

/** Points du tracé enregistré, avec une altitude pour chacun (celle du profil si le GPX n'en a pas). */
export async function loadTrackPoints(env: Env, route: RouteRow): Promise<GpxPoint[]> {
  const obj = await env.BUCKET.get(route.gpx_key);
  if (!obj) fail(404, 'Fichier GPX du parcours introuvable.');
  const parsed = parseGpx(await obj.text());
  return elevationsFromProfile(parsed.points, await loadProfile(env, route.profile_key));
}

/**
 * Remplace le tracé d'un parcours : nouveaux fichiers, checkpoints et segments recalés
 * (même position si elle reste à moins de 300 m du nouveau tracé, sinon même distance du départ).
 */
export async function replaceTrack(env: Env, route: RouteRow, imported: ImportedGpx) {
  const p = imported.profile;
  const [oldProfile, checkpoints, segments] = await Promise.all([
    loadProfile(env, route.profile_key),
    listCheckpoints(env, route.id),
    listSegments(env, route.id),
  ]);
  const moved = relocateOnTrack(oldProfile, p, checkpoints, segments);
  const { gpxKey, profileKey } = await storeProfile(env, route.id, imported);
  const stmts: D1PreparedStatement[] = [];
  for (const cp of moved.checkpoints) {
    stmts.push(env.DB.prepare('UPDATE checkpoints SET dist_m = ?, lat = ?, lon = ? WHERE id = ?').bind(cp.distM, cp.lat, cp.lon, cp.id));
  }
  for (const s of moved.segments) {
    const st = segmentStats(p, s.startM, s.endM);
    stmts.push(
      env.DB.prepare('UPDATE segments SET start_m = ?, end_m = ?, gain_m = ?, avg_grade = ?, max_grade = ? WHERE id = ?').bind(
        s.startM,
        s.endM,
        st.gainM,
        st.avgGrade,
        st.maxGrade,
        s.id,
      ),
    );
  }
  stmts.push(
    env.DB.prepare(
      'UPDATE routes SET distance_m = ?, gain_m = ?, loss_m = ?, min_ele = ?, max_ele = ?, bbox = ?, gpx_key = ?, profile_key = ?, mini = ?, updated_at = ? WHERE id = ?',
    ).bind(p.totalDist, p.totalGain, p.totalLoss, p.minEle, p.maxEle, JSON.stringify(p.bbox), gpxKey, profileKey, JSON.stringify(miniProfile(p)), Date.now(), route.id),
  );
  await env.DB.batch(stmts);
  // Les anciens fichiers ne servent plus (les sorties archivées gardent leurs propres données).
  await env.BUCKET.delete([route.gpx_key, route.profile_key]);
  forgetProfile(route.profile_key);
  const unmatched = [
    ...moved.checkpoints.filter((c) => !c.matched).map((c) => checkpoints.find((x) => x.id === c.id)!.name),
    ...moved.segments.filter((s) => !s.matched).map((s) => segments.find((x) => x.id === s.id)!.name),
  ];
  return { route: routeSummary((await getRoute(env, route.id))!), warning: imported.warning, unmatched };
}

export async function storeProfile(env: Env, routeId: string, imported: ImportedGpx) {
  const stamp = Date.now();
  const gpxKey = `routes/${routeId}/${imported.kind ?? 'original'}-${stamp}.gpx`;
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

/** Efface une sortie terminée : points, messages, passages, résultats des segments. */
export async function purgeSession(env: Env, sessionId: string) {
  await deletePrefix(env, `sessions/${sessionId}/`);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM messages WHERE session_id = ?').bind(sessionId),
    env.DB.prepare('DELETE FROM checkpoint_passes WHERE session_id = ?').bind(sessionId),
    env.DB.prepare('DELETE FROM segment_results WHERE session_id = ?').bind(sessionId),
    env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(sessionId),
  ]);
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

/** Fichier GPX d'un parcours (tracé + checkpoints en waypoints), en téléchargement. Le tracé est déjà
 * public (carte du parcours) : l'admin et les visiteurs reçoivent le même fichier. */
export async function routeGpxResponse(env: Env, route: RouteRow): Promise<Response> {
  const [points, checkpoints, profile] = await Promise.all([loadTrackPoints(env, route), listCheckpoints(env, route.id), loadProfile(env, route.profile_key)]);
  const waypoints = checkpoints.map((cp) => ({
    lat: cp.lat,
    lon: cp.lon,
    ele: profileAt(profile, cp.distM).ele,
    name: cp.name,
    desc: cp.note,
    type: CHECKPOINT_LABELS[cp.kind] ?? cp.kind,
  }));
  return new Response(buildRouteGpx(route.name, points, waypoints, route.description), {
    headers: {
      'Content-Type': 'application/gpx+xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="${route.slug}.gpx"`,
      'Cache-Control': 'no-store',
    },
  });
}
