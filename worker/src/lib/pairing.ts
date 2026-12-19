// Appairage d'un téléphone : l'admin affiche, pour une personne, un QR code qui porte un code à
// usage unique (10 minutes) ; l'appli l'échange contre le jeton de cette personne, sans recopie.
//
// Seule l'empreinte du code est rangée (table `settings`, une clé par personne) ; un nouveau code
// remplace le précédent, et un code utilisé est aussitôt effacé. Le téléphone reçoit un jeton
// propre à sa personne (seule son empreinte est gardée), que l'admin peut révoquer ; le secret
// DEVICE_TOKEN reste valable pour la personne principale.
import type { AthleteInfo } from '@pixel-ride/shared';
import type { Env } from '../env';
import { athleteInfo, athleteKey, getAthlete, issueDeviceToken, MAIN_ATHLETE, type AthleteRow } from './athletes';
import { fail, publicUrl, randomToken, safeEqual, sha256Hex } from './util';

const BASE_KEY = 'device.pairing';
export const PAIRING_TTL_MS = 10 * 60_000;

interface StoredPairing {
  hash: string;
  expiresAt: number;
}

export interface Pairing {
  code: string;
  expiresAt: number;
  /** Adresse du serveur que l'appli enregistrera. */
  server: string;
  /** Lien qui ouvre l'appli (téléphone où l'appli est installée). */
  appLink: string;
  /** Page du site à ouvrir en scannant le QR code (le code reste dans le fragment, jamais envoyé). */
  pageUrl: string;
  athlete: AthleteInfo;
}

export function pairingAppLink(server: string, code: string): string {
  return `quedeswatts://setup?server=${encodeURIComponent(server)}&code=${encodeURIComponent(code)}`;
}

export async function createPairing(env: Env, requestUrl: string, athlete: AthleteRow, now = Date.now()): Promise<Pairing> {
  const code = randomToken(24);
  const expiresAt = now + PAIRING_TTL_MS;
  const stored: StoredPairing = { hash: await sha256Hex(code), expiresAt };
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(athleteKey(athlete.id, BASE_KEY), JSON.stringify(stored))
    .run();
  const server = publicUrl(env, requestUrl);
  return { code, expiresAt, server, appLink: pairingAppLink(server, code), pageUrl: `${server}/appairer#${code}`, athlete: athleteInfo(athlete) };
}

/** Échange un code valable contre le jeton du téléphone de sa personne (une seule fois). */
export async function claimPairing(env: Env, code: string, now = Date.now()): Promise<{ token: string; athlete: AthleteInfo }> {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings WHERE key = ? OR key LIKE ?').bind(BASE_KEY, `${BASE_KEY}@%`).all<{ key: string; value: string }>();
  const hash = await sha256Hex(code);
  let found: { key: string; stored: StoredPairing } | null = null;
  for (const r of results) {
    try {
      const stored = JSON.parse(r.value) as StoredPairing;
      if (await safeEqual(hash, stored.hash)) found = { key: r.key, stored };
    } catch {
      /* ligne illisible : ignorée */
    }
  }
  const gone = "Code d'appairage expiré ou déjà utilisé : affichez-en un nouveau dans l'admin (onglet PERSONNES).";
  if (!found) fail(404, gone);
  // Utilisé ou périmé : on l'efface dans tous les cas.
  await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(found.key).run();
  if (found.stored.expiresAt < now) fail(404, gone);
  const athleteId = found.key === BASE_KEY ? MAIN_ATHLETE : found.key.slice(BASE_KEY.length + 1);
  const athlete = await getAthlete(env, athleteId);
  if (!athlete) fail(404, gone);
  return { token: await issueDeviceToken(env, athlete, now), athlete: athleteInfo(athlete) };
}
