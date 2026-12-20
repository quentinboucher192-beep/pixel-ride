import { buildGpx, decodeProfile, destination, profileAt, routeHeadingAt, type CompactProfile, type TrackPoint } from '@pixel-ride/shared';
import type { APIRequestContext } from '@playwright/test';

export const DEVICE = { Authorization: 'Bearer e2e-jeton-appareil-0123456789' };
export const ADMIN_PASSWORD = 'e2e-admin';

/** Boucle de ~12 km avec une montée au milieu (GPX synthétique). */
export function demoGpx(): string {
  const pts: TrackPoint[] = [];
  let lat = 45.19;
  let lon = 5.72;
  let heading = 40;
  for (let i = 0; i < 480; i++) {
    const d = i * 25;
    heading += Math.sin(i / 30) * 2 + 0.75;
    const p = destination(lat, lon, heading, 25);
    lat = p.lat;
    lon = p.lon;
    let ele = 300;
    if (d > 3000 && d < 6000) ele += (d - 3000) * 0.07;
    else if (d >= 6000 && d < 9000) ele += 210 - (d - 6000) * 0.07;
    pts.push({ t: i, lat, lon, ele });
  }
  return buildGpx('Boucle e2e', pts);
}

/** Cookie admin déjà obtenu : la connexion est limitée à 10 essais par minute et par adresse. */
const loginCache = new Map<string, string>();

/** Connexion admin ; renvoie le cookie (marqué Secure, donc envoyé à la main en http local). */
export async function adminLogin(request: APIRequestContext, baseURL: string): Promise<string> {
  const known = loginCache.get(baseURL);
  if (known) return known;
  const res = await request.post('/api/admin/login', { data: { password: ADMIN_PASSWORD }, headers: { Origin: baseURL } });
  if (!res.ok()) throw new Error(`login ${res.status()}`);
  const cookie = (res.headersArray().find((h) => h.name.toLowerCase() === 'set-cookie')?.value ?? '').split(';')[0];
  loginCache.set(baseURL, cookie);
  return cookie;
}

export async function createRoute(request: APIRequestContext, baseURL: string, cookie: string): Promise<string> {
  const res = await request.post('/api/admin/routes', {
    headers: { Origin: baseURL, Cookie: cookie },
    multipart: {
      name: 'Boucle e2e',
      description: 'Parcours de test',
      color: '#ffd23f',
      file: { name: 'boucle.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(demoGpx()) },
    },
  });
  if (res.status() !== 201) throw new Error(`route ${res.status()} ${await res.text()}`);
  return (await res.json()).route.id;
}

/** Points d'une sortie simulée, 1 par seconde, se terminant à endT (maintenant par défaut). */
export async function ridePoints(
  request: APIRequestContext,
  routeId: string,
  fromM: number,
  toM: number,
  endT = Date.now(),
  kmh = 24,
): Promise<TrackPoint[]> {
  const detail = await (await request.get(`/api/device/routes/${routeId}`, { headers: DEVICE })).json();
  const profile = decodeProfile(detail.profile as CompactProfile);
  const v = kmh / 3.6;
  const n = Math.floor((toM - fromM) / v);
  const t0 = endT - n * 1000;
  const pts: TrackPoint[] = [];
  for (let i = 0; i <= n; i++) {
    const d = fromM + i * v;
    const at = profileAt(profile, d);
    pts.push({ t: t0 + i * 1000, lat: at.lat, lon: at.lon, ele: at.ele, spd: v, acc: 5, brg: routeHeadingAt(profile, d), bat: 80 });
  }
  return pts;
}

export async function sendPoints(request: APIRequestContext, sessionId: string, pts: TrackPoint[]) {
  for (let i = 0; i < pts.length; i += 500) {
    const res = await request.post(`/api/device/sessions/${sessionId}/points`, { headers: DEVICE, data: { points: pts.slice(i, i + 500) } });
    if (!res.ok()) throw new Error(`points ${res.status()} ${await res.text()}`);
  }
}
