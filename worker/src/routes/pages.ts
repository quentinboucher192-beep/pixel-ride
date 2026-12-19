// Aperçu des liens partagés : balises Open Graph de chaque page (selon le direct en cours et ce
// que le visiteur a le droit de voir) et image pixel-art générée à la volée.
import { asSport, decodeProfile, fmtDuration, fmtKm, fmtMeters, fmtSpeed, SPORT_INFO } from '@pixel-ride/shared';
import { Hono, type Context } from 'hono';
import type { AppEnv } from '../env';
import { getAthleteBySlug, type AthleteRow } from '../lib/athletes';
import { getRoute, getSession, getSettings, listOpenSessions, loadCompactProfile, sessionSummary, type RouteRow, type SessionRow } from '../lib/db';
import { encodePng, renderOgScene, type OgBadge, type OgScene } from '../lib/ogimage';
import { safeEqual } from '../lib/util';

export const SITE_NAME = 'Que des watts';
const GENERIC_DESCRIPTION = 'Suivez la sortie vélo en direct, façon jeu vidéo rétro : carte, profil, vent et messages au cycliste.';
const SITE_HEADLINE = 'Suivez la sortie vélo en direct';
const SITE_INFO = 'Façon jeu vidéo rétro';

export interface PageMeta {
  title: string;
  description: string;
  /** Chemin de l'image (complété par l'origine de la requête). */
  image: string;
  imageAlt: string;
}

const BADGE_VALUES = new Set(['live', 'sim', 'replay']);

function badgeParam(c: Context<AppEnv>): OgBadge {
  const b = c.req.query('b') ?? '';
  return BADGE_VALUES.has(b) ? (b as OgBadge) : null;
}

const routeInfo = (r: RouteRow) => `${fmtKm(r.distance_m)} · D+ ${fmtMeters(r.gain_m)}`;
/** Version du dessin : à augmenter quand l'image change, pour ne pas resservir l'ancienne (caches d'un jour). */
const OG_DRAW_VERSION = 3;
const routeImage = (r: RouteRow, badge: OgBadge) =>
  `/og/route/${encodeURIComponent(r.slug)}.png?${badge ? `b=${badge}&` : ''}v=${r.updated_at}-${OG_DRAW_VERSION}`;
const siteImage = (badge: OgBadge) => `/og/site.png?${badge ? `b=${badge}&` : ''}v=${OG_DRAW_VERSION}`;
const routeAlt = (r: RouteRow) => `Profil du parcours ${r.name} en pixel art`;
const SITE_ALT = 'Logo Que des watts et un cycliste qui ne fait que monter, en pixel art';

function genericMeta(): PageMeta {
  return { title: SITE_NAME, description: GENERIC_DESCRIPTION, image: siteImage(null), imageAlt: SITE_ALT };
}

/** Page d'une personne quand elle n'est pas en direct. */
function personMeta(a: AthleteRow): PageMeta {
  return {
    title: `${a.name} — ${SITE_NAME}`,
    description: `Suivez les sorties de ${a.name} en direct, façon jeu vidéo rétro : carte, profil, vent et messages.`,
    image: siteImage(null),
    imageAlt: SITE_ALT,
  };
}

/** Le lien porte-t-il le jeton de partage de ce direct (?k=) ? */
async function tokenOk(c: Context<AppEnv>, s: SessionRow): Promise<boolean> {
  const k = c.req.query('k');
  return !!k && (await safeEqual(k, s.share_token));
}

/** Balises de la page demandée (chemin du site, sans /api). null : page inconnue. */
export async function pageMeta(c: Context<AppEnv>, path: string): Promise<PageMeta | null> {
  const p = path.replace(/\/+$/, '') || '/';
  const pm = /^\/p\/([a-z0-9-]{1,40})$/.exec(p);
  if (p === '/' || p === '/live' || pm) {
    const person = pm ? await getAthleteBySlug(c.env, pm[1]) : null;
    if (pm && !person) return genericMeta();
    const open = await listOpenSessions(c.env);
    const active = person ? open.find((s) => s.athlete_id === person.id) : open[0];
    if (!active) return person ? personMeta(person) : genericMeta();
    const settings = await getSettings(c.env);
    const sim = active.sim_factor != null;
    // Même règle que le direct : public, simulation, ou lien d'invitation. Sinon on ne dit pas quel parcours.
    const visible = settings.visibility === 'public' || sim || (await tokenOk(c, active));
    const route = visible ? await getRoute(c.env, active.route_id) : null;
    if (!route) {
      return {
        title: `EN DIRECT — ${SITE_NAME}`,
        description: "Une sortie est en cours. Ouvrez le lien d'invitation pour la suivre en direct.",
        image: siteImage('live'),
        imageAlt: SITE_ALT,
      };
    }
    const sport = SPORT_INFO[asSport(active.sport)];
    const who = active.athlete_name?.trim() || sport.athlete;
    return sim
      ? {
          title: `SIMULATION EN DIRECT : ${route.name} — ${SITE_NAME}`,
          description: `Direct simulé, temps accéléré ×${active.sim_factor} : ${route.name}, ${routeInfo(route)}.`,
          image: routeImage(route, 'sim'),
          imageAlt: routeAlt(route),
        }
      : {
          title: `EN DIRECT : ${route.name} — ${SITE_NAME}`,
          description: `${who} ${sport.verb} en ce moment : ${route.name}, ${routeInfo(route)}. Suivez la sortie en direct, façon jeu vidéo rétro.`,
          image: routeImage(route, 'live'),
          imageAlt: routeAlt(route),
        };
  }
  if (p === '/niveaux') {
    return {
      title: `NIVEAUX — ${SITE_NAME}`,
      description: 'Tous les parcours : distance, dénivelé, difficulté et replays des sorties.',
      image: siteImage(null),
      imageAlt: SITE_ALT,
    };
  }
  const m = /^\/(routes|simulation|replay)\/([A-Za-z0-9_-]{1,80})$/.exec(p);
  if (!m) return null;
  const [, kind, id] = m;
  if (kind === 'routes' || kind === 'simulation') {
    const route = await getRoute(c.env, id);
    if (!route) return genericMeta();
    if (kind === 'simulation') {
      return {
        title: `SIMULATION : ${route.name} — ${SITE_NAME}`,
        description: `Simulez la sortie sur ce parcours en temps accéléré : ${routeInfo(route)}.`,
        image: routeImage(route, 'sim'),
        imageAlt: routeAlt(route),
      };
    }
    const extra = route.description.trim();
    return {
      title: `${route.name} — ${SITE_NAME}`,
      description: `Parcours de ${routeInfo(route)}.${extra ? ` ${extra.length > 160 ? `${extra.slice(0, 159).trimEnd()}…` : extra}` : ''}`,
      image: routeImage(route, null),
      imageAlt: routeAlt(route),
    };
  }
  // Replay : mêmes droits que la page (sortie publique, simulation ou lien d'invitation).
  const s = await getSession(c.env, id);
  if (!s || s.status !== 'finished') return genericMeta();
  const settings = await getSettings(c.env);
  if (!(settings.visibility === 'public' || s.sim_factor != null || (await tokenOk(c, s)))) return genericMeta();
  const route = await getRoute(c.env, s.route_id);
  if (!route) return genericMeta();
  const sum = sessionSummary(s);
  const facts = sum
    ? `${fmtKm(sum.distM)} en ${fmtDuration(sum.elapsedS)} · moy. ${fmtSpeed(sum.avgMovingKmh)} km/h · D+ ${fmtMeters(sum.gainDoneM)}.`
    : `${routeInfo(route)}.`;
  return {
    title: `REPLAY${s.sim_factor != null ? ' (SIMULATION)' : ''} : ${route.name} — ${SITE_NAME}`,
    description: `${facts} Revivez la sortie à la vitesse de votre choix.`,
    image: routeImage(route, 'replay'),
    imageAlt: routeAlt(route),
  };
}

