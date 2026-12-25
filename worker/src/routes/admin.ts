import {
  asSport,
  buildGpx,
  buildRouteGpx,
  CHECKPOINT_LABELS,
  decodeTrack,
  detectClimbs,
  miniProfile,
  profileAt,
  RouteMatcher,
  SEGMENT_KIND_COLORS,
  segmentStats,
  toCompactPoints,
  type RouteProfile,
  type MessageMedia,
} from '@pixel-ride/shared';
import { Hono, type Context } from 'hono';
import type { Settings } from '@pixel-ride/shared';
import type { AppEnv, Env } from '../env';
import {
  athleteInfo,
  athleteOr404,
  createAthlete,
  deleteAthlete,
  listAthletes,
  mainAthlete,
  MAIN_ATHLETE,
  MAX_ATHLETES,
  unpairAthlete,
  updateAthlete,
  type AthleteRow,
} from '../lib/athletes';
import { adminMode, logoutCookie, passwordLogin, requireAdmin } from '../lib/auth';
import {
  adminMessages,
  forgetProfile,
  getActiveSession,
  getRoute,
  getSession,
  getSettings,
  listCheckpoints,
  listOpenSessions,
  listRoutes,
  listSegments,
  listSessions,
  loadCompactProfile,
  loadProfile,
  routeSummary,
  saveSettings,
  sessionInfo,
  sessionSummary,
  type RouteRow,
} from '../lib/db';
import {
  deletePrefix,
  purgeSession,
  importGpx,
  importPoints,
  loadTrackPoints,
  MAX_GPX_BYTES,
  MAX_TRACK_BYTES,
  notifyLiveRoute,
  parseTrackBody,
  replaceTrack,
  storeProfile,
  uniqueSlug,
} from '../lib/routes-service';
import {
  athleteCreateSchema,
  announcementSchema,
  athletePatchSchema,
  banSchema,
  checkpointPatchSchema,
  checkpointSchema,
  hiddenSchema,
  loginSchema,
  pairingCreateSchema,
  pushScheduleSchema,
  pushScheduleToggleSchema,
  readJson,
  routeMetaSchema,
  routePatchSchema,
  segmentPatchSchema,
  segmentSchema,
  segmentsReplaceSchema,
  settingsSchema,
  simulationGroupSchema,
  simulationSchema,
} from '../lib/schemas';
import { announce, announcementInfo, deleteAnnouncement, getAnnouncement, listUpcoming } from '../lib/announcements';
import { createPairing } from '../lib/pairing';
import { deleteMediaFiles } from '../lib/media';
import { apkResponse, latestRelease } from '../lib/appRelease';
import { climbsKey, MAX_CLIMBS_BYTES, parseClimbsBody, type SavedClimbs } from '../lib/climbs';
import { fetchRouteForecast } from '../lib/openmeteo';
import { announceStart, checkSimSpeed, createLiveSession, refreshOpenSessions, sessionSettings, shareUrl, stopActiveSimulation } from '../lib/sessions';
import { clientIp, fail, newId, publicUrl, randomToken, slugify } from '../lib/util';
import { liveStub } from './public';
import { terrainRoutes } from './terrain';
import { pushSettingsRoutes } from './push';
import { listSubscribers, removeSubscriberById, sendBatch, subscriberEndpoint, type PushMessage } from '../lib/push';
import { createSchedule, deleteSchedule, listSchedules, setScheduleEnabled } from '../lib/pushSchedules';
import { exportSessionGpx, queueSessionStrava, stravaSettingsRoutes } from './strava';
import { GPX_TYPE, gpxResponse, sessionGpxFile, sessionGpxName, sessionStrava } from '../lib/strava';

export const adminRoutes = new Hono<AppEnv>();

const SEGMENT_COLORS: Record<string, string> = SEGMENT_KIND_COLORS;

// ---------- Connexion (mode mot de passe) ----------

adminRoutes.post('/login', async (c) => {
  if (adminMode(c.env) !== 'password') fail(400, 'Connexion par mot de passe désactivée.');
  const origin = c.req.header('Origin');
  if (origin && new URL(origin).host !== new URL(c.req.url).host) fail(403, 'Origine refusée.');
  if (c.env.LOGIN_LIMITER) {
    const { success } = await c.env.LOGIN_LIMITER.limit({ key: clientIp(c) });
    if (!success) fail(429, 'Trop de tentatives, réessayez dans une minute.');
  }
  const { password } = await readJson(c, loginSchema);
  const cookie = await passwordLogin(c, password);
  c.header('Set-Cookie', cookie);
  return c.json({ ok: true });
});

