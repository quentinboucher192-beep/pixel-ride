// Données de terrain pour l'éditeur (admin seulement) : routes OpenStreetMap autour d'un morceau de parcours
// (Overpass) et tuiles d'altitude (Terrarium). Le serveur écrit lui-même la requête Overpass à partir d'une
// ligne validée, garde les réponses en cache et essaie plusieurs serveurs Overpass.
import { CLIMB_QUERY_MAX_POINTS, encodeElevationTile, isPng, lineLength, overpassRoadsQuery, readBilTile } from '@pixel-ride/shared';
import type { Context } from 'hono';
import { Hono } from 'hono';
import { z } from 'zod';
import type { AppEnv, Env } from '../env';
import { readJson } from '../lib/schemas';
import { fail } from '../lib/util';

export const terrainRoutes = new Hono<AppEnv>();

const UA = 'QueDesWatts/1.0 (+https://quedeswatts.com; recherche de cotes)';
// Ordre selon les essais en prod : mail.ru et kumi répondent (20 à 70 s près de Paris), private.coffee est
// souvent saturé, overpass-api.de refuse souvent la connexion depuis Cloudflare (522 au bout de 40 s).
const OVERPASS_SERVERS = [
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];
/** Attente maximale d'un serveur (la requête Overpass elle-même s'arrête à 90 s). */
const OVERPASS_SERVER_MS = 100_000;
/** Passé ce délai, on n'essaie plus d'autre serveur (le navigateur réessaie un peu plus tard). */
const OVERPASS_BUDGET_MS = 120_000;
/** Durée de conservation des routes d'un morceau de parcours (R2). */
const ROADS_TTL_MS = 30 * 86_400_000;
const DEM_SERVER = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';
/** Géoplateforme de l'IGN : altitudes RGE ALTI (modèle de terrain) en tuiles BIL float32, grille WGS84G. */
const IGN_SERVER = 'https://data.geopf.fr/wmts';
const IGN_LAYER = 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES';
/** Morceau de parcours le plus long accepté par requête (m). */
const MAX_LINE_M = 60_000;

function overpassServers(env: Env): string[] {
  const list = (env.OVERPASS_BASE ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return list.length ? list : OVERPASS_SERVERS;
}

const lineSchema = z.object({
  line: z
    .array(z.tuple([z.number().min(-90).max(90), z.number().min(-180).max(180)]))
    .min(2)
    .max(CLIMB_QUERY_MAX_POINTS),
  /** Rues des villes et villages en plus des routes (bien plus de données). */
  streets: z.boolean().optional(),
});

async function sha256Hex(text: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Clé de cache (adresse jamais servie telle quelle). */
function cacheKey(c: Context<AppEnv>, path: string) {
  return new Request(`${new URL(c.req.url).origin}/api/admin/terrain/cache/${path}`);
}

/** Réponse Overpass complète : du JSON avec ses éléments, sans « remark » (erreur ou délai dépassé). */
function completeOverpass(buf: ArrayBuffer): boolean {
  const bytes = new Uint8Array(buf);
  if (bytes.length < 20) return false;
  const dec = new TextDecoder();
  const head = dec.decode(bytes.subarray(0, 400));
  const tail = dec.decode(bytes.subarray(Math.max(0, bytes.length - 1000))).trimEnd();
  return head.trimStart().startsWith('{') && head.includes('"elements"') && tail.endsWith('}') && !tail.includes('"remark"');
}

/** Message d'erreur d'Overpass (« remark » ou page HTML « Error: … »), en bref. */
function overpassError(text: string): string {
  const remark = /"remark"\s*:\s*"([^"]{0,200})/.exec(text)?.[1];
  if (remark) return `(${remark})`;
  const plain = text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const at = plain.search(/error/i);
  const msg = (at >= 0 ? plain.slice(at) : plain).slice(0, 200);
  return msg ? `(${msg})` : '';
}

terrainRoutes.post('/roads', async (c) => {
  const { line, streets } = await readJson(c, lineSchema);
  if (lineLength(line) > MAX_LINE_M) fail(400, 'Morceau de parcours trop long.');
  const query = overpassRoadsQuery(line, undefined, { streets });
  // Gardé dans R2 (une réponse peut peser plusieurs dizaines de Mo, trop pour le cache de Cloudflare).
  const key = `terrain/roads/${await sha256Hex(query)}.json`;
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
  const hit = await c.env.BUCKET.get(key);
  if (hit && Date.now() - hit.uploaded.getTime() < ROADS_TTL_MS) return new Response(hit.body, { headers: { ...headers, 'X-Cache': 'HIT' } });
  const started = Date.now();
  // Ce que chaque serveur a répondu, renvoyé avec l'erreur (page réservée à l'admin) pour savoir quoi corriger.
  const details: string[] = [];
  for (const server of overpassServers(c.env)) {
    const host = new URL(server).host;
    const t0 = Date.now();
    if (t0 - started > OVERPASS_BUDGET_MS) {
      details.push(`${host} : pas essayé (trop long)`);
      continue;
    }
    try {
      const res = await fetch(server, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA, Accept: 'application/json' },
        body: `data=${encodeURIComponent(query)}`,
        signal: AbortSignal.timeout(OVERPASS_SERVER_MS),
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        details.push(`${host} : HTTP ${res.status} en ${Math.round((Date.now() - t0) / 1000)} s ${overpassError(text)}`.trim());
        continue;
      }
      const buf = await res.arrayBuffer();
      if (!completeOverpass(buf)) {
        details.push(`${host} : réponse incomplète (${buf.byteLength} octets) ${overpassError(new TextDecoder().decode(new Uint8Array(buf).subarray(Math.max(0, buf.byteLength - 600))))}`.trim());
        continue;
      }
      await c.env.BUCKET.put(key, buf, { httpMetadata: { contentType: 'application/json' } });
      return new Response(buf, {
        headers: {
          ...headers,
          'X-Cache': 'MISS',
          'X-Overpass-Server': `${host} ${Math.round((Date.now() - t0) / 1000)}s`,
          // Serveurs essayés avant (pour régler leur ordre).
          'X-Overpass-Tries': encodeURIComponent(details.join(' | ')),
        },
      });
    } catch (e) {
      details.push(`${host} : ${e instanceof Error ? e.name : 'erreur'} après ${Math.round((Date.now() - t0) / 1000)} s`);
    }
  }
  console.error('Overpass indisponible', details);
  fail(502, 'Les serveurs OpenStreetMap sont saturés en ce moment.', { details });
});

