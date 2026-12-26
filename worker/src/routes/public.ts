import {
  decodeTrack,
  encodeTrack,
  HOUR_MS,
  nearestHour,
  windGridSpecs,
  type CompactTrack,
  type ControlEvent,
  type Settings,
  type Weather,
} from '@pixel-ride/shared';
import { Hono, type Context } from 'hono';
import type { AppEnv, Env } from '../env';
import { announcementInfo, listUpcoming } from '../lib/announcements';
import { adminMode, identifyAdmin } from '../lib/auth';
import { athleteInfo, getAthleteBySlug, listAthletes, mainAthlete } from '../lib/athletes';
import {
  getLastFinishedSession,
  getRoute,
  getSession,
  getSettings,
  isBanned,
  listCheckpoints,
  listOpenSessions,
  listRoutes,
  listSegments,
  listSessions,
  loadCompactProfile,
  replayCounts,
  routeSummary,
  sessionInfo,
  sessionSummary,
  type RouteRow,
  type SessionRow,
  mediaMessage,
  sessionMedia,
} from '../lib/db';
import { mediaKey, parseRange, posterKey } from '../lib/media';
import { notifyChat } from '../lib/push';
import { routeGpxResponse } from '../lib/routes-service';
import { fetchWindField } from '../lib/openmeteo';
import { claimPairing } from '../lib/pairing';
import { messageSchema, pairClaimSchema, readJson } from '../lib/schemas';
import { verifyTurnstile } from '../lib/turnstile';
import { cleanText, clientIp, fail, publicUrl, safeEqual, sha256Hex, signToken, verifyToken } from '../lib/util';

export const publicRoutes = new Hono<AppEnv>();

// Appairage du téléphone : le code du QR code de l'admin (usage unique, 10 min) contre le jeton d'appareil.
publicRoutes.post('/pair', async (c) => {
  if (c.env.LOGIN_LIMITER) {
    const { success } = await c.env.LOGIN_LIMITER.limit({ key: `pair:${clientIp(c)}` });
    if (!success) fail(429, 'Trop de tentatives, réessayez dans une minute.');
  }
  const { code } = await readJson(c, pairClaimSchema);
  const { token, athlete } = await claimPairing(c.env, code);
  return c.json({ token, server: publicUrl(c.env, c.req.url), athlete });
});

/** Personnes suivies (nom, page, couleur) et qui est en direct en ce moment. */
async function publicAthletes(env: Env, open: SessionRow[]) {
  const athletes = await listAthletes(env);
  return athletes.map((a) => ({ ...athleteInfo(a), live: open.some((s) => s.athlete_id === a.id) }));
}

publicRoutes.get('/athletes', async (c) => c.json({ athletes: await publicAthletes(c.env, await listOpenSessions(c.env)) }));

/** Page d'une personne : ses replays (les vraies sorties si le direct est public ou pour l'admin, les simulations toujours). */
publicRoutes.get('/athletes/:slug', async (c) => {
  const a = await getAthleteBySlug(c.env, c.req.param('slug'));
  if (!a) fail(404, 'Personne introuvable.');
  const [settings, admin] = await Promise.all([getSettings(c.env), identifyAdmin(c)]);
  const showReal = settings.visibility === 'public' || !!admin;
  const sessions = (await listSessions(c.env, { athleteId: a.id }))
    .filter((s) => s.status === 'finished' && (showReal || s.sim_factor != null))
    .slice(0, 50)
    .map((s) => ({ ...sessionInfo(s), summary: sessionSummary(s) }));
  const upcoming = (await listUpcoming(c.env, { athleteId: a.id, limit: 5 })).map(announcementInfo);
  return c.json({ athlete: athleteInfo(a), sessions, upcoming });
});

export function liveStub(env: Env, sessionId: string) {
  return env.LIVE.get(env.LIVE.idFromName(sessionId));
}

export async function ipHashOf(c: Context<AppEnv>): Promise<string> {
  const salt = c.env.IP_SALT ?? `pixel-ride:${c.env.DEVICE_TOKEN ?? ''}`;
  return (await sha256Hex(`${salt}:${clientIp(c)}`)).slice(0, 24);
}