adminRoutes.post('/logout', (c) => {
  c.header('Set-Cookie', logoutCookie());
  return c.json({ ok: true });
});

adminRoutes.get('/mode', (c) => c.json({ mode: adminMode(c.env) }));

adminRoutes.use('*', requireAdmin);

// Routes et relief autour d'un parcours (côtes de l'éditeur).
adminRoutes.route('/terrain', terrainRoutes);

adminRoutes.get('/me', (c) => c.json({ ok: true, ...c.get('admin') }));

// Strava : clés de l'application, liaison du compte, envoi automatique.
adminRoutes.route('/strava', stravaSettingsRoutes('admin'));
adminRoutes.route('/push', pushSettingsRoutes());

// ALERTES : appareils abonnés (sans leur adresse ni leurs clés) et notifications programmées.
const subscriberId = (c: Context<AppEnv>) => {
  const id = Number(c.req.param('id'));
  if (!Number.isInteger(id) || id <= 0) fail(404, 'Abonné introuvable.');
  return id;
};

adminRoutes.get('/subscribers', async (c) => {
  const subscribers = await listSubscribers(c.env);
  return c.json({ subscribers, total: subscribers.length });
});

adminRoutes.delete('/subscribers/:id', async (c) => {
  if (!(await removeSubscriberById(c.env, subscriberId(c)))) fail(404, 'Abonné introuvable.');
  return c.json({ ok: true });
});

/** Notification d'essai à ce seul appareil. */
adminRoutes.post('/subscribers/:id/test', async (c) => {
  const endpoint = await subscriberEndpoint(c.env, subscriberId(c));
  if (!endpoint) fail(404, 'Abonné introuvable.');
  const msg: PushMessage = {
    kind: 'test',
    title: '🔔 ESSAI',
    body: 'Notification d’essai envoyée depuis l’admin de Que des watts.',
    url: '/',
    createdAt: Date.now(),
    ttl: 600,
    urgency: 'high',
    site: publicUrl(c.env, c.req.url),
  };
  const res = await sendBatch(c.env, msg, 0, 1, endpoint);
  if (res.gone) fail(410, 'Abonnement expiré : l’appareil a été retiré de la liste.');
  if (!res.sent) fail(502, 'Le service de notifications de cet appareil a refusé l’envoi.');
  return c.json({ ok: true });
});

adminRoutes.get('/schedules', async (c) => c.json({ schedules: await listSchedules(c.env) }));

adminRoutes.post('/schedules', async (c) => {
  const body = await readJson(c, pushScheduleSchema);
  const schedule = await createSchedule(c.env, body);
  return c.json({ schedule, schedules: await listSchedules(c.env) }, 201);
});

adminRoutes.patch('/schedules/:id', async (c) => {
  const { enabled } = await readJson(c, pushScheduleToggleSchema);
  await setScheduleEnabled(c.env, c.req.param('id'), enabled);
  return c.json({ schedules: await listSchedules(c.env) });
});

adminRoutes.delete('/schedules/:id', async (c) => {
  await deleteSchedule(c.env, c.req.param('id'));
  return c.json({ schedules: await listSchedules(c.env) });
});

// QR code d'appairage du téléphone d'une personne (le précédent code ne vaut plus rien).
adminRoutes.post('/device/pairing', async (c) => {
  const body = await readJson(c, pairingCreateSchema);
  return c.json(await createPairing(c.env, c.req.url, await athleteOr404(c.env, body?.athleteId)), 201);
});

// ---------- Personnes suivies ----------

async function athletesResponse(c: Context<AppEnv>) {
  const [athletes, open, counts] = await Promise.all([
    listAthletes(c.env),
    listOpenSessions(c.env),
    c.env.DB.prepare('SELECT athlete_id, COUNT(*) AS n, SUM(sim_factor IS NULL) AS real FROM sessions GROUP BY athlete_id').all<{ athlete_id: string; n: number; real: number }>(),
  ]);
  const site = publicUrl(c.env, c.req.url);
  return {
    athletes: athletes.map((a) => {
      const live = open.find((s) => s.athlete_id === a.id);
      return {
        ...athleteInfo(a),
        massKg: a.mass_kg,
        pageUrl: `${site}/p/${encodeURIComponent(a.slug)}`,
        /** Téléphone relié par QR code (jeton révocable). */
        pairedAt: a.token_hash ? a.paired_at : null,
        sessions: counts.results.find((r) => r.athlete_id === a.id)?.n ?? 0,
        /** Vraies sorties (hors simulations) : elles empêchent de supprimer la personne. */
        realSessions: counts.results.find((r) => r.athlete_id === a.id)?.real ?? 0,
        live: live ? sessionInfo(live) : null,
      };
    }),
    max: MAX_ATHLETES,
  };
}

