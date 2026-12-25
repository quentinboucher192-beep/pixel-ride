// Personnes suivies : nom, page (/p/<slug>), couleur, poids, et téléphone relié.
//
// Chaque téléphone reçoit son propre jeton à l'appairage (QR code de l'admin) ; seule son empreinte
// SHA-256 est rangée, et un nouvel appairage remplace l'ancien (l'ancien téléphone est déconnecté).
// La personne principale (« main ») garde aussi le secret DEVICE_TOKEN, comme avant.
import type { AthleteInfo } from '@pixel-ride/shared';
import type { Context } from 'hono';
import type { AppEnv, Env } from '../env';
import { purgeSession } from './routes-service';
import { deleteKey } from './stored';
import { fail, newId, randomToken, safeEqual, sha256Hex, slugify } from './util';

export const MAIN_ATHLETE = 'main';
export const MAX_ATHLETES = 30;

export interface AthleteRow {
  id: string;
  slug: string;
  name: string;
  color: string;
  mass_kg: number;
  token_hash: string | null;
  paired_at: number | null;
  created_at: number;
}

export function athleteInfo(a: AthleteRow): AthleteInfo {
  return { id: a.id, slug: a.slug, name: a.name, color: a.color, main: a.id === MAIN_ATHLETE };
}

/** Personne principale ; recréée si la ligne manque (base neuve sans migration de données). */
export async function mainAthlete(env: Env): Promise<AthleteRow> {
  const row = await getAthlete(env, MAIN_ATHLETE);
  if (row) return row;
  await env.DB.prepare('INSERT OR IGNORE INTO athletes (id, slug, name, color, mass_kg, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(MAIN_ATHLETE, 'moi', 'Le cycliste', '#ffcc33', 75, Date.now())
    .run();
  return (await getAthlete(env, MAIN_ATHLETE))!;
}

export async function getAthlete(env: Env, id: string): Promise<AthleteRow | null> {
  return env.DB.prepare('SELECT * FROM athletes WHERE id = ?').bind(id).first<AthleteRow>();
}

export async function getAthleteBySlug(env: Env, slug: string): Promise<AthleteRow | null> {
  return env.DB.prepare('SELECT * FROM athletes WHERE slug = ?').bind(slug).first<AthleteRow>();
}

/** Toutes les personnes, la principale d'abord. */
export async function listAthletes(env: Env): Promise<AthleteRow[]> {
  await mainAthlete(env);
  const { results } = await env.DB.prepare(`SELECT * FROM athletes ORDER BY CASE WHEN id = '${MAIN_ATHLETE}' THEN 0 ELSE 1 END, created_at`).all<AthleteRow>();
  return results;
}

/** Personne (par identifiant) ou 404 ; sans identifiant : la personne principale. */
export async function athleteOr404(env: Env, id: string | null | undefined): Promise<AthleteRow> {
  if (!id) return mainAthlete(env);
  const a = id === MAIN_ATHLETE ? await mainAthlete(env) : await getAthlete(env, id);
  if (!a) fail(404, 'Personne introuvable.');
  return a;
}

/**
 * Personne visée par une requête : celle du téléphone qui appelle, ou pour l'admin celle de
 * « ?athlete=<id> » (la principale par défaut).
 */
export async function requestAthlete(c: Context<AppEnv>): Promise<AthleteRow> {
  return (c.get('athlete') as AthleteRow | undefined) ?? (await athleteOr404(c.env, c.req.query('athlete')));
}

/** Adresse de page libre tirée du nom (« quentin », « quentin-2 »…). */
async function freeSlug(env: Env, wanted: string, exceptId?: string): Promise<string> {
  const base = slugify(wanted).slice(0, 40) || 'personne';
  for (let i = 1; i < 100; i++) {
    const slug = i === 1 ? base : `${base}-${i}`;
    const row = await env.DB.prepare('SELECT id FROM athletes WHERE slug = ?').bind(slug).first<{ id: string }>();
    if (!row || row.id === exceptId) return slug;
  }
  return `${base}-${randomToken(3).toLowerCase()}`;
}

export async function createAthlete(env: Env, input: { name: string; color?: string; massKg?: number }): Promise<AthleteRow> {
  const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM athletes').first<{ n: number }>();
  if ((n?.n ?? 0) >= MAX_ATHLETES) fail(409, `Au plus ${MAX_ATHLETES} personnes.`);
  const id = newId('a');
  const slug = await freeSlug(env, input.name);
  await env.DB.prepare('INSERT INTO athletes (id, slug, name, color, mass_kg, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, slug, input.name, input.color ?? '#37e8a0', input.massKg ?? 75, Date.now())
    .run();
  return (await getAthlete(env, id))!;
}

export async function updateAthlete(env: Env, a: AthleteRow, patch: { name?: string; slug?: string; color?: string; massKg?: number }): Promise<AthleteRow> {
  const name = patch.name ?? a.name;
  let slug = a.slug;
  if (patch.slug != null) {
    slug = slugify(patch.slug).slice(0, 40);
    if (!slug) fail(400, 'Adresse de page invalide.');
    const other = await env.DB.prepare('SELECT id FROM athletes WHERE slug = ? AND id != ?').bind(slug, a.id).first();
    if (other) fail(409, 'Cette adresse de page est déjà prise.');
  }
  await env.DB.prepare('UPDATE athletes SET name = ?, slug = ?, color = ?, mass_kg = ? WHERE id = ?')
    .bind(name, slug, patch.color ?? a.color, patch.massKg ?? a.mass_kg, a.id)
    .run();
  return (await getAthlete(env, a.id))!;
}

/** Supprime une personne sans sortie (ses réglages Strava et d'alertes partent avec elle). */
export async function deleteAthlete(env: Env, a: AthleteRow): Promise<void> {
  if (a.id === MAIN_ATHLETE) fail(409, 'La personne principale ne peut pas être supprimée.');
  // Ses simulations partent avec elle (personne de test) ; ses vraies sorties, jamais en silence.
  const { results } = await env.DB.prepare('SELECT id, status, sim_factor FROM sessions WHERE athlete_id = ?')
    .bind(a.id)
    .all<{ id: string; status: string; sim_factor: number | null }>();
  if (results.some((s) => s.sim_factor == null)) fail(409, 'Cette personne a de vraies sorties : supprimez-les d’abord (onglet SORTIES).');
  if (results.some((s) => s.status === 'live' || s.status === 'paused')) fail(409, 'Arrêtez d’abord sa simulation en cours.');
  for (const s of results) await purgeSession(env, s.id);
  await env.DB.prepare('DELETE FROM announcements WHERE athlete_id = ?').bind(a.id).run();
  await env.DB.prepare('DELETE FROM push_schedules WHERE athlete_id = ?').bind(a.id).run();
  await env.DB.prepare('DELETE FROM athletes WHERE id = ?').bind(a.id).run();
  for (const key of athleteKeys(a.id)) await deleteKey(env, key);
}

// ---------- Réglages rangés par personne (table settings) ----------

/** Clé d'un réglage d'une personne ; la principale garde les clés d'avant (« strava.app »…). */
export function athleteKey(athleteId: string, base: string): string {
  return athleteId === MAIN_ATHLETE ? base : `${base}@${athleteId}`;
}

const PER_ATHLETE_KEYS = ['strava.app', 'strava.auth', 'strava.prefs', 'push.prefs', 'device.pairing'];
const athleteKeys = (id: string) => PER_ATHLETE_KEYS.map((k) => athleteKey(id, k));

// ---------- Téléphones ----------

/** Personne du jeton présenté par un téléphone, ou null. */
export async function athleteForToken(env: Env, token: string): Promise<AthleteRow | null> {
  if (!token) return null;
  if (env.DEVICE_TOKEN && (await safeEqual(token, env.DEVICE_TOKEN))) return mainAthlete(env);
  const hash = await sha256Hex(token);
  return env.DB.prepare('SELECT * FROM athletes WHERE token_hash = ?').bind(hash).first<AthleteRow>();
}

/** Nouveau jeton de téléphone pour cette personne (le précédent ne vaut plus rien). */
export async function issueDeviceToken(env: Env, a: AthleteRow, now = Date.now()): Promise<string> {
  const token = `qdw_${randomToken(32)}`;
  await env.DB.prepare('UPDATE athletes SET token_hash = ?, paired_at = ? WHERE id = ?')
    .bind(await sha256Hex(token), now, a.id)
    .run();
  return token;
}

/** Déconnecte le téléphone relié (le secret DEVICE_TOKEN de la personne principale reste valable). */
export async function unpairAthlete(env: Env, a: AthleteRow): Promise<void> {
  await env.DB.prepare('UPDATE athletes SET token_hash = NULL, paired_at = NULL WHERE id = ?').bind(a.id).run();
}
