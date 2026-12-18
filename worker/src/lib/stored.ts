// Réglages rangés dans la table `settings` (JSON), et secrets du serveur chiffrés (AES-GCM) avec une
// clé tirée d'un secret du Worker : une copie de la base seule ne permet pas de s'en servir.
// Utilisé par Strava (clés et jetons du compte) et les notifications (clé privée VAPID).
import type { Env } from '../env';
import { base64url, fail } from './util';

export async function readKey<T>(env: Env, key: string): Promise<T | null> {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first<{ value: string }>();
  if (!row) return null;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return null;
  }
}

export async function writeKey(env: Env, key: string, value: unknown): Promise<void> {
  await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').bind(key, JSON.stringify(value)).run();
}

/** N'écrit que si la clé n'existe pas encore ; renvoie vrai si l'écriture a eu lieu. */
export async function insertKey(env: Env, key: string, value: unknown): Promise<boolean> {
  const res = await env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO NOTHING').bind(key, JSON.stringify(value)).run();
  return (res.meta.changes ?? 0) > 0;
}

export async function deleteKey(env: Env, key: string): Promise<void> {
  await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(key).run();
}

export function serverSecret(env: Env): string {
  const s = env.IP_SALT || env.DEVICE_TOKEN || env.ADMIN_PASSWORD;
  if (!s) fail(503, 'Secret du serveur manquant (IP_SALT) : impossible de ranger des clés.');
  return s;
}

// ---------- Chiffrement des secrets (AES-GCM) ----------

const enc = new TextEncoder();

async function sealKey(env: Env): Promise<CryptoKey> {
  // Préfixe historique (clés Strava) : le changer rendrait illisibles les secrets déjà rangés.
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(`pixel-ride-strava:${serverSecret(env)}`));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export function fromBase64url(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function seal(env: Env, text: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await sealKey(env), enc.encode(text)));
  const out = new Uint8Array(iv.length + data.length);
  out.set(iv);
  out.set(data, iv.length);
  return base64url(out);
}

export async function unseal(env: Env, sealed: string): Promise<string | null> {
  try {
    const bytes = fromBase64url(sealed);
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.slice(0, 12) }, await sealKey(env), bytes.slice(12));
    return new TextDecoder().decode(plain);
  } catch {
    return null; // secret du serveur changé : il faudra recréer ce qui était rangé
  }
}