adminRoutes.get('/athletes', async (c) => c.json(await athletesResponse(c)));

adminRoutes.post('/athletes', async (c) => {
  const body = await readJson(c, athleteCreateSchema);
  const a = await createAthlete(c.env, body);
  return c.json({ athlete: athleteInfo(a), ...(await athletesResponse(c)) }, 201);
});

adminRoutes.patch('/athletes/:id', async (c) => {
  const a = await athleteOr404(c.env, c.req.param('id'));
  const updated = await updateAthlete(c.env, a, await readJson(c, athletePatchSchema));
  if (updated.id === MAIN_ATHLETE) await syncMainSettings(c.env, updated);
  await refreshOpenSessions(c.env);
  return c.json(await athletesResponse(c));
});

adminRoutes.delete('/athletes/:id', async (c) => {
  await deleteAthlete(c.env, await athleteOr404(c.env, c.req.param('id')));
  return c.json(await athletesResponse(c));
});

/** Déconnecte le téléphone de la personne (il faudra un nouveau QR code). */
adminRoutes.post('/athletes/:id/unpair', async (c) => {
  await unpairAthlete(c.env, await athleteOr404(c.env, c.req.param('id')));
  return c.json(await athletesResponse(c));
});

// Dernière version de l'appli Android (pour l'installer sur un nouveau téléphone).
adminRoutes.get('/app', async (c) => c.json({ latest: await latestRelease(c.env) }));
adminRoutes.get('/app/:code/apk', (c) => apkResponse(c.env, c.req.param('code')));

// ---------- Parcours ----------

async function routeOr404(env: Env, id: string): Promise<RouteRow> {
  const r = await getRoute(env, id);
  if (!r) fail(404, 'Parcours introuvable.');
  return r;
}

async function liveOnRoute(env: Env, routeId: string) {
  return env.DB.prepare("SELECT id FROM sessions WHERE route_id = ? AND status IN ('live', 'paused')").bind(routeId).first<{ id: string }>();
}

adminRoutes.get('/routes', async (c) => {
  const routes = await listRoutes(c.env);
  return c.json({ routes: routes.map(routeSummary) });
});

