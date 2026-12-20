// Sorties annoncées à l'avance : « samedi 9 h, parcours X ». Affichées sur le site (accueil, page de
// la personne, page du parcours) avec un compte à rebours ; si on le veut, les abonnés aux alertes de
// la personne sont prévenus à l'annonce, la veille à 19 h (heure de Paris) et une heure avant.
import { asSport, fmtWhen, parisParts, parisTime, SPORT_INFO, type Announcement } from '@pixel-ride/shared';
import type { Env } from '../env';
import { MAIN_ATHLETE, type AthleteRow } from './athletes';
import type { RouteRow } from './db';
import { athletePath, planAnnouncementReminders, queuePush, type PushMessage } from './push';
import { cleanText, fail, newId } from './util';

/** Sorties annoncées à venir au plus, par personne. */
export const MAX_UPCOMING_PER_ATHLETE = 10;
/** Départ au plus tôt 5 min après l'annonce, au plus tard 60 jours. */
export const MIN_LEAD_MS = 5 * 60_000;
export const MAX_LEAD_MS = 60 * 86_400_000;
/** L'annonce reste affichée une heure après l'heure prévue (départ en retard)… */
const GRACE_MS = 3600_000;
/** …sauf si une vraie sortie de la personne a commencé (au plus 3 h avant l'heure prévue). */
const STARTED_WINDOW_MS = 3 * 3600_000;
/** Rappels : la veille à 19 h, puis une heure avant. Un rappel dû depuis plus de 2 h est sauté. */
const EVE_HOUR = 19;
const SOON_MS = 3600_000;
const STALE_MS = 2 * 3600_000;
/** Un rappel qui tomberait moins de 30 min après l'annonce est inutile (l'annonce vient de partir). */
const TOO_CLOSE_MS = 30 * 60_000;

export interface AnnouncementRow {
  id: string;
  athlete_id: string;
  route_id: string;
  starts_at: number;
  note: string;
  notify: number;
  reminded: number;
  created_at: number;
  route_slug: string;
  route_name: string;
  route_sport: string | null;
  distance_m: number;
  gain_m: number;
  athlete_slug: string | null;
  athlete_name: string | null;
  athlete_color: string | null;
}

const SELECT = `SELECT a.*, r.slug AS route_slug, r.name AS route_name, r.sport AS route_sport, r.distance_m, r.gain_m,
  p.slug AS athlete_slug, p.name AS athlete_name, p.color AS athlete_color
  FROM announcements a JOIN routes r ON r.id = a.route_id LEFT JOIN athletes p ON p.id = a.athlete_id`;

/** Pas encore commencée : aucune vraie sortie de la personne depuis peu avant l'heure prévue. */
const NOT_STARTED = `NOT EXISTS (SELECT 1 FROM sessions s WHERE s.athlete_id = a.athlete_id AND s.sim_factor IS NULL AND s.started_at >= a.starts_at - ${STARTED_WINDOW_MS})`;

export function announcementInfo(a: AnnouncementRow): Announcement {
  const sport = asSport(a.route_sport);
  return {
    id: a.id,
    athleteId: a.athlete_id,
    athleteSlug: a.athlete_slug ?? '',
    athleteName: a.athlete_name ?? SPORT_INFO[sport].athlete,
    athleteColor: a.athlete_color ?? '#ffcc33',
    routeId: a.route_id,
    routeSlug: a.route_slug,
    routeName: a.route_name,
    sport,
    distanceM: a.distance_m,
    gainM: a.gain_m,
    startsAt: a.starts_at,
    note: a.note,
    notify: a.notify === 1,
  };
}

