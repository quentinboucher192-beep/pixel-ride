// Notifications programmées (admin → ALERTES) : un message envoyé aux abonnés toutes les X minutes,
// heures, jours ou semaines, à partir d'une date, éventuellement jusqu'à une autre. Le PushHub les
// envoie à l'heure, comme les rappels des sorties annoncées.
import type { Env } from '../env';
import { getAthlete } from './athletes';
import { athletePath, planPushTimers, type PushMessage } from './push';
import { cleanText, fail, newId } from './util';

/** Intervalle le plus court (pour ne pas inonder les amis) et le plus long. */
export const MIN_EVERY_MIN = 15;
export const MAX_EVERY_MIN = 365 * 1440;
export const MAX_SCHEDULES = 20;
/** Première notification au plus tard dans un an. */
const MAX_LEAD_MS = 366 * 86_400_000;
/** Envoi manqué depuis plus longtemps (alarme en retard) : sauté plutôt qu'envoyé en retard. */
const STALE_MS = 15 * 60_000;

interface ScheduleRow {
  id: string;
  athlete_id: string | null;
  athlete_name?: string | null;
  athlete_slug?: string | null;
  title: string;
  body: string;
  every_min: number;
  next_at: number;
  until_at: number | null;
  enabled: number;
  last_at: number | null;
  sent_count: number;
  created_at: number;
}

export interface PushSchedule {
  id: string;
  /** null : tous les abonnés. */
  athleteId: string | null;
  athleteName: string | null;
  title: string;
  body: string;
  everyMin: number;
  /** Prochain envoi (ms) ; null si la programmation est finie. */
  nextAt: number | null;
  untilAt: number | null;
  enabled: boolean;
  lastAt: number | null;
  sentCount: number;
  createdAt: number;
}

export interface ScheduleInput {
  athleteId?: string | null;
  title?: string;
  body: string;
  everyMin: number;
  firstAt: number;
  untilAt?: number | null;
}

const SELECT = 'SELECT p.*, a.name AS athlete_name, a.slug AS athlete_slug FROM push_schedules p LEFT JOIN athletes a ON a.id = p.athlete_id';

function info(r: ScheduleRow): PushSchedule {
  const over = r.until_at != null && r.next_at > r.until_at;
  return {
    id: r.id,
    athleteId: r.athlete_id,
    athleteName: r.athlete_id ? (r.athlete_name ?? null) : null,
    title: r.title,
    body: r.body,
    everyMin: r.every_min,
    nextAt: over ? null : r.next_at,
    untilAt: r.until_at,
    enabled: r.enabled === 1 && !over,
    lastAt: r.last_at,
    sentCount: r.sent_count,
    createdAt: r.created_at,
  };
}

export async function listSchedules(env: Env): Promise<PushSchedule[]> {
  const { results } = await env.DB.prepare(`${SELECT} ORDER BY p.enabled DESC, p.next_at`).all<ScheduleRow>();
  return results.map(info);
}

/** Première échéance strictement après `now` (les envois manqués sont sautés). */
export function nextOccurrence(nextAt: number, everyMin: number, now: number): number {
  if (nextAt > now) return nextAt;
  const step = everyMin * 60_000;
  return nextAt + (Math.floor((now - nextAt) / step) + 1) * step;
}

export async function createSchedule(env: Env, input: ScheduleInput, now = Date.now()): Promise<PushSchedule> {
  const body = cleanText(input.body);
  if (!body) fail(400, 'Écrivez le message de la notification.');
  const every = Math.round(input.everyMin);
  if (!(every >= MIN_EVERY_MIN)) fail(400, `Une notification toutes les ${MIN_EVERY_MIN} minutes au plus souvent.`);
  if (every > MAX_EVERY_MIN) fail(400, 'Intervalle trop long (un an au plus).');
  if (input.firstAt < now - 5 * 60_000) fail(400, 'Choisissez une date de premier envoi à venir.');
  if (input.firstAt > now + MAX_LEAD_MS) fail(400, 'Premier envoi dans un an au plus.');
  const first = Math.max(Math.round(input.firstAt), now);
  if (input.untilAt != null && input.untilAt < first) fail(400, 'La date de fin doit suivre le premier envoi.');
  let athleteId: string | null = null;
  if (input.athleteId) {
    const a = await getAthlete(env, input.athleteId);
    if (!a) fail(404, 'Personne introuvable.');
    athleteId = a.id;
  }
  const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM push_schedules').first<{ n: number }>();
  if ((count?.n ?? 0) >= MAX_SCHEDULES) fail(409, `${MAX_SCHEDULES} notifications programmées au plus : supprimez-en une.`);
  const id = newId('ps');
  const title = cleanText(input.title ?? '').slice(0, 60);
  await env.DB.prepare(
    'INSERT INTO push_schedules (id, athlete_id, title, body, every_min, next_at, until_at, enabled, sent_count, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?)',
  )
    .bind(id, athleteId, title, body.slice(0, 140), every, first, input.untilAt ?? null, now)
    .run();
  await planPushTimers(env);
  return info((await env.DB.prepare(`${SELECT} WHERE p.id = ?`).bind(id).first<ScheduleRow>())!);
}

