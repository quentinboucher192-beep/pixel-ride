// Notifications Web Push : abonnement des visiteurs (public), envoi et préférences (appli et admin).
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { requestAthlete } from '../lib/athletes';
import { addSubscription, deviceLabel, pushStatus, removeSubscription, savePushPrefs, sendBatch, sendManualPush, vapidKeys, type PushMessage } from '../lib/push';
import { pushEndpointSchema, pushPrefsSchema, pushSendSchema, pushSubscribeSchema, readJson } from '../lib/schemas';
import { cleanText, fail, publicUrl } from '../lib/util';
import { ipHashOf } from './public';

const site = (c: Context<AppEnv>) => publicUrl(c.env, c.req.url);

async function limited(c: Context<AppEnv>, key: string) {
  if (!c.env.MSG_LIMITER) return;
  const { success } = await c.env.MSG_LIMITER.limit({ key });
  if (!success) fail(429, 'Trop de demandes, réessayez dans une minute.');
}

/** Routes publiques (/api/push…) : clé publique du serveur, abonnement, désabonnement, essai. */
export const pushPublicRoutes = new Hono<AppEnv>();

pushPublicRoutes.get('/', async (c) => c.json({ publicKey: (await vapidKeys(c.env)).publicKey }));

pushPublicRoutes.post('/subscribe', async (c) => {
  const ipHash = await ipHashOf(c);
  await limited(c, `push:${ipHash}`);
  const { endpoint, keys, athletes } = await readJson(c, pushSubscribeSchema);
  const device = deviceLabel(c.req.header('User-Agent'), endpoint);
  await addSubscription(c.env, { endpoint, p256dh: keys.p256dh, auth: keys.auth }, ipHash, athletes ?? null, Date.now(), device);
  return c.json({ ok: true }, 201);
});

pushPublicRoutes.post('/unsubscribe', async (c) => {
  const { endpoint } = await readJson(c, pushEndpointSchema);
  return c.json({ ok: await removeSubscription(c.env, endpoint) });
});

/** Notification d'essai envoyée à ce seul navigateur (il doit être abonné). */
pushPublicRoutes.post('/test', async (c) => {
  await limited(c, `push-test:${await ipHashOf(c)}`);
  const { endpoint } = await readJson(c, pushEndpointSchema);
  const msg: PushMessage = {
    kind: 'test',
    title: '🔔 ALERTES ACTIVÉES',
    body: 'Vous serez prévenu des départs, des arrivées et des messages envoyés aux amis.',
    url: '/',
    createdAt: Date.now(),
    ttl: 600,
    urgency: 'high',
    site: site(c),
  };
  const res = await sendBatch(c.env, msg, 0, 1, endpoint);
  if (res.gone) fail(410, 'Abonnement expiré : réactivez les alertes.');
  if (!res.sent && !res.failed) fail(404, 'Ce navigateur n’est pas abonné.');
  if (!res.sent) fail(502, 'Le service de notifications du navigateur a refusé l’envoi.');
  return c.json({ ok: true });
});

/** Routes de l'appli (/api/device/push) et de l'admin (/api/admin/push?athlete=<id>) : par personne. */
export function pushSettingsRoutes() {
  const r = new Hono<AppEnv>();
  r.get('/', async (c) => c.json(await pushStatus(c.env, (await requestAthlete(c)).id)));
  r.put('/prefs', async (c) => {
    const a = await requestAthlete(c);
    await savePushPrefs(c.env, a.id, await readJson(c, pushPrefsSchema));
    return c.json(await pushStatus(c.env, a.id));
  });
  r.post('/', async (c) => {
    const a = await requestAthlete(c);
    const { text } = await readJson(c, pushSendSchema);
    const clean = cleanText(text);
    if (!clean) fail(400, 'Écrivez un message.');
    const subscribers = await sendManualPush(c.env, a, clean, site(c));
    return c.json({ subscribers }, 202);
  });
  return r;
}