/** Sorties annoncées à venir, les plus proches d'abord (d'une personne ou d'un parcours si précisé). */
export async function listUpcoming(env: Env, opts: { athleteId?: string; routeId?: string; limit?: number } = {}, now = Date.now()): Promise<AnnouncementRow[]> {
  const where = ['a.starts_at >= ?', NOT_STARTED];
  const binds: unknown[] = [now - GRACE_MS];
  if (opts.athleteId) {
    where.push('a.athlete_id = ?');
    binds.push(opts.athleteId);
  }
  if (opts.routeId) {
    where.push('a.route_id = ?');
    binds.push(opts.routeId);
  }
  binds.push(opts.limit ?? 20);
  const { results } = await env.DB.prepare(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY a.starts_at LIMIT ?`)
    .bind(...binds)
    .all<AnnouncementRow>();
  return results;
}

export async function getAnnouncement(env: Env, id: string): Promise<AnnouncementRow | null> {
  return env.DB.prepare(`${SELECT} WHERE a.id = ?`).bind(id).first<AnnouncementRow>();
}

// ---------- Rappels ----------

/** La veille de l'heure prévue, à 19 h (heure de Paris). */
export function eveReminderAt(startsAt: number): number {
  const p = parisParts(startsAt);
  const day = new Date(Date.UTC(p.y, p.m - 1, p.d - 1));
  return parisTime(day.getUTCFullYear(), day.getUTCMonth() + 1, day.getUTCDate(), EVE_HOUR);
}

const STAGES = [
  { bit: 1, due: (a: { starts_at: number }) => eveReminderAt(a.starts_at) },
  { bit: 2, due: (a: { starts_at: number }) => a.starts_at - SOON_MS },
] as const;

/** Rappels à sauter dès l'annonce : sans alerte, ou trop proches de l'annonce elle-même. */
function skippedAtCreation(startsAt: number, notify: boolean, now: number): number {
  if (!notify) return 3;
  return STAGES.reduce((bits, s) => (s.due({ starts_at: startsAt }) <= now + TOO_CLOSE_MS ? bits | s.bit : bits), 0);
}

type Kind = 'new' | 'eve' | 'soon';

/** Notification d'une sortie annoncée (à l'annonce, la veille, une heure avant). */
export function announcementPush(a: AnnouncementRow, kind: Kind, site: string, now: number): PushMessage {
  const info = announcementInfo(a);
  const sport = SPORT_INFO[info.sport];
  const who = info.athleteName;
  const route = `« ${info.routeName} »`;
  const when = fmtWhen(info.startsAt, now);
  const note = info.note ? ` ${info.note}` : '';
  const text: Record<Kind, { title: string; body: string }> = {
    new: { title: `📅 SORTIE PRÉVUE`, body: `${sport.emoji} ${who} : sortie ${sport.label.toLowerCase()} sur ${route}, ${when}.${note}` },
    eve: { title: `🔔 C'EST DEMAIN`, body: `${sport.emoji} ${who} part ${when} sur ${route}. Le direct commencera au départ.${note}` },
    soon: { title: `⏰ DÉPART DANS 1 H`, body: `${sport.emoji} ${who} part ${when} sur ${route} : soyez prêts pour le direct !` },
  };
  return {
    kind: 'announce',
    ...text[kind],
    url: athletePath(info.athleteId, info.athleteSlug),
    athleteId: info.athleteId,
    createdAt: now,
    // Utile jusqu'au départ (et un peu après) ; au moins 10 min.
    ttl: Math.max(600, Math.round((info.startsAt + GRACE_MS - now) / 1000)),
    urgency: kind === 'new' ? 'normal' : 'high',
    site,
  };
}

/** Annonces dont un rappel reste à traiter. */
async function pendingReminders(env: Env, now: number): Promise<AnnouncementRow[]> {
  const { results } = await env.DB.prepare(`${SELECT} WHERE a.notify = 1 AND a.reminded < 3 AND a.starts_at > ? AND ${NOT_STARTED} ORDER BY a.starts_at LIMIT 200`)
    .bind(now - GRACE_MS)
    .all<AnnouncementRow>();
  return results;
}

