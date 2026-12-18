// Strava : liaison du compte (OAuth), envoi automatique des sorties terminées (vraies et
// simulées) avec une description, et export GPX des sorties (import dans Garmin Connect).
//
// Les clés de l'application Strava et les jetons du compte sont rangés dans la table `settings`
// (clés « strava.* », jamais renvoyées au client), chiffrés avec une clé tirée d'un secret du
// Worker : une copie de la base seule ne permet pas de s'en servir.
import {
  buildGpx,
  decodeTrack,
  shiftTrackToEnd,
  stravaActivityName,
  stravaDescription,
  type CompactTrack,
  type TrackPoint,
} from '@pixel-ride/shared';
import type { Env } from '../env';
import { getRoute, getSession, getSettings, sessionSummary, type SessionRow } from './db';
import { base64url, fail, signToken, verifyToken } from './util';

const KEY_APP = 'strava.app';
const KEY_AUTH = 'strava.auth';
const KEY_PREFS = 'strava.prefs';
/** Droit d'envoyer des activités (case « Importer vos activités » sur la page Strava). */
export const STRAVA_WRITE_SCOPE = 'activity:write';
const STRAVA_SCOPE = `read,${STRAVA_WRITE_SCOPE}`;
const STATE_TTL_MS = 15 * 60_000;
const FETCH_TIMEOUT_MS = 30_000;
/** Distance minimale d'une sortie envoyée automatiquement (m). */
const AUTO_MIN_DIST_M = 200;
/** Attentes entre deux essais après une panne de Strava ou du réseau. */
const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000, 30 * 60_000, 2 * 3600_000];
/** Nombre de consultations de l'envoi en cours de traitement chez Strava. */
const MAX_POLLS = 40;

export interface StravaPrefs {
  /** Envoyer automatiquement les vraies sorties. */
  rides: boolean;
  /** Envoyer automatiquement les simulations arrivées au bout. */
  sims: boolean;
}
export const DEFAULT_STRAVA_PREFS: StravaPrefs = { rides: true, sims: true };

interface StoredApp {
  clientId: string;
  /** Client Secret chiffré. */
  secret: string;
}

interface StoredAuth {
  athleteId: number;
  athleteName: string;
  scope: string;
  linkedAt: number;
  /** Jetons chiffrés (StoredTokens). */
  tokens: string;
}

interface StoredTokens {
  accessToken: string;
  refreshToken: string;
  /** Expiration du jeton d'accès (secondes depuis 1970). */
  expiresAt: number;
}

export interface StravaStatus {
  /** Client ID et Client Secret de l'application Strava enregistrés. */
  configured: boolean;
  clientId: string | null;
  linked: boolean;
  athleteName: string | null;
  linkedAt: number | null;
  /** Le compte relié autorise l'envoi d'activités. */
  canUpload: boolean;
  prefs: StravaPrefs;
  /** Domaine à déclarer dans l'application Strava (« Authorization Callback Domain »). */
  callbackDomain: string;
}

export type StravaSessionStatus = 'queued' | 'uploading' | 'done' | 'duplicate' | 'error';

export interface SessionStrava {
  status: StravaSessionStatus | null;
  activityId: string | null;
  error: string | null;
  /** Lien de l'activité sur Strava. */
  url: string | null;
}

/** Tâche d'envoi, conservée par le Durable Object de la sortie et menée par son alarme. */
export interface StravaJob {
  sessionId: string;
  step: 'upload' | 'poll' | 'update';
  /** Envoi demandé à la main (bouton) : ignore les préférences d'envoi automatique. */
  manual: boolean;
  /** Choix fait au lancement d'une simulation (prioritaire sur les préférences). */
  want?: boolean;
  uploadId?: string;
  activityId?: string;
  tries: number;
  polls: number;
}

export type StravaJobResult = { done: true } | { job: StravaJob; retryInMs: number };

class StravaError extends Error {
  constructor(
    message: string,
    /** Panne passagère (réseau, 429, 5xx) : on réessaiera plus tard. */
    readonly transient: boolean,
    readonly status = 0,
  ) {
    super(message);
  }
}

// ---------- Réglages stockés ----------