adminRoutes.post('/routes', async (c) => {
  const len = Number(c.req.header('Content-Length') ?? 0);
  if (len > MAX_GPX_BYTES + 100_000) fail(413, 'Fichier trop gros (15 Mo maximum).');
  const form = await c.req.parseBody();
  const meta = routeMetaSchema.safeParse({
    name: typeof form.name === 'string' ? form.name : '',
    description: typeof form.description === 'string' ? form.description : '',
    color: typeof form.color === 'string' && form.color ? form.color : undefined,
    sport: typeof form.sport === 'string' && form.sport ? form.sport : undefined,
  });
  if (!meta.success) fail(400, meta.error.issues[0]?.message.endsWith('.') ? meta.error.issues[0].message : 'Champs invalides.');
  const imported = await importGpx(c.env, form.file);
  const id = newId('r');
  const slug = await uniqueSlug(c.env, slugify(meta.data.name));
  const { gpxKey, profileKey } = await storeProfile(c.env, id, imported);
  const p = imported.profile;
  const now = Date.now();
  await c.env.DB.prepare(
    `INSERT INTO routes (id, slug, name, description, color, sport, distance_m, gain_m, loss_m, min_ele, max_ele, bbox, gpx_key, profile_key, mini, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, slug, meta.data.name, meta.data.description, meta.data.color ?? '#ffcc33', meta.data.sport, p.totalDist, p.totalGain, p.totalLoss, p.minEle, p.maxEle, JSON.stringify(p.bbox), gpxKey, profileKey, JSON.stringify(miniProfile(p)), now, now)
    .run();
  const route = (await getRoute(c.env, id))!;
  return c.json({ route: routeSummary(route), warning: imported.warning }, 201);
});

adminRoutes.get('/routes/:id', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const [compact, profile, checkpoints, segments] = await Promise.all([
    loadCompactProfile(c.env, route.profile_key),
    loadProfile(c.env, route.profile_key),
    listCheckpoints(c.env, route.id),
    listSegments(c.env, route.id),
  ]);
  return c.json({ route: routeSummary(route), profile: compact, checkpoints, segments, climbs: detectClimbs(profile) });
});

adminRoutes.patch('/routes/:id', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const body = await readJson(c, routePatchSchema);
  const name = body.name ?? route.name;
  const slug = body.name && body.name !== route.name ? await uniqueSlug(c.env, slugify(body.name), route.id) : route.slug;
  await c.env.DB.prepare('UPDATE routes SET name = ?, slug = ?, description = ?, color = ?, sport = ?, updated_at = ? WHERE id = ?')
    .bind(name, slug, body.description ?? route.description, body.color ?? route.color, body.sport ?? route.sport ?? 'bike', Date.now(), route.id)
    .run();
  return c.json({ route: routeSummary((await getRoute(c.env, route.id))!) });
});

adminRoutes.put('/routes/:id/gpx', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  if (await liveOnRoute(c.env, route.id)) fail(409, 'Impossible de remplacer le tracé pendant un direct sur ce parcours.');
  const form = await c.req.parseBody();
  const imported = await importGpx(c.env, form.file);
  return c.json(await replaceTrack(c.env, route, imported));
});

// ---------- Simulation diffusée ----------

/**
 * Lance un direct simulé sur ce parcours : le serveur fait rouler un cycliste virtuel en temps
 * accéléré et le diffuse comme un vrai direct (prise de focus du site, lien d'invitation).
 * Remplace une simulation en cours ; refusé pendant une vraie sortie.
 */
adminRoutes.post('/routes/:id/simulate', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const body = await readJson(c, simulationSchema);
  const athlete = await athleteOr404(c.env, body.athleteId);
  await stopActiveSimulation(c.env, athlete.id);
  const active = await getActiveSession(c.env, athlete.id);
  if (active) fail(409, `Un vrai direct de ${athlete.name} est en cours sur « ${active.route_name} » : impossible de lancer une simulation.`);
  const s = await createLiveSession(c.env, route, athlete, { factor: body.factor, flatKmh: body.flatKmh, strava: body.strava });
  announceStart(c, s);
  return c.json({ session: sessionInfo(s), shareUrl: shareUrl(c.env, c.req.url, s), shareToken: s.share_token }, 201);
});

/**
 * Plusieurs personnes simulées ensemble sur ce parcours : même accélération, départ commun, chacune
 * sa vitesse. Tout est vérifié avant le premier lancement (vitesses, vrais directs en cours).
 */
adminRoutes.post('/routes/:id/simulate-group', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const body = await readJson(c, simulationGroupSchema);
  const sport = asSport(route.sport);
  for (const r of body.riders) checkSimSpeed(sport, r.flatKmh);
  const athletes = await Promise.all(body.riders.map((r) => athleteOr404(c.env, r.athleteId)));
  for (const a of athletes) {
    const active = await getActiveSession(c.env, a.id);
    if (active && active.sim_factor == null) fail(409, `Un vrai direct de ${a.name} est en cours sur « ${active.route_name} » : impossible de le simuler.`);
  }
  const sessions = [];
  for (const [i, a] of athletes.entries()) {
    await stopActiveSimulation(c.env, a.id);
    const s = await createLiveSession(c.env, route, a, { factor: body.factor, flatKmh: body.riders[i].flatKmh, strava: body.strava });
    announceStart(c, s);
    sessions.push({ session: sessionInfo(s), shareUrl: shareUrl(c.env, c.req.url, s) });
  }
  return c.json({ sessions }, 201);
});

// ---------- Sorties annoncées ----------

const allAnnouncements = async (env: Env) => (await listUpcoming(env, { limit: 100 })).map(announcementInfo);

adminRoutes.get('/announcements', async (c) => c.json({ announcements: await allAnnouncements(c.env) }));

adminRoutes.post('/announcements', async (c) => {
  const body = await readJson(c, announcementSchema);
  const [athlete, route] = await Promise.all([athleteOr404(c.env, body.athleteId), routeOr404(c.env, body.routeId)]);
  const a = await announce(c.env, athlete, route, body, publicUrl(c.env, c.req.url));
  return c.json({ announcement: announcementInfo(a), announcements: await allAnnouncements(c.env) }, 201);
});

adminRoutes.delete('/announcements/:id', async (c) => {
  if (!(await getAnnouncement(c.env, c.req.param('id')))) fail(404, 'Annonce introuvable.');
  await deleteAnnouncement(c.env, c.req.param('id'));
  return c.json({ announcements: await allAnnouncements(c.env) });
});

/** Directs en cours (vrais ou simulés, de toutes les personnes), pour les afficher dans l'admin. */
adminRoutes.get('/live', async (c) => {
  const open = await listOpenSessions(c.env);
  const sessions = open.map((s) => ({ session: sessionInfo(s), shareUrl: shareUrl(c.env, c.req.url, s) }));
  // « session » : le premier direct, pour les écrans d'avant.
  return c.json({ sessions, session: sessions[0]?.session ?? null, shareUrl: sessions[0]?.shareUrl });
});

// ---------- Éditeur de tracé et export ----------

adminRoutes.get('/routes/:id/track', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  return c.json({ track: toCompactPoints(await loadTrackPoints(c.env, route)) });
});

adminRoutes.put('/routes/:id/track', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  if (await liveOnRoute(c.env, route.id)) fail(409, 'Impossible de modifier le tracé pendant un direct sur ce parcours.');
  const len = Number(c.req.header('Content-Length') ?? 0);
  if (len > MAX_TRACK_BYTES) fail(413, 'Tracé trop lourd (12 Mo maximum).');
  const text = await c.req.text();
  if (text.length > MAX_TRACK_BYTES) fail(413, 'Tracé trop lourd (12 Mo maximum).');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    fail(400, 'JSON invalide.');
  }
  const points = parseTrackBody(body);
  const imported = await importPoints(c.env, route, points);
  return c.json(await replaceTrack(c.env, route, imported));
});

adminRoutes.get('/routes/:id/export.gpx', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const [points, checkpoints, profile] = await Promise.all([
    loadTrackPoints(c.env, route),
    listCheckpoints(c.env, route.id),
    loadProfile(c.env, route.profile_key),
  ]);
  const waypoints = checkpoints.map((cp) => ({
    lat: cp.lat,
    lon: cp.lon,
    ele: profileAt(profile, cp.distM).ele,
    name: cp.name,
    desc: cp.note,
    type: CHECKPOINT_LABELS[cp.kind] ?? cp.kind,
  }));
  const xml = buildRouteGpx(route.name, points, waypoints, route.description);
  return new Response(xml, {
    headers: {
      'Content-Type': 'application/gpx+xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="${route.slug}.gpx"`,
      'Cache-Control': 'no-store',
    },
  });
});