terrainRoutes.get('/dem/:z/:x/:y', async (c) => {
  const [z, x, y] = [c.req.param('z'), c.req.param('x'), c.req.param('y')].map((v) => (/^\d{1,6}$/.test(v) ? Number(v) : NaN));
  if (![z, x, y].every(Number.isInteger) || z < 8 || z > 14 || x >= 2 ** z || y >= 2 ** z) fail(400, 'Tuile invalide.');
  const key = cacheKey(c, `dem/${z}/${x}/${y}`);
  const cache = caches.default;
  const headers = { 'Content-Type': 'image/png', 'Cache-Control': 'private, max-age=604800' };
  const hit = await cache.match(key);
  if (hit) return new Response(hit.body, { headers: { ...headers, 'X-Cache': 'HIT' } });
  let res: Response;
  try {
    res = await fetch(`${c.env.DEM_BASE ?? DEM_SERVER}/${z}/${x}/${y}.png`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000) });
  } catch {
    fail(502, 'Le service des altitudes ne répond pas.');
  }
  // S3 répond 403 pour une tuile qui n'existe pas.
  if (res.status === 404 || res.status === 403) fail(404, 'Tuile d’altitude absente.');
  if (!res.ok) fail(502, 'Le service des altitudes ne répond pas.');
  const buf = new Uint8Array(await res.arrayBuffer());
  if (!isPng(buf) || buf.length > 2_000_000) fail(502, 'Tuile d’altitude invalide.');
  await cache.put(key, new Response(buf, { headers: { 'Content-Type': 'image/png', 'Cache-Control': 'public, max-age=2592000' } }));
  return new Response(buf, { headers: { ...headers, 'X-Cache': 'MISS' } });
});

// Tuile d'altitude IGN (France), convertie au format compact (décimètres, ~4 fois plus léger que le BIL).
// 404 hors de la couverture de l'IGN : le navigateur prend alors les tuiles Terrarium.
terrainRoutes.get('/ign/:z/:x/:y', async (c) => {
  const [z, x, y] = [c.req.param('z'), c.req.param('x'), c.req.param('y')].map((v) => (/^\d{1,6}$/.test(v) ? Number(v) : NaN));
  if (![z, x, y].every(Number.isInteger) || z < 6 || z > 14 || x >= 2 ** (z + 1) || y >= 2 ** z) fail(400, 'Tuile invalide.');
  const key = cacheKey(c, `ign/${z}/${x}/${y}`);
  const cache = caches.default;
  const headers = { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'private, max-age=604800' };
  const hit = await cache.match(key);
  if (hit) {
    if (hit.headers.get('X-Empty')) fail(404, 'Pas d’altitude IGN ici.');
    return new Response(hit.body, { headers: { ...headers, 'X-Cache': 'HIT' } });
  }
  const q = new URLSearchParams({
    SERVICE: 'WMTS',
    REQUEST: 'GetTile',
    VERSION: '1.0.0',
    LAYER: IGN_LAYER,
    STYLE: 'normal',
    TILEMATRIXSET: 'WGS84G',
    TILEMATRIX: String(z),
    TILEROW: String(y),
    TILECOL: String(x),
    FORMAT: 'image/x-bil;bits=32',
  });
  let res: Response;
  try {
    res = await fetch(`${c.env.IGN_BASE ?? IGN_SERVER}?${q}`, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30_000) });
  } catch {
    fail(502, 'Le service des altitudes de l’IGN ne répond pas.');
  }
  const empty = async () => {
    await cache.put(key, new Response('', { headers: { 'X-Empty': '1', 'Cache-Control': 'public, max-age=2592000' } }));
    fail(404, 'Pas d’altitude IGN ici.');
  };
  // Hors de la couche : 404, 204 ou exception WMTS « TileOutOfRange » (400). Toute autre erreur
  // (paramètre refusé, service saturé) n'est pas mise en cache.
  if (res.status === 404 || res.status === 204) {
    await res.body?.cancel();
    return empty();
  }
  if (res.status === 400) {
    const text = (await res.text()).slice(0, 2000);
    if (/TileOutOfRange/i.test(text)) return empty();
    fail(502, 'Le service des altitudes de l’IGN refuse la demande.');
  }
  if (!res.ok) {
    await res.body?.cancel();
    fail(502, `Le service des altitudes de l’IGN répond ${res.status}.`);
  }
  const values = readBilTile(await res.arrayBuffer());
  if (!values) fail(502, 'Tuile d’altitude IGN invalide.');
  if (!values.some((v) => v > -500 && v < 6000)) return empty();
  const out = await encodeElevationTile(values);
  await cache.put(key, new Response(out, { headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'public, max-age=2592000' } }));
  return new Response(out, { headers: { ...headers, 'X-Cache': 'MISS' } });
});
