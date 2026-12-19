// Notifications Web Push vers les téléphones et ordinateurs des amis abonnés sur le site :
// départ d'une sortie, arrivée, et messages envoyés à la main depuis l'appli ou l'admin.
//
// Les clés VAPID du serveur sont créées au premier besoin et rangées dans `settings`
// (clé privée chiffrée) : rien à configurer. L'envoi passe par le Durable Object PushHub,
// qui traite les abonnés par lots (limite de requêtes sortantes par appel du Worker).
import { asSport, fmtDuration, fmtKm, fmtMeters, SPORT_INFO } from '@pixel-ride/shared';
import type { Env } from '../env';
import { getSettings, sessionSummary, type SessionRow } from './db';
import { deleteKey, insertKey, readKey, seal, unseal, writeKey } from './stored';
import { fail } from './util';
import { generateVapidKeys, isPushEndpoint, sendPush, vapidAuthorization, type SendOptions, type VapidKeys } from './webpush';

const KEY_VAPID = 'push.vapid';
const KEY_PREFS = 'push.prefs';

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

export const DEFAULT_PUSH_PREFS: PushPrefs = { start: true, finish: true, sims: false };

export type PushKind = 'start' | 'finish' | 'manual' | 'test';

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

export async function pushPrefs(env: Env): Promise<PushPrefs> {
  return { ...DEFAULT_PUSH_PREFS, ...((await readKey<Partial<PushPrefs>>(env, KEY_PREFS)) ?? {}) };
}

export async function savePushPrefs(env: Env, patch: Partial<PushPrefs>): Promise<PushPrefs> {
  const prefs = { ...(await pushPrefs(env)), ...patch };
  await writeKey(env, KEY_PREFS, prefs);
  return prefs;
}

export async function subscriberCount(env: Env): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subscriptions').first<{ n: number }>();
  return row?.n ?? 0;
}

export async function pushStatus(env: Env): Promise<PushStatus> {
  const [subscribers, prefs] = await Promise.all([subscriberCount(env), pushPrefs(env)]);
  return { subscribers, prefs };
}

// ---------- Abonnements ----------

export interface SubscriptionInput {
  endpoint: string;
  p256dh: string;
  auth: string;
}

const unpad = (s: string) => s.replace(/=+$/, '');

export async function addSubscription(env: Env, sub: SubscriptionInput, ipHash: string, now = Date.now()): Promise<void> {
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
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at, ip_hash) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, failures = 0`,
  )
    .bind(sub.endpoint, unpad(sub.p256dh), unpad(sub.auth), now, ipHash)
    .run();
}

export async function removeSubscription(env: Env, endpoint: string): Promise<boolean> {
  const res = await env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(endpoint).run();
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
}

function payloadOf(msg: PushMessage): string {
  return JSON.stringify({ title: msg.title, body: msg.body, url: msg.url, tag: msg.kind, t: msg.createdAt });
}

/** Envoie `msg` aux abonnés d'identifiant > `afterId` (au plus `limit`). */
export async function sendBatch(env: Env, msg: PushMessage, afterId: number, limit = PUSH_BATCH, only?: string): Promise<BatchResult> {
  const q = only
    ? env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE endpoint = ?').bind(only)
    : env.DB.prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE id > ? ORDER BY id LIMIT ?').bind(afterId, limit);
  const { results } = await q.all<SubRow>();
  if (!results.length) return { lastId: afterId, done: true, sent: 0, gone: 0, failed: 0 };

  const keys = await vapidKeys(env);
  const payload = payloadOf(msg);
  const opts: SendOptions = { ttl: msg.ttl, urgency: msg.urgency, topic: msg.kind };
  const auths = new Map<string, Promise<string>>(); // un jeton VAPID par service
  const authFor = (endpoint: string) => {
    const origin = new URL(endpoint).origin;
    if (!auths.has(origin)) auths.set(origin, vapidAuthorization(endpoint, keys, msg.site || 'https://localhost'));
    return auths.get(origin)!;
  };

  const statuses = await Promise.all(
    results.map(async (s) => {
      try {
        return await sendPush(s, payload, await authFor(s.endpoint), opts);
      } catch {
        return 0; // réseau, clé du navigateur illisible…
      }
    }),
  );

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
  if (ok.length) stmts.push(env.DB.prepare(`UPDATE push_subscriptions SET last_ok_at = ?, failures = 0 WHERE id IN (${list(ok)})`).bind(now));
  if (gone.length) stmts.push(env.DB.prepare(`DELETE FROM push_subscriptions WHERE id IN (${list(gone)})`));
  if (failed.length) {
    stmts.push(env.DB.prepare(`UPDATE push_subscriptions SET failures = failures + 1 WHERE id IN (${list(failed)})`));
    stmts.push(env.DB.prepare('DELETE FROM push_subscriptions WHERE failures >= ?').bind(MAX_FAILURES));
  }
  if (stmts.length) await env.DB.batch(stmts);
  return { lastId: results[results.length - 1].id, done: only != null || results.length < limit, sent: ok.length, gone: gone.length, failed: failed.length };
}

function hub(env: Env) {
  return env.PUSH.get(env.PUSH.idFromName('hub'));
}

/** Met le message en file (envoi par lots en arrière-plan) ; renvoie le nombre d'abonnés visés. */
export async function queuePush(env: Env, msg: PushMessage): Promise<number> {
  const subscribers = await subscriberCount(env);
  if (subscribers > 0) await hub(env).enqueue(msg);
  return subscribers;
}

/** Message écrit à la main (appli ou admin), au plus un toutes les 15 secondes. */
export async function sendManualPush(env: Env, text: string, site: string, now = Date.now()): Promise<number> {
  const settings = await getSettings(env);
  const res = await hub(env).allowManual(now);
  if (!res.ok) fail(429, `Patientez ${Math.ceil(res.waitMs / 1000)} s avant la prochaine notification.`, { retryAfterS: Math.ceil(res.waitMs / 1000) });
  return queuePush(env, {
    kind: 'manual',
    title: `${settings.riderName || 'Que des watts'} 🚴`,
    body: text,
    url: '/',
    createdAt: now,
    ttl: 12 * 3600,
    urgency: 'high',
    site,
  });
}

/** Départ ou arrivée d'une sortie (vraie ou simulée), selon les préférences. Ne lève jamais d'erreur. */
export async function notifyRide(env: Env, kind: 'start' | 'finish', s: SessionRow, site: string, now = Date.now()): Promise<void> {
  try {
    const prefs = await pushPrefs(env);
    const sim = s.sim_factor != null;
    if (!prefs[kind] || (sim && !prefs.sims)) return;
    const settings = await getSettings(env);
    const sport = SPORT_INFO[asSport(s.sport)];
    const rider = settings.riderName || sport.athlete;
    const route = `« ${s.route_name} »`;
    let msg: Pick<PushMessage, 'title' | 'body' | 'url' | 'ttl' | 'urgency'>;
    if (kind === 'start') {
      msg = sim
        ? { title: '🎮 SIMULATION EN DIRECT', body: `Simulation de ${route} (temps ×${s.sim_factor}) : regardez-la en direct.`, url: '/', ttl: 3600, urgency: 'high' }
        : { title: `${sport.emoji} C'EST PARTI !`, body: `${rider} ${sport.verb} sur ${route} : suivez le direct et envoyez-lui des messages.`, url: '/', ttl: 3 * 3600, urgency: 'high' };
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
    await queuePush(env, { kind, ...msg, createdAt: now, site });
  } catch (e) {
    console.error('Notification impossible', e);
  }
}