function liveToken(c: Context<AppEnv>): string | undefined {
  return c.req.header('X-Live-Token') ?? c.req.query('k') ?? undefined;
}

/**
 * Le visiteur peut-il voir cette session ? (public, admin ou jeton de partage)
 * Une simulation ne contient aucune vraie position : tout le monde la voit, comme un vrai direct public.
 */
async function canSee(c: Context<AppEnv>, s: SessionRow, settings: Settings): Promise<{ ok: boolean; admin: boolean }> {
  const admin = !!(await identifyAdmin(c));
  if (admin || settings.visibility === 'public' || s.sim_factor != null) return { ok: true, admin };
  const token = liveToken(c);
  return { ok: !!token && (await safeEqual(token, s.share_token)), admin };
}

const SIM_STAGE_CLEAR_MS = 15 * 60_000;

/**
 * État du site : les directs en cours (plusieurs personnes peuvent rouler en même temps), sinon le
 * STAGE CLEAR de la dernière sortie, sinon rien. « ?athlete=<page> » : seulement cette personne.
 * « session » est le direct mis en avant (une vraie sortie avant une simulation).
 */
publicRoutes.get('/state', async (c) => {
  const slug = c.req.query('athlete');
  const person = slug ? await getAthleteBySlug(c.env, slug) : null;
  if (slug && !person) fail(404, 'Personne introuvable.');
  const [open, settings, admin, main] = await Promise.all([listOpenSessions(c.env), getSettings(c.env), identifyAdmin(c), mainAthlete(c.env)]);
  const base = {
    messagesEnabled: settings.messagesEnabled,
    turnstileSiteKey: c.env.TURNSTILE_SITE_KEY || null,
    isAdmin: !!admin,
    adminMode: adminMode(c.env),
    delayMin: settings.broadcastDelayMin,
    riderName: (person ?? main).name,
    athlete: person ? athleteInfo(person) : null,
    athletes: await publicAthletes(c.env, open),
    /** Prochaines sorties annoncées (de la personne de la page, sinon de tout le monde). */
    upcoming: (await listUpcoming(c.env, { athleteId: person?.id, limit: 6 })).map(announcementInfo),
  };
  const token = liveToken(c);
  const tokenOk = async (s: SessionRow) =>
    !!admin || settings.visibility === 'public' || s.sim_factor != null || (!!token && (await safeEqual(token, s.share_token)));
  const mine = person ? open.filter((s) => s.athlete_id === person.id) : open;
  if (mine.length) {
    const lives = await Promise.all(
      mine.map(async (s) => {
        const ok = await tokenOk(s);
        return { session: ok ? sessionInfo(s) : null, needsToken: !ok, shareToken: admin ? s.share_token : null };
      }),
    );
    // Mis en avant : le premier direct visible (les vraies sorties passent avant les simulations).
    const featured = lives.find((l) => l.session) ?? lives[0];
    return c.json({ mode: 'live', ...featured, lives, ...base });
  }
  // Après une simulation, son STAGE CLEAR ne reste affiché qu'un quart d'heure (puis celui de la dernière vraie sortie).
  const [lastReal, lastSim] = await Promise.all([getLastFinishedSession(c.env, false, person?.id), getLastFinishedSession(c.env, true, person?.id)]);
  const now = Date.now();
  const simFresh = lastSim?.ended_at && now - lastSim.ended_at < SIM_STAGE_CLEAR_MS && (!lastReal?.ended_at || lastSim.ended_at > lastReal.ended_at);
  const last = simFresh ? lastSim : lastReal;
  if (last?.ended_at && now - last.ended_at < settings.stageClearHours * 3600_000 && (await tokenOk(last))) {
    return c.json({ mode: 'stage_clear', session: sessionInfo(last), summary: sessionSummary(last), needsToken: false, lives: [], ...base });
  }
  return c.json({ mode: 'idle', session: null, needsToken: false, lives: [], ...base });
});

