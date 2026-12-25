// Notifications Web Push vers les téléphones et ordinateurs des amis abonnés sur le site :
// départ d'une sortie, arrivée, et messages envoyés à la main depuis l'appli ou l'admin.
// Chaque abonné suit tout le monde (athletes NULL) ou seulement certaines personnes, et chaque
// personne règle ses propres alertes (départ, arrivée, simulations).
//
// Les clés VAPID du serveur sont créées au premier besoin et rangées dans `settings`
// (clé privée chiffrée) : rien à configurer. L'envoi passe par le Durable Object PushHub,
// qui traite les abonnés par lots (limite de requêtes sortantes par appel du Worker).
import { asSport, fmtDuration, fmtKm, fmtMeters, SPORT_INFO } from '@pixel-ride/shared';
import type { Env } from '../env';
import { athleteKey, MAIN_ATHLETE, type AthleteRow } from './athletes';
import { sessionSummary, type SessionRow } from './db';
import { deleteKey, insertKey, readKey, seal, unseal, writeKey } from './stored';
import { cleanText, fail } from './util';
import { generateVapidKeys, isPushEndpoint, sendPush, vapidAuthorization, type SendOptions, type VapidKeys } from './webpush';

const KEY_VAPID = 'push.vapid';
const KEY_PREFS = (aid: string) => athleteKey(aid, 'push.prefs');

/** Abonnés au plus (tout le site) et par adresse IP. */
export const MAX_SUBSCRIPTIONS = 2000;
export const MAX_SUBSCRIPTIONS_PER_IP = 20;
/** Envois par lot (une alarme du PushHub). */
export const PUSH_BATCH = 40;
/** Abonnement oublié après autant d'échecs de suite. */
const MAX_FAILURES = 10;

export interface PushPrefs {
  /** Notification au départ d'une vraie sortie. */
  start: boolean;
  /** Notification à l'arrivée. */
  finish: boolean;
  /** Aussi pour les simulations (départ et arrivée). */
  sims: boolean;
}

export const DEFAULT_PUSH_PREFS: PushPrefs = { start: true, finish: true, sims: true };

export type PushKind = 'start' | 'finish' | 'manual' | 'test' | 'announce' | 'chat' | 'media' | 'repeat';

export interface PushMessage {
  kind: PushKind;
  title: string;
  body: string;
  /** Page ouverte en touchant la notification (chemin du site). */
  url: string;
  createdAt: number;
  ttl: number;
  urgency: SendOptions['urgency'];
  /** Adresse du site (identité VAPID). */
  site: string;
  /** Personne concernée : seuls ses abonnés (et ceux qui suivent tout le monde) sont prévenus. */
  athleteId?: string;
}

export interface PushStatus {
  subscribers: number;
  prefs: PushPrefs;
}

interface StoredVapid {
  publicKey: string;
  /** Clé privée (JWK) chiffrée. */
  privateKey: string;
}

// ---------- Clés VAPID ----------

export async function vapidKeys(env: Env): Promise<VapidKeys> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let stored = await readKey<StoredVapid>(env, KEY_VAPID);
    if (!stored) {
      const k = await generateVapidKeys();
      const candidate: StoredVapid = { publicKey: k.publicKey, privateKey: await seal(env, JSON.stringify(k.privateJwk)) };
      // Deux créations en même temps : la première rangée gagne.
      stored = (await insertKey(env, KEY_VAPID, candidate)) ? candidate : await readKey<StoredVapid>(env, KEY_VAPID);
      if (!stored) continue;
    }
    const jwk = await unseal(env, stored.privateKey);
    if (jwk) return { publicKey: stored.publicKey, privateJwk: JSON.parse(jwk) as JsonWebKey };
    // Secret du serveur changé : nouvelles clés, et les anciens abonnements ne valent plus rien.
    await deleteKey(env, KEY_VAPID);
    await env.DB.prepare('DELETE FROM push_subscriptions').run();
  }
  fail(503, 'Clés des notifications indisponibles.');
}

// ---------- Préférences ----------

export async function pushPrefs(env: Env, aid: string): Promise<PushPrefs> {
  return { ...DEFAULT_PUSH_PREFS, ...((await readKey<Partial<PushPrefs>>(env, KEY_PREFS(aid))) ?? {}) };
}

