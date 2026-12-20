import {
  asSport,
  DEFAULT_SETTINGS,
  decodeProfile,
  difficultyStars,
  type ChatMessage,
  type MessageMedia,
  type Checkpoint,
  type CheckpointKind,
  type CompactProfile,
  type RouteProfile,
  type Segment,
  type SegmentKind,
  type SessionInfo,
  type SessionStatus,
  type SessionSummary,
  type Settings,
  type Sport,
} from '@pixel-ride/shared';
import type { Env } from '../env';

export interface RouteRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  color: string;
  distance_m: number;
  gain_m: number;
  loss_m: number;
  min_ele: number;
  max_ele: number;
  bbox: string;
  gpx_key: string;
  profile_key: string;
  mini: string;
  /** 'bike' | 'trail' | 'hike' (migration 0006). */
  sport?: string;
  created_at: number;
  updated_at: number;
}

export interface RouteSummary {
  id: string;
  slug: string;
  name: string;
  description: string;
  color: string;
  distanceM: number;
  gainM: number;
  lossM: number;
  minEle: number;
  maxEle: number;
  stars: number;
  bbox: [number, number, number, number];
  /** 64 altitudes régulièrement espacées (mini-profil des cartes). */
  mini: number[];
  sport: Sport;
  updatedAt: number;
}

function parseMini(raw: string | null | undefined): number[] {
  try {
    const v = JSON.parse(raw ?? '[]');
    return Array.isArray(v) ? v.filter((x) => typeof x === 'number') : [];
  } catch {
    return [];
  }
}

export function routeSummary(r: RouteRow): RouteSummary {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    color: r.color,
    distanceM: Math.round(r.distance_m),
    gainM: Math.round(r.gain_m),
    lossM: Math.round(r.loss_m),
    minEle: Math.round(r.min_ele),
    maxEle: Math.round(r.max_ele),
    stars: difficultyStars(r.distance_m, r.gain_m),
    bbox: JSON.parse(r.bbox),
    mini: parseMini(r.mini),
    sport: asSport(r.sport),
    updatedAt: r.updated_at,
  };
}

export async function listRoutes(env: Env): Promise<RouteRow[]> {
  const { results } = await env.DB.prepare('SELECT * FROM routes ORDER BY name COLLATE NOCASE').all<RouteRow>();
  return results;
}

/** Replays par parcours (sorties terminées) : vraies sorties et simulations. */
export async function replayCounts(env: Env): Promise<Map<string, { rides: number; sims: number }>> {
  const { results } = await env.DB.prepare(
    `SELECT route_id,
       SUM(CASE WHEN sim_factor IS NULL THEN 1 ELSE 0 END) AS rides,
       SUM(CASE WHEN sim_factor IS NULL THEN 0 ELSE 1 END) AS sims
     FROM sessions WHERE status = 'finished' GROUP BY route_id`,
  ).all<{ route_id: string; rides: number; sims: number }>();
  return new Map(results.map((r) => [r.route_id, { rides: Number(r.rides) || 0, sims: Number(r.sims) || 0 }]));
}

export async function getRoute(env: Env, idOrSlug: string): Promise<RouteRow | null> {
  return env.DB.prepare('SELECT * FROM routes WHERE id = ?1 OR slug = ?1').bind(idOrSlug).first<RouteRow>();
}

interface CheckpointRow {
  id: string;
  route_id: string;
  name: string;
  kind: string;
  lat: number;
  lon: number;
  dist_m: number;
  note: string;
}

export async function listCheckpoints(env: Env, routeId: string): Promise<Checkpoint[]> {
  const { results } = await env.DB.prepare('SELECT * FROM checkpoints WHERE route_id = ? ORDER BY dist_m')
    .bind(routeId)
    .all<CheckpointRow>();
  return results.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind as CheckpointKind,
    lat: r.lat,
    lon: r.lon,
    distM: Math.round(r.dist_m),
    note: r.note,
  }));
}

interface SegmentRow {
  id: string;
  route_id: string;
  name: string;
  kind: string;
  color: string;
  start_m: number;
  end_m: number;
  gain_m: number;
  avg_grade: number;
  max_grade: number;
}

export async function listSegments(env: Env, routeId: string): Promise<Segment[]> {
  const { results } = await env.DB.prepare('SELECT * FROM segments WHERE route_id = ? ORDER BY start_m')
    .bind(routeId)
    .all<SegmentRow>();
  return results.map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind as SegmentKind,
    color: r.color,
    startM: Math.round(r.start_m),
    endM: Math.round(r.end_m),
    gainM: Math.round(r.gain_m),
    avgGrade: Math.round(r.avg_grade * 10) / 10,
    maxGrade: Math.round(r.max_grade * 10) / 10,
  }));
}

