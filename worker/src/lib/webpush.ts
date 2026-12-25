// Web Push (RFC 8030) : chiffrement du contenu pour le navigateur abonné (RFC 8291, « aes128gcm »)
// et identification du serveur auprès du service de notifications (VAPID, RFC 8292).
// Tout passe par WebCrypto : aucune dépendance.
import { fromBase64url } from './stored';
import { base64url } from './util';

const enc = new TextEncoder();

export interface PushTarget {
  endpoint: string;
  /** Clé publique ECDH P-256 du navigateur (base64url, 65 octets). */
  p256dh: string;
  /** Secret d'authentification du navigateur (base64url, 16 octets). */
  auth: string;
}

export interface VapidKeys {
  /** Clé publique ECDSA P-256 brute (base64url, 65 octets) : `applicationServerKey` côté navigateur. */
  publicKey: string;
  privateJwk: JsonWebKey;
}

export interface SendOptions {
  /** Durée de conservation par le service si l'appareil est éteint (secondes). */
  ttl: number;
  urgency: 'very-low' | 'low' | 'normal' | 'high';
  /** Une notification en attente avec le même sujet est remplacée (lettres, chiffres, - et _). */
  topic?: string;
}

/** Services de notifications des navigateurs : on n'envoie jamais ailleurs. */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/, // Chrome, Android, Opera, Samsung Internet
  /^updates\.push\.services\.mozilla\.com$/, // Firefox
  /^[a-z0-9-]+\.notify\.windows\.com$/, // Edge (Windows)
  /^web\.push\.apple\.com$/, // Safari (Mac, iPhone sur l'écran d'accueil)
];

export function isPushEndpoint(endpoint: string): boolean {
  if (endpoint.length > 1024) return false;
  try {
    const u = new URL(endpoint);
    return u.protocol === 'https:' && u.port === '' && !u.username && !u.password && PUSH_HOSTS.some((r) => r.test(u.hostname));
  } catch {
    return false;
  }
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

async function hmac(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data));
}

const b64json = (v: unknown) => base64url(enc.encode(JSON.stringify(v)));

export async function generateVapidKeys(): Promise<VapidKeys> {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer);
  const jwk = (await crypto.subtle.exportKey('jwk', pair.privateKey)) as JsonWebKey;
  return { publicKey: base64url(raw), privateJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d } };
}

/** En-tête `Authorization` VAPID pour le service de notifications de `endpoint` (valable 12 h). */
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, subject: string, now = Date.now()): Promise<string> {
  const data = `${b64json({ typ: 'JWT', alg: 'ES256' })}.${b64json({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })}`;
  const key = await crypto.subtle.importKey('jwk', keys.privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  // WebCrypto signe au format r‖s (64 octets), celui qu'attend un JWT ES256.
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(data)));
  return `vapid t=${data}.${base64url(sig)}, k=${keys.publicKey}`;
}

/**
 * Chiffre `plaintext` pour un abonné (RFC 8291, un seul enregistrement de 4096 octets au plus).
 * `salt` et `serverKeys` ne servent qu'aux tests (valeurs de l'exemple de la RFC).
 */
export async function encryptPayload(
  target: Pick<PushTarget, 'p256dh' | 'auth'>,
  plaintext: Uint8Array,
  test: { salt?: Uint8Array; serverKeys?: CryptoKeyPair } = {},
): Promise<Uint8Array> {
  const uaPublic = fromBase64url(target.p256dh);
  const authSecret = fromBase64url(target.auth);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('Clé p256dh invalide.');
  if (authSecret.length !== 16) throw new Error('Secret auth invalide.');
  if (plaintext.length > 4096 - 16 - 1) throw new Error('Notification trop longue.');

  const serverKeys = test.serverKeys ?? ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair);
  const asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', serverKeys.publicKey)) as ArrayBuffer);
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  // Champ « public » de la norme (les types de Workers l'écrivent « $public »).
  const ecdh = { name: 'ECDH', public: uaKey } as unknown as SubtleCryptoDeriveKeyAlgorithm;
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits(ecdh, serverKeys.privateKey, 256));

  // HKDF (RFC 5869) écrit avec HMAC : un seul bloc de sortie à chaque fois.
  const prkKey = await hmac(authSecret, ecdhSecret);
  const ikm = await hmac(prkKey, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])));
  const salt = test.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const prk = await hmac(salt, ikm);
  const cek = (await hmac(prk, concat(enc.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
  const nonce = (await hmac(prk, concat(enc.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);

  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  // Délimiteur 0x02 : dernier (et seul) enregistrement, sans remplissage.
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, concat(plaintext, new Uint8Array([2]))));
  const header = new Uint8Array(16 + 4 + 1 + asPublic.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPublic.length;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

/** Envoie une notification chiffrée ; renvoie le code HTTP du service (201 : acceptée) et, en cas de
 * refus, son motif (ex. « BadJwtToken » chez Apple). Un refus passager (429, 5xx, réseau) est retenté une fois. */
export async function sendPush(target: PushTarget, payload: string, authorization: string, opts: SendOptions): Promise<{ status: number; reason: string }> {
  let last = { status: 0, reason: '' };
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 400));
    try {
      last = await sendOnce(target, payload, authorization, opts);
    } catch (e) {
      last = { status: 0, reason: e instanceof Error ? e.message.slice(0, 80) : 'réseau' };
    }
    if (!(last.status === 0 || last.status === 429 || last.status >= 500)) break;
  }
  return last;
}

async function sendOnce(target: PushTarget, payload: string, authorization: string, opts: SendOptions): Promise<{ status: number; reason: string }> {
  const body = await encryptPayload(target, enc.encode(payload));
  const headers: Record<string, string> = {
    Authorization: authorization,
    'Content-Encoding': 'aes128gcm',
    'Content-Type': 'application/octet-stream',
    TTL: String(opts.ttl),
    Urgency: opts.urgency,
  };
  // Apple refuse l'en-tête Topic (400 « BadWebPushTopic ») : envoyé seulement aux autres services.
  if (opts.topic && !target.endpoint.startsWith('https://web.push.apple.com/')) headers.Topic = opts.topic;
  const res = await fetch(target.endpoint, { method: 'POST', headers, body, signal: AbortSignal.timeout(15_000) });
  if (res.ok) {
    await res.body?.cancel();
    return { status: res.status, reason: '' };
  }
  const text = (await res.text().catch(() => '')).slice(0, 300);
  let reason = text;
  try {
    const j = JSON.parse(text) as { reason?: string; message?: string; error?: { message?: string } };
    reason = j.reason ?? j.message ?? j.error?.message ?? text;
  } catch {
    /* texte brut */
  }
  return { status: res.status, reason: reason.replace(/\s+/g, ' ').trim().slice(0, 120) };
}