export async function savePushPrefs(env: Env, aid: string, patch: Partial<PushPrefs>): Promise<PushPrefs> {
  const prefs = { ...(await pushPrefs(env, aid)), ...patch };
  await writeKey(env, KEY_PREFS(aid), prefs);
  return prefs;
}

/** Abonnés qui suivent cette personne (tout le monde, ou elle parmi d'autres). */
const FOLLOWS = '(athletes IS NULL OR EXISTS (SELECT 1 FROM json_each(athletes) WHERE value = ?))';

/** Abonnés en tout, ou ceux qui suivent la personne `aid`. */
export async function subscriberCount(env: Env, aid?: string): Promise<number> {
  const row = aid
    ? await env.DB.prepare(`SELECT COUNT(*) AS n FROM push_subscriptions WHERE ${FOLLOWS}`).bind(aid).first<{ n: number }>()
    : await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first<{ n: number }>();
  return row?.n ?? 0;
}

export async function pushStatus(env: Env, aid: string): Promise<PushStatus> {
  const [subscribers, prefs] = await Promise.all([subscriberCount(env, aid), pushPrefs(env, aid)]);
  return { subscribers, prefs };
}

// ---------- Abonnements ----------

export interface SubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

const unpad = (s: string) => s.replace(/=+$/, '');

/**
 * Abonne (ou met à jour) un navigateur. `athletes` : personnes suivies (null = tout le monde) ;
 * les identifiants inconnus sont ignorés.
 */