export interface SessionRow {
  id: string;
  route_id: string;
  status: SessionStatus;
  share_token: string;
  started_at: number;
  ended_at: number | null;
  summary_json: string | null;
  track_key: string | null;
  sim_factor: number | null;
  /** Envoi sur Strava (migration 0004). */
  strava_status?: string | null;
  strava_activity_id?: string | null;
  strava_error?: string | null;
  sport?: string;
  /** Personne suivie (migration 0007). */
  athlete_id: string;
  route_slug: string;
  route_name: string;
  athlete_slug: string | null;
  athlete_name: string | null;
  athlete_color: string | null;
  athlete_mass_kg: number | null;
}

const SESSION_SELECT =
  'SELECT s.*, r.slug AS route_slug, r.name AS route_name, a.slug AS athlete_slug, a.name AS athlete_name, a.color AS athlete_color, a.mass_kg AS athlete_mass_kg ' +
  'FROM sessions s JOIN routes r ON r.id = s.route_id LEFT JOIN athletes a ON a.id = s.athlete_id';

export function sessionInfo(s: SessionRow): SessionInfo {
  return {
    id: s.id,
    routeId: s.route_id,
    routeSlug: s.route_slug,
    routeName: s.route_name,
    status: s.status,
    startedAt: s.started_at,
    endedAt: s.ended_at,
    simFactor: s.sim_factor ?? null,
    sport: asSport(s.sport),
    athleteId: s.athlete_id,
    athleteSlug: s.athlete_slug ?? '',
    athleteName: s.athlete_name ?? '',
    athleteColor: s.athlete_color ?? '#ffcc33',
  };
}

export function sessionSummary(s: SessionRow): SessionSummary | null {
  if (!s.summary_json) return null;
  try {
    return JSON.parse(s.summary_json) as SessionSummary;
  } catch {
    return null;
  }
}

export async function getSession(env: Env, id: string): Promise<SessionRow | null> {
  return env.DB.prepare(`${SESSION_SELECT} WHERE s.id = ?`).bind(id).first<SessionRow>();
}

/** Sortie en cours (vraie ou simulée) d'une personne : une seule à la fois par personne. */
export async function getActiveSession(env: Env, athleteId: string): Promise<SessionRow | null> {
  return env.DB.prepare(`${SESSION_SELECT} WHERE s.status IN ('live', 'paused') AND s.athlete_id = ? ORDER BY s.started_at DESC LIMIT 1`)
    .bind(athleteId)
    .first<SessionRow>();
}

/** Toutes les sorties en cours (plusieurs personnes à la fois), les vraies d'abord, les plus récentes ensuite. */
export async function listOpenSessions(env: Env): Promise<SessionRow[]> {
  const { results } = await env.DB.prepare(
    `${SESSION_SELECT} WHERE s.status IN ('live', 'paused') ORDER BY CASE WHEN s.sim_factor IS NULL THEN 0 ELSE 1 END, s.started_at DESC LIMIT 50`,
  ).all<SessionRow>();
  return results;
}

export async function getLastFinishedSession(env: Env, sim = false, athleteId?: string): Promise<SessionRow | null> {
  const who = athleteId ? ' AND s.athlete_id = ?' : '';
  const q = env.DB.prepare(`${SESSION_SELECT} WHERE s.status = 'finished' AND s.sim_factor IS ${sim ? 'NOT NULL' : 'NULL'}${who} ORDER BY s.ended_at DESC LIMIT 1`);
  return (athleteId ? q.bind(athleteId) : q).first<SessionRow>();
}

export async function listSessions(env: Env, filter: { routeId?: string; athleteId?: string } = {}): Promise<SessionRow[]> {
  const where: string[] = [];
  const args: string[] = [];
  if (filter.routeId) {
    where.push('s.route_id = ?');
    args.push(filter.routeId);
  }
  if (filter.athleteId) {
    where.push('s.athlete_id = ?');
    args.push(filter.athleteId);
  }
  const { results } = await env.DB.prepare(`${SESSION_SELECT}${where.length ? ` WHERE ${where.join(' AND ')}` : ''} ORDER BY s.started_at DESC LIMIT 200`)
    .bind(...args)
    .all<SessionRow>();
  return results;
}

export async function getSettings(env: Env): Promise<Settings> {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all<{ key: string; value: string }>();
  const s: Settings = { ...DEFAULT_SETTINGS, privacyZones: [...DEFAULT_SETTINGS.privacyZones] };
  for (const r of results) {
    if (r.key in s) {
      try {
        (s as unknown as Record<string, unknown>)[r.key] = JSON.parse(r.value);
      } catch {
        /* valeur ignorée */
      }
    }
  }
  return s;
}

export async function saveSettings(env: Env, s: Settings): Promise<void> {
  const stmt = env.DB.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
  );
  await env.DB.batch(Object.entries(s).map(([k, v]) => stmt.bind(k, JSON.stringify(v))));
}