async function readKey<T>(env: Env, key: string): Promise<T | null> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

async function writeKey(env: Env, key: string, value: unknown): Promise<void> {
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, JSON.stringify(value))
    .run();
}

async function deleteKey(env: Env, key: string): Promise<void> {
  await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
}

function stravaBase(env: Env): string {
  return (env.STRAVA_BASE || 'https://www.strava.com').replace(/\/+$/, '');
}

function serverSecret(env: Env): string {
  const s = env.IP_SALT || env.DEVICE_TOKEN || env.ADMIN_PASSWORD;
  if (!s) fail(503, 'Secret du serveur manquant (IP_SALT) : impossible de ranger les clés Strava.');
  return s;
}

// ---------- Chiffrement des secrets (AES-GCM) ----------

const enc = new TextEncoder();

async function sealKey(env: Env): Promise<CryptoKey> {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(`pixel-ride-strava:${serverSecret(env)}`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function fromBase64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function seal(env: Env, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await sealKey(env), enc.encode(text)));
  const out = new Uint8Array(iv.length + data.length);
  out.set(iv);
  out.set(data, iv.length);
  return base64url(out);
}

async function unseal(env: Env, sealed: string): Promise<string | null> {
  try {
    const bytes = fromBase64url(sealed);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await sealKey(env), bytes.slice(12));
    return new TextDecoder().decode(plain);
  } catch {
    return null; // secret du serveur changé : il faudra relier le compte
  }
}

// ---------- État, clés et préférences ----------

export async function stravaPrefs(env: Env): Promise<StravaPrefs> {
  return { ...DEFAULT_STRAVA_PREFS, ...((await readKey<Partial<StravaPrefs>>(env, KEY_PREFS)) ?? {}) };
}

export async function stravaStatus(env: Env, siteUrl: string): Promise<StravaStatus> {
  const [app, auth, prefs] = await Promise.all([readKey<StoredApp>(env, KEY_APP), readKey<StoredAuth>(env, KEY_AUTH), stravaPrefs(env)]);
  const linked = !!(app && auth);
  return {
    configured: !!app,
    clientId: app?.clientId ?? null,
    linked,
    athleteName: linked ? auth!.athleteName : null,
    linkedAt: linked ? auth!.linkedAt : null,
    canUpload: linked && scopeAllowsUpload(auth!.scope),
    prefs,
    callbackDomain: new URL(siteUrl).hostname,
  };
}

const scopeAllowsUpload = (scope: string) => scope.split(/[ ,]+/).includes(STRAVA_WRITE_SCOPE);

/** Enregistre les clés de l'application Strava ; un secret vide garde le précédent. */
export async function saveStravaApp(env: Env, clientId: string, clientSecret: string): Promise<void> {
  const prev = await readKey<StoredApp>(env, KEY_APP);
  if (!clientSecret && !prev) fail(400, 'Entrez le Client Secret de votre application Strava.');
  const secret = clientSecret ? await seal(env, clientSecret) : prev!.secret;
  await writeKey(env, KEY_APP, { clientId, secret } satisfies StoredApp);
  // Les jetons appartiennent à l'ancienne application : il faudra relier le compte.
  if (prev && prev.clientId !== clientId) await deleteKey(env, KEY_AUTH);
}

export async function saveStravaPrefs(env: Env, patch: Partial<StravaPrefs>): Promise<StravaPrefs> {
  const prefs = { ...(await stravaPrefs(env)), ...patch };
  await writeKey(env, KEY_PREFS, prefs);
  return prefs;
}

/** Oublie le compte relié (et retire l'autorisation chez Strava si possible). */
export async function unlinkStrava(env: Env): Promise<void> {
  const tokens = await storedTokens(env);
  if (tokens) {
    try {
      await stravaFetch(env, '/oauth/deauthorize', { method: 'POST', body: new URLSearchParams({ access_token: tokens.accessToken }) });
    } catch {
      /* sans gravité : l'autorisation se retire aussi depuis strava.com */
    }
  }
  await deleteKey(env, KEY_AUTH);
}

/** Supprime aussi les clés de l'application. */
export async function forgetStravaApp(env: Env): Promise<void> {
  await unlinkStrava(env);
  await deleteKey(env, KEY_APP);
}

