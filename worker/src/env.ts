import type { AthleteRow } from './lib/athletes';
import type { LiveSession } from './live/LiveSession';
import type { PushHub } from './live/PushHub';

export interface Env {
  DB: D1Database;
  BUCKET: R2Bucket;
  LIVE: DurableObjectNamespace<LiveSession>;
  /** File des notifications Web Push (instance unique « hub »). */
  PUSH: DurableObjectNamespace<PushHub>;
  ASSETS: Fetcher;
  MSG_LIMITER?: RateLimit;
  LOGIN_LIMITER?: RateLimit;

  /** Jeton du téléphone de la personne principale (secret) ; les autres téléphones ont le leur. */
  DEVICE_TOKEN?: string;
  /** Mot de passe admin (secret) — utilisé seulement si Cloudflare Access n'est pas configuré. */
  ADMIN_PASSWORD?: string;
  /** Ex. « monequipe.cloudflareaccess.com ». */
  ACCESS_TEAM_DOMAIN?: string;
  /** Audience (AUD) de l'application Access. */
  ACCESS_AUD?: string;
  /** Adresses e-mail admin autorisées (séparées par des virgules), facultatif avec Access. */
  ADMIN_EMAILS?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  /** Sel pour le hachage des adresses IP (secret). */
  IP_SALT?: string;
  /** URL publique du site (ex. https://velo.exemple.fr) pour les liens de partage. */
  PUBLIC_URL?: string;
  /** Base de l'API Open-Meteo (modifiable pour les tests). */
  OPEN_METEO_BASE?: string;
  /** Serveurs Overpass (OpenStreetMap) séparés par des virgules (modifiable pour les tests). */
  OVERPASS_BASE?: string;
  /** Base des tuiles d'altitude Terrarium (modifiable pour les tests). */
  DEM_BASE?: string;
  /** Base WMTS des altitudes de l'IGN (modifiable pour les tests). */
  IGN_BASE?: string;
  /** Base de Strava (OAuth et API ; modifiable pour les tests). */
  STRAVA_BASE?: string;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    admin: AdminIdentity | null;
    ipHash: string;
    /** Personne du téléphone authentifié (routes /api/device). */
    athlete: AthleteRow;
  };
};

export interface AdminIdentity {
  method: 'access' | 'password';
  email?: string;
}
