import { Hono } from 'hono';
import type { AppEnv } from '../env';
import { requireDevice } from '../lib/auth';
import {
  getActiveSession,
  getRoute,
  getSession,
  getSettings,
  listCheckpoints,
  listRoutes,
  listSegments,
  loadCompactProfile,
  routeSummary,
  sessionInfo,
  type SessionRow,
} from '../lib/db';
import { controlSchema, createSessionSchema, pointsSchema, readJson, riderMessageSchema } from '../lib/schemas';
import { cleanText, fail, newId, publicUrl, randomToken } from '../lib/util';
import { liveStub } from './public';

export const deviceRoutes = new Hono<AppEnv>();

deviceRoutes.use('*', requireDevice);

function shareUrl(env: AppEnv['Bindings'], reqUrl: string, s: SessionRow): string {
  return `${publicUrl(env, reqUrl)}/live?k=${encodeURIComponent(s.share_token)}`;
}

async function liveSession(env: AppEnv['Bindings'], id: string): Promise<SessionRow> {
  const s = await getSession(env, id);
  if (!s) fail(404, 'Session introuvable.');
  if (s.status !== 'live' && s.status !== 'paused') fail(410, 'Cette session est terminée.');
  return s;
}

deviceRoutes.get('/ping', (c) => c.json({ ok: true, name: 'PIXEL RIDE', time: Date.now() }));

deviceRoutes.get('/routes', async (c) => {
  const routes = await listRoutes(c.env);
  return c.json({ routes: routes.map(routeSummary) });
});

deviceRoutes.get('/routes/:id', async (c) => {
  const route = await getRoute(c.env, c.req.param('id'));
  if (!route) fail(404, 'Parcours introuvable.');
  const [profile, checkpoints, segments] = await Promise.all([
    loadCompactProfile(c.env, route.profile_key),
    listCheckpoints(c.env, route.id),
    listSegments(c.env, route.id),
  ]);
  return c.json({ route: routeSummary(route), profile, checkpoints, segments });
});

deviceRoutes.get('/session', async (c) => {
  const s = await getActiveSession(c.env);
  if (!s) return c.json({ session: null });
  return c.json({ session: sessionInfo(s), shareUrl: shareUrl(c.env, c.req.url, s), shareToken: s.share_token });
});

deviceRoutes.post('/sessions', async (c) => {
  const { routeId } = await readJson(c, createSessionSchema);
  const route = await getRoute(c.env, routeId);
  if (!route) fail(404, 'Parcours introuvable.');
  const active = await getActiveSession(c.env);
  if (active) {
    if (active.route_id === route.id) {
      return c.json({ session: sessionInfo(active), shareUrl: shareUrl(c.env, c.req.url, active), shareToken: active.share_token });
    }
    fail(409, `Une session est déjà en cours sur « ${active.route_name} ».`, { session: sessionInfo(active) });
  }
  const id = newId('s');
  const token = randomToken(16);
  const now = Date.now();
  await c.env.DB.prepare('INSERT INTO sessions (id, route_id, status, share_token, started_at) VALUES (?, ?, ?, ?, ?)')
    .bind(id, route.id, 'live', token, now)
    .run();
  const [checkpoints, segments, settings] = await Promise.all([
    listCheckpoints(c.env, route.id),
    listSegments(c.env, route.id),
    getSettings(c.env),
  ]);
  await liveStub(c.env, id).init(
    {
      id,
      routeId: route.id,
      routeSlug: route.slug,
      routeName: route.name,
      profileKey: route.profile_key,
      startedAt: now,
      status: 'live',
    },
    { settings, checkpoints, segments },
  );
  const s = (await getSession(c.env, id))!;
  return c.json({ session: sessionInfo(s), shareUrl: shareUrl(c.env, c.req.url, s), shareToken: token }, 201);
});

deviceRoutes.post('/sessions/:id/points', async (c) => {
  const { points } = await readJson(c, pointsSchema);
  const s = await liveSession(c.env, c.req.param('id'));
  const res = await liveStub(c.env, s.id).points(points);
  if ('error' in res) fail(res.status, res.error);
  return c.json(res);
});

for (const action of ['pause', 'resume'] as const) {
  deviceRoutes.post(`/sessions/:id/${action}`, async (c) => {
    const body = await readJson(c, controlSchema);
    const s = await liveSession(c.env, c.req.param('id'));
    const res = await liveStub(c.env, s.id).control(action, body?.t ?? null);
    if ('error' in res) fail(res.status, res.error);
    return c.json(res);
  });
}

deviceRoutes.post('/sessions/:id/stop', async (c) => {
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Session introuvable.');
  if (s.status === 'finished' || s.status === 'aborted') return c.json({ ok: true, status: s.status, summary: s.summary_json ? JSON.parse(s.summary_json) : null });
  const res = await liveStub(c.env, s.id).stop('finished');
  if ('error' in res) {
    // Le direct n'existe plus côté Durable Object : on clôt proprement la ligne.
    await c.env.DB.prepare("UPDATE sessions SET status = 'aborted', ended_at = ? WHERE id = ?").bind(Date.now(), s.id).run();
    return c.json({ ok: true, status: 'aborted', summary: null });
  }
  return c.json(res);
});

deviceRoutes.post('/sessions/:id/messages', async (c) => {
  const { text } = await readJson(c, riderMessageSchema);
  const s = await liveSession(c.env, c.req.param('id'));
  const clean = cleanText(text).slice(0, 140);
  if (!clean) fail(400, 'Message vide.');
  const settings = await getSettings(c.env);
  const res = await liveStub(c.env, s.id).postMessage({ author: settings.riderName, text: clean, ipHash: '', fromRider: true });
  if ('error' in res) fail(res.status, res.error);
  return c.json({ message: res.message }, 201);
});

deviceRoutes.post('/messages/:mid/ack', async (c) => {
  const row = await c.env.DB.prepare('SELECT session_id FROM messages WHERE id = ?').bind(c.req.param('mid')).first<{ session_id: string }>();
  if (!row) fail(404, 'Message introuvable.');
  const res = await liveStub(c.env, row.session_id).ack(c.req.param('mid'));
  return c.json(res);
});

deviceRoutes.get('/sessions/:id/ws', async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') fail(426, 'Connexion WebSocket attendue.');
  const s = await liveSession(c.env, c.req.param('id'));
  const headers = new Headers(c.req.raw.headers);
  headers.set('X-Role', 'device');
  return liveStub(c.env, s.id).fetch(new Request('https://live/ws', { headers }));
});
