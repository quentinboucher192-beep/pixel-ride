import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { announce, announcementInfo, deleteAnnouncement, getAnnouncement, listUpcoming } from '../lib/announcements';
import { apkResponse, latestRelease } from '../lib/appRelease';
import { athleteInfo, updateAthlete } from '../lib/athletes';
import { requireDevice } from '../lib/auth';
import {
  getActiveSession,
  getRoute,
  getSession,
  listCheckpoints,
  listRoutes,
  listSegments,
  listSessions,
  loadCompactProfile,
  routeSummary,
  sessionInfo,
  sessionSummary,
  type SessionRow,
} from '../lib/db';
import { announcementSchema, controlSchema, createSessionSchema, deviceMeSchema, pointsSchema, readJson, riderMessageSchema, simulationSchema } from '../lib/schemas';
import { sessionStrava } from '../lib/strava';
import { announceStart, createLiveSession, refreshOpenSessions, shareUrl, stopActiveSimulation } from '../lib/sessions';
import { cleanText, fail, publicUrl } from '../lib/util';
import { liveStub } from './public';
import { pushSettingsRoutes } from './push';
import { exportSessionGpx, queueSessionStrava, stravaSettingsRoutes } from './strava';

export const deviceRoutes = new Hono<AppEnv>();

deviceRoutes.use('*', requireDevice);

/** Sortie de la personne du téléphone (celles des autres restent introuvables). */
async function ownSession(c: Context<AppEnv>, id: string): Promise<SessionRow> {
  const s = await getSession(c.env, id);
  if (!s || s.athlete_id !== c.get('athlete').id) fail(404, 'Session introuvable.');
  return s;
}

async function liveSession(c: Context<AppEnv>, id: string): Promise<SessionRow> {
  const s = await ownSession(c, id);
  if (s.status !== 'live' && s.status !== 'paused') fail(410, 'Cette session est terminée.');
  if (s.sim_factor != null) fail(409, 'Cette session est une simulation.');
  return s;
}

deviceRoutes.get('/ping', (c) => c.json({ ok: true, name: 'Que des watts', time: Date.now(), athlete: athleteInfo(c.get('athlete')) }));

/** Personne de ce téléphone : nom, page, poids (réglé depuis l'appli). */
deviceRoutes.get('/me', (c) => c.json(meResponse(c)));
deviceRoutes.put('/me', async (c) => {
  const { massKg } = await readJson(c, deviceMeSchema);
  c.set('athlete', await updateAthlete(c.env, c.get('athlete'), { massKg }));
  // Le direct en cours calcule aussitôt avec le nouveau poids.
  await refreshOpenSessions(c.env);
  return c.json(meResponse(c));
});

function meResponse(c: Context<AppEnv>) {
  const a = c.get('athlete');
  return { athlete: athleteInfo(a), massKg: a.mass_kg, pageUrl: `${publicUrl(c.env, c.req.url)}/p/${encodeURIComponent(a.slug)}` };
}

// Mise à jour de l'appli : dernière version publiée, puis son APK.
deviceRoutes.get('/app', async (c) => c.json({ latest: await latestRelease(c.env) }));
deviceRoutes.get('/app/:code/apk', (c) => apkResponse(c.env, c.req.param('code')));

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
  const s = await getActiveSession(c.env, c.get('athlete').id);
  if (!s || s.sim_factor != null) return c.json({ session: null });
  return c.json({ session: sessionInfo(s), shareUrl: shareUrl(c.env, c.req.url, s), shareToken: s.share_token });
});

deviceRoutes.post('/sessions', async (c) => {
  const { routeId } = await readJson(c, createSessionSchema);
  const route = await getRoute(c.env, routeId);
  if (!route) fail(404, 'Parcours introuvable.');
  // Une vraie sortie arrête la simulation éventuellement en cours de cette personne.
  const athlete = c.get('athlete');
  await stopActiveSimulation(c.env, athlete.id);
  const active = await getActiveSession(c.env, athlete.id);
  if (active) {
    if (active.route_id === route.id) {
      return c.json({ session: sessionInfo(active), shareUrl: shareUrl(c.env, c.req.url, active), shareToken: active.share_token });
    }
    fail(409, `Une session est déjà en cours sur « ${active.route_name} ».`, { session: sessionInfo(active) });
  }
  const s = await createLiveSession(c.env, route, athlete);
  announceStart(c, s);
  return c.json({ session: sessionInfo(s), shareUrl: shareUrl(c.env, c.req.url, s), shareToken: s.share_token }, 201);
});

deviceRoutes.post('/sessions/:id/points', async (c) => {
  const { points } = await readJson(c, pointsSchema);
  const s = await liveSession(c, c.req.param('id'));
  const res = await liveStub(c.env, s.id).points(points);
  if ('error' in res) fail(res.status, res.error);
  return c.json(res);
});

for (const action of ['pause', 'resume'] as const) {
  deviceRoutes.post(`/sessions/:id/${action}`, async (c) => {
    const body = await readJson(c, controlSchema);
    const s = await liveSession(c, c.req.param('id'));
    const res = await liveStub(c.env, s.id).control(action, body?.t ?? null);
    if ('error' in res) fail(res.status, res.error);
    return c.json(res);
  });
}

deviceRoutes.post('/sessions/:id/stop', async (c) => {
  const s = await ownSession(c, c.req.param('id'));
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
  const s = await liveSession(c, c.req.param('id'));
  const clean = cleanText(text).slice(0, 140);
  if (!clean) fail(400, 'Message vide.');
  const res = await liveStub(c.env, s.id).postMessage({ author: c.get('athlete').name, text: clean, ipHash: '', fromRider: true });
  if ('error' in res) fail(res.status, res.error);
  return c.json({ message: res.message }, 201);
});