// ---------- Météo du départ (prévisions le long du parcours, 5 jours) ----------

adminRoutes.get('/routes/:id/forecast', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const result = await fetchRouteForecast(c.env, route.profile_key, await loadProfile(c.env, route.profile_key));
  if ('error' in result) fail(502, `Le service de prévisions météo ne répond pas (${result.error}). Réessayez dans un moment.`);
  return c.json(result.forecast);
});

// ---------- Côtes enregistrées (éditeur seulement, jamais montrées aux visiteurs) ----------

adminRoutes.get('/routes/:id/climbs', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const obj = await c.env.BUCKET.get(climbsKey(route.id));
  if (!obj) fail(404, 'Aucune côte enregistrée pour ce parcours.');
  const saved = (await obj.json()) as SavedClimbs;
  return c.json({ savedAt: saved.savedAt, streets: saved.streets, stale: saved.profileKey !== route.profile_key, climbs: saved.climbs });
});

adminRoutes.put('/routes/:id/climbs', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const len = Number(c.req.header('Content-Length') ?? 0);
  if (len > MAX_CLIMBS_BYTES) fail(413, 'Trop de côtes à enregistrer (8 Mo maximum).');
  const text = await c.req.text();
  if (text.length > MAX_CLIMBS_BYTES) fail(413, 'Trop de côtes à enregistrer (8 Mo maximum).');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    fail(400, 'JSON invalide.');
  }
  const { streets, climbs } = parseClimbsBody(body);
  const saved: SavedClimbs = { v: 1, savedAt: Date.now(), streets, profileKey: route.profile_key, climbs };
  await c.env.BUCKET.put(climbsKey(route.id), JSON.stringify(saved), { httpMetadata: { contentType: 'application/json' } });
  return c.json({ savedAt: saved.savedAt, streets, stale: false, count: climbs.length });
});

adminRoutes.delete('/routes/:id/climbs', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  await c.env.BUCKET.delete(climbsKey(route.id));
  return c.json({ ok: true });
});

adminRoutes.delete('/routes/:id', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  if (await liveOnRoute(c.env, route.id)) fail(409, 'Impossible de supprimer un parcours pendant un direct.');
  const sessions = await listSessions(c.env, { routeId: route.id });
  for (const s of sessions) await deletePrefix(c.env, `sessions/${s.id}/`);
  await deletePrefix(c.env, `routes/${route.id}/`);
  forgetProfile(route.profile_key);
  const ids = sessions.map((s) => s.id);
  const stmts: D1PreparedStatement[] = [];
  for (const sid of ids) {
    stmts.push(c.env.DB.prepare('DELETE FROM messages WHERE session_id = ?').bind(sid));
    stmts.push(c.env.DB.prepare('DELETE FROM checkpoint_passes WHERE session_id = ?').bind(sid));
    stmts.push(c.env.DB.prepare('DELETE FROM segment_results WHERE session_id = ?').bind(sid));
  }
  stmts.push(c.env.DB.prepare('DELETE FROM sessions WHERE route_id = ?').bind(route.id));
  stmts.push(c.env.DB.prepare('DELETE FROM announcements WHERE route_id = ?').bind(route.id));
  stmts.push(c.env.DB.prepare('DELETE FROM checkpoints WHERE route_id = ?').bind(route.id));
  stmts.push(c.env.DB.prepare('DELETE FROM segments WHERE route_id = ?').bind(route.id));
  stmts.push(c.env.DB.prepare('DELETE FROM routes WHERE id = ?').bind(route.id));
  await c.env.DB.batch(stmts);
  return c.json({ ok: true });
});

