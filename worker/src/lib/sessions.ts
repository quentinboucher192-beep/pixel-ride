// Démarrage d'un direct : vraie sortie (appareil) ou simulation lancée depuis l'admin ou l'appli.
// Chaque personne a au plus une sortie en cours ; plusieurs personnes peuvent être en direct à la fois.
import { asSport, fmtDec1, SPORT_INFO, type Settings, type Sport } from '@pixel-ride/shared';
import type { Context } from 'hono';
import type { AppEnv, Env } from '../env';
import { liveStub } from '../routes/public';
import { MAIN_ATHLETE, type AthleteRow } from './athletes';
import { getActiveSession, getSession, getSettings, listCheckpoints, listOpenSessions, listSegments, type RouteRow, type SessionRow } from './db';
import { notifyRide } from './push';
import { fail, newId, publicUrl, randomToken } from './util';

/**
 * Lien à envoyer : celui du site pour une simulation (visible de tous), le lien d'invitation sinon.
 * Pour une autre personne que la principale, le lien mène à sa page (/p/<slug>).
 */
export function shareUrl(env: Env, reqUrl: string, s: SessionRow): string {
  const site = publicUrl(env, reqUrl);
  const page = s.athlete_id && s.athlete_id !== MAIN_ATHLETE && s.athlete_slug ? `/p/${encodeURIComponent(s.athlete_slug)}` : null;
  if (s.sim_factor != null) return `${site}${page ?? '/'}`;
  return `${site}${page ?? '/live'}?k=${encodeURIComponent(s.share_token)}`;
}

export interface SimOptions {
  /** Accélération du temps (×1 à ×300). */
  factor: number;
  /** Vitesse du cycliste virtuel sur le plat (km/h), dans les bornes du sport du parcours. */
  flatKmh: number;
  /** Envoyer l'activité sur Strava à l'arrivée (absent : préférences Strava). */
  strava?: boolean;
}

/** Arrête la simulation en cours de cette personne, s'il y en a une (une vraie sortie passe toujours avant). */
export async function stopActiveSimulation(env: Env, athleteId: string): Promise<void> {
  const active = await getActiveSession(env, athleteId);
  if (active?.sim_factor != null) await liveStub(env, active.id).stop('aborted');
}

/** Réglages d'un direct : ceux du site, avec le nom et le poids de sa personne. */
export function sessionSettings(settings: Settings, athlete: { name: string; mass_kg: number } | null): Settings {
  return athlete ? { ...settings, riderName: athlete.name, massKg: athlete.mass_kg } : settings;
}

/** Envoie les réglages à jour aux directs en cours (chacun avec le nom et le poids de sa personne). */
export async function refreshOpenSessions(env: Env) {
  const settings = await getSettings(env);
  const open = await listOpenSessions(env);
  await Promise.all(
    open.map((s) =>
      liveStub(env, s.id)
        .updateSettings(sessionSettings(settings, s.athlete_name != null ? { name: s.athlete_name, mass_kg: s.athlete_mass_kg ?? settings.massKg } : null))
        .catch((e) => console.error('Réglages du direct non transmis', s.id, e)),
    ),
  );
}

/** Crée la session et son Durable Object ; `sim` : direct simulé, points générés par le serveur. */
/** Vitesse sur le plat d'une simulation : dans les bornes du sport du parcours. */
export function checkSimSpeed(sport: Sport, flatKmh: number): void {
  const [lo, hi] = SPORT_INFO[sport].simRangeKmh;
  if (flatKmh < lo || flatKmh > hi) fail(400, `${SPORT_INFO[sport].label} : vitesse sur le plat entre ${fmtDec1(lo).replace(',0', '')} et ${hi} km/h.`);
}

export async function createLiveSession(env: Env, route: RouteRow, athlete: AthleteRow, sim?: SimOptions): Promise<SessionRow> {
  const sport = asSport(route.sport);
  if (sim) checkSimSpeed(sport, sim.flatKmh);
  const id = newId('s');
  const token = randomToken(16);
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (id, route_id, status, share_token, started_at, sim_factor, sport, athlete_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, route.id, 'live', token, now, sim ? sim.factor : null, sport, athlete.id)
    .run();
  const [checkpoints, segments, settings] = await Promise.all([listCheckpoints(env, route.id), listSegments(env, route.id), getSettings(env)]);
  await liveStub(env, id).init(
    {
      id,
      routeId: route.id,
      routeSlug: route.slug,
      routeName: route.name,
      profileKey: route.profile_key,
      sport,
      startedAt: now,
      status: 'live',
      ...(sim
        ? // Graine tirée au hasard : deux personnes lancées ensemble à la même vitesse ne roulent pas en double.
          { sim: { factor: sim.factor, flatKmh: sim.flatKmh, seed: crypto.getRandomValues(new Uint32Array(1))[0], ...(sim.strava != null ? { strava: sim.strava } : {}) } }
        : {}),
    },
    { settings: sessionSettings(settings, athlete), checkpoints, segments },
  );
  return (await getSession(env, id))!;
}

/** Prévient les abonnés aux alertes du départ (en arrière-plan, sans retarder la réponse). */
export function announceStart(c: Context<AppEnv>, s: SessionRow): void {
  c.executionCtx.waitUntil(notifyRide(c.env, 'start', s, publicUrl(c.env, c.req.url)));
}