// ---------- Liaison du compte (OAuth) ----------

export type LinkOrigin = 'admin' | 'app';

const stateSecret = (env: Env) => `pixel-ride-strava-state:${serverSecret(env)}`;
export const stravaCallbackUrl = (siteUrl: string) => `${siteUrl}/api/strava/callback`;

/** Adresse de la page d'autorisation Strava (à ouvrir dans le navigateur). */
export async function stravaAuthorizeUrl(env: Env, siteUrl: string, origin: LinkOrigin): Promise<string> {
  const app = await readKey<StoredApp>(env, KEY_APP);
  if (!app) fail(409, "Entrez d'abord le Client ID et le Client Secret de votre application Strava.");
  const state = await signToken(stateSecret(env), `strava-link:${origin}`, STATE_TTL_MS);
  const q = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: stravaCallbackUrl(siteUrl),
    response_type: 'code',
    approval_prompt: 'auto',
    scope: STRAVA_SCOPE,
    state,
  });
  return `${stravaBase(env)}/oauth/authorize?${q}`;
}

export interface CallbackResult {
  ok: boolean;
  origin: LinkOrigin | null;
  message: string;
}

/** Retour de Strava après l'autorisation : vérifie l'état signé, échange le code contre des jetons. */
export async function stravaCallback(env: Env, query: URLSearchParams): Promise<CallbackResult> {
  const state = query.get('state') ?? '';
  const origin = (/^strava-link:(admin|app)\./.exec(state)?.[1] ?? null) as LinkOrigin | null;
  if (!origin || !(await verifyToken(stateSecret(env), state, `strava-link:${origin}`))) {
    return { ok: false, origin, message: 'Lien expiré ou invalide : recommencez la liaison depuis les réglages.' };
  }
  if (query.get('error')) return { ok: false, origin, message: 'Liaison annulée sur Strava.' };
  const code = query.get('code');
  if (!code) return { ok: false, origin, message: 'Strava n’a pas renvoyé de code d’autorisation.' };
  const scope = query.get('scope') ?? '';
  if (!scopeAllowsUpload(scope)) {
    return { ok: false, origin, message: 'Cochez « Importer vos activités » sur la page Strava : sans ce droit, impossible de créer les activités.' };
  }
  const app = await readKey<StoredApp>(env, KEY_APP);
  const secret = app ? await unseal(env, app.secret) : null;
  if (!app || !secret) return { ok: false, origin, message: 'Clés de l’application Strava absentes : entrez-les de nouveau dans les réglages.' };
  let data: TokenResponse;
  try {
    data = await tokenRequest(env, { client_id: app.clientId, client_secret: secret, code, grant_type: 'authorization_code' });
  } catch (e) {
    return { ok: false, origin, message: `Strava a refusé la liaison : ${(e as Error).message}` };
  }
  const a = data.athlete ?? {};
  const athleteName = [a.firstname, a.lastname].filter(Boolean).join(' ').trim() || 'Compte Strava';
  await writeKey(env, KEY_AUTH, {
    athleteId: Number(a.id) || 0,
    athleteName: athleteName.slice(0, 80),
    scope,
    linkedAt: Date.now(),
    tokens: await seal(env, JSON.stringify(tokensOf(data))),
  } satisfies StoredAuth);
  return { ok: true, origin, message: `Compte Strava relié : ${athleteName}.` };
}

interface TokenResponse {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  athlete?: { id?: number; firstname?: string; lastname?: string };
}

const tokensOf = (d: TokenResponse): StoredTokens => ({ accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: d.expires_at });

async function tokenRequest(env: Env, form: Record<string, string>): Promise<TokenResponse> {
  const res = await stravaFetch(env, '/oauth/token', { method: 'POST', body: new URLSearchParams(form) });
  const data = (await res.json()) as Partial<TokenResponse>;
  if (!data.access_token || !data.refresh_token || !Number.isFinite(data.expires_at)) throw new StravaError('réponse illisible', false);
  return data as TokenResponse;
}

