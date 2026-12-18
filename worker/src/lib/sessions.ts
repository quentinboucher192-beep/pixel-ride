// Démarrage d'un direct : vraie sortie (appareil) ou simulation lancée depuis l'admin.
import type { Context } from 'hono';
import type { AppEnv, Env } from '../env';
import { liveStub } from '../routes/public';
import { getActiveSession, getSession, getSettings, listCheckpoints, listSegments, type RouteRow, type SessionRow } from './db';
import { notifyRide } from './push';
import { newId, publicUrl, randomToken } from './util';

/** Lien à envoyer : celui du site pour une simulation (visible de tous), le lien d'invitation sinon. */
export function shareUrl(env: Env, reqUrl: string, s: SessionRow): string {
  if (s.sim_factor != null) return `${publicUrl(env, reqUrl)}/`;
  return `${publicUrl(env, reqUrl)}/live?k=${encodeURIComponent(s.share_token)}`;
}

export interface SimOptions {
  /** Accélération du temps (×1 à ×300). */
  factor: number;
  /** Vitesse du cycliste virtuel sur le plat (km/h). */
  flatKmh: number;
  /** Envoyer l'activité sur Strava à l'arrivée (absent : préférences Strava). */
  strava?: boolean;
}

/** Arrête la simulation en cours, s'il y en a une (une vraie sortie passe toujours avant). */
export async function stopActiveSimulation(env: Env): Promise<void> {
  const active = await getActiveSession(env);
  if (active?.sim_factor != null) await liveStub(env, active.id).stop('aborted');
}

/** Crée la session et son Durable Object ; `sim` : direct simulé, points générés par le serveur. */
export async function createLiveSession(env: Env, route: RouteRow, sim?: SimOptions): Promise<SessionRow> {
  const id = newId('s');
  const token = randomToken(16);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (id, route_id, status, share_token, started_at, sim_factor) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, route.id, 'live', token, now, sim ? sim.factor : null)
    .run();
  const [checkpoints, segments, settings] = await Promise.all([listCheckpoints(env, route.id), listSegments(env, route.id), getSettings(env)]);
  await liveStub(env, id).init(
    {
      id,
      routeId: route.id,
      routeSlug: route.slug,
      routeName: route.name,
      profileKey: route.profile_key,
      startedAt: now,
      status: 'live',
      ...(sim
        ? { sim: { factor: sim.factor, flatKmh: sim.flatKmh, seed: now >>> 0, ...(sim.strava != null ? { strava: sim.strava } : {}) } }
        : {}),
    },
    { settings, checkpoints, segments },
  );
  return (await getSession(env, id))!;
}

/** Prévient les abonnés aux alertes du départ (en arrière-plan, sans retarder la réponse). */
export function announceStart(c: Context<AppEnv>, s: SessionRow): void {
  c.executionCtx.waitUntil(notifyRide(c.env, 'start', s, publicUrl(c.env, c.req.url)));
}