/** Remplace les balises de la page (titre, description, Open Graph, Twitter) par celles de meta. */
export function rewritePage(res: Response, meta: PageMeta, url: URL): Response {
  const image = new URL(meta.image, url.origin).toString();
  const pageUrl = url.toString();
  const set = (value: string) => ({
    element(el: Element) {
      el.setAttribute('content', value);
    },
  });
  const out = new HTMLRewriter()
    .on('title', {
      element(el) {
        el.setInnerContent(meta.title);
      },
    })
    .on('meta[name="description"]', set(meta.description))
    .on('meta[property="og:title"]', set(meta.title))
    .on('meta[property="og:description"]', set(meta.description))
    .on('meta[property="og:url"]', set(pageUrl))
    .on('meta[property="og:image"]', set(image))
    .on('meta[property="og:image:alt"]', set(meta.imageAlt))
    .on('meta[name="twitter:title"]', set(meta.title))
    .on('meta[name="twitter:description"]', set(meta.description))
    .on('meta[name="twitter:image"]', set(image))
    .on('meta[name="twitter:image:alt"]', set(meta.imageAlt))
    .transform(res);
  const headers = new Headers(out.headers);
  // Page propre à l'état du direct : jamais resservie telle quelle depuis un cache.
  headers.delete('ETag');
  headers.set('Cache-Control', 'no-cache');
  return new Response(out.body, { status: out.status, headers });
}

/** Sert la page du site avec ses balises d'aperçu ; en cas d'imprévu, la page telle quelle. */
export async function servePage(c: Context<AppEnv>): Promise<Response> {
  const res = await c.env.ASSETS.fetch(c.req.raw);
  if (c.req.method !== 'GET' || res.status !== 200 || !(res.headers.get('Content-Type') ?? '').includes('text/html')) return res;
  const url = new URL(c.req.url);
  try {
    const meta = await pageMeta(c, url.pathname);
    return meta ? rewritePage(res, meta, url) : res;
  } catch (e) {
    console.error('Balises d’aperçu :', e);
    return res;
  }
}

// ── Images ──

async function servePng(c: Context<AppEnv>, scene: () => Promise<OgScene | null>): Promise<Response> {
  const cache = caches.default;
  const key = new Request(c.req.url, { method: 'GET' });
  const hit = await cache.match(key);
  if (hit) return hit;
  const s = await scene();
  if (!s) return c.text('Image introuvable.', 404);
  const png = await encodePng(renderOgScene(s));
  const res = new Response(png, {
    headers: {
      'Content-Type': 'image/png',
      'Cache-Control': 'public, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    },
  });
  c.executionCtx.waitUntil(cache.put(key, res.clone()));
  return res;
}

export const ogRoutes = new Hono<AppEnv>();

ogRoutes.get('/site.png', (c) => servePng(c, async () => ({ headline: SITE_HEADLINE, info: SITE_INFO, badge: badgeParam(c) })));

ogRoutes.get('/route/:file', (c) => {
  const m = /^([A-Za-z0-9_-]{1,80})\.png$/.exec(c.req.param('file'));
  if (!m) return c.text('Image introuvable.', 404);
  return servePng(c, async () => {
    const route = await getRoute(c.env, m[1]);
    if (!route) return null;
    const prof = decodeProfile(await loadCompactProfile(c.env, route.profile_key));
    return { headline: route.name, info: routeInfo(route), badge: badgeParam(c), profile: { dist: prof.dist, ele: prof.ele }, sport: asSport(route.sport) };
  });
});

ogRoutes.all('*', (c) => c.text('Image introuvable.', 404));