publicRoutes.get('/routes', async (c) => {
  const [routes, counts, settings, admin] = await Promise.all([listRoutes(c.env), replayCounts(c.env), getSettings(c.env), identifyAdmin(c)]);
  // Nombre de replays de chaque parcours, comptés comme sur sa page : les vraies sorties seulement si le
  // direct est public (ou pour l'admin), les simulations toujours.
  const showReal = settings.visibility === 'public' || !!admin;
  return c.json({
    routes: routes.map((r) => {
      const n = counts.get(r.id);
      return { ...routeSummary(r), replays: { rides: showReal ? (n?.rides ?? 0) : 0, sims: n?.sims ?? 0 } };
    }),
  });
});

publicRoutes.get('/routes/:slug', async (c) => {
  const route = await getRoute(c.env, c.req.param('slug'));
  if (!route) fail(404, 'Parcours introuvable.');
  const [profile, checkpoints, segments, settings, admin] = await Promise.all([
    loadCompactProfile(c.env, route.profile_key),
    listCheckpoints(c.env, route.id),
    listSegments(c.env, route.id),
    getSettings(c.env),
    identifyAdmin(c),
  ]);
  // Replays : les vraies sorties si le direct est public (ou pour l'admin), les simulations terminées toujours.
  const showReal = settings.visibility === 'public' || !!admin;
  const sessions = (await listSessions(c.env, { routeId: route.id }))
    .filter((s) => s.status === 'finished' && (showReal || s.sim_factor != null))
    .map((s) => ({ ...sessionInfo(s), summary: sessionSummary(s) }));
  const upcoming = (await listUpcoming(c.env, { routeId: route.id, limit: 5 })).map(announcementInfo);
  return c.json({ route: routeSummary(route), profile, checkpoints, segments, sessions, upcoming, isAdmin: !!admin });
});

/** Tracé du parcours en GPX, pour tous (le tracé est déjà affiché sur la carte du parcours). */
publicRoutes.get('/routes/:slug/export.gpx', async (c) => {
  const route = await getRoute(c.env, c.req.param('slug'));
  if (!route) fail(404, 'Parcours introuvable.');
  return routeGpxResponse(c.env, route);
});

/** Prévisions disponibles : 90 jours en arrière, 15 jours en avant. */
const WIND_PAST_MS = 90 * 86_400_000;
const WIND_FUTURE_MS = 15 * 86_400_000;

/** Champ de vent réel autour d'un parcours, à l'heure ronde la plus proche de t (bornée). */
async function windResponse(c: Context<AppEnv>, bbox: [number, number, number, number], t: number, min: number, max: number) {
  const now = Date.now();
  const hour = nearestHour(Math.min(max, Math.max(min, t)));
  if (hour < now - WIND_PAST_MS || hour > now + WIND_FUTURE_MS) return c.json({ t: hour, grids: [] });
  const field = await fetchWindField(c.env, windGridSpecs(bbox), hour, now);
  if (!field) {
    c.header('Cache-Control', 'no-store');
    return c.json({ t: hour, grids: [] });
  }
  c.header('Cache-Control', 'public, max-age=600');
  return c.json(field);
}

const routeBbox = (r: RouteRow) => routeSummary(r).bbox;

const queryTime = (c: Context<AppEnv>) => {
  const t = Number(c.req.query('t'));
  return Number.isFinite(t) && t > 0 ? t : Date.now();
};

/** Vent autour d'un parcours (aperçu local) : de l'heure passée aux trois prochains jours. */
publicRoutes.get('/routes/:slug/wind', async (c) => {
  const route = await getRoute(c.env, c.req.param('slug'));
  if (!route) fail(404, 'Parcours introuvable.');
  const now = Date.now();
  return windResponse(c, routeBbox(route), queryTime(c), now - 3 * HOUR_MS, now + 3 * 24 * HOUR_MS);
});

/** Vent d'une sortie (direct, simulation ou replay) : t borné à la durée de la sortie (temps simulé compris). */
publicRoutes.get('/sessions/:id/wind', async (c) => {
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Sortie introuvable.');
  const settings = await getSettings(c.env);
  if (!(await canSee(c, s, settings)).ok) fail(403, "Ce direct est privé : il faut le lien d'invitation.");
  const route = (await getRoute(c.env, s.route_id))!;
  // Fin de la sortie : durée du bilan si elle est terminée, sinon horloge (accélérée pour une simulation).
  const summary = sessionSummary(s);
  const now = Date.now();
  const end = summary
    ? s.started_at + summary.elapsedS * 1000
    : s.started_at + (Math.max(now, s.started_at) - s.started_at) * (s.sim_factor ?? 1);
  return windResponse(c, routeBbox(route), queryTime(c), s.started_at - HOUR_MS, Math.max(end, s.ended_at ?? 0) + HOUR_MS);
});