interface MessageRow {
  id: string;
  session_id: string;
  author: string;
  text: string;
  from_rider: number;
  created_at: number;
  delivered_at: number | null;
  hidden: number;
  ip_hash: string;
  media: string | null;
  visible_at: number | null;
}

export function messageFromRow(r: MessageRow): ChatMessage {
  const m: ChatMessage = {
    id: r.id,
    author: r.author,
    text: r.text,
    fromRider: !!r.from_rider,
    createdAt: r.created_at,
    deliveredAt: r.delivered_at,
  };
  if (r.media) m.media = JSON.parse(r.media) as MessageMedia;
  return m;
}

/** Messages vus par les spectateurs (une photo n'apparaît qu'après le différé de diffusion). */
export async function recentMessages(env: Env, sessionId: string, limit = 50, now = Date.now()): Promise<ChatMessage[]> {
  const { results } = await env.DB.prepare(
    'SELECT * FROM messages WHERE session_id = ? AND hidden = 0 AND (visible_at IS NULL OR visible_at <= ?) ORDER BY created_at DESC LIMIT ?',
  )
    .bind(sessionId, now, limit)
    .all<MessageRow>();
  return results.reverse().map(messageFromRow);
}

/** Photos et vidéos d'une sortie, dans l'ordre des prises de vue (l'admin voit aussi celles en attente). */
export async function sessionMedia(env: Env, sessionId: string, admin: boolean, now = Date.now()): Promise<ChatMessage[]> {
  const { results } = await env.DB.prepare(
    `SELECT * FROM messages WHERE session_id = ? AND media IS NOT NULL ${admin ? '' : 'AND hidden = 0 AND (visible_at IS NULL OR visible_at <= ?)'} ORDER BY created_at LIMIT 200`,
  )
    .bind(...(admin ? [sessionId] : [sessionId, now]))
    .all<MessageRow>();
  return results.map(messageFromRow).sort((a, b) => a.media!.t - b.media!.t);
}

/** Message avec fichier (photo, vidéo) d'une sortie, pour servir le fichier. */
export async function mediaMessage(env: Env, sessionId: string, id: string): Promise<(ChatMessage & { hidden: boolean; visibleAt: number | null }) | null> {
  const r = await env.DB.prepare('SELECT * FROM messages WHERE id = ? AND session_id = ? AND media IS NOT NULL').bind(id, sessionId).first<MessageRow>();
  return r ? { ...messageFromRow(r), hidden: !!r.hidden, visibleAt: r.visible_at } : null;
}

export async function undeliveredMessages(env: Env, sessionId: string): Promise<ChatMessage[]> {
  const { results } = await env.DB.prepare(
    'SELECT * FROM messages WHERE session_id = ? AND hidden = 0 AND from_rider = 0 AND delivered_at IS NULL ORDER BY created_at LIMIT 50',
  )
    .bind(sessionId)
    .all<MessageRow>();
  return results.map(messageFromRow);
}

export async function adminMessages(env: Env, sessionId?: string) {
  const q = sessionId
    ? env.DB.prepare('SELECT * FROM messages WHERE session_id = ? ORDER BY created_at DESC LIMIT 500').bind(sessionId)
    : env.DB.prepare('SELECT * FROM messages ORDER BY created_at DESC LIMIT 500');
  const { results } = await q.all<MessageRow>();
  return results.map((r) => ({ ...messageFromRow(r), sessionId: r.session_id, hidden: !!r.hidden, ipHash: r.ip_hash }));
}

export async function isBanned(env: Env, pseudo: string, ipHash: string): Promise<boolean> {
  const row = await env.DB.prepare(
    "SELECT 1 AS x FROM bans WHERE (kind = 'pseudo' AND value = ?) OR (kind = 'ip' AND value = ?) LIMIT 1",
  )
    .bind(pseudo.toLowerCase(), ipHash)
    .first();
  return !!row;
}

// ---------- Profils (R2, avec un petit cache mémoire) ----------

const profileCache = new Map<string, RouteProfile>();

export async function loadProfile(env: Env, key: string): Promise<RouteProfile> {
  const hit = profileCache.get(key);
  if (hit) return hit;
  const compact = await loadCompactProfile(env, key);
  const profile = decodeProfile(compact);
  if (profileCache.size > 20) profileCache.delete(profileCache.keys().next().value!);
  profileCache.set(key, profile);
  return profile;
}

export async function loadCompactProfile(env: Env, key: string): Promise<CompactProfile> {
  const obj = await env.BUCKET.get(key);
  if (!obj) throw new Error(`Profil introuvable : ${key}`);
  return obj.json<CompactProfile>();
}

export function forgetProfile(key: string) {
  profileCache.delete(key);
}
