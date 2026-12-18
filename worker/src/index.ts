import { Hono } from 'hono';
import type { AppEnv, Env } from './env';
import { errorResponse } from './lib/util';
import { adminRoutes } from './routes/admin';
import { deviceRoutes } from './routes/device';
import { ogRoutes, servePage } from './routes/pages';
import { publicRoutes } from './routes/public';
import { pushPublicRoutes } from './routes/push';
import { stravaCallbackPage } from './routes/strava';

export { LiveSession } from './live/LiveSession';
export { PushHub } from './live/PushHub';

const app = new Hono<AppEnv>();

function sameOrigin(origin: string, url: string): boolean {
  try {
    return new URL(origin).host === new URL(url).host;
  } catch {
    return false; // « null » (page locale, iframe isolée) ou valeur illisible
  }
}

app.onError((err, c) => errorResponse(c, err));

app.use('/api/*', async (c, next) => {
  // Même origine uniquement : aucune réponse CORS n'est jamais envoyée, et une requête venue d'un
  // autre site (navigateur, WebSocket compris) est refusée avant d'atteindre l'API. L'application
  // Android n'envoie pas d'en-tête Origin.
  const origin = c.req.header('Origin');
  if (origin !== undefined && !sameOrigin(origin, c.req.url)) return c.json({ error: 'Origine refusée.' }, 403);
  await next();
  if (c.res.status === 101) return;
  c.res.headers.set('Cache-Control', 'no-store');
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('Referrer-Policy', 'no-referrer');
});

// Retour de Strava après l'autorisation (lien signé, sans session admin : ouvert depuis le téléphone).
app.get('/api/strava/callback', stravaCallbackPage);
app.route('/api/device', deviceRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api/push', pushPublicRoutes);
app.route('/api', publicRoutes);

app.all('/api/*', (c) => c.json({ error: 'Route inconnue.' }, 404));

// Images d'aperçu des liens partagés.
app.route('/og', ogRoutes);

// Pages du site : fichiers statiques, avec les balises d'aperçu (Open Graph) propres à la page.
app.get('*', servePage);

// Tout le reste est servi par les fichiers statiques du site.
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx),
} satisfies ExportedHandler<Env>;
