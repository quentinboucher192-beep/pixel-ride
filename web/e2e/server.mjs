// Démarre un serveur local propre pour les tests e2e : construit le site, applique les
// migrations D1 dans un dossier temporaire puis lance `wrangler dev` avec des secrets de test.
import { execSync, spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const port = process.argv[2] ?? '8788';
const here = dirname(fileURLToPath(import.meta.url));
const web = resolve(here, '..');
const worker = resolve(web, '../worker');
const persist = resolve(worker, '.wrangler/e2e');
const env = { ...process.env, WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' };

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
    '--var', 'OPEN_METEO_BASE:http://127.0.0.1:9',
  ],
  { cwd: worker, stdio: 'inherit', env },
);
const stop = () => child.kill('SIGTERM');
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
child.on('exit', (code) => process.exit(code ?? 0));