// ---------- Checkpoints ----------

function snap(profile: RouteProfile, body: { lat?: number; lon?: number; distM?: number }) {
  let distM: number;
  if (body.distM !== undefined) distM = Math.max(0, Math.min(profile.totalDist, body.distM));
  else if (body.lat !== undefined && body.lon !== undefined) distM = new RouteMatcher(profile).global(body.lat, body.lon, null).dist;
  else fail(400, 'Position du checkpoint manquante (lat/lon ou distance).');
  const at = profileAt(profile, distM);
  return { distM: Math.round(distM), lat: at.lat, lon: at.lon };
}

adminRoutes.post('/routes/:id/checkpoints', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const body = await readJson(c, checkpointSchema);
  const profile = await loadProfile(c.env, route.profile_key);
  const pos = snap(profile, body);
  const id = newId('c');
  await c.env.DB.prepare('INSERT INTO checkpoints (id, route_id, name, kind, lat, lon, dist_m, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, route.id, body.name, body.kind, pos.lat, pos.lon, pos.distM, body.note ?? '')
    .run();
  await notifyLiveRoute(c.env, route.id);
  const cp = (await listCheckpoints(c.env, route.id)).find((x) => x.id === id);
  return c.json({ checkpoint: cp }, 201);
});

adminRoutes.patch('/checkpoints/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM checkpoints WHERE id = ?').bind(c.req.param('id')).first<{
    id: string;
    route_id: string;
    name: string;
    kind: string;
    note: string;
    lat: number;
    lon: number;
    dist_m: number;
  }>();
  if (!row) fail(404, 'Checkpoint introuvable.');
  const body = await readJson(c, checkpointPatchSchema);
  const route = await routeOr404(c.env, row.route_id);
  let pos = { distM: row.dist_m, lat: row.lat, lon: row.lon };
  if (body.distM !== undefined || (body.lat !== undefined && body.lon !== undefined)) {
    pos = snap(await loadProfile(c.env, route.profile_key), body);
  }
  await c.env.DB.prepare('UPDATE checkpoints SET name = ?, kind = ?, note = ?, lat = ?, lon = ?, dist_m = ? WHERE id = ?')
    .bind(body.name ?? row.name, body.kind ?? row.kind, body.note ?? row.note, pos.lat, pos.lon, pos.distM, row.id)
    .run();
  await notifyLiveRoute(c.env, route.id);
  const cp = (await listCheckpoints(c.env, route.id)).find((x) => x.id === row.id);
  return c.json({ checkpoint: cp });
});

adminRoutes.delete('/checkpoints/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT route_id FROM checkpoints WHERE id = ?').bind(c.req.param('id')).first<{ route_id: string }>();
  if (!row) fail(404, 'Checkpoint introuvable.');
  await c.env.DB.prepare('DELETE FROM checkpoints WHERE id = ?').bind(c.req.param('id')).run();
  await notifyLiveRoute(c.env, row.route_id);
  return c.json({ ok: true });
});

// ---------- Segments ----------

function segmentRange(profile: RouteProfile, startM: number, endM: number) {
  const s = Math.max(0, Math.min(startM, endM));
  const e = Math.min(profile.totalDist, Math.max(startM, endM));
  if (e - s < 50) fail(400, 'Un segment doit mesurer au moins 50 m.');
  return { startM: Math.round(s), endM: Math.round(e), stats: segmentStats(profile, s, e) };
}

adminRoutes.post('/routes/:id/segments', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const body = await readJson(c, segmentSchema);
  const profile = await loadProfile(c.env, route.profile_key);
  const r = segmentRange(profile, body.startM, body.endM);
  const id = newId('g');
  await c.env.DB.prepare(
    'INSERT INTO segments (id, route_id, name, kind, color, start_m, end_m, gain_m, avg_grade, max_grade) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )
    .bind(id, route.id, body.name, body.kind, body.color ?? SEGMENT_COLORS[body.kind] ?? '#ff9f1c', r.startM, r.endM, r.stats.gainM, r.stats.avgGrade, r.stats.maxGrade)
    .run();
  await notifyLiveRoute(c.env, route.id);
  const seg = (await listSegments(c.env, route.id)).find((x) => x.id === id);
  return c.json({ segment: seg }, 201);
});