publicRoutes.get('/sessions/:id', async (c) => {
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Sortie introuvable.');
  const settings = await getSettings(c.env);
  const access = await canSee(c, s, settings);
  if (!access.ok) fail(403, "Ce direct est privé : il faut le lien d'invitation.");
  const route = (await getRoute(c.env, s.route_id))!;
  const [profile, checkpoints, segments] = await Promise.all([
    loadCompactProfile(c.env, route.profile_key),
    listCheckpoints(c.env, route.id),
    listSegments(c.env, route.id),
  ]);
  return c.json({
    session: sessionInfo(s),
    summary: sessionSummary(s),
    route: routeSummary(route),
    profile,
    checkpoints,
    segments,
    // Nom et poids de la personne de la sortie (calcul des watts et des kcal du replay).
    settings: {
      pauseSpeedKmh: settings.pauseSpeedKmh,
      pauseDelayS: settings.pauseDelayS,
      riderName: s.athlete_name ?? settings.riderName,
      massKg: s.athlete_mass_kg ?? settings.massKg,
    },
  });
});

interface ArchivedTrack {
  track: CompactTrack;
  controls: ControlEvent[];
  weather: Weather[];
}

publicRoutes.get('/sessions/:id/track', async (c) => {
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Sortie introuvable.');
  const settings = await getSettings(c.env);
  const access = await canSee(c, s, settings);
  if (!access.ok) fail(403, "Ce direct est privé : il faut le lien d'invitation.");
  const from = Number(c.req.query('from') ?? 0) || 0;
  if (s.status === 'live' || s.status === 'paused') {
    const res = await liveStub(c.env, s.id).track(from, access.admin ? 'admin' : 'viewer');
    if ('error' in res) fail(res.status, res.error);
    return c.json({ session: sessionInfo(s), ...res });
  }
  if (!s.track_key) return c.json({ session: sessionInfo(s), track: encodeTrack([]), controls: [], weather: [] });
  const obj = await c.env.BUCKET.get(`${s.track_key}${access.admin ? 'full' : 'public'}.json`);
  if (!obj) fail(404, 'Trace archivée introuvable.');
  const data = await obj.json<ArchivedTrack>();
  const track = from > 0 ? encodeTrack(decodeTrack(data.track).filter((p) => p.t > from)) : data.track;
  return c.json({ session: sessionInfo(s), track, controls: data.controls, weather: data.weather });
});

/** Photos et vidéos d'une sortie (direct ou replay), dans l'ordre des prises de vue. */
publicRoutes.get('/sessions/:id/media', async (c) => {
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Sortie introuvable.');
  const access = await canSee(c, s, await getSettings(c.env));
  if (!access.ok) fail(403, "Ce direct est privé : il faut le lien d'invitation.");
  return c.json({ media: await sessionMedia(c.env, s.id, access.admin) });
});