deviceRoutes.post('/messages/:mid/ack', async (c) => {
  const row = await c.env.DB.prepare('SELECT m.session_id FROM messages m JOIN sessions s ON s.id = m.session_id WHERE m.id = ? AND s.athlete_id = ?')
    .bind(c.req.param('mid'), c.get('athlete').id)
    .first<{ session_id: string }>();
  if (!row) fail(404, 'Message introuvable.');
  const res = await liveStub(c.env, row.session_id).ack(c.req.param('mid'));
  return c.json(res);
});

deviceRoutes.get('/sessions/:id/ws', async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') fail(426, 'Connexion WebSocket attendue.');
  const s = await liveSession(c, c.req.param('id'));
  const headers = new Headers(c.req.raw.headers);
  headers.set('X-Role', 'device');
  return liveStub(c.env, s.id).fetch(new Request('https://live/ws', { headers }));
});

// ---------- Strava, sorties terminées et simulation depuis le téléphone ----------

deviceRoutes.route('/strava', stravaSettingsRoutes('app'));
deviceRoutes.route('/push', pushSettingsRoutes());

/** Dernières sorties terminées ou interrompues (vraies et simulées), avec leur état Strava. */
deviceRoutes.get('/sessions', async (c) => {
  const sessions = (await listSessions(c.env, { athleteId: c.get('athlete').id })).filter((s) => s.status === 'finished' || s.status === 'aborted').slice(0, 50);
  return c.json({
    sessions: sessions.map((s) => {
      const sum = sessionSummary(s);
      return {
        ...sessionInfo(s),
        distM: Math.round(sum?.distM ?? 0),
        movingS: Math.round(sum?.movingS ?? 0),
        gainM: Math.round(sum?.gainDoneM ?? 0),
        arrived: sum?.arrived ?? false,
        strava: sessionStrava(s),
      };
    }),
  });
});

deviceRoutes.post('/sessions/:id/strava', async (c) => {
  await ownSession(c, c.req.param('id'));
  return queueSessionStrava(c);
});
deviceRoutes.get('/sessions/:id/export.gpx', async (c) => {
  await ownSession(c, c.req.param('id'));
  return exportSessionGpx(c);
});

// Sorties annoncées par la personne de ce téléphone (les siennes seulement).
const myAnnouncements = async (c: Context<AppEnv>) => (await listUpcoming(c.env, { athleteId: c.get('athlete').id })).map(announcementInfo);

deviceRoutes.get('/announcements', async (c) => c.json({ announcements: await myAnnouncements(c) }));

deviceRoutes.post('/announcements', async (c) => {
  const body = await readJson(c, announcementSchema);
  const route = await getRoute(c.env, body.routeId);
  if (!route) fail(404, 'Parcours introuvable.');
  const a = await announce(c.env, c.get('athlete'), route, body, publicUrl(c.env, c.req.url));
  return c.json({ announcement: announcementInfo(a), announcements: await myAnnouncements(c) }, 201);
});

deviceRoutes.delete('/announcements/:id', async (c) => {
  const a = await getAnnouncement(c.env, c.req.param('id'));
  if (!a || a.athlete_id !== c.get('athlete').id) fail(404, 'Annonce introuvable.');
  await deleteAnnouncement(c.env, a.id);
  return c.json({ announcements: await myAnnouncements(c) });
});

/** Lance une simulation (cycliste virtuel, temps accéléré) ; refusé pendant une vraie sortie. */
deviceRoutes.post('/routes/:id/simulate', async (c) => {
  const route = await getRoute(c.env, c.req.param('id'));
  if (!route) fail(404, 'Parcours introuvable.');
  const body = await readJson(c, simulationSchema);
  const athlete = c.get('athlete');
  await stopActiveSimulation(c.env, athlete.id);
  const active = await getActiveSession(c.env, athlete.id);
  if (active) fail(409, `Un vrai direct est en cours sur « ${active.route_name} » : impossible de lancer une simulation.`);
  const s = await createLiveSession(c.env, route, athlete, body);
  announceStart(c, s);
  return c.json({ session: sessionInfo(s), shareUrl: shareUrl(c.env, c.req.url, s) }, 201);
});

/** Simulation en cours (et sa progression), s'il y en a une. */
deviceRoutes.get('/simulation', async (c) => {
  const s = await getActiveSession(c.env, c.get('athlete').id);
  if (!s || s.sim_factor == null) return c.json({ session: null });
  const st = await liveStub(c.env, s.id).status();
  return c.json({ session: sessionInfo(s), shareUrl: shareUrl(c.env, c.req.url, s), stats: st.stats });
});

/** Arrête la simulation en cours : elle devient un replay (envoyée sur Strava seulement si elle est arrivée). */
deviceRoutes.post('/simulation/stop', async (c) => {
  const s = await getActiveSession(c.env, c.get('athlete').id);
  if (!s || s.sim_factor == null) return c.json({ ok: true, session: null });
  const res = await liveStub(c.env, s.id).stop('finished');
  if ('error' in res) {
    await c.env.DB.prepare("UPDATE sessions SET status = 'aborted', ended_at = ? WHERE id = ?").bind(Date.now(), s.id).run();
    return c.json({ ok: true, status: 'aborted' });
  }
  return c.json(res);
});
