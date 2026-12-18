import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';

export class HttpError extends Error {
  constructor(
    readonly status: ContentfulStatusCode,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export function fail(status: ContentfulStatusCode, message: string, extra: Record<string, unknown> = {}): never {
  throw new HttpError(status, message, extra);
}

export function errorResponse(c: Context, err: unknown) {
  if (err instanceof HttpError) return c.json({ error: err.message, ...err.extra }, err.status);
  console.error('Erreur interne', err);
  return c.json({ error: 'Erreur interne du serveur.' }, 500);
}

const B64URL = { '+': '-', '/': '_', '=': '' } as const;

export function base64url(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/[+/=]/g, (c) => B64URL[c as keyof typeof B64URL]);
}

export function randomToken(bytes = 18): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export function newId(prefix: string): string {
  return `${prefix}_${randomToken(12)}`;
}

const enc = new TextEncoder();

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Comparaison en temps constant de deux chaînes (via leurs empreintes SHA-256). */
export async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', enc.encode(a)),
    crypto.subtle.digest('SHA-256', enc.encode(b)),
  ]);
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: (x: ArrayBuffer, y: ArrayBuffer) => boolean };
  if (typeof subtle.timingSafeEqual === 'function') return subtle.timingSafeEqual(ha, hb);
  const x = new Uint8Array(ha);
  const y = new Uint8Array(hb);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export async function hmacSign(secret: string, data: string): Promise<string> {
  const sig = await crypto.subtle.sign('HMAC', await hmacKey(secret), enc.encode(data));
  return base64url(new Uint8Array(sig));
}

/** Jeton signé « charge.expiration.signature ». */
export async function signToken(secret: string, payload: string, ttlMs: number): Promise<string> {
  const exp = Date.now() + ttlMs;
  const body = `${payload}.${exp}`;
  return `${body}.${await hmacSign(secret, body)}`;
}

export async function verifyToken(secret: string, token: string | undefined | null, payload: string): Promise<boolean> {
  if (!token) return false;
  const parts = token.split('.');
  if (parts.length < 3) return false;
  const sig = parts.pop()!;
  const exp = Number(parts.pop());
  const p = parts.join('.');
  if (p !== payload || !Number.isFinite(exp) || exp < Date.now()) return false;
  return safeEqual(sig, await hmacSign(secret, `${p}.${exp}`));
}

/** Transforme un nom en identifiant d'URL : « Col de l'Écureuil » → « col-de-l-ecureuil ». */
export function slugify(name: string): string {
  const s = name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return s || 'parcours';
}

export function clientIp(c: Context): string {
  return c.req.header('CF-Connecting-IP') ?? c.req.header('X-Forwarded-For')?.split(',')[0]?.trim() ?? '0.0.0.0';
}

export function getCookie(c: Context, name: string): string | undefined {
  const header = c.req.header('Cookie');
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return undefined;
}

/** Texte brut : supprime les caractères de contrôle et normalise les espaces. */
export function cleanText(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function publicUrl(env: { PUBLIC_URL?: string }, requestUrl: string): string {
  if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/+$/, '');
  const u = new URL(requestUrl);
  return `${u.protocol}//${u.host}`;
}
