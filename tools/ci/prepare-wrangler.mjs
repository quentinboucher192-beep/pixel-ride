// Complète worker/wrangler.jsonc avant un déploiement depuis la CI, à partir de variables
// d'environnement NON secrètes (variables GitHub « vars ») :
//   D1_DATABASE_ID      identifiant de la base D1 (wrangler d1 create pixel-ride)
//   CUSTOM_DOMAIN       domaine du site, ex. velo.exemple.fr (ajoute une route « custom_domain »)
//   PUBLIC_URL          URL publique (par défaut https://CUSTOM_DOMAIN)
//   ACCESS_TEAM_DOMAIN  ex. monequipe.cloudflareaccess.com
//   ADMIN_EMAILS        adresses admin autorisées, séparées par des virgules
//   TURNSTILE_SITE_KEY  clé publique Turnstile
// Les secrets (DEVICE_TOKEN, ACCESS_AUD, TURNSTILE_SECRET_KEY, IP_SALT, ADMIN_PASSWORD) ne passent
// jamais par ici : ils se posent une fois avec `wrangler secret put`.
// Une valeur absente laisse celle du fichier telle quelle.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const file = resolve(dirname(fileURLToPath(import.meta.url)), '../../worker/wrangler.jsonc');
const text = readFileSync(file, 'utf8');
// Le fichier est du JSON avec d'éventuels commentaires « // » en début de ligne.
const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, ''));
const env = (k) => (process.env[k] ?? '').trim();

const dbId = env('D1_DATABASE_ID');
if (dbId) config.d1_databases[0].database_id = dbId;
if (/^0{8}-/.test(config.d1_databases[0].database_id)) {
  console.error(
    "Identifiant D1 manquant : créez la base (npx wrangler d1 create pixel-ride) puis renseignez la variable " +
      'GitHub D1_DATABASE_ID, ou écrivez l\'identifiant dans worker/wrangler.jsonc.',
  );
  process.exit(1);
}

const domain = env('CUSTOM_DOMAIN').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
if (domain) config.routes = [{ pattern: domain, custom_domain: true }];

const publicUrl = env('PUBLIC_URL') || (domain ? `https://${domain}` : '');
const vars = {
  PUBLIC_URL: publicUrl,
  ACCESS_TEAM_DOMAIN: env('ACCESS_TEAM_DOMAIN'),
  ADMIN_EMAILS: env('ADMIN_EMAILS'),
  TURNSTILE_SITE_KEY: env('TURNSTILE_SITE_KEY'),
};
config.vars ??= {};
for (const [k, v] of Object.entries(vars)) if (v) config.vars[k] = v;
// ACCESS_AUD est un secret : on retire la variable vide pour qu'elle ne masque pas le secret.
for (const k of Object.keys(config.vars)) if (config.vars[k] === '') delete config.vars[k];

writeFileSync(file, `${JSON.stringify(config, null, 2)}\n`);
console.log(
  `wrangler.jsonc prêt : base D1 ${config.d1_databases[0].database_id.slice(0, 8)}…, ` +
    `domaine ${domain || '(workers.dev)'}, variables ${Object.keys(config.vars).join(', ') || '(aucune)'}.`,
);
