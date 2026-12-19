// Points d'entrée Strava partagés par l'admin et l'application (réglages, liaison, envoi d'une
// sortie, export GPX) et page de retour de Strava après l'autorisation.
import { asSport, buildGpx } from '@pixel-ride/shared';
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { requestAthlete } from '../lib/athletes';
import { getSession } from '../lib/db';
import { readJson, stravaAppSchema, stravaPrefsSchema } from '../lib/schemas';
import {
  assertCanUpload,
  finishedTrack,
  forgetStravaApp,
  gpxResponse,
  markStravaQueued,
  saveStravaApp,
  saveStravaPrefs,
  sessionGpxFile,
  sessionGpxName,
  sessionStrava,
  stravaAuthorizeUrl,
  stravaCallback,
  stravaStatus,
  unlinkStrava,
  type LinkOrigin,
  GPX_TYPE,
} from '../lib/strava';
import { fail, publicUrl } from '../lib/util';
import { liveStub } from './public';

const site = (c: Context<AppEnv>) => publicUrl(c.env, c.req.url);

/** /strava : état, clés de l'application, préférences, liaison et retrait du compte (par personne). */
export function stravaSettingsRoutes(origin: LinkOrigin) {
  const r = new Hono<AppEnv>();
  const status = async (c: Context<AppEnv>, aid: string) => c.json(await stravaStatus(c.env, site(c), aid));
  r.get('/', async (c) => status(c, (await requestAthlete(c)).id));
  r.put('/app', async (c) => {
    const a = await requestAthlete(c);
    const { clientId, clientSecret } = await readJson(c, stravaAppSchema);
    await saveStravaApp(c.env, a.id, clientId, clientSecret);
    return status(c, a.id);
  });
  r.delete('/app', async (c) => {
    const a = await requestAthlete(c);
    await forgetStravaApp(c.env, a.id);
    return status(c, a.id);
  });
  r.put('/prefs', async (c) => {
    const a = await requestAthlete(c);
    await saveStravaPrefs(c.env, a.id, await readJson(c, stravaPrefsSchema));
    return status(c, a.id);
  });
  r.post('/link', async (c) => c.json({ url: await stravaAuthorizeUrl(c.env, site(c), origin, (await requestAthlete(c)).id) }));
  r.delete('/', async (c) => {
    const a = await requestAthlete(c);
    await unlinkStrava(c.env, a.id);
    return status(c, a.id);
  });
  return r;
}

async function endedSession(c: Context<AppEnv>, onlyFinished: boolean) {
  const s = await getSession(c.env, c.req.param('id')!);
  if (!s) fail(404, 'Sortie introuvable.');
  if (s.status === 'live' || s.status === 'paused') fail(409, 'Ce direct est encore en cours.');
  if (onlyFinished && s.status !== 'finished') fail(409, 'Cette sortie a été interrompue : elle ne peut pas être envoyée sur Strava.');
  return s;
}

/** POST /sessions/:id/strava : (r)envoyer une sortie terminée sur Strava. */
export async function queueSessionStrava(c: Context<AppEnv>) {
  const s = await endedSession(c, true);
  // La sortie part sur le compte Strava de la personne qui l'a faite.
  await assertCanUpload(c.env, site(c), s.athlete_id);
  const st = sessionStrava(s);
  if (st.status === 'queued' || st.status === 'uploading') return c.json({ strava: st }, 202);
  if (st.status === 'done') fail(409, 'Cette sortie est déjà sur Strava.', { strava: st });
  await markStravaQueued(c.env, s.id);
  const res = await liveStub(c.env, s.id).queueStrava(s.id);
  if (!res.ok) fail(409, 'Ce direct est encore en cours.');
  return c.json({ strava: sessionStrava((await getSession(c.env, s.id))!) }, 202);
}

/** GET /sessions/:id/export.gpx : trace d'une sortie terminée (à importer dans Garmin Connect). */
export async function exportSessionGpx(c: Context<AppEnv>) {
  const s = await endedSession(c, false);
  const points = await finishedTrack(c.env, s);
  if (!points) fail(404, 'Trace introuvable.');
  return gpxResponse(buildGpx(sessionGpxName(s), points, { type: GPX_TYPE[asSport(s.sport)] }), sessionGpxFile(s));
}

const esc = (s: string) => s.replace(/[<>&"']/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&#39;' })[ch]!);

/** Retour de Strava : page autonome (styles intégrés, aucun script). */
export async function stravaCallbackPage(c: Context<AppEnv>) {
  const res = await stravaCallback(c.env, new URL(c.req.url).searchParams);
  const back =
    res.origin === 'app'
      ? '<a class="btn" href="quedeswatts://strava">REVENIR DANS L’APPLICATION</a>'
      : '<a class="btn" href="/admin#/settings">RETOUR AUX RÉGLAGES</a>';
  const html = `<!DOCTYPE html>
<html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>Strava · Que des watts</title>
<style>
body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b0820;color:#f4f0ff;font:16px/1.5 system-ui,sans-serif;padding:16px;box-sizing:border-box}
main{max-width:460px;width:100%;border:3px solid ${res.ok ? '#37e8a0' : '#ff4d8d'};background:#16113a;padding:20px;box-sizing:border-box;text-align:center}
h1{font-size:20px;margin:0 0 12px;letter-spacing:1px;color:${res.ok ? '#37e8a0' : '#ff4d8d'}}
p{margin:0 0 18px;overflow-wrap:anywhere}
.btn{display:inline-block;padding:12px 16px;background:#fc4c02;color:#fff;font-weight:700;text-decoration:none;letter-spacing:1px}
small{display:block;margin-top:14px;color:#a9a3c9}
</style></head><body><main>
<h1>${res.ok ? 'STRAVA RELIÉ' : 'LIAISON IMPOSSIBLE'}</h1>
<p>${esc(res.message)}</p>
${back}
<small>${res.ok ? 'Les sorties terminées seront envoyées automatiquement (voir les réglages).' : 'Vous pouvez fermer cette page.'}</small>
</main></body></html>`;
  return c.html(html, res.ok ? 200 : 400, {
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
  });
}