export async function addSubscription(
  env: Env,
  sub: SubscriptionInput,
  ipHash: string,
  athletes: string[] | null = null,
  now = Date.now(),
  device: string | null = null,
): Promise<void> {
  let follows: string | null = null;
  if (athletes) {
    const wanted = [...new Set(athletes)];
    const marks = wanted.map(() => '?').join(',');
    const { results } = await env.DB.prepare(`SELECT id FROM athletes WHERE id IN (${marks})`)
      .bind(...wanted)
      .all<{ id: string }>();
    if (!results.length) fail(400, 'Choisissez au moins une personne à suivre.');
    follows = JSON.stringify(results.map((r) => r.id).sort());
  }
  if (!isPushEndpoint(sub.endpoint)) fail(400, "Adresse d'abonnement refusée (service de notifications inconnu).");
  const existing = await env.DB.prepare('SELECT id FROM push_subscriptions WHERE endpoint = ?').bind(sub.endpoint).first<{ id: number }>();
  if (!existing) {
    const [all, mine] = await Promise.all([
      subscriberCount(env),
      env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions WHERE ip_hash = ?').bind(ipHash).first<{ n: number }>(),
    ]);
    if (all >= MAX_SUBSCRIPTIONS) fail(503, 'Trop d’abonnés aux alertes pour le moment.');
    if ((mine?.n ?? 0) >= MAX_SUBSCRIPTIONS_PER_IP) fail(429, 'Trop d’abonnements depuis cette connexion.');
  }
  await env.DB.prepare(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at, ip_hash, athletes, device) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, athletes = excluded.athletes, failures = 0,
       device = COALESCE(excluded.device, device)`,
  )
    .bind(sub.endpoint, unpad(sub.p256dh), unpad(sub.auth), now, ipHash, follows, device)
    .run();
}

export async function removeSubscription(env: Env, endpoint: string): Promise<boolean> {
  const res = await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
  return (res.meta.changes ?? 0) > 0;
}

/**
 * Libellé approximatif de l'appareil (« iPhone », « Android · Chrome », « Windows · Firefox ») tiré de
 * l'en-tête User-Agent à l'abonnement ; seul ce libellé est gardé. À défaut, le service de notifications.
 */
export function deviceLabel(ua: string | null | undefined, endpoint = ''): string {
  const u = ua ?? '';
  const os = /iPhone/.test(u)
    ? 'iPhone'
    : /iPad/.test(u)
      ? 'iPad'
      : /Android/.test(u)
        ? 'Android'
        : /Windows/.test(u)
          ? 'Windows'
          : /CrOS/.test(u)
            ? 'Chromebook'
            : /Macintosh|Mac OS X/.test(u)
              ? 'Mac'
              : /Linux/.test(u)
                ? 'Linux'
                : '';
  const browser = /EdgA?\//.test(u)
    ? 'Edge'
    : /SamsungBrowser\//.test(u)
      ? 'Samsung Internet'
      : /OPR\//.test(u)
        ? 'Opera'
        : /(Firefox|FxiOS)\//.test(u)
          ? 'Firefox'
          : /(Chrome|CriOS)\//.test(u)
            ? 'Chrome'
            : /Safari\//.test(u)
              ? 'Safari'
              : '';
  const label = [os, browser].filter(Boolean).join(' · ');
  if (label) return label;
  let host = '';
  try {
    host = new URL(endpoint).hostname;
  } catch {
    // adresse illisible : libellé générique
  }
  if (host.endsWith('push.apple.com')) return 'Apple (iPhone, iPad ou Mac)';
  if (host.endsWith('googleapis.com')) return 'Chrome ou Android';
  if (host.endsWith('mozilla.com')) return 'Firefox';
  if (host.endsWith('windows.com')) return 'Edge (Windows)';
  return 'Navigateur';
}

/** Alertes reçues par un appareil (réglées dans l'admin) ; les messages du chat sont à demander. */
export interface DevicePrefs {
  start: boolean;
  finish: boolean;
  chat: boolean;
  /** Photos et vidéos postées pendant la sortie. */
  media: boolean;
}

export const DEFAULT_DEVICE_PREFS: DevicePrefs = { start: true, finish: true, chat: false, media: true };

/** Condition SQL : appareils qui veulent ce type d'alerte (les autres types partent à tous). */
const KIND_FILTER: Partial<Record<PushKind, string>> = {
  start: "(prefs IS NULL OR json_extract(prefs, '$.start') = 1)",
  finish: "(prefs IS NULL OR json_extract(prefs, '$.finish') = 1)",
  chat: "json_extract(prefs, '$.chat') = 1",
  media: "(prefs IS NULL OR COALESCE(json_extract(prefs, '$.media'), 1) = 1)",
};

/** Abonné vu par l'admin (sans l'adresse ni les clés du navigateur). */
export interface SubscriberInfo {
  id: number;
  device: string;
  /** Personnes suivies (null : tout le monde). */
  follows: { id: string; name: string }[] | null;
  createdAt: number;
  /** Dernière notification bien remise au service du navigateur. */
  lastOkAt: number | null;
  /** Échecs de suite (oublié à 10). */
  failures: number;
  prefs: DevicePrefs;
  /** Message répété pendant une sortie ou une simulation : toutes les `repeatMin` minutes (null : aucun). */
  repeatMin: number | null;
  repeatText: string | null;
  /** Dernier refus du service de notifications (code et motif), effacé au prochain envoi réussi. */
  lastError: string | null;
}

export async function listSubscribers(env: Env): Promise<SubscriberInfo[]> {
  const [{ results }, people] = await Promise.all([
    env.DB.prepare(
      'SELECT id, endpoint, device, athletes, created_at, last_ok_at, failures, prefs, repeat_min, repeat_text, last_error FROM push_subscriptions ORDER BY created_at DESC, id DESC LIMIT ?',
    )
      .bind(MAX_SUBSCRIPTIONS)
      .all<{
        id: number;
        endpoint: string;
        device: string | null;
        athletes: string | null;
        created_at: number;
        last_ok_at: number | null;
        failures: number;
        prefs: string | null;
        repeat_min: number | null;
        repeat_text: string | null;
        last_error: string | null;
      }>(),
    env.DB.prepare('SELECT id, name FROM athletes').all<{ id: string; name: string }>(),
  ]);
  const names = new Map(people.results.map((a) => [a.id, a.name]));
  return results.map((r) => {
    let ids: string[] | null = null;
    try {
      ids = r.athletes ? (JSON.parse(r.athletes) as string[]) : null;
    } catch {
      ids = null;
    }
    return {
      id: r.id,
      device: r.device || deviceLabel(null, r.endpoint),
      follows: ids ? ids.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id)! })) : null,
      createdAt: r.created_at,
      lastOkAt: r.last_ok_at,
      failures: r.failures,
      prefs: devicePrefs(r.prefs),
      repeatMin: r.repeat_min,
      repeatText: r.repeat_text,
      lastError: r.last_error,
    };
  });
}

function devicePrefs(json: string | null): DevicePrefs {
  try {
    return { ...DEFAULT_DEVICE_PREFS, ...(json ? (JSON.parse(json) as Partial<DevicePrefs>) : {}) };
  } catch {
    return { ...DEFAULT_DEVICE_PREFS };
  }
}

/** Réglages d'un appareil : alertes reçues, message répété (durée et texte ; null ou texte vide : aucun). */
export async function saveSubscriberSettings(
  env: Env,
  id: number,
  input: { prefs?: Partial<DevicePrefs>; repeatMin?: number | null; repeatText?: string | null },
): Promise<void> {
  const row = await env.DB.prepare('SELECT prefs, repeat_min, repeat_text FROM push_subscriptions WHERE id = ?')
    .bind(id)
    .first<{ prefs: string | null; repeat_min: number | null; repeat_text: string | null }>();
  if (!row) fail(404, 'Abonné introuvable.');
  const prefs = input.prefs ? JSON.stringify({ ...devicePrefs(row.prefs), ...input.prefs }) : row.prefs;
  const text = input.repeatText !== undefined ? cleanText(input.repeatText ?? '').slice(0, 140) || null : row.repeat_text;
  const every = input.repeatMin !== undefined ? input.repeatMin : row.repeat_min;
  if (every != null && !text) fail(400, 'Écrivez le message à répéter (ou videz la durée).');
  await env.DB.prepare('UPDATE push_subscriptions SET prefs = ?, repeat_min = ?, repeat_text = ? WHERE id = ?')
    .bind(prefs, text ? every : null, every != null ? text : null, id)
    .run();
  await planPushTimers(env);
}

export async function subscriberEndpoint(env: Env, id: number): Promise<string | null> {
  const row = await env.DB.prepare('SELECT endpoint FROM push_subscriptions WHERE id = ?').bind(id).first<{ endpoint: string }>();
  return row?.endpoint ?? null;
}

export async function removeSubscriberById(env: Env, id: number): Promise<boolean> {
  const res = await env.DB.prepare('DELETE FROM push_subscriptions WHERE id = ?').bind(id).run();
  return (res.meta.changes ?? 0) > 0;
}

// ---------- Envoi ----------

interface SubRow {
  id: number;
  endpoint: string;
  p256dh: string;
  auth: string;
}

export interface BatchResult {
  lastId: number;
  done: boolean;
  sent: number;
  gone: number;
  failed: number;
  /** Motif du premier refus (code HTTP et raison du service). */
  reason?: string;
}

function payloadOf(msg: PushMessage): string {
  return JSON.stringify({ title: msg.title, body: msg.body, url: msg.url, tag: msg.kind, t: msg.createdAt });
}

/** Envoie `msg` aux abonnés d'identifiant > `afterId` (au plus `limit`) qui suivent sa personne. */
export async function sendBatch(env: Env, msg: PushMessage, afterId: number, limit = PUSH_BATCH, only?: string): Promise<BatchResult> {
  const kind = KIND_FILTER[msg.kind] ? ` AND ${KIND_FILTER[msg.kind]}` : '';
  const q = only
    ? env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ?').bind(only)
    : msg.athleteId
      ? env.DB.prepare(`SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE id > ? AND ${FOLLOWS}${kind} ORDER BY id LIMIT ?`).bind(afterId, msg.athleteId, limit)
      : env.DB.prepare(`SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE id > ?${kind} ORDER BY id LIMIT ?`).bind(afterId, limit);
  const { results } = await q.all<SubRow>();
  if (!results.length) return { lastId: afterId, done: true, sent: 0, gone: 0, failed: 0 };

  const keys = await vapidKeys(env);
  const payload = payloadOf(msg);
  const opts: SendOptions = { ttl: msg.ttl, urgency: msg.urgency, topic: msg.kind };
  const authFor = (endpoint: string) => cachedAuthorization(endpoint, keys, msg.site || 'https://localhost');

  const results2 = await Promise.all(
    results.map(async (s) => {
      try {
        return await sendPush(s, payload, await authFor(s.endpoint), opts);
      } catch (e) {
        return { status: 0, reason: e instanceof Error ? e.message.slice(0, 80) : 'clé du navigateur illisible' };
      }
    }),
  );
  const statuses = results2.map((r) => r.status);

  const now = Date.now();
  const ok: number[] = [];
  const gone: number[] = [];
  const failed: number[] = [];
  results.forEach((s, i) => {
    const st = statuses[i];
    if (st >= 200 && st < 300) ok.push(s.id);
    else if (st === 404 || st === 410)
      gone.push(s.id); // abonnement expiré ou retiré par le navigateur
    else failed.push(s.id);
  });
  const stmts: D1PreparedStatement[] = [];
  const list = (ids: number[]) => ids.join(',');
  if (ok.length) stmts.push(env.DB.prepare(`UPDATE push_subscriptions SET last_ok_at = ?, failures = 0, last_error = NULL WHERE id IN (${list(ok)})`).bind(now));
  if (gone.length) stmts.push(env.DB.prepare(`DELETE FROM push_subscriptions WHERE id IN (${list(gone)})`));
  if (failed.length) {
    results.forEach((s, i) => {
      if (!failed.includes(s.id)) return;
      const r = results2[i];
      console.warn(`Notification refusée (${new URL(s.endpoint).host}) : ${r.status} ${r.reason}`);
      stmts.push(env.DB.prepare('UPDATE push_subscriptions SET last_error = ? WHERE id = ?').bind(`${r.status || 'réseau'}${r.reason ? ` ${r.reason}` : ''}`.slice(0, 160), s.id));
    });
    stmts.push(env.DB.prepare(`UPDATE push_subscriptions SET failures = failures + 1 WHERE id IN (${list(failed)})`));
    stmts.push(env.DB.prepare('DELETE FROM push_subscriptions WHERE failures >= ?').bind(MAX_FAILURES));
  }
  if (stmts.length) await env.DB.batch(stmts);
  const firstFail = results.findIndex((s) => failed.includes(s.id));
  const reason = firstFail >= 0 ? `${statuses[firstFail] || 'réseau'} ${results2[firstFail].reason}`.trim() : undefined;
  return { lastId: results[results.length - 1].id, done: only != null || results.length < limit, sent: ok.length, gone: gone.length, failed: failed.length, reason };
}

// Jeton VAPID gardé 50 min par service (Apple refuse un jeton renouvelé trop souvent) ; refait si la clé change.
const authCache = new Map<string, { auth: string; until: number; pub: string }>();
async function cachedAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): Promise<string> {
  const key = `${new URL(endpoint).origin}|${subject}`;
  const hit = authCache.get(key);
  if (hit && hit.until > now && hit.pub === keys.publicKey) return hit.auth;
  const auth = await vapidAuthorization(endpoint, keys, subject, now);
  authCache.set(key, { auth, until: now + 50 * 60_000, pub: keys.publicKey });
  return auth;
}

function hub(env: Env) {
  return env.PUSH.get(env.PUSH.idFromName('hub'));
}

/**
 * Reprogramme l'alarme du PushHub : rappels des sorties annoncées et notifications programmées
 * (après une création, une pause ou une suppression).
 */
export async function planPushTimers(env: Env): Promise<void> {
  try {
    await hub(env).planReminders();
  } catch (e) {
    console.error('Rappels et notifications programmées non planifiés', e);
  }
}

export const planAnnouncementReminders = planPushTimers;

/** Met le message en file (envoi par lots en arrière-plan) ; renvoie le nombre d'abonnés visés. */
export async function queuePush(env: Env, msg: PushMessage): Promise<number> {
  const subscribers = await subscriberCount(env, msg.athleteId);
  if (subscribers > 0) await hub(env).enqueue(msg);
  return subscribers;
}

/** Page d'une personne sur le site (la principale : l'accueil). */
export const athletePath = (id: string, slug: string | null | undefined) => (id === MAIN_ATHLETE || !slug ? '/' : `/p/${slug}`);

/** Message écrit à la main (appli ou admin) au nom d'une personne, au plus un toutes les 15 secondes chacune. */
export async function sendManualPush(env: Env, a: AthleteRow, text: string, site: string, now = Date.now()): Promise<number> {
  const res = await hub(env).allowManual(now, a.id);
  if (!res.ok) fail(429, `Patientez ${Math.ceil(res.waitMs / 1000)} s avant la prochaine notification.`, { retryAfterS: Math.ceil(res.waitMs / 1000) });
  return queuePush(env, {
    kind: 'manual',
    title: `${a.name || 'Que des watts'} 📣`,
    body: text,
    url: athletePath(a.id, a.slug),
    athleteId: a.id,
    createdAt: now,
    ttl: 12 * 3600,
    urgency: 'high',
    site,
  });
}

/** Départ ou arrivée d'une sortie (vraie ou simulée), selon les préférences. Ne lève jamais d'erreur. */
export async function notifyRide(env: Env, kind: 'start' | 'finish', s: SessionRow, site: string, now = Date.now()): Promise<void> {
  try {
    // Messages répétés des appareils : ils démarrent avec la sortie (vraie ou simulée).
    if (kind === 'start') await planPushTimers(env);
    const aid = s.athlete_id || MAIN_ATHLETE;
    const prefs = await pushPrefs(env, aid);
    const sim = s.sim_factor != null;
    if (!prefs[kind] || (sim && !prefs.sims)) return;
    const sport = SPORT_INFO[asSport(s.sport)];
    const rider = s.athlete_name || sport.athlete;
    const page = athletePath(aid, s.athlete_slug);
    const route = `« ${s.route_name} »`;
    let msg: Pick<PushMessage, 'title' | 'body' | 'url' | 'ttl' | 'urgency'>;
    if (kind === 'start') {
      msg = sim
        ? { title: '🎮 SIMULATION EN DIRECT', body: `Simulation de ${route} (temps ×${s.sim_factor}) : regardez-la en direct.`, url: page, ttl: 3600, urgency: 'high' }
        : { title: `${sport.emoji} C'EST PARTI !`, body: `${rider} ${sport.verb} sur ${route} : suivez le direct et envoyez-lui des messages.`, url: page, ttl: 3 * 3600, urgency: 'high' };
    } else {
      const sum = sessionSummary(s);
      const stats = sum ? ` : ${fmtKm(sum.distM)} en ${fmtDuration(sum.movingS)}, ${fmtMeters(sum.gainDoneM)} D+` : '';
      const who = sim ? `${sport.athlete} virtuel` : rider;
      msg = {
        title: sum?.arrived ? '🏁 ARRIVÉE !' : '🏁 SORTIE TERMINÉE',
        body: `${who} ${sum?.arrived ? 'a bouclé' : 'a terminé sa sortie sur'} ${route}${stats}. Revoyez-la en replay.`,
        url: `/replay/${s.id}`,
        ttl: 24 * 3600,
        urgency: 'normal',
      };
    }
    await queuePush(env, { kind, ...msg, createdAt: now, site, athleteId: aid });
  } catch (e) {
    console.error('Notification impossible', e);
  }
}