/** Remplace tous les segments du parcours (découpage automatique), en une seule écriture. */
adminRoutes.put('/routes/:id/segments', async (c) => {
  const route = await routeOr404(c.env, c.req.param('id'));
  const body = await readJson(c, segmentsReplaceSchema);
  const profile = await loadProfile(c.env, route.profile_key);
  const rows = body.segments.map((s) => ({ ...s, r: segmentRange(profile, s.startM, s.endM) }));
  const stmts: D1PreparedStatement[] = [c.env.DB.prepare('DELETE FROM segments WHERE route_id = ?').bind(route.id)];
  for (const s of rows) {
    stmts.push(
      c.env.DB.prepare(
        'INSERT INTO segments (id, route_id, name, kind, color, start_m, end_m, gain_m, avg_grade, max_grade) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      ).bind(newId('g'), route.id, s.name, s.kind, s.color ?? SEGMENT_COLORS[s.kind] ?? '#ff9f1c', s.r.startM, s.r.endM, s.r.stats.gainM, s.r.stats.avgGrade, s.r.stats.maxGrade),
    );
  }
  await c.env.DB.batch(stmts);
  await notifyLiveRoute(c.env, route.id);
  return c.json({ segments: await listSegments(c.env, route.id) });
});

adminRoutes.patch('/segments/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT * FROM segments WHERE id = ?').bind(c.req.param('id')).first<{
    id: string;
    route_id: string;
    name: string;
    kind: string;
    color: string;
    start_m: number;
    end_m: number;
  }>();
  if (!row) fail(404, 'Segment introuvable.');
  const body = await readJson(c, segmentPatchSchema);
  const route = await routeOr404(c.env, row.route_id);
  const profile = await loadProfile(c.env, route.profile_key);
  const r = segmentRange(profile, body.startM ?? row.start_m, body.endM ?? row.end_m);
  await c.env.DB.prepare(
    'UPDATE segments SET name = ?, kind = ?, color = ?, start_m = ?, end_m = ?, gain_m = ?, avg_grade = ?, max_grade = ? WHERE id = ?',
  )
    .bind(body.name ?? row.name, body.kind ?? row.kind, body.color ?? row.color, r.startM, r.endM, r.stats.gainM, r.stats.avgGrade, r.stats.maxGrade, row.id)
    .run();
  await notifyLiveRoute(c.env, route.id);
  const seg = (await listSegments(c.env, route.id)).find((x) => x.id === row.id);
  return c.json({ segment: seg });
});

adminRoutes.delete('/segments/:id', async (c) => {
  const row = await c.env.DB.prepare('SELECT route_id FROM segments WHERE id = ?').bind(c.req.param('id')).first<{ route_id: string }>();
  if (!row) fail(404, 'Segment introuvable.');
  await c.env.DB.prepare('DELETE FROM segments WHERE id = ?').bind(c.req.param('id')).run();
  await notifyLiveRoute(c.env, row.route_id);
  return c.json({ ok: true });
});

// ---------- Sessions ----------

adminRoutes.get('/sessions', async (c) => {
  const sessions = await listSessions(c.env);
  const base = publicUrl(c.env, c.req.url);
  return c.json({
    sessions: sessions.map((s) => ({
      ...sessionInfo(s),
      shareToken: s.share_token,
      shareUrl: `${base}/live?k=${encodeURIComponent(s.share_token)}`,
      summary: sessionSummary(s),
      strava: sessionStrava(s),
    })),
  });
});

adminRoutes.post('/sessions/:id/strava', queueSessionStrava);

adminRoutes.post('/sessions/:id/stop', async (c) => {
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Sortie introuvable.');
  if (s.status !== 'live' && s.status !== 'paused') return c.json({ ok: true, status: s.status });
  const res = await liveStub(c.env, s.id).stop('finished');
  if ('error' in res) {
    await c.env.DB.prepare("UPDATE sessions SET status = 'aborted', ended_at = ? WHERE id = ?").bind(Date.now(), s.id).run();
    return c.json({ ok: true, status: 'aborted' });
  }
  return c.json(res);
});

adminRoutes.post('/sessions/:id/link', async (c) => {
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Sortie introuvable.');
  const token = randomToken(16);
  await c.env.DB.prepare('UPDATE sessions SET share_token = ? WHERE id = ?').bind(token, s.id).run();
  return c.json({ shareToken: token, shareUrl: `${publicUrl(c.env, c.req.url)}/live?k=${encodeURIComponent(token)}` });
});