async function storedTokens(env: Env): Promise<StoredTokens | null> {
  const auth = await readKey<StoredAuth>(env, KEY_AUTH);
  const raw = auth ? await unseal(env, auth.tokens) : null;
  return raw ? (JSON.parse(raw) as StoredTokens) : null;
}

/** Jeton d'accès valide (rafraîchi s'il expire dans moins de 5 minutes). */
async function accessToken(env: Env, forceRefresh = false): Promise<string> {
  const [app, auth] = await Promise.all([readKey<StoredApp>(env, KEY_APP), readKey<StoredAuth>(env, KEY_AUTH)]);
  const tokens = auth ? await storedTokens(env) : null;
  if (!app || !auth || !tokens) throw new StravaError('Compte Strava non relié : reliez-le dans les réglages.', false);
  if (!forceRefresh && tokens.expiresAt - 300 > Date.now() / 1000) return tokens.accessToken;
  const secret = await unseal(env, app.secret);
  if (!secret) throw new StravaError('Clés de l’application Strava illisibles : entrez-les de nouveau dans les réglages.', false);
  let data: TokenResponse;
  try {
    data = await tokenRequest(env, { client_id: app.clientId, client_secret: secret, grant_type: 'refresh_token', refresh_token: tokens.refreshToken });
  } catch (e) {
    if (e instanceof StravaError && e.transient) throw e;
    throw new StravaError('Liaison Strava expirée ou retirée : reliez de nouveau votre compte dans les réglages.', false);
  }
  await writeKey(env, KEY_AUTH, { ...auth, tokens: await seal(env, JSON.stringify(tokensOf(data))) } satisfies StoredAuth);
  return data.access_token;
}

/** Appel à Strava : délai limité, erreurs traduites (passagères ou non). */
async function stravaFetch(env: Env, path: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(`${stravaBase(env)}${path}`, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    throw new StravaError('Strava ne répond pas', true);
  }
  if (res.ok) return res;
  const text = (await res.text().catch(() => '')).slice(0, 400);
  let detail = '';
  try {
    const j = JSON.parse(text) as { message?: string; errors?: { field?: string; code?: string }[] };
    detail = [j.message, ...(j.errors ?? []).map((e) => [e.field, e.code].filter(Boolean).join(' '))].filter(Boolean).join(' · ');
  } catch {
    /* réponse non JSON */
  }
  const transient = res.status === 429 || res.status >= 500;
  throw new StravaError(`erreur ${res.status}${detail ? ` (${detail})` : ''}`, transient, res.status);
}

/** Appel à l'API avec le jeton du compte ; un 401 rafraîchit le jeton une fois. */
async function stravaApi(env: Env, path: string, init: RequestInit): Promise<Response> {
  const call = async (token: string) => stravaFetch(env, path, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${token}` } });
  try {
    return await call(await accessToken(env));
  } catch (e) {
    if (!(e instanceof StravaError) || e.status !== 401) throw e;
  }
  try {
    return await call(await accessToken(env, true));
  } catch (e) {
    if (e instanceof StravaError && e.status === 401) {
      throw new StravaError('Strava a refusé l’accès : reliez de nouveau votre compte dans les réglages.', false, 401);
    }
    throw e;
  }
}

// ---------- Trace des sorties ----------

/** Points d'une sortie terminée ; ceux d'une simulation sont décalés pour finir à l'heure de fin. */
export async function finishedTrack(env: Env, s: SessionRow): Promise<TrackPoint[] | null> {
  const obj = s.track_key ? await env.BUCKET.get(`${s.track_key}full.json`) : null;
  if (!obj) return null;
  const points = decodeTrack((await obj.json<{ track: CompactTrack }>()).track);
  return s.sim_factor != null ? shiftTrackToEnd(points, s.ended_at ?? Date.now()) : points;
}

export const sessionGpxName = (s: SessionRow) =>
  `${stravaActivityName(s.route_name, s.sim_factor)} — ${new Date(s.started_at).toISOString().slice(0, 10)}`;
export const sessionGpxFile = (s: SessionRow) =>
  `${s.route_slug}-${new Date(s.started_at).toISOString().slice(0, 10)}${s.sim_factor != null ? '-simulation' : ''}.gpx`;

export function gpxResponse(xml: string, file: string): Response {
  return new Response(xml, {
    headers: {
      'Content-Type': 'application/gpx+xml; charset=utf-8',
      'Content-Disposition': `attachment; filename="${file}"`,
    },
  });
}

export function sessionStrava(s: SessionRow): SessionStrava {
  const activityId = s.strava_activity_id ?? null;
  return {
    status: (s.strava_status ?? null) as StravaSessionStatus | null,
    activityId,
    error: s.strava_error ?? null,
    url: activityId ? `https://www.strava.com/activities/${activityId}` : null,
  };
}