/** Message d'un ami dans le chat du direct : aux appareils qui ont demandé ces alertes. Ne lève jamais d'erreur. */
export async function notifyChat(env: Env, s: SessionRow, author: string, text: string, site: string, now = Date.now()): Promise<void> {
  try {
    const aid = s.athlete_id || MAIN_ATHLETE;
    await queuePush(env, {
      kind: 'chat',
      title: `💬 ${author}`,
      body: text,
      url: athletePath(aid, s.athlete_slug),
      athleteId: aid,
      createdAt: now,
      ttl: 3600,
      urgency: 'normal',
      site,
    });
  } catch (e) {
    console.error('Alerte du chat impossible', e);
  }
}

/** Photo ou vidéo postée pendant la sortie : aux appareils qui veulent ces alertes. Ne lève jamais d'erreur. */
export async function notifyMedia(env: Env, s: SessionRow, author: string, kind: 'photo' | 'video', caption: string, site: string, now = Date.now()): Promise<void> {
  try {
    const aid = s.athlete_id || MAIN_ATHLETE;
    await queuePush(env, {
      kind: 'media',
      title: kind === 'photo' ? `📷 Photo de ${author}` : `🎬 Vidéo de ${author}`,
      body: caption || (kind === 'photo' ? 'Nouvelle photo dans le direct : venez voir !' : 'Nouvelle vidéo dans le direct : venez voir !'),
      url: athletePath(aid, s.athlete_slug),
      athleteId: aid,
      createdAt: now,
      ttl: 3600,
      urgency: 'normal',
      site,
    });
  } catch (e) {
    console.error('Alerte photo ou vidéo impossible', e);
  }
}
