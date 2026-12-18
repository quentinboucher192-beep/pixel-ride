// Démarre un serveur local propre pour les tests e2e : construit le site, applique les
// migrations D1 dans un dossier temporaire puis lance `wrangler dev` avec des secrets de test.
import { execSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { crc32, deflateSync } from 'node:zlib';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = process.argv[2] ?? '8788';
const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '..');
const worker = resolve(web, '../worker');
const persist = resolve(worker, '.wrangler/e2e');
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };

// Faux terrain pour les côtes de l'éditeur : colline « Mont-Test » à 3 km à l'est du départ du parcours e2e,
// traversée d'ouest en est par la D 99 (deux voies OSM qui se rejoignent au sommet).
// Le relief IGN (précis) donne une colline de 160 m ; les tuiles Terrarium (secours) une de 60 m seulement :
// les altitudes affichées montrent quel relief a servi.
const HILL = { lat: 45.19, lon: 5.76, h: 160, sigma: 700 };
function relief(lat, lon, h = HILL.h) {
  const dx = (lon - HILL.lon) * Math.cos((HILL.lat * Math.PI) / 180) * 111320;
  const dy = (lat - HILL.lat) * 110540;
  return 300 + h * Math.exp(-(dx * dx + dy * dy) / (2 * HILL.sigma * HILL.sigma));
}
/** Tuile IGN (grille WGS84G) du faux relief : 256 × 256 flottants BIL. */
function ignTile(z, x, y) {
  const d = 180 / (256 * 2 ** z);
  const buf = Buffer.alloc(256 * 256 * 4);
  for (let j = 0; j < 256; j++)
    for (let i = 0; i < 256; i++) buf.writeFloatLE(relief(90 - (y * 256 + j + 0.5) * d, -180 + (x * 256 + i + 0.5) * d), (j * 256 + i) * 4);
  return buf;
}
function osmWay(id, from, to) {
  const n = 12;
  const geometry = Array.from({ length: n + 1 }, (_, i) => ({ lat: from[0] + ((to[0] - from[0]) * i) / n, lon: from[1] + ((to[1] - from[1]) * i) / n }));
  return { type: 'way', id, tags: { highway: 'tertiary', ref: 'D 99', name: 'Route du Mont' }, geometry };
}
const OVERPASS_ANSWER = JSON.stringify({
  version: 0.6,
  elements: [
    osmWay(101, [45.19, 5.73], [45.19, 5.76]),
    osmWay(102, [45.19, 5.76], [45.19, 5.79]),
    { type: 'node', id: 201, lat: 45.1905, lon: 5.7605, tags: { place: 'village', name: 'Mont-Test' } },
  ],
});
/** Tuile Terrarium 256 × 256 (PNG RVB) du faux relief. */
function demTile(z, x, y) {
  const n = 256 * 2 ** z;
  const raw = Buffer.alloc(256 * (256 * 3 + 1));
  for (let j = 0; j < 256; j++) {
    const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (y * 256 + j + 0.5)) / n))) * 180) / Math.PI;
    for (let i = 0; i < 256; i++) {
      const lon = ((x * 256 + i + 0.5) / n) * 360 - 180;
      const v = relief(lat, lon, 60) + 32768;
      const o = j * (256 * 3 + 1) + 1 + i * 3;
      raw[o] = Math.floor(v / 256);
      raw[o + 1] = Math.floor(v) % 256;
      raw[o + 2] = Math.floor((v % 1) * 256);
    }
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, 'latin1');
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])) >>> 0, 0);
    return Buffer.concat([head, data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(256, 0);
  ihdr.writeUInt32BE(256, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// Fausse API Open-Meteo : météo fixe (vent d'ouest à 22 km/h) et grilles de vent ; l'altitude reste indisponible.
// Le même serveur joue Overpass (routes OSM), les tuiles d'altitude et l'autorisation Strava.
const meteoPort = Number(port) + 1;
const meteo = createServer((req, res) => {
  const dem = /^\/terrarium\/(\d+)\/(\d+)\/(\d+)\.png$/.exec(req.url ?? '');
  if (req.method === 'POST' && req.url === '/api/interpreter') {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const ok = (new URLSearchParams(body).get('data') ?? '').includes('around:10000,');
      res.writeHead(ok ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(ok ? OVERPASS_ANSWER : '{}');
    });
  } else if (dem) {
    res.writeHead(200, { 'Content-Type': 'image/png' });
    res.end(demTile(Number(dem[1]), Number(dem[2]), Number(dem[3])));
  } else if (req.url?.startsWith('/wmts?')) {
    const q = new URL(req.url, 'http://x').searchParams;
    const ok = q.get('LAYER') === 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES' && q.get('TILEMATRIXSET') === 'WGS84G';
    res.writeHead(ok ? 200 : 400, { 'Content-Type': 'image/x-bil;bits=32' });
    res.end(ok ? ignTile(Number(q.get('TILEMATRIX')), Number(q.get('TILECOL')), Number(q.get('TILEROW'))) : 'InvalidParameterValue');
  } else if (req.url?.startsWith('/v1/forecast') && req.url.includes('precipitation_probability')) {
    // Prévisions sur 5 jours le long du parcours (une réponse par point) : sec et vent faible les 24 premières
    // heures, puis pluie et fort vent d'ouest le lendemain, pour que les départs n'aient pas tous la même note.
    const q = new URL(req.url, 'http://x').searchParams;
    const n = (q.get('latitude') ?? '').split(',').length;
    const t0 = Date.parse(`${q.get('start_hour')}:00Z`) / 1000;
    const t1 = Date.parse(`${q.get('end_hour')}:00Z`) / 1000;
    const time = Array.from({ length: (t1 - t0) / 3600 + 1 }, (_, h) => t0 + h * 3600);
    const bad = (t) => t * 1000 >= Date.now() + 24 * 3600_000 && t * 1000 < Date.now() + 48 * 3600_000;
    const hourly = {
      time,
      temperature_2m: time.map((t) => (bad(t) ? 9 : 16)),
      apparent_temperature: time.map((t) => (bad(t) ? 5 : 15)),
      precipitation: time.map((t) => (bad(t) ? 2.5 : 0)),
      precipitation_probability: time.map((t) => (bad(t) ? 90 : 5)),
      weather_code: time.map((t) => (bad(t) ? 63 : 1)),
      wind_speed_10m: time.map((t) => (bad(t) ? 35 : 8)),
      wind_direction_10m: time.map(() => 270),
      wind_gusts_10m: time.map((t) => (bad(t) ? 60 : 15)),
      is_day: time.map((t) => (Math.floor(t / 3600) % 24 >= 7 && Math.floor(t / 3600) % 24 < 17 ? 1 : 0)),
    };
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(n === 1 ? { hourly } : Array.from({ length: n }, () => ({ hourly }))));
  } else if (req.url?.startsWith('/v1/forecast') && req.url.includes('hourly=')) {
    // Grilles de vent : vent d'ouest qui forcit vers le nord (de 22 km/h au parcours).
    const q = new URL(req.url, 'http://x').searchParams;
    const lats = (q.get('latitude') ?? '').split(',').map(Number);
    const hour = Date.parse(`${q.get('start_hour')}:00Z`) / 1000;
    const one = (lat) => ({ hourly: { time: [hour], wind_speed_10m: [Math.max(2, 22 + (lat - 45) * 40)], wind_direction_10m: [270] } });
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(lats.length === 1 ? one(lats[0]) : lats.map(one)));
  } else if (req.url?.startsWith('/v1/forecast')) {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        current: {
          temperature_2m: 17.5,
          apparent_temperature: 16,
          wind_speed_10m: 22,
          wind_direction_10m: 270,
          wind_gusts_10m: 35,
          weather_code: 1,
          precipitation: 0,
        },
      }),
    );
  } else if (req.url?.startsWith('/oauth/authorize?')) {
    // Faux Strava : l'utilisateur accepte aussitôt ; retour vers le site local (pas vers PUBLIC_URL).
    const q = new URL(req.url, 'http://x').searchParams;
    const back = new URL(q.get('redirect_uri') ?? '/', `http://127.0.0.1:${port}`);
    const target = `http://127.0.0.1:${port}${back.pathname}?${new URLSearchParams({ state: q.get('state') ?? '', code: 'code-e2e', scope: 'read,activity:write' })}`;
    res.writeHead(302, { Location: target });
    res.end();
  } else if (req.method === 'POST' && req.url === '/oauth/token') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ access_token: 'acc-e2e', refresh_token: 'ref-e2e', expires_at: Math.floor(Date.now() / 1000) + 6 * 3600, athlete: { id: 7, firstname: 'Cycliste', lastname: 'E2E' } }));
  } else if (req.method === 'POST' && req.url === '/oauth/deauthorize') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  } else {
    res.writeHead(404);
    res.end();
  }
}).listen(meteoPort, '127.0.0.1');