/** Pause ou reprise ; à la reprise, le prochain envoi est la prochaine échéance à venir. */
export async function setScheduleEnabled(env: Env, id: string, enabled: boolean, now = Date.now()): Promise<void> {
  const row = await env.DB.prepare('SELECT * FROM push_schedules WHERE id = ?').bind(id).first<ScheduleRow>();
  if (!row) fail(404, 'Notification programmée introuvable.');
  const next = enabled ? nextOccurrence(row.next_at, row.every_min, now) : row.next_at;
  await env.DB.prepare('UPDATE push_schedules SET enabled = ?, next_at = ? WHERE id = ?')
    .bind(enabled ? 1 : 0, next, id)
    .run();
  await planPushTimers(env);
}

export async function deleteSchedule(env: Env, id: string): Promise<void> {
  const res = await env.DB.prepare('DELETE FROM push_schedules WHERE id = ?').bind(id).run();
  if (!res.meta.changes) fail(404, 'Notification programmée introuvable.');
  await planPushTimers(env);
}

/** Prochain envoi programmé, toutes programmations confondues (null : aucun). */
export async function nextScheduleAt(env: Env): Promise<number | null> {
  const row = await env.DB.prepare('SELECT MIN(next_at) AS t FROM push_schedules WHERE enabled = 1 AND (until_at IS NULL OR next_at <= until_at)').first<{ t: number | null }>();
  return row?.t ?? null;
}

function scheduledPush(r: ScheduleRow, site: string, now: number): PushMessage {
  return {
    kind: 'scheduled',
    title: r.title || (r.athlete_id && r.athlete_name ? `${r.athlete_name} 📣` : 'Que des watts 📣'),
    body: r.body,
    url: r.athlete_id ? athletePath(r.athlete_id, r.athlete_slug) : '/',
    athleteId: r.athlete_id ?? undefined,
    createdAt: now,
    // Inutile après l'échéance suivante (et au plus 12 h).
    ttl: Math.min(r.every_min * 60, 12 * 3600),
    urgency: 'normal',
    site,
  };
}

/** Envois arrivés à échéance (chacun avancé à sa prochaine date) et heure du suivant. */
export async function collectDueSchedules(env: Env, now = Date.now()): Promise<{ messages: PushMessage[]; next: number | null }> {
  const site = env.PUBLIC_URL ?? '';
  const { results } = await env.DB.prepare(`${SELECT} WHERE p.enabled = 1 AND p.next_at <= ?`).bind(now).all<ScheduleRow>();
  const messages: PushMessage[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (const r of results) {
    const inWindow = r.until_at == null || r.next_at <= r.until_at;
    const fresh = now - r.next_at < STALE_MS;
    if (inWindow && fresh) messages.push(scheduledPush(r, site, now));
    const next = nextOccurrence(r.next_at, r.every_min, now);
    const sent = inWindow && fresh ? 1 : 0;
    stmts.push(
      env.DB.prepare('UPDATE push_schedules SET next_at = ?, last_at = CASE WHEN ? = 1 THEN ? ELSE last_at END, sent_count = sent_count + ? WHERE id = ?').bind(
        next,
        sent,
        now,
        sent,
        r.id,
      ),
    );
  }
  if (stmts.length) await env.DB.batch(stmts);
  return { messages, next: await nextScheduleAt(env) };
}
