import { Hono } from 'hono';
import type { AppEnv, Env } from './env';
import { errorResponse } from './lib/util';
import { adminRoutes } from './routes/admin';
import { deviceRoutes } from './routes/device';
import { publicRoutes } from './routes/public';

export { LiveSession } from './live/LiveSession';

const app = new Hono<AppEnv>();

app.onError((err, c) => errorResponse(c, err));

app.use('/api/*', async (c, next) => {
  await next();
  if (c.res.status === 101) return;
  c.res.headers.set('Cache-Control', 'no-store');
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('Referrer-Policy', 'no-referrer');
});

app.route('/api/device', deviceRoutes);
app.route('/api/admin', adminRoutes);
app.route('/api', publicRoutes);

app.all('/api/*', (c) => c.json({ error: 'Route inconnue.' }, 404));

// Tout le reste est servi par les fichiers statiques du site.
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default {
  fetch: (request: Request, env: Env, ctx: ExecutionContext) => app.fetch(request, env, ctx),
} satisfies ExportedHandler<Env>;