rmSync(persist, { recursive: true, force: true });
if (!process.env.E2E_SKIP_BUILD) execSync('npx vite build', { cwd: web, stdio: 'inherit', env });
execSync(`npx wrangler d1 migrations apply pixel-ride --local --persist-to ${persist}`, { cwd: worker, stdio: 'inherit', env });
const child = spawn(
  'npx',
  [
    'wrangler', 'dev', '--port', port, '--ip', '127.0.0.1', '--persist-to', persist,
    '--var', 'DEVICE_TOKEN:e2e-jeton-appareil-0123456789',
    '--var', 'ADMIN_PASSWORD:e2e-admin',
    '--var', 'IP_SALT:e2e-sel',
    '--var', `OPEN_METEO_BASE:http://127.0.0.1:${meteoPort}`,
    '--var', `OVERPASS_BASE:http://127.0.0.1:${meteoPort}/api/interpreter`,
    '--var', `DEM_BASE:http://127.0.0.1:${meteoPort}/terrarium`,
    '--var', `IGN_BASE:http://127.0.0.1:${meteoPort}/wmts`,
    '--var', `STRAVA_BASE:http://127.0.0.1:${meteoPort}`,
  ],
  { cwd: worker, stdio: 'inherit', env },
);
const stop = () => {
  meteo.close();
  child.kill('SIGTERM');
};
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
child.on('exit', (code) => process.exit(code ?? 0));