/** Fichier d'une photo ou d'une vidéo (plages d'octets pour la lecture des vidéos), ou image d'attente. */
async function serveMedia(c: Context<AppEnv>, poster: boolean) {
  const s = await getSession(c.env, c.req.param('id')!);
  if (!s) fail(404, 'Sortie introuvable.');
  const access = await canSee(c, s, await getSettings(c.env));
  if (!access.ok) fail(403, "Ce direct est privé : il faut le lien d'invitation.");
  const m = await mediaMessage(c.env, s.id, c.req.param('mid')!);
  if (!m?.media || (!access.admin && (m.hidden || (m.visibleAt ?? 0) > Date.now())) || (poster && !m.media.poster)) fail(404, 'Photo introuvable.');
  const key = poster ? posterKey(s.id, m.id) : mediaKey(s.id, m.id, m.media.kind);
  const range = parseRange(c.req.header('Range'));
  let obj: R2ObjectBody | null;
  try {
    obj = await c.env.BUCKET.get(key, range ? { range } : undefined);
  } catch {
    return new Response('Plage invalide', { status: 416 });
  }
  if (!obj) fail(404, 'Fichier introuvable.');
  const headers = new Headers({
    'Content-Type': poster || m.media.kind === 'photo' ? 'image/jpeg' : 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=86400',
    'X-Content-Type-Options': 'nosniff',
    ETag: obj.httpEtag,
  });
  if (!range) {
    headers.set('Content-Length', String(obj.size));
    return new Response(obj.body, { headers });
  }
  const r = obj.range as { offset?: number; length?: number; suffix?: number } | undefined;
  const offset = r?.suffix != null ? Math.max(0, obj.size - r.suffix) : (r?.offset ?? 0);
  const length = r?.suffix != null ? obj.size - offset : (r?.length ?? obj.size - offset);
  headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${obj.size}`);
  headers.set('Content-Length', String(length));
  return new Response(obj.body, { status: 206, headers });
}

publicRoutes.get('/sessions/:id/media/:mid', (c) => serveMedia(c, false));
publicRoutes.get('/sessions/:id/media/:mid/poster', (c) => serveMedia(c, true));

publicRoutes.get('/live/:id/ws', async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') fail(426, 'Connexion WebSocket attendue.');
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Sortie introuvable.');
  if (s.status !== 'live' && s.status !== 'paused') fail(410, 'Ce direct est terminé.');
  const settings = await getSettings(c.env);
  if (!(await canSee(c, s, settings)).ok) fail(403, "Ce direct est privé : il faut le lien d'invitation.");
  const headers = new Headers(c.req.raw.headers);
  headers.set('X-Role', 'viewer');
  return liveStub(c.env, s.id).fetch(new Request('https://live/ws', { headers }));
});

publicRoutes.post('/live/:id/messages', async (c) => {
  const body = await readJson(c, messageSchema);
  const s = await getSession(c.env, c.req.param('id'));
  if (!s) fail(404, 'Sortie introuvable.');
  if (s.status !== 'live' && s.status !== 'paused') fail(410, 'Ce direct est terminé : les messages sont fermés.');
  const settings = await getSettings(c.env);
  if (!settings.messagesEnabled) fail(403, 'Les messages sont désactivés pour ce direct.');
  if (!(await canSee(c, s, settings)).ok) fail(403, "Ce direct est privé : il faut le lien d'invitation.");
  const author = cleanText(body.author).slice(0, 24);
  const text = cleanText(body.text).slice(0, 140);
  if (!author) fail(400, 'Choisissez un pseudo.');
  if (!text) fail(400, 'Message vide.');
  const ipHash = await ipHashOf(c);
  if (await isBanned(c.env, author, ipHash)) fail(403, 'Vous ne pouvez plus envoyer de messages sur ce site.');
  if (c.env.MSG_LIMITER) {
    const { success } = await c.env.MSG_LIMITER.limit({ key: ipHash });
    if (!success) fail(429, 'Doucement ! Trop de messages, réessayez dans une minute.');
  }
  let pass: string | null = null;
  if (c.env.TURNSTILE_SECRET_KEY) {
    const secret = `pass:${c.env.TURNSTILE_SECRET_KEY}`;
    const passOk = await verifyToken(secret, body.pass, ipHash);
    if (!passOk && !(await verifyTurnstile(c.env, body.turnstileToken, clientIp(c)))) {
      fail(403, 'Vérification anti-robot échouée, réessayez.', { needTurnstile: true });
    }
    pass = passOk ? body.pass! : await signToken(secret, ipHash, 24 * 3600_000);
  }
  const res = await liveStub(c.env, s.id).postMessage({ author, text, ipHash, fromRider: false });
  if ('error' in res) fail(res.status, res.error);
  // Appareils abonnés qui ont demandé les messages du chat (réglage de l'admin).
  c.executionCtx.waitUntil(notifyChat(c.env, s, res.message.author, res.message.text, publicUrl(c.env, c.req.url)));
  return c.json({ message: res.message, pass }, 201);
});