async function setSessionStrava(env: Env, id: string, status: StravaSessionStatus | null, activityId: string | null, error: string | null) {
  await env.DB.prepare('UPDATE sessions SET strava_status = ?, strava_activity_id = ?, strava_error = ? WHERE id = ?')
    .bind(status, activityId, error ? error.slice(0, 300) : null, id)
    .run();
}

/** Marque une sortie « en attente d'envoi » (bouton ENVOYER SUR STRAVA). */
export async function markStravaQueued(env: Env, id: string): Promise<void> {
  await setSessionStrava(env, id, 'queued', null, null);
}

/** Envoi demandé à la main : le compte doit être relié avec le droit d'envoi. */
export async function assertCanUpload(env: Env, siteUrl: string): Promise<void> {
  const st = await stravaStatus(env, siteUrl);
  if (!st.linked) fail(409, "Reliez d'abord votre compte Strava (Réglages → STRAVA).");
  if (!st.canUpload) fail(409, 'Le compte Strava relié n’autorise pas l’envoi d’activités : reliez-le de nouveau.');
}

// ---------- Envoi (mené par l'alarme du Durable Object de la sortie) ----------

const stripHtml = (s: string) => s.replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim();

/** Faut-il envoyer cette sortie automatiquement ? */
async function wantsAutoUpload(env: Env, s: SessionRow, job: StravaJob): Promise<boolean> {
  if (job.want === false) return false;
  const [auth, prefs] = await Promise.all([readKey<StoredAuth>(env, KEY_AUTH), stravaPrefs(env)]);
  if (!auth || !scopeAllowsUpload(auth.scope)) return false;
  const summary = sessionSummary(s);
  if (!summary || summary.distM < AUTO_MIN_DIST_M) return false;
  if (s.sim_factor == null) return job.want ?? prefs.rides;
  // Simulation : seulement si le cycliste virtuel est allé au bout.
  return summary.arrived && (job.want ?? prefs.sims);
}

async function gzip(text: string): Promise<Blob> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Response(stream).blob();
}

async function uploadStep(env: Env, s: SessionRow, job: StravaJob): Promise<StravaJobResult> {
  const points = await finishedTrack(env, s);
  if (!points || points.length < 2) {
    await setSessionStrava(env, s.id, 'error', null, 'Trace trop courte pour créer une activité.');
    return { done: true };
  }
  const summary = sessionSummary(s);
  const [route, settings] = await Promise.all([getRoute(env, s.route_id), getSettings(env)]);
  const sim = s.sim_factor != null;
  const site = env.PUBLIC_URL?.replace(/\/+$/, '');
  const replayUrl = site && (sim || settings.visibility === 'public') ? `${site}/replay/${s.id}` : null;
  const name = stravaActivityName(s.route_name, s.sim_factor);
  const description = summary
    ? stravaDescription({
        routeName: s.route_name,
        routeDistM: route?.distance_m ?? summary.distM,
        routeGainM: route?.gain_m ?? summary.gainDoneM,
        summary,
        simFactor: s.sim_factor,
        replayUrl,
      })
    : '';
  const form = new FormData();
  form.append('file', new File([await gzip(buildGpx(name, points, { type: 'cycling' }))], `${s.id}.gpx.gz`, { type: 'application/gzip' }));
  form.append('data_type', 'gpx.gz');
  form.append('name', name);
  form.append('description', description);
  form.append('external_id', `qdw-${s.id}`);
  await setSessionStrava(env, s.id, 'uploading', null, null);
  const res = await stravaApi(env, '/api/v3/uploads', { method: 'POST', body: form });
  const up = (await res.json()) as { id_str?: string; id?: number; error?: string | null; activity_id?: number | null };
  const uploadId = up.id_str ?? (up.id != null ? String(up.id) : '');
  if (up.error) return uploadFailed(env, s, up.error);
  if (!uploadId) throw new StravaError('réponse de Strava illisible', true);
  return { job: { ...job, step: 'poll', uploadId, tries: 0, polls: 0 }, retryInMs: 3000 };
}

