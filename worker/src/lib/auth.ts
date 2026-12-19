import type { Context, MiddlewareHandler } from 'hono';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import type { AdminIdentity, AppEnv, Env } from '../env';
import { athleteForToken } from './athletes';
import { fail, getCookie, safeEqual, signToken, verifyToken } from './util';

export const ADMIN_COOKIE = 'pr_admin';
const ADMIN_TTL_MS = 30 * 24 * 3600 * 1000;

const jwksCache = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

function accessConfigured(env: Env): boolean {
  return !!(env.ACCESS_TEAM_DOMAIN && env.ACCESS_AUD);
}

export function adminMode(env: Env): 'access' | 'password' | 'none' {
  if (accessConfigured(env)) return 'access';
  if (env.ADMIN_PASSWORD) return 'password';
  return 'none';
}

async function sessionSecret(env: Env): Promise<string> {
  return `pixel-ride-admin:${env.ADMIN_PASSWORD ?? ''}`;
}

/** Identifie l'admin (Cloudflare Access ou cookie de session), sans lever d'erreur. */
export async function identifyAdmin(c: Context<AppEnv>): Promise<AdminIdentity | null> {
  const env = c.env;
  if (accessConfigured(env)) {
    const token = c.req.header('Cf-Access-Jwt-Assertion') ?? getCookie(c, 'CF_Authorization');
    if (!token) return null;
    const team = env.ACCESS_TEAM_DOMAIN!.replace(/^https?:\/\//, '').replace(/\/+$/, '');
    let jwks = jwksCache.get(team);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`));
      jwksCache.set(team, jwks);
    }
    try {
      const { payload } = await jwtVerify(token, jwks, { issuer: `https://${team}`, audience: env.ACCESS_AUD });
      const email = typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined;
      const allowed = (env.ADMIN_EMAILS ?? '')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      if (allowed.length && (!email || !allowed.includes(email))) return null;
      return { method: 'access', email };
    } catch {
      return null;
    }
  }
  if (env.ADMIN_PASSWORD) {
    const ok = await verifyToken(await sessionSecret(env), getCookie(c, ADMIN_COOKIE), 'admin');
    return ok ? { method: 'password' } : null;
  }
  return null;
}

export const requireAdmin: MiddlewareHandler<AppEnv> = async (c, next) => {
  const mode = adminMode(c.env);
  if (mode === 'none') {
    fail(503, "L'administration n'est pas configurée : définissez Cloudflare Access ou le secret ADMIN_PASSWORD.");
  }
  // Les modifications doivent venir du site lui-même.
  if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
    const origin = c.req.header('Origin');
    if (origin && new URL(origin).host !== new URL(c.req.url).host) fail(403, 'Origine refusée.');
  }
  const admin = await identifyAdmin(c);
  if (!admin) fail(401, 'Connexion administrateur requise.');
  c.set('admin', admin);
  await next();
};

export async function passwordLogin(c: Context<AppEnv>, password: string): Promise<string> {
  const env = c.env;
  if (!env.ADMIN_PASSWORD) fail(400, 'Connexion par mot de passe désactivée (Cloudflare Access est utilisé).');
  if (!(await safeEqual(password, env.ADMIN_PASSWORD))) fail(401, 'Mot de passe incorrect.');
  const token = await signToken(await sessionSecret(env), 'admin', ADMIN_TTL_MS);
  return `${ADMIN_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${ADMIN_TTL_MS / 1000}`;
}

export function logoutCookie(): string {
  return `${ADMIN_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}

/** Téléphone : jeton de sa personne (ou secret DEVICE_TOKEN de la personne principale). */
export const requireDevice: MiddlewareHandler<AppEnv> = async (c, next) => {
  const auth = c.req.header('Authorization') ?? '';
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  const token = (m?.[1] ?? c.req.query('token') ?? '').trim();
  const athlete = token.length >= 8 && token.length <= 200 ? await athleteForToken(c.env, token) : null;
  if (!athlete) fail(401, "Jeton d'appareil invalide : reliez de nouveau le téléphone (QR code de l'admin).");
  c.set('athlete', athlete);
  await next();
};
