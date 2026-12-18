// Démarre un serveur local propre pour les tests e2e : construit le site, applique les
// migrations D1 dans un dossier temporaire puis lance `wrangler dev` avec des secrets de test.
import { execSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = process.argv[2] ?? '8788';
const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '..');
const worker = resolve(web, '../worker');
const persist = resolve(worker, '.wrangler/e2e');
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };

// Fausse API Open-Meteo : météo fixe (vent d'ouest à 22 km/h) et grilles de vent ; l'altitude reste indisponible.
const meteoPort = Number(port) + 1;
const meteo = createServer((req, res) => {
  if (req.url?.startsWith('/v1/forecast') && req.url.includes('hourly=')) {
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