adminRoutes.get('/sessions/:id/gpx', async (c) => {
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Sortie introuvable.');
  if (s.status !== 'live' && s.status !== 'paused') return exportSessionGpx(c);
  const res = await liveStub(c.env, s.id).track(0, 'admin');
  if ('error' in res) fail(res.status, res.error);
  return gpxResponse(buildGpx(sessionGpxName(s), decodeTrack(res.track), { type: GPX_TYPE[asSport(s.sport)] }), sessionGpxFile(s));
});

adminRoutes.delete('/sessions/:id', async (c) => {
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Sortie introuvable.');
  if (s.status === 'live' || s.status === 'paused') fail(409, "Arrêtez d'abord ce direct avant de le supprimer.");
  await purgeSession(c.env, s.id);
  return c.json({ ok: true });
});

// ---------- Messages et bannissements ----------

adminRoutes.get('/messages', async (c) => c.json({ messages: await adminMessages(c.env, c.req.query('session') || undefined) }));

async function messageSession(env: Env, id: string) {
  const row = await env.DB.prepare('SELECT session_id FROM messages WHERE id = ?').bind(id).first<{ session_id: string }>();
  if (!row) fail(404, 'Message introuvable.');
  return row.session_id;
}

adminRoutes.patch('/messages/:id', async (c) => {
  const id = c.req.param('id');
  const sessionId = await messageSession(c.env, id);
  const { hidden } = await readJson(c, hiddenSchema);
  await c.env.DB.prepare('UPDATE messages SET hidden = ? WHERE id = ?').bind(hidden ? 1 : 0, id).run();
  if (hidden) await liveStub(c.env, sessionId).hideMessage(id);
  return c.json({ ok: true });
});

adminRoutes.delete('/messages/:id', async (c) => {
  const id = c.req.param('id');
  const sessionId = await messageSession(c.env, id);
  // Photo ou vidéo : ses fichiers partent avec le message.
  const row = await c.env.DB.prepare('SELECT media FROM messages WHERE id = ?').bind(id).first<{ media: string | null }>();
  if (row?.media) await deleteMediaFiles(c.env, sessionId, id, JSON.parse(row.media) as MessageMedia);
  await c.env.DB.prepare('DELETE FROM messages WHERE id = ?').bind(id).run();
  await liveStub(c.env, sessionId).hideMessage(id);
  return c.json({ ok: true });
});

adminRoutes.get('/bans', async (c) => {
  const { results } = await c.env.DB.prepare('SELECT * FROM bans ORDER BY created_at DESC').all<{
    id: string;
    kind: string;
    value: string;
    created_at: number;
  }>();
  return c.json({ bans: results.map((b) => ({ id: b.id, kind: b.kind, value: b.value, createdAt: b.created_at })) });
});

adminRoutes.post('/bans', async (c) => {
  const body = await readJson(c, banSchema);
  const value = body.kind === 'pseudo' ? body.value.toLowerCase() : body.value;
  await c.env.DB.prepare('INSERT OR IGNORE INTO bans (id, kind, value, created_at) VALUES (?, ?, ?, ?)')
    .bind(newId('b'), body.kind, value, Date.now())
    .run();
  return c.json({ ok: true }, 201);
});

adminRoutes.delete('/bans/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM bans WHERE id = ?').bind(c.req.param('id')).run();
  return c.json({ ok: true });
});

// ---------- Réglages ----------

/** Réglages du site ; le nom et le poids sont ceux de la personne principale (onglet PERSONNES). */
async function siteSettings(env: Env): Promise<Settings> {
  return sessionSettings(await getSettings(env), await mainAthlete(env));
}

/** Garde « riderName » et « massKg » des réglages en phase avec la personne principale. */
async function syncMainSettings(env: Env, main: AthleteRow) {
  await saveSettings(env, { ...(await getSettings(env)), riderName: main.name, massKg: main.mass_kg });
}

adminRoutes.get('/settings', async (c) => c.json(await siteSettings(c.env)));

adminRoutes.put('/settings', async (c) => {
  const patch = await readJson(c, settingsSchema);
  const { riderName, massKg, ...rest } = patch;
  await saveSettings(c.env, { ...(await getSettings(c.env)), ...rest });
  if (riderName != null || massKg != null) {
    const main = await updateAthlete(c.env, await mainAthlete(c.env), { name: riderName, massKg });
    await syncMainSettings(c.env, main);
  }
  await refreshOpenSessions(c.env);
  return c.json(await siteSettings(c.env));
});