async function uploadFailed(env: Env, s: SessionRow, error: string): Promise<StravaJobResult> {
  const msg = stripHtml(error);
  const dup = /duplicate of.*?activit(?:y|ies)\/?\s*(\d+)/i.exec(error);
  if (dup) {
    await setSessionStrava(env, s.id, 'duplicate', dup[1], 'Cette sortie existe déjà sur Strava.');
  } else if (/duplicate/i.test(msg)) {
    await setSessionStrava(env, s.id, 'duplicate', null, 'Cette sortie existe déjà sur Strava.');
  } else {
    await setSessionStrava(env, s.id, 'error', null, `Strava a refusé la sortie : ${msg}`);
  }
  return { done: true };
}

async function pollStep(env: Env, s: SessionRow, job: StravaJob): Promise<StravaJobResult> {
  const res = await stravaApi(env, `/api/v3/uploads/${encodeURIComponent(job.uploadId!)}`, { method: 'GET' });
  const up = (await res.json()) as { error?: string | null; activity_id?: number | null; status?: string };
  if (up.error) return uploadFailed(env, s, up.error);
  if (up.activity_id) return { job: { ...job, step: 'update', activityId: String(up.activity_id), tries: 0 }, retryInMs: 500 };
  const polls = job.polls + 1;
  if (polls >= MAX_POLLS) {
    await setSessionStrava(env, s.id, 'error', null, 'Strava traite encore la sortie : regardez sur strava.com ou réessayez plus tard.');
    return { done: true };
  }
  return { job: { ...job, polls }, retryInMs: Math.min(30_000, 2000 + polls * 1500) };
}

async function updateStep(env: Env, s: SessionRow, job: StravaJob): Promise<StravaJobResult> {
  const sim = s.sim_factor != null;
  // Type de sport fixé explicitement ; une simulation reste hors du fil des abonnés.
  const body = sim ? { sport_type: 'VirtualRide', hide_from_home: true } : { sport_type: 'Ride' };
  try {
    await stravaApi(env, `/api/v3/activities/${encodeURIComponent(job.activityId!)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (e) {
    if (e instanceof StravaError && e.transient && job.tries < 2) {
      return { job: { ...job, tries: job.tries + 1 }, retryInMs: 30_000 };
    }
    // L'activité existe : on la garde même si le type n'a pas pu être corrigé.
  }
  await setSessionStrava(env, s.id, 'done', job.activityId!, null);
  return { done: true };
}

/** Une étape de l'envoi ; renvoie la suite à programmer, ou la fin. */
export async function runStravaJob(env: Env, job: StravaJob): Promise<StravaJobResult> {
  const s = await getSession(env, job.sessionId);
  if (!s || s.status !== 'finished') return { done: true };
  try {
    if (job.step === 'upload') {
      if (!job.manual && !(await wantsAutoUpload(env, s, job))) return { done: true };
      return await uploadStep(env, s, job);
    }
    if (job.step === 'poll') return await pollStep(env, s, job);
    return await updateStep(env, s, job);
  } catch (e) {
    const err = e instanceof StravaError ? e : new StravaError((e as Error).message || 'erreur inconnue', true);
    if (err.transient && job.tries < RETRY_DELAYS_MS.length) {
      await setSessionStrava(env, s.id, 'queued', null, `Nouvel essai bientôt : ${err.message}`);
      return { job: { ...job, tries: job.tries + 1 }, retryInMs: RETRY_DELAYS_MS[job.tries] };
    }
    const msg = err.message.startsWith('erreur') || err.message.startsWith('Strava ne') ? `Envoi impossible : ${err.message}` : err.message;
    await setSessionStrava(env, s.id, 'error', null, msg);
    return { done: true };
  }
}
