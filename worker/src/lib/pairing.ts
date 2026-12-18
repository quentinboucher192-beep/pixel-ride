// Appairage du téléphone : l'admin affiche un QR code qui porte un code à usage unique
// (10 minutes) ; l'appli l'échange contre le jeton d'appareil, sans le recopier à la main.
//
// Seule l'empreinte du code est rangée (table `settings`, clé « device.pairing ») ; un nouveau
// code remplace le précédent, et un code utilisé est aussitôt effacé.
import type { Env } from '../env';
import { fail, publicUrl, randomToken, safeEqual, sha256Hex } from './util';

const KEY = 'device.pairing';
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
}

export function pairingAppLink(server: string, code: string): string {
  return `quedeswatts://setup?server=${encodeURIComponent(server)}&code=${encodeURIComponent(code)}`;
}

export async function createPairing(env: Env, requestUrl: string, now = Date.now()): Promise<Pairing> {
  if (!env.DEVICE_TOKEN) fail(503, "Jeton d'appareil (DEVICE_TOKEN) absent du serveur : rien à transmettre au téléphone.");
  const code = randomToken(24);
  const expiresAt = now + PAIRING_TTL_MS;
  const stored: StoredPairing = { hash: await sha256Hex(code), expiresAt };
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(KEY, JSON.stringify(stored)).run();
  const server = publicUrl(env, requestUrl);
  return { code, expiresAt, server, appLink: pairingAppLink(server, code), pageUrl: `${server}/appairer#${code}` };
}

/** Échange un code valable contre le jeton d'appareil (une seule fois). */
export async function claimPairing(env: Env, code: string, now = Date.now()): Promise<string> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(KEY).first<{ value: string }>();
  let stored: StoredPairing | null = null;
  try {
    stored = row ? (JSON.parse(row.value) as StoredPairing) : null;
  } catch {
    stored = null;
  }
  const gone = "Code d'appairage expiré ou déjà utilisé : affichez-en un nouveau dans l'admin (Réglages → TÉLÉPHONE).";
  if (!stored || !(await safeEqual(await sha256Hex(code), stored.hash))) fail(404, gone);
  // Utilisé ou périmé : on l'efface dans tous les cas.
  await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(KEY).run();
  if (stored.expiresAt < now) fail(404, gone);
  if (!env.DEVICE_TOKEN) fail(503, "Jeton d'appareil (DEVICE_TOKEN) absent du serveur.");
  return env.DEVICE_TOKEN;
}
