// Mise à jour de l'appli Android : la dernière APK signée (clé fixe de l'appli) et sa fiche sont dans R2,
// déposées par la CI ou par tools/ci/publish-apk.mjs. L'appli les lit avec son jeton d'appareil, l'admin
// peut aussi la télécharger ; rien n'est public.
import type { Env } from '../env';
import { fail } from './util';

export interface AppRelease {
  /** versionCode Android (numéro de la compilation, croissant). */
  versionCode: number;
  versionName: string;
  /** Taille de l'APK en octets et empreinte SHA-256 (hexadécimal), vérifiées par l'appli. */
  size: number;
  sha256: string;
  publishedAt: number;
}

export const APP_LATEST_KEY = 'app/latest.json';
export const apkKey = (versionCode: number) => `app/que-des-watts-${versionCode}.apk`;

/** Fiche de la dernière version publiée, ou null (aucune, ou fiche illisible). */
export async function latestRelease(env: Env): Promise<AppRelease | null> {
  const obj = await env.BUCKET.get(APP_LATEST_KEY);
  if (!obj) return null;
  try {
    const r = (await obj.json()) as Partial<AppRelease>;
    if (!Number.isSafeInteger(r.versionCode) || (r.versionCode as number) < 1) return null;
    if (typeof r.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(r.sha256)) return null;
    if (!Number.isSafeInteger(r.size) || (r.size as number) <= 0) return null;
    return {
      versionCode: r.versionCode as number,
      versionName: typeof r.versionName === 'string' ? r.versionName.slice(0, 40) : String(r.versionCode),
      size: r.size as number,
      sha256: r.sha256,
      publishedAt: Number.isFinite(r.publishedAt) ? (r.publishedAt as number) : 0,
    };
  } catch {
    return null;
  }
}

/** L'APK d'une version publiée (seule la dernière est servie : pas de retour en arrière). */
export async function apkResponse(env: Env, versionCodeParam: string): Promise<Response> {
  const latest = await latestRelease(env);
  if (!latest || String(latest.versionCode) !== versionCodeParam) fail(404, 'Cette version de l’appli n’est pas disponible.');
  const obj = await env.BUCKET.get(apkKey(latest.versionCode));
  if (!obj) fail(404, 'Cette version de l’appli n’est pas disponible.');
  return new Response(obj.body, {
    headers: {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': String(obj.size),
      'Content-Disposition': `attachment; filename="que-des-watts-${latest.versionName.replace(/[^0-9A-Za-z.-]/g, '')}.apk"`,
      'Cache-Control': 'private, no-store',
    },
  });
}