/** Prochain rappel à envoyer (ms), ou null s'il n'y en a plus. */
export async function nextReminderAt(env: Env, now = Date.now()): Promise<number | null> {
  let next: number | null = null;
  for (const a of await pendingReminders(env, now)) {
    for (const s of STAGES) if (!(a.reminded & s.bit)) next = Math.min(next ?? Infinity, s.due(a));
  }
  return next;
}

/**
 * Rappels arrivés à échéance : les notifications à envoyer (chacune notée comme faite) et l'heure du
 * suivant. Un rappel trop en retard (alarme manquée) est noté sans être envoyé.
 */
export async function collectDueReminders(env: Env, now = Date.now()): Promise<{ messages: PushMessage[]; next: number | null }> {
  const messages: PushMessage[] = [];
  let next: number | null = null;
  const site = env.PUBLIC_URL ?? '';
  for (const a of await pendingReminders(env, now)) {
    let bits = a.reminded;
    for (const s of STAGES) {
      if (bits & s.bit) continue;
      const due = s.due(a);
      if (due > now) {
        next = Math.min(next ?? Infinity, due);
        continue;
      }
      bits |= s.bit;
      // Rappel le plus récent seulement (la veille n'a plus de sens une heure avant le départ).
      const later = STAGES.some((o) => o.bit > s.bit && !(a.reminded & o.bit) && o.due(a) <= now);
      if (now - due < STALE_MS && !later) messages.push(announcementPush(a, s.bit === 1 ? 'eve' : 'soon', site, now));
    }
    if (bits !== a.reminded) await env.DB.prepare('UPDATE announcements SET reminded = ? WHERE id = ?').bind(bits, a.id).run();
  }
  return { messages, next };
}

// ---------- Création et suppression ----------

export interface AnnouncementInput {
  startsAt: number;
  note?: string;
  notify?: boolean;
}

export async function createAnnouncement(env: Env, athlete: AthleteRow, route: RouteRow, input: AnnouncementInput, now = Date.now()): Promise<AnnouncementRow> {
  if (input.startsAt < now + MIN_LEAD_MS) fail(400, 'Choisissez une heure de départ à venir (dans 5 minutes au moins).');
  if (input.startsAt > now + MAX_LEAD_MS) fail(400, 'Une sortie s’annonce 60 jours à l’avance au plus.');
  const upcoming = await listUpcoming(env, { athleteId: athlete.id, limit: MAX_UPCOMING_PER_ATHLETE + 1 }, now);
  if (upcoming.length >= MAX_UPCOMING_PER_ATHLETE) fail(409, `Déjà ${MAX_UPCOMING_PER_ATHLETE} sorties annoncées pour ${athlete.name} : supprimez-en une.`);
  const id = newId('an');
  const notify = input.notify ?? true;
  await env.DB.prepare('INSERT INTO announcements (id, athlete_id, route_id, starts_at, note, notify, reminded, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(
      id,
      athlete.id || MAIN_ATHLETE,
      route.id,
      Math.round(input.startsAt),
      cleanText(input.note ?? '').slice(0, 140),
      notify ? 1 : 0,
      skippedAtCreation(input.startsAt, notify, now),
      now,
    )
    .run();
  return (await getAnnouncement(env, id))!;
}

/** Annonce une sortie : enregistrée, abonnés prévenus (si voulu), rappels programmés. */
export async function announce(env: Env, athlete: AthleteRow, route: RouteRow, input: AnnouncementInput, site: string, now = Date.now()): Promise<AnnouncementRow> {
  const a = await createAnnouncement(env, athlete, route, input, now);
  if (a.notify === 1) {
    try {
      await queuePush(env, announcementPush(a, 'new', site, now));
    } catch (e) {
      console.error('Alerte de la sortie annoncée impossible', e);
    }
  }
  await planAnnouncementReminders(env);
  return a;
}

/** Retire une annonce (et ses rappels). */
export async function deleteAnnouncement(env: Env, id: string): Promise<void> {
  await env.DB.prepare('DELETE FROM announcements WHERE id = ?').bind(id).run();
  await planAnnouncementReminders(env);
}
