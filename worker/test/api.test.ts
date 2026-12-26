import { buildProfile, decodeElevationTile, decodeTrack, destination, extend, fromCompactPoints, keepRange, parseGpx, reverseTrack, toCompactPoints, type TrackPoint } from '@pixel-ride/shared';
import { evictDurableObject, runDurableObjectAlarm } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { line, ride, toGpx } from '../../shared/test/helpers';
import type { AppEnv } from '../src/env';
import { BADGES, OG_W, renderOgScene, textWidth } from '../src/lib/ogimage';
import { announcementPush, collectDueReminders, eveReminderAt, getAnnouncement } from '../src/lib/announcements';
import { fetchRouteForecast } from '../src/lib/openmeteo';
import { pageMeta, rewritePage, type PageMeta } from '../src/routes/pages';
import { contains, fakeJpeg, fakeMp4 } from './mediaFixtures';

const BASE = 'https://velo.test';
const DEVICE = { Authorization: 'Bearer jeton-appareil-de-test' };
const climbEle = (d: number) => (d < 3000 ? 100 : d < 6000 ? 100 + (d - 3000) * 0.06 : 280);
const ROUTE = line(45, 5, 0, 10000, 25, climbEle);
const GPX = toGpx(ROUTE, { name: 'Col de test' });

type Json = Record<string, any>;

async function api(path: string, init: RequestInit & { json?: unknown } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  let body = init.body;
  if (init.json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(init.json);
  }
  return (exports as any).default.fetch(new Request(BASE + path, { ...init, headers, body }));
}

async function json(path: string, init: RequestInit & { json?: unknown } = {}): Promise<{ status: number; body: Json }> {
  const r = await api(path, init);
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : {} };
}

async function adminCookie(): Promise<string> {
  const r = await api('/api/admin/login', { method: 'POST', json: { password: 'mot-de-passe-admin' }, headers: { Origin: BASE } });
  expect(r.status).toBe(200);
  return r.headers.get('Set-Cookie')!.split(';')[0];
}

// Une seule connexion pour les tests de l'éditeur : la connexion est limitée à 10 essais par minute.
let editorCookie: Promise<string> | null = null;
function editorAdminCookie(): Promise<string> {
  editorCookie ??= adminCookie();
  return editorCookie;
}

function adminHeaders(cookie: string) {
  return { Cookie: cookie, Origin: BASE };
}

async function createRoute(cookie: string, name = 'Col de test', gpx = GPX) {
  const fd = new FormData();
  fd.append('name', name);
  fd.append('file', new File([gpx], 'parcours.gpx', { type: 'application/gpx+xml' }));
  return json('/api/admin/routes', { method: 'POST', body: fd, headers: adminHeaders(cookie) });
}

async function openWs(path: string, headers: Record<string, string> = {}) {
  const res = await api(path, { headers: { Upgrade: 'websocket', ...headers } });
  expect(res.status).toBe(101);
  const ws = res.webSocket!;
  ws.accept();
  const msgs: Json[] = [];
  ws.addEventListener('message', (e) => {
    try {
      msgs.push(JSON.parse(e.data as string));
    } catch {
      msgs.push({ raw: e.data });
    }
  });
  return {
    ws,
    msgs,
    async waitFor(pred: (m: Json) => boolean, timeout = 5000): Promise<Json> {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        const m = msgs.find(pred);
        if (m) return m;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw new Error(`Message attendu non reçu. Reçus : ${msgs.map((m) => m.type).join(', ')}`);
    },
  };
}

async function sendPoints(sessionId: string, points: TrackPoint[], headers: Record<string, string> = DEVICE) {
  let last: Json = {};
  for (let i = 0; i < points.length; i += 400) {
    const r = await json(`/api/device/sessions/${sessionId}/points`, {
      method: 'POST',
      headers,
      json: { points: points.slice(i, i + 400) },
    });
    expect(r.status).toBe(200);
    last = r.body;
  }
  return last;
}

describe('accès', () => {
  it('protège l\'API appareil et l\'admin', async () => {
    expect((await api('/api/device/ping')).status).toBe(401);
    expect((await api('/api/device/ping', { headers: { Authorization: 'Bearer faux' } })).status).toBe(401);
    expect((await json('/api/device/ping', { headers: DEVICE })).body.ok).toBe(true);
    expect((await api('/api/admin/routes')).status).toBe(401);
    const bad = await json('/api/admin/login', { method: 'POST', json: { password: 'non' }, headers: { Origin: BASE } });
    expect(bad.status).toBe(401);
    expect(bad.body.error).toMatch(/Mot de passe/);
    const cookie = await adminCookie();
    expect((await json('/api/admin/me', { headers: { Cookie: cookie } })).body.method).toBe('password');
    // Requête de modification venant d'un autre site.
    const cross = await api('/api/admin/settings', { method: 'PUT', json: {}, headers: { Cookie: cookie, Origin: 'https://evil.test' } });
    expect(cross.status).toBe(403);
  });

  it('refuse les requêtes venues d\'un autre site', async () => {
    expect((await api('/api/state', { headers: { Origin: BASE } })).status).toBe(200);
    const cross = await api('/api/state', { headers: { Origin: 'https://evil.test' } });
    expect(cross.status).toBe(403);
    expect(cross.headers.get('Access-Control-Allow-Origin')).toBeNull();
    expect((await api('/api/routes', { headers: { Origin: 'null' } })).status).toBe(403);
    const ws = await api('/api/live/s_x/ws?k=abc', { headers: { Upgrade: 'websocket', Origin: 'https://evil.test' } });
    expect(ws.status).toBe(403);
  });

  it('répond en JSON aux routes inconnues', async () => {
    const r = await json('/api/nexiste-pas');
    expect(r.status).toBe(404);
    expect(r.body.error).toBeTruthy();
  });
});

describe('parcours (admin)', () => {
  it('importe un GPX, calcule le profil et gère checkpoints et segments', async () => {
    const cookie = await adminCookie();
    const created = await createRoute(cookie);
    expect(created.status).toBe(201);
    expect(created.body.route.mini).toHaveLength(64);
    const route = created.body.route;
    expect(route.slug).toBe('col-de-test');
    expect(route.distanceM).toBeGreaterThan(9900);
    expect(route.gainM).toBeGreaterThan(170);
    expect(route.gainM).toBeLessThan(190);

    // Deuxième parcours du même nom : identifiant d'URL unique.
    expect((await createRoute(cookie)).body.route.slug).toBe('col-de-test-2');

    // GPX invalide.
    const fd = new FormData();
    fd.append('name', 'Cassé');
    fd.append('file', new File(['<html/>'], 'x.gpx'));
    const bad = await json('/api/admin/routes', { method: 'POST', body: fd, headers: adminHeaders(cookie) });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/GPX/);

    // Nom obligatoire.
    const fd2 = new FormData();
    fd2.append('name', '  ');
    fd2.append('file', new File([GPX], 'x.gpx'));
    expect((await json('/api/admin/routes', { method: 'POST', body: fd2, headers: adminHeaders(cookie) })).status).toBe(400);

    // Checkpoint posé à côté du tracé : recalé à ~3 km.
    const cp = await json(`/api/admin/routes/${route.id}/checkpoints`, {
      method: 'POST',
      headers: adminHeaders(cookie),
      json: { name: 'Pied du col', kind: 'ville', lat: ROUTE[120].lat, lon: ROUTE[120].lon + 0.0003 },
    });
    expect(cp.status).toBe(201);
    expect(cp.body.checkpoint.distM).toBeGreaterThan(2950);
    expect(cp.body.checkpoint.distM).toBeLessThan(3050);
    const moved = await json(`/api/admin/checkpoints/${cp.body.checkpoint.id}`, {
      method: 'PATCH',
      headers: adminHeaders(cookie),
      json: { distM: 3100, name: 'Pied' },
    });
    expect(moved.body.checkpoint).toMatchObject({ distM: 3100, name: 'Pied' });

    const seg = await json(`/api/admin/routes/${route.id}/segments`, {
      method: 'POST',
      headers: adminHeaders(cookie),
      json: { name: 'Le col', kind: 'boss', startM: 6000, endM: 3000 },
    });
    expect(seg.status).toBe(201);
    expect(seg.body.segment).toMatchObject({ startM: 3000, endM: 6000, color: '#ff3864' });
    expect(seg.body.segment.gainM).toBeGreaterThan(165);
    const tooShort = await json(`/api/admin/routes/${route.id}/segments`, {
      method: 'POST',
      headers: adminHeaders(cookie),
      json: { name: 'Mini', kind: 'plat', startM: 100, endM: 120 },
    });
    expect(tooShort.status).toBe(400);

    const detail = await json(`/api/admin/routes/${route.id}`, { headers: { Cookie: cookie } });
    expect(detail.body.climbs).toHaveLength(1);
    expect(detail.body.climbs[0].kind).toBe('boss');

    const pub = await json('/api/routes/col-de-test');
    expect(pub.body.checkpoints).toHaveLength(1);
    expect(pub.body.segments).toHaveLength(1);
    expect(pub.body.profile.d.length).toBeGreaterThan(900);

    const renamed = await json(`/api/admin/routes/${route.id}`, { method: 'PATCH', headers: adminHeaders(cookie), json: { name: 'Col Renommé' } });
    expect(renamed.body.route.slug).toBe('col-renomme');

    // Remplacement du tracé : la moitié de la longueur, checkpoints et segments recalés.
    const fd3 = new FormData();
    fd3.append('file', new File([toGpx(line(45, 5, 0, 5000, 25, climbEle))], 'court.gpx'));
    const rep = await json(`/api/admin/routes/${route.id}/gpx`, { method: 'PUT', body: fd3, headers: adminHeaders(cookie) });
    expect(rep.status).toBe(200);
    expect(rep.body.route.distanceM).toBeLessThan(5100);
    // La fin du segment (6 km) n'existe plus : il garde sa distance, bornée, et c'est signalé.
    expect(rep.body.unmatched).toEqual(['Le col']);
    const after = await json(`/api/admin/routes/${route.id}`, { headers: { Cookie: cookie } });
    expect(after.body.segments[0].endM).toBeLessThanOrEqual(5001);

    const del = await json(`/api/admin/routes/${route.id}`, { method: 'DELETE', headers: adminHeaders(cookie) });
    expect(del.status).toBe(200);
    expect((await json('/api/routes/col-renomme')).status).toBe(404);
  });

  it('complète l\'altitude d\'un GPX qui n\'en a pas', async () => {
    const cookie = await adminCookie();
    const flat = toGpx(line(45, 5, 0, 3000, 50).map(({ lat, lon }) => ({ lat, lon })));
    const r = await createRoute(cookie, 'Sans altitude', flat);
    expect(r.status).toBe(201);
    expect(r.body.warning).toMatch(/complétées/);
    expect(r.body.route.gainM).toBeGreaterThan(0);
    // L'éditeur reçoit une altitude pour chaque point (celle du profil).
    const t = await json(`/api/admin/routes/${r.body.route.id}/track`, { headers: { Cookie: cookie } });
    expect(t.body.track.ele.every((e: unknown) => typeof e === 'number')).toBe(true);
  });

  it('découpage automatique : remplace tous les segments d\'un coup, valeurs recalculées par le serveur', async () => {
    const cookie = await editorAdminCookie();
    const { route } = (await createRoute(cookie, 'Découpage')).body;
    const h = adminHeaders(cookie);
    await json(`/api/admin/routes/${route.id}/segments`, { method: 'POST', headers: h, json: { name: 'Ancien', kind: 'montee', startM: 3000, endM: 6000 } });
    const cut = [
      { name: 'Plat 1 (km 0,0)', kind: 'plat', startM: 0, endM: 3000 },
      // D+ et pentes envoyés faux : le serveur les recalcule.
      { name: 'Grosse montée 1 (km 3,0)', kind: 'grosse_montee', startM: 3000, endM: 6000, gainM: 9999, avgGrade: 50 },
      { name: 'Plat 2 (km 6,0)', kind: 'plat', startM: 6000, endM: 10000 },
    ];
    const put = await json(`/api/admin/routes/${route.id}/segments`, { method: 'PUT', headers: h, json: { segments: cut } });
    expect(put.status).toBe(200);
    expect(put.body.segments.map((s: Json) => s.name)).toEqual(cut.map((s) => s.name));
    const big = put.body.segments[1];
    expect(big).toMatchObject({ kind: 'grosse_montee', startM: 3000, endM: 6000, color: '#e5484d' });
    expect(big.gainM).toBeGreaterThan(165);
    expect(big.gainM).toBeLessThan(200);
    // L'ancien segment a disparu, la page publique voit le nouveau découpage.
    const pub = await json(`/api/routes/${route.slug}`);
    expect(pub.body.segments.map((s: Json) => s.kind)).toEqual(['plat', 'grosse_montee', 'plat']);

    // Refus : type inconnu, segment trop court, trop de segments, sans être admin ; rien n'est changé.
    const bad = [
      { segments: [{ name: 'X', kind: 'mur', startM: 0, endM: 1000 }] },
      { segments: [{ name: 'X', kind: 'plat', startM: 0, endM: 10 }] },
      { segments: Array.from({ length: 501 }, (_, i) => ({ name: `S${i}`, kind: 'plat', startM: i * 10, endM: i * 10 + 60 })) },
    ];
    for (const b of bad) expect((await json(`/api/admin/routes/${route.id}/segments`, { method: 'PUT', headers: h, json: b })).status).toBe(400);
    expect((await json(`/api/admin/routes/${route.id}/segments`, { method: 'PUT', headers: { Origin: BASE }, json: { segments: [] } })).status).toBe(401);
    expect((await json(`/api/routes/${route.slug}`)).body.segments).toHaveLength(3);
    // Liste vide : plus aucun segment.
    expect((await json(`/api/admin/routes/${route.id}/segments`, { method: 'PUT', headers: h, json: { segments: [] } })).body.segments).toEqual([]);
  });

  it('modifie le tracé dans l\'éditeur, recale checkpoints et segments, et exporte en GPX', async () => {
    const cookie = await editorAdminCookie();
    const { route } = (await createRoute(cookie, 'Éditeur')).body;
    const h = adminHeaders(cookie);
    await json(`/api/admin/routes/${route.id}/checkpoints`, { method: 'POST', headers: h, json: { name: 'Pied', kind: 'ville', distM: 3000, note: 'Fontaine' } });
    await json(`/api/admin/routes/${route.id}/segments`, { method: 'POST', headers: h, json: { name: 'Le col', kind: 'montee', startM: 3000, endM: 6000 } });

    const got = await json(`/api/admin/routes/${route.id}/track`, { headers: { Cookie: cookie } });
    expect(got.status).toBe(200);
    expect(got.body.track.lat).toHaveLength(ROUTE.length);

    // Départ rogné d'un kilomètre, 500 m ajoutés à l'arrivée (points sans altitude).
    const pts = fromCompactPoints(got.body.track);
    const end = pts[pts.length - 1];
    const edited = extend(keepRange(pts, 1000, 10_000), [destination(end.lat, end.lon, 0, 500)], 'end');
    expect(edited.some((p) => p.ele === undefined)).toBe(true);
    const put = await json(`/api/admin/routes/${route.id}/track`, { method: 'PUT', headers: h, json: toCompactPoints(edited) });
    expect(put.status).toBe(200);
    expect(put.body.unmatched).toEqual([]);
    expect(put.body.warning).toBeNull();
    expect(put.body.route.distanceM).toBeGreaterThan(9450);
    expect(put.body.route.distanceM).toBeLessThan(9550);
    const detail = await json(`/api/admin/routes/${route.id}`, { headers: { Cookie: cookie } });
    expect(detail.body.checkpoints[0].distM).toBeGreaterThan(1990);
    expect(detail.body.checkpoints[0].distM).toBeLessThan(2010);
    expect(detail.body.segments[0]).toMatchObject({ startM: 2000, endM: 5000 });
    expect(detail.body.segments[0].gainM).toBeGreaterThan(165);
    const again = await json(`/api/admin/routes/${route.id}/track`, { headers: { Cookie: cookie } });
    expect(again.body.track.lat).toHaveLength(edited.length);
    expect(again.body.track.ele.every((e: unknown) => typeof e === 'number')).toBe(true);

    // Sens inversé : le checkpoint passe à l'autre bout.
    const rev = await json(`/api/admin/routes/${route.id}/track`, { method: 'PUT', headers: h, json: toCompactPoints(reverseTrack(fromCompactPoints(again.body.track))) });
    expect(rev.status).toBe(200);
    const revDetail = await json(`/api/admin/routes/${route.id}`, { headers: { Cookie: cookie } });
    expect(revDetail.body.checkpoints[0].distM).toBeGreaterThan(rev.body.route.distanceM - 2010);

    // Données refusées.
    const bad = (body: unknown) => json(`/api/admin/routes/${route.id}/track`, { method: 'PUT', headers: h, json: body });
    expect((await bad({ lat: [45, 95], lon: [5, 5], ele: [null, null] })).body.error).toMatch(/Latitude invalide au point 2/);
    expect((await bad({ lat: [45, 45.1], lon: [5], ele: [null, null] })).status).toBe(400);
    expect((await bad({ lat: [45], lon: [5], ele: [1] })).body.error).toMatch(/deux points/);
    expect((await bad({ lat: [45, 45.1], lon: [5, 5], ele: ['x', 1] })).status).toBe(400);
    expect((await api(`/api/admin/routes/${route.id}/track`, { method: 'PUT', headers: h, body: '{' })).status).toBe(400);
    expect((await api(`/api/admin/routes/${route.id}/track`, { method: 'PUT', headers: { Origin: BASE }, json: toCompactPoints(edited) })).status).toBe(401);

    // Export : la trace et les checkpoints en waypoints.
    const exp = await api(`/api/admin/routes/${route.id}/export.gpx`, { headers: { Cookie: cookie } });
    expect(exp.status).toBe(200);
    expect(exp.headers.get('Content-Type')).toMatch(/gpx/);
    expect(exp.headers.get('Content-Disposition')).toBe('attachment; filename="editeur.gpx"');
    const xml = await exp.text();
    expect(parseGpx(xml).points).toHaveLength(edited.length);
    // Même fichier pour un visiteur sans compte, depuis la page du parcours.
    const pub = await api(`/api/routes/${route.slug}/export.gpx`);
    expect(pub.status).toBe(200);
    expect(pub.headers.get('Content-Disposition')).toBe('attachment; filename="editeur.gpx"');
    expect(await pub.text()).toBe(xml);
    expect((await api('/api/routes/inconnu/export.gpx')).status).toBe(404);
    expect(xml).toMatch(/<wpt [^>]+><ele>[\d.]+<\/ele><name>Pied<\/name><desc>Fontaine<\/desc><type>Ville<\/type><\/wpt>/);
    expect((await api(`/api/admin/routes/${route.id}/export.gpx`)).status).toBe(401);
  });
});

describe('direct', () => {
  it('déroule une sortie complète : points, spectateurs, messages, pause, arrivée', async () => {
    const cookie = await adminCookie();
    const route = (await createRoute(cookie)).body.route;
    await json(`/api/admin/routes/${route.id}/checkpoints`, {
      method: 'POST',
      headers: adminHeaders(cookie),
      json: { name: 'Pied du col', kind: 'ville', distM: 3000 },
    });
    await json(`/api/admin/routes/${route.id}/segments`, {
      method: 'POST',
      headers: adminHeaders(cookie),
      json: { name: 'Le col', kind: 'boss', startM: 3000, endM: 6000 },
    });

    expect((await json('/api/state')).body.mode).toBe('idle');

    const created = await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } });
    expect(created.status).toBe(201);
    const sessionId = created.body.session.id;
    const token = created.body.shareToken;
    expect(created.body.shareUrl).toBe(`https://velo.test/live?k=${encodeURIComponent(token)}`);

    // Même parcours : la session en cours est renvoyée ; autre parcours : conflit.
    expect((await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } })).body.session.id).toBe(sessionId);
    const other = (await createRoute(cookie, 'Autre')).body.route;
    expect((await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: other.id } })).status).toBe(409);
    expect((await json('/api/device/session', { headers: DEVICE })).body.session.id).toBe(sessionId);

    // Direct privé par défaut : il faut le jeton.
    const anon = await json('/api/state');
    expect(anon.body).toMatchObject({ mode: 'live', needsToken: true, session: null });
    const withToken = await json('/api/state', { headers: { 'X-Live-Token': token } });
    expect(withToken.body.session.id).toBe(sessionId);
    expect((await api(`/api/live/${sessionId}/ws`, { headers: { Upgrade: 'websocket' } })).status).toBe(403);

    const viewer = await openWs(`/api/live/${sessionId}/ws?k=${encodeURIComponent(token)}`);
    const snap = await viewer.waitFor((m) => m.type === 'snapshot');
    expect(snap.session.id).toBe(sessionId);
    expect(snap.stats).toBeNull();

    const T0 = Date.now() - 3 * 3600_000;
    const firstPart = ride(ROUTE, 25 / 3.6, T0, 0, 4500);
    const res = await sendPoints(sessionId, firstPart);
    expect(res.ack).toBe(firstPart[firstPart.length - 1].t);
    expect(res.stats.distDoneM).toBeGreaterThan(4400);
    expect(res.stats.nextCheckpoint).toBeNull();
    expect(res.stats.segment.name).toBe('Le col');

    await viewer.waitFor((m) => m.type === 'point');
    await viewer.waitFor((m) => m.type === 'checkpoint' && m.pass.name === 'Pied du col');
    const stats = await viewer.waitFor((m) => m.type === 'stats' && m.stats.distDoneM > 4400);
    expect(stats.stats.gainRemainingM).toBeGreaterThan(80);
    expect(stats.viewers).toBe(1);
    await viewer.waitFor((m) => m.type === 'weather' && m.weather.tempC === 17.5);

    // Envoi idempotent et points refusés.
    const again = await json(`/api/device/sessions/${sessionId}/points`, { method: 'POST', headers: DEVICE, json: { points: firstPart.slice(-50) } });
    expect(again.body).toMatchObject({ accepted: 0, rejected: 0 });
    const lastP = firstPart[firstPart.length - 1];
    const weird = await json(`/api/device/sessions/${sessionId}/points`, {
      method: 'POST',
      headers: DEVICE,
      json: {
        points: [
          { t: Date.now() + 10 * 60_000, lat: 45, lon: 5 },
          { t: lastP.t + 1000, lat: 46, lon: 5 },
          { t: lastP.t + 2000, lat: 999, lon: 5 },
          { t: lastP.t + 3000, lat: lastP.lat, lon: lastP.lon, acc: 500 },
        ],
      },
    });
    expect(weird.body).toMatchObject({ accepted: 0, rejected: 4 });
    expect((await json(`/api/device/sessions/${sessionId}/points`, { method: 'POST', headers: DEVICE, json: { points: [] } })).status).toBe(400);

    // Messages : jeton obligatoire, texte brut, livraison à l'appareil et accusé.
    expect((await json(`/api/live/${sessionId}/messages`, { method: 'POST', json: { author: 'Julie', text: 'Allez !' } })).status).toBe(403);
    const tooLong = await json(`/api/live/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'X-Live-Token': token },
      json: { author: 'Julie', text: 'x'.repeat(141) },
    });
    expect(tooLong.status).toBe(400);
    expect(tooLong.body.error).toMatch(/140/);
    const sent = await json(`/api/live/${sessionId}/messages`, {
      method: 'POST',
      headers: { 'X-Live-Token': token },
      json: { author: '  Julie\u200b ', text: '<b>ALLEZ</b>\n !' },
    });
    expect(sent.status).toBe(201);
    expect(sent.body.message).toMatchObject({ author: 'Julie', text: '<b>ALLEZ</b> !', deliveredAt: null });
    await viewer.waitFor((m) => m.type === 'message' && m.message.id === sent.body.message.id);

    const next = ride(ROUTE, 25 / 3.6, lastP.t + 1000, 4500 + 25 / 3.6, 4600);
    const res2 = await sendPoints(sessionId, next);
    expect(res2.messages.map((m: Json) => m.id)).toContain(sent.body.message.id);

    const device = await openWs(`/api/device/sessions/${sessionId}/ws`, DEVICE);
    await device.waitFor((m) => m.type === 'hello');
    await device.waitFor((m) => m.type === 'message' && m.message.id === sent.body.message.id);
    device.ws.send(JSON.stringify({ type: 'ack', id: sent.body.message.id }));
    await viewer.waitFor((m) => m.type === 'message_delivered' && m.id === sent.body.message.id);

    const sent2 = await json(`/api/live/${sessionId}/messages`, { method: 'POST', headers: { 'X-Live-Token': token }, json: { author: 'Paul', text: 'Courage' } });
    await device.waitFor((m) => m.type === 'message' && m.message.id === sent2.body.message.id);
    const ack = await json(`/api/device/messages/${sent2.body.message.id}/ack`, { method: 'POST', headers: DEVICE });
    expect(ack.body.ok).toBe(true);

    const reply = await json(`/api/device/sessions/${sessionId}/messages`, { method: 'POST', headers: DEVICE, json: { text: 'Merci !' } });
    expect(reply.body.message).toMatchObject({ fromRider: true, author: 'Le cycliste' });
    await viewer.waitFor((m) => m.type === 'message' && m.message.fromRider);

    // Pause manuelle puis reprise (dans le temps de la trace).
    const lastNext = next[next.length - 1];
    const p1 = await json(`/api/device/sessions/${sessionId}/pause`, { method: 'POST', headers: DEVICE, json: { t: lastNext.t + 1000 } });
    expect(p1.body.status).toBe('paused');
    await viewer.waitFor((m) => m.type === 'pause' && m.manual);
    expect((await json('/api/state', { headers: { 'X-Live-Token': token } })).body.mode).toBe('live');
    const r1 = await json(`/api/device/sessions/${sessionId}/resume`, { method: 'POST', headers: DEVICE, json: { t: lastNext.t + 301_000 } });
    expect(r1.body.status).toBe('live');
    await viewer.waitFor((m) => m.type === 'resume' && m.pauseS === 300);

    const rest = ride(ROUTE, 22 / 3.6, lastNext.t + 302_000, 4600);
    const res3 = await sendPoints(sessionId, rest);
    expect(res3.stats.arrived).toBe(true);
    expect(res3.stats.pauseS).toBeGreaterThanOrEqual(300);

    // Trace complète pour le rembobinage.
    const track = await json(`/api/sessions/${sessionId}/track`, { headers: { 'X-Live-Token': token } });
    const pts = decodeTrack(track.body.track);
    expect(pts.length).toBe(firstPart.length + next.length + rest.length);
    expect(track.body.controls).toHaveLength(2);
    expect(track.body.weather.length).toBeGreaterThanOrEqual(1);
    const since = await json(`/api/sessions/${sessionId}/track?from=${rest[10].t}`, { headers: { 'X-Live-Token': token } });
    expect(decodeTrack(since.body.track).length).toBe(rest.length - 11);

    // Arrivée.
    const stop = await json(`/api/device/sessions/${sessionId}/stop`, { method: 'POST', headers: DEVICE });
    expect(stop.body.status).toBe('finished');
    expect(stop.body.summary.passes).toHaveLength(1);
    expect(stop.body.summary.segments).toHaveLength(1);
    expect(stop.body.summary.messagesCount).toBe(3);
    expect(stop.body.summary.arrived).toBe(true);
    await viewer.waitFor((m) => m.type === 'finished');

    const st = await json('/api/state', { headers: { 'X-Live-Token': token } });
    expect(st.body.mode).toBe('stage_clear');
    expect(st.body.summary.distM).toBeGreaterThan(9900);
    expect((await json('/api/state')).body.mode).toBe('idle');

    const archived = await json(`/api/sessions/${sessionId}/track`, { headers: { 'X-Live-Token': token } });
    expect(decodeTrack(archived.body.track).length).toBe(pts.length);
    const info = await json(`/api/sessions/${sessionId}`, { headers: { 'X-Live-Token': token } });
    expect(info.body.summary.arrived).toBe(true);
    expect(info.body.route.id).toBe(route.id);

    const gpx = await api(`/api/admin/sessions/${sessionId}/gpx`, { headers: { Cookie: cookie } });
    expect(gpx.headers.get('Content-Disposition')).toMatch(/attachment/);
    expect((await gpx.text()).match(/<trkpt/g)?.length).toBe(pts.length);

    expect((await json(`/api/live/${sessionId}/messages`, { method: 'POST', headers: { 'X-Live-Token': token }, json: { author: 'A', text: 'B' } })).status).toBe(410);
    expect((await json(`/api/device/sessions/${sessionId}/points`, { method: 'POST', headers: DEVICE, json: { points: rest.slice(0, 1) } })).status).toBe(410);

    const msgs = await json(`/api/admin/messages?session=${sessionId}`, { headers: { Cookie: cookie } });
    expect(msgs.body.messages).toHaveLength(3);
    const del = await json(`/api/admin/sessions/${sessionId}`, { method: 'DELETE', headers: adminHeaders(cookie) });
    expect(del.status).toBe(200);
    expect((await json(`/api/sessions/${sessionId}`)).status).toBe(404);
  });

  it('applique visibilité publique, zones de confidentialité, modération et bannissements', async () => {
    const cookie = await adminCookie();
    const route = (await createRoute(cookie)).body.route;
    const zone = { name: 'Maison', lat: ROUTE[0].lat, lon: ROUTE[0].lon, radiusM: 500 };
    const saved = await json('/api/admin/settings', {
      method: 'PUT',
      headers: adminHeaders(cookie),
      json: { visibility: 'public', privacyZones: [zone], riderName: 'Alex' },
    });
    expect(saved.body).toMatchObject({ visibility: 'public', riderName: 'Alex', messagesEnabled: true });
    expect((await json('/api/admin/settings', { method: 'PUT', headers: adminHeaders(cookie), json: { broadcastDelayMin: 99 } })).status).toBe(400);

    const sessionId = (await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } })).body.session.id;
    const state = await json('/api/state');
    expect(state.body).toMatchObject({ mode: 'live', needsToken: false, riderName: 'Alex' });

    const viewer = await openWs(`/api/live/${sessionId}/ws`);
    await viewer.waitFor((m) => m.type === 'snapshot');
    const pts = ride(ROUTE, 6, Date.now() - 3600_000, 0, 1500);
    // Dans la zone : rien de ce qui dépend de la position n'est diffusé.
    await sendPoints(sessionId, pts.slice(0, 40));
    const hiddenStats = await viewer.waitFor((x) => x.type === 'stats');
    expect(hiddenStats.stats).toMatchObject({ hidden: true, lat: null, lon: null, distOnRouteM: 0, distDoneM: 0, speedKmh: 0, nextCheckpoint: null });
    expect(hiddenStats.stats.elapsedS).toBeGreaterThan(30);
    const res = await sendPoints(sessionId, pts.slice(40));
    expect(res.stats.lat).not.toBeNull();
    const track = await json(`/api/sessions/${sessionId}/track`);
    const visible = decodeTrack(track.body.track);
    // Les ~500 premiers mètres sont masqués aux spectateurs.
    expect(visible.length).toBeLessThan(pts.length - 70);
    expect(visible.length).toBeGreaterThan(pts.length - 100);
    expect(visible[0].t).toBeGreaterThan(pts[0].t);
    // L'admin voit tout.
    expect(decodeTrack((await json(`/api/sessions/${sessionId}/track`, { headers: { Cookie: cookie } })).body.track).length).toBe(pts.length);

    // Modération.
    const m = await json(`/api/live/${sessionId}/messages`, { method: 'POST', json: { author: 'Spammeur', text: 'pub' } });
    expect(m.status).toBe(201);
    await json(`/api/admin/messages/${m.body.message.id}`, { method: 'PATCH', headers: adminHeaders(cookie), json: { hidden: true } });
    await viewer.waitFor((x) => x.type === 'message_hidden' && x.id === m.body.message.id);
    await json('/api/admin/bans', { method: 'POST', headers: adminHeaders(cookie), json: { kind: 'pseudo', value: 'SPAMMEUR' } });
    const banned = await json(`/api/live/${sessionId}/messages`, { method: 'POST', json: { author: 'spammeur', text: 're' } });
    expect(banned.status).toBe(403);
    const bans = await json('/api/admin/bans', { headers: { Cookie: cookie } });
    expect(bans.body.bans[0]).toMatchObject({ kind: 'pseudo', value: 'spammeur' });

    // Messages désactivés.
    await json('/api/admin/settings', { method: 'PUT', headers: adminHeaders(cookie), json: { messagesEnabled: false } });
    expect((await json(`/api/live/${sessionId}/messages`, { method: 'POST', json: { author: 'A', text: 'B' } })).status).toBe(403);

    // Lien régénéré, puis arrêt forcé par l'admin.
    const link = await json(`/api/admin/sessions/${sessionId}/link`, { method: 'POST', headers: adminHeaders(cookie) });
    expect(link.body.shareUrl).toContain(link.body.shareToken);
    const stop = await json(`/api/admin/sessions/${sessionId}/stop`, { method: 'POST', headers: adminHeaders(cookie) });
    expect(stop.body.status).toBe('finished');
    const sessions = await json('/api/admin/sessions', { headers: { Cookie: cookie } });
    expect(sessions.body.sessions[0]).toMatchObject({ id: sessionId, status: 'finished' });
    // Archive publique : points masqués exclus.
    expect(decodeTrack((await json(`/api/sessions/${sessionId}/track`)).body.track).length).toBe(visible.length);
    // Parcours avec sorties : suppression complète.
    expect((await json(`/api/admin/routes/${route.id}`, { method: 'DELETE', headers: adminHeaders(cookie) })).status).toBe(200);
    expect((await json(`/api/sessions/${sessionId}`)).status).toBe(404);
  });

  it('applique le délai de diffusion', async () => {
    const cookie = await adminCookie();
    const route = (await createRoute(cookie)).body.route;
    await json('/api/admin/settings', { method: 'PUT', headers: adminHeaders(cookie), json: { visibility: 'public', broadcastDelayMin: 10, privacyZones: [] } });
    const sessionId = (await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } })).body.session.id;
    const now = Date.now();
    const old = ride(ROUTE, 6, now - 20 * 60_000, 0, 600);
    const recent = ride(ROUTE, 6, now - 4 * 60_000, 700, 1000);
    const res = await sendPoints(sessionId, [...old, ...recent]);
    expect(res.stats.distOnRouteM).toBeGreaterThan(950);
    const track = decodeTrack((await json(`/api/sessions/${sessionId}/track`)).body.track);
    expect(track.length).toBe(old.length);
    await json(`/api/device/sessions/${sessionId}/stop`, { method: 'POST', headers: DEVICE });
  });

  it('reconstruit son état après une éviction et signale la perte de signal', async () => {
    const cookie = await adminCookie();
    const route = (await createRoute(cookie)).body.route;
    await json('/api/admin/settings', { method: 'PUT', headers: adminHeaders(cookie), json: { visibility: 'public', broadcastDelayMin: 0, privacyZones: [] } });
    const sessionId = (await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } })).body.session.id;
    const pts = ride(ROUTE, 6, Date.now() - 3600_000, 0, 2000);
    const before = await sendPoints(sessionId, pts.slice(0, 200));
    const ns = (env as any).LIVE as DurableObjectNamespace;
    const stub = ns.get(ns.idFromName(sessionId));
    await evictDurableObject(stub, { webSockets: 'close' });
    const after = await sendPoints(sessionId, pts.slice(200));
    expect(after.stats.distDoneM).toBeGreaterThan(before.stats.distDoneM + 700);
    expect(after.stats.startedAt).toBe(pts[0].t);

    const viewer = await openWs(`/api/live/${sessionId}/ws`);
    await viewer.waitFor((m) => m.type === 'snapshot');
    // Plus de points depuis « longtemps » : l'alarme signale la perte de signal.
    const origNow = Date.now;
    Date.now = () => origNow() + 5 * 60_000;
    try {
      expect(await runDurableObjectAlarm(stub)).toBe(true);
    } finally {
      Date.now = origNow;
    }
    const lost = await viewer.waitFor((m) => m.type === 'signal_lost');
    expect(lost.lost).toBe(true);
    await sendPoints(sessionId, ride(ROUTE, 6, pts[pts.length - 1].t + 1000, 2010, 2100));
    await viewer.waitFor((m) => m.type === 'signal_lost' && m.lost === false);
    await json(`/api/device/sessions/${sessionId}/stop`, { method: 'POST', headers: DEVICE });
  });
});

describe('simulation diffusée', () => {
  it('déroule un direct simulé visible de tous, puis s’efface devant une vraie sortie', async () => {
    const cookie = await adminCookie();
    const route = (await createRoute(cookie, 'Col simulé')).body.route;
    await json(`/api/admin/routes/${route.id}/checkpoints`, {
      method: 'POST',
      headers: adminHeaders(cookie),
      json: { name: 'Ravito', kind: 'ravito', distM: 5000 },
    });
    // Direct privé (réglage par défaut) : la simulation reste pourtant visible sans jeton.
    await json('/api/admin/settings', { method: 'PUT', headers: adminHeaders(cookie), json: { visibility: 'secret', broadcastDelayMin: 5, privacyZones: [], massKg: 80 } });
    expect((await json('/api/admin/settings', { method: 'PUT', headers: adminHeaders(cookie), json: { massKg: 5 } })).status).toBe(400);

    expect((await json(`/api/admin/routes/${route.id}/simulate`, { method: 'POST', json: { factor: 300, flatKmh: 25 } })).status).toBe(401);
    expect((await json(`/api/admin/routes/${route.id}/simulate`, { method: 'POST', headers: adminHeaders(cookie), json: { factor: 7, flatKmh: 25 } })).status).toBe(400);
    const sim = await json(`/api/admin/routes/${route.id}/simulate`, { method: 'POST', headers: adminHeaders(cookie), json: { factor: 300, flatKmh: 25 } });
    expect(sim.status).toBe(201);
    const sessionId = sim.body.session.id;
    expect(sim.body.session.simFactor).toBe(300);
    expect(sim.body.shareUrl).toBe('https://velo.test/');
    expect((await json('/api/admin/live', { headers: adminHeaders(cookie) })).body.session.id).toBe(sessionId);

    const state = await json('/api/state');
    expect(state.body).toMatchObject({ mode: 'live', needsToken: false });
    expect(state.body.session).toMatchObject({ id: sessionId, simFactor: 300 });

    // L'application ne voit pas la simulation et ne peut pas y envoyer de points.
    expect((await json('/api/device/session', { headers: DEVICE })).body.session).toBeNull();
    const pts = ride(ROUTE, 6, Date.now() - 60_000, 0, 200);
    expect((await json(`/api/device/sessions/${sessionId}/points`, { method: 'POST', headers: DEVICE, json: { points: pts } })).status).toBe(409);

    const viewer = await openWs(`/api/live/${sessionId}/ws`);
    const snap = await viewer.waitFor((m) => m.type === 'snapshot');
    expect(snap.session.simFactor).toBe(300);

    // Deux secondes réelles = dix minutes simulées à ×300 : le cycliste virtuel avance, puis arrive.
    const ns = (env as any).LIVE as DurableObjectNamespace;
    const stub = ns.get(ns.idFromName(sessionId));
    const origNow = Date.now;
    const t0 = origNow();
    try {
      Date.now = () => t0 + 2_000;
      await runDurableObjectAlarm(stub);
      const stats = await viewer.waitFor((m) => m.type === 'stats' && m.stats.distDoneM > 1000);
      expect(stats.stats.distDoneM).toBeLessThan(10_000);
      await viewer.waitFor((m) => m.type === 'point');
      Date.now = () => t0 + 10 * 60_000;
      await runDurableObjectAlarm(stub);
    } finally {
      Date.now = origNow;
    }
    const fin = await viewer.waitFor((m) => m.type === 'finished');
    expect(fin.status).toBe('finished');
    expect(fin.summary.distM).toBeGreaterThan(9500);
    expect(fin.summary.arrived).toBe(true);
    expect(fin.summary.pauseCount).toBeGreaterThanOrEqual(1); // arrêt au ravito
    // Points toutes les 4 s simulées : la vitesse max est bien calculée ; kcal estimées au poids réglé.
    expect(fin.summary.maxSpeedKmh).toBeGreaterThan(20);
    expect(fin.summary.maxSpeedKmh).toBeLessThan(60);
    expect(fin.summary.kcal).toBeGreaterThan(100);

    const after = await json('/api/state');
    expect(after.body.mode).toBe('stage_clear');
    expect(after.body.session).toMatchObject({ id: sessionId, simFactor: 300 });
    expect((await json('/api/admin/live', { headers: adminHeaders(cookie) })).body.session).toBeNull();
    // La simulation terminée rejoint les replays du parcours, même pour un visiteur sans jeton.
    const page = await json(`/api/routes/${route.slug}`);
    expect(page.body.isAdmin).toBe(false);
    expect(page.body.sessions.map((s: Json) => s.id)).toEqual([sessionId]);
    expect(page.body.sessions[0].simFactor).toBe(300);
    const replay = decodeTrack((await json(`/api/sessions/${sessionId}/track`)).body.track);
    expect(replay.length).toBeGreaterThan(100);
    expect((await json(`/api/routes/${route.slug}`, { headers: adminHeaders(cookie) })).body.isAdmin).toBe(true);

    // Vent réel autour du parcours, à l'heure du replay (temps simulé compris), même sans jeton.
    const lastT = replay[replay.length - 1].t;
    const calls0 = (globalThis as any).__windCalls ?? 0;
    const wind = await json(`/api/sessions/${sessionId}/wind?t=${lastT}`);
    expect(wind.status).toBe(200);
    expect(wind.body.t % 3_600_000).toBe(0);
    expect(Math.abs(wind.body.t - lastT)).toBeLessThanOrEqual(1_800_000);
    expect(wind.body.grids).toHaveLength(2);
    const [fine, wide] = wind.body.grids;
    expect(fine.u).toHaveLength(49);
    expect(wide.v).toHaveLength(25);
    expect(fine.lat0).toBeLessThan(45);
    expect(fine.u[0]).toBeGreaterThan(0); // vent d'ouest : souffle vers l'est
    expect(fine.u[48]).toBeGreaterThan(fine.u[0]); // plus fort au nord
    // Même heure : servi par le cache, sans nouvel appel à Open-Meteo ; heure hors de la sortie : bornée.
    await json(`/api/sessions/${sessionId}/wind?t=${wind.body.t + 60_000}`);
    expect((globalThis as any).__windCalls).toBe(calls0 + 1);
    const late = await json(`/api/sessions/${sessionId}/wind?t=${Date.now() + 10 * 86_400_000}`);
    expect(late.body.t).toBeLessThanOrEqual(lastT + 2 * 3_600_000);
    // Aperçu local : vent du parcours à l'heure actuelle.
    const rw = await json(`/api/routes/${route.slug}/wind`);
    expect(rw.body.grids).toHaveLength(2);
    expect((await json('/api/routes/inconnu/wind')).status).toBe(404);

    // Une nouvelle simulation s'arrête dès que l'application lance une vraie sortie.
    const sim2 = (await json(`/api/admin/routes/${route.id}/simulate`, { method: 'POST', headers: adminHeaders(cookie), json: { factor: 60, flatKmh: 30 } })).body.session.id;
    const real = await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } });
    expect(real.status).toBe(201);
    expect(real.body.session.id).not.toBe(sim2);
    expect(real.body.session.simFactor ?? null).toBeNull();
    expect((await json(`/api/sessions/${sim2}`, { headers: adminHeaders(cookie) })).body.session.status).toBe('aborted');
    const blocked = await json(`/api/admin/routes/${route.id}/simulate`, { method: 'POST', headers: adminHeaders(cookie), json: { factor: 60, flatKmh: 25 } });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain('vrai direct');
    await json(`/api/device/sessions/${real.body.session.id}/stop`, { method: 'POST', headers: DEVICE });

    // L'admin peut supprimer un replay.
    expect((await json(`/api/admin/sessions/${sessionId}`, { method: 'DELETE', headers: adminHeaders(cookie) })).status).toBe(200);
    expect((await json(`/api/routes/${route.slug}`)).body.sessions.some((s: Json) => s.id === sessionId)).toBe(false);
  });
});

describe('aperçu des liens partagés', () => {
  // Les balises sont calculées comme pour une vraie page, sans les fichiers du site (non construits ici).
  const metaApp = new Hono<AppEnv>();
  metaApp.get('*', async (c) => c.json(await pageMeta(c, new URL(c.req.url).pathname)));
  const meta = async (path: string) => (await metaApp.fetch(new Request(BASE + path), env as any)).json() as Promise<Json | null>;

  const pngSize = async (r: Response) => {
    const b = new Uint8Array(await r.arrayBuffer());
    expect([...b.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const v = new DataView(b.buffer);
    return [v.getUint32(16), v.getUint32(20)];
  };

  it('génère les images pixel-art (site et parcours) et refuse les noms inconnus', async () => {
    const cookie = await editorAdminCookie();
    const route = (await createRoute(cookie, 'Col de l’aperçu')).body.route;

    const site = await api('/og/site.png?b=live');
    expect(site.status).toBe(200);
    expect(site.headers.get('Content-Type')).toBe('image/png');
    expect(await pngSize(site)).toEqual([1200, 630]);

    const img = await api(`/og/route/${route.slug}.png?b=replay&v=1`);
    expect(img.status).toBe(200);
    expect(img.headers.get('Cache-Control')).toContain('max-age');
    expect(await pngSize(img)).toEqual([1200, 630]);

    expect((await api('/og/route/nexiste-pas.png')).status).toBe(404);
    expect((await api('/og/route/..%2Fsecret.png')).status).toBe(404);
    expect((await api('/og/autre.png')).status).toBe(404);
  });

  it('balises propres à chaque page, réécrites dans le HTML', async () => {
    const cookie = await editorAdminCookie();
    const route = (await createRoute(cookie, 'Boucle des balises')).body.route;

    const r = (await meta(`/routes/${route.slug}`))!;
    expect(r.title).toBe('Boucle des balises — Que des watts');
    expect(r.description).toMatch(/^Parcours de 10,0\u00a0km · D\+ 1\d\d\u00a0m\./);
    expect(r.image).toMatch(new RegExp(`^/og/route/${route.slug}\\.png\\?v=\\d+-\\d+$`));

    const sim = (await meta(`/simulation/${route.slug}/`))!;
    expect(sim.title).toBe('SIMULATION : Boucle des balises — Que des watts');
    expect(sim.image).toContain('b=sim');

    expect((await meta('/niveaux'))!.title).toBe('NIVEAUX — Que des watts');
    // Replay inconnu, parcours inconnu : aperçu générique ; autre chemin : rien.
    expect((await meta('/replay/s_inconnu'))!.title).toBe('Que des watts');
    expect((await meta('/routes/nexiste-pas'))!.image).toMatch(/^\/og\/site\.png\?v=\d+$/);
    expect(await meta('/admin/')).toBeNull();
    expect((await meta('/'))!.title).toContain('Que des watts');

    const page = new Response(
      '<!doctype html><html><head><title>Que des watts</title><meta name="description" content="x" />' +
        '<meta property="og:title" content="x" /><meta property="og:image" content="x" /><meta property="og:url" content="x" />' +
        '<meta name="twitter:image" content="x" /></head><body></body></html>',
      { headers: { 'Content-Type': 'text/html', ETag: '"abc"' } },
    );
    const out = rewritePage(page, r as PageMeta, new URL(`${BASE}/routes/${route.slug}?utm=1`));
    const html = await out.text();
    expect(out.headers.get('ETag')).toBeNull();
    expect(html).toContain('<title>Boucle des balises — Que des watts</title>');
    expect(html).toContain(`<meta property="og:image" content="${BASE}/og/route/${route.slug}.png?v=`);
    expect(html).toContain(`<meta name="twitter:image" content="${BASE}/og/route/${route.slug}.png?v=`);
    expect(html).toContain(`<meta property="og:url" content="${BASE}/routes/${route.slug}?utm=1"`);
  });
});

describe('image d’aperçu', () => {
  it('dessine chaque badge en entier à droite du logo, sans le chevaucher', () => {
    const flat = { dist: [0, 5000, 10000], ele: [100, 100, 100] };
    for (const badge of ['live', 'sim', 'replay'] as const) {
      const img = renderOgScene({ headline: 'Parcours', info: '10 km', badge, profile: flat });
      const at = (x: number, y: number) => img.palette[img.data[y * img.w + x]];
      const bg = BADGES[badge].bg.toLowerCase();
      // Rangée du haut du badge (sans texte) : de la marge droite (12 px) jusqu'à son bord gauche,
      // qui reste à droite du logo (ombre comprise).
      const top = 12;
      expect(at(OG_W - 13, top)).toBe(bg);
      let left = OG_W - 13;
      while (left > 0 && at(left - 1, top) === bg) left--;
      expect(left).toBeGreaterThan(12 + textWidth('QUE DES WATTS', 3) + 2 + 3);
      expect(OG_W - 12 - left).toBeGreaterThan(textWidth('REPLAY', 2));
    }
  });
});

describe('météo du départ', () => {
  it('réservée à l’admin : prévisions le long du parcours, gardées 30 minutes', async () => {
    const cookie = await editorAdminCookie();
    const created = await createRoute(cookie, 'Parcours météo');
    expect(created.status).toBe(201);
    const id = (created.body.route as { id: string }).id;
    const url = `/api/admin/routes/${id}/forecast`;
    expect((await json(url)).status).toBe(401);
    const g = globalThis as unknown as { __forecastCalls?: number; __forecastFail?: number };
    const calls = () => g.__forecastCalls ?? 0;
    // Demande refusée par le service : la raison est donnée, rien n'est gardé en cache.
    g.__forecastFail = 400;
    const refused = await json(url, { headers: adminHeaders(cookie) });
    g.__forecastFail = 0;
    expect(refused.status).toBe(502);
    expect(String(refused.body.error)).toContain('(erreur 400)');
    const before = calls();
    const r = await json(url, { headers: adminHeaders(cookie) });
    expect(r.status).toBe(200);
    const f = r.body as { times: number[]; points: { distM: number }[]; wind: number[][]; prob: (number | null)[][] };
    // De l'heure en cours aux 7 jours de départs, plus la sortie.
    expect(f.times[0]).toBe(Math.floor(Date.now() / 3_600_000) * 3_600_000);
    expect(f.times.length).toBeGreaterThanOrEqual(7 * 24 + 4);
    expect(f.points.length).toBeGreaterThanOrEqual(2);
    expect(f.points[0].distM).toBe(0);
    expect(f.wind).toHaveLength(f.points.length);
    expect(f.wind[0][0]).toBe(15);
    expect(f.prob[0][0]).toBeNull();
    expect(calls()).toBe(before + 1);
    expect((await json(url, { headers: adminHeaders(cookie) })).status).toBe(200);
    expect(calls()).toBe(before + 1);
    expect((await json('/api/admin/routes/inconnu/forecast', { headers: adminHeaders(cookie) })).status).toBe(404);
  });

  it('long parcours : points demandés par petits lots en parallèle, réunis dans l’ordre', async () => {
    const g = globalThis as unknown as { __forecastCalls?: number };
    const before = g.__forecastCalls ?? 0;
    // ~300 km d'ouest en est : 38 points de prévision, 7 lots.
    const profile = buildProfile(Array.from({ length: 400 }, (_, k) => ({ lat: 46, lon: 1 + (k * 3.9) / 399, ele: 100 })));
    const result = await fetchRouteForecast(env as never, 'test/forecast-long', profile);
    if ('error' in result) throw new Error(result.error);
    const f = result.forecast;
    expect(f.points.length).toBe(38);
    expect((g.__forecastCalls ?? 0) - before).toBe(7);
    expect(f.wind).toHaveLength(38);
    expect(f.temp.every((row) => row.length === f.times.length && row[0] === 12)).toBe(true);
    expect(f.points.at(-1)!.distM).toBe(Math.round(profile.totalDist));
  });
});

describe('côtes enregistrées depuis l’éditeur', () => {
  const climb = (over: Record<string, unknown> = {}) => ({
    id: '45.10000,5.10000>45.11000,5.10000',
    name: 'Côte secrète de test',
    kind: 'grosse_montee',
    road: 'D 1',
    lengthM: 2400,
    gainM: 160,
    avgGrade: 6.6,
    maxGrade: 9.1,
    footEle: 300,
    topEle: 460,
    category: '3',
    face: 'sud',
    path: [
      [45.1, 5.1],
      [45.11, 5.1],
    ],
    profile: { d: [0, 2400], e: [300, 460] },
    distM: 1200,
    routeAtM: 3000,
    onRoute: null,
    topPlace: 'Mont-Test',
    preciseRelief: true,
    maxGradeWindowM: 100,
    ...over,
  });

  it('réservé à l’admin, validées, jamais montrées aux visiteurs, marquées si le tracé change, effacées avec le parcours', async () => {
    const cookie = await editorAdminCookie();
    const h = adminHeaders(cookie);
    const created = await createRoute(cookie, 'Parcours des côtes');
    expect(created.status).toBe(201);
    const { id, slug } = created.body.route as { id: string; slug: string };
    const url = `/api/admin/routes/${id}/climbs`;
    expect((await json(url)).status).toBe(401);
    expect((await json(url, { method: 'PUT', json: { streets: false, climbs: [climb()] } })).status).toBe(401);
    expect((await json(url, { headers: h })).status).toBe(404);
    for (const bad of [
      { streets: false, climbs: [climb({ kind: 'descente' })] },
      { streets: false, climbs: [climb({ path: [[95, 5]] })] },
      { streets: false, climbs: [climb({ gainM: Infinity })] },
      { streets: 'non', climbs: [] },
      { streets: false, climbs: [climb(), climb()] },
    ]) {
      expect((await json(url, { method: 'PUT', json: bad, headers: h })).status).toBe(400);
    }
    const put = await json(url, { method: 'PUT', json: { streets: true, climbs: [climb({ extra: 'ignoré' })] }, headers: h });
    expect(put.status).toBe(200);
    expect(put.body.count).toBe(1);
    const got = await json(url, { headers: h });
    expect(got.status).toBe(200);
    expect(got.body.streets).toBe(true);
    expect(got.body.stale).toBe(false);
    expect(got.body.climbs).toEqual([climb()]);
    // Les visiteurs ne voient rien des côtes enregistrées.
    const pub = await api(`/api/routes/${slug}`);
    expect(pub.status).toBe(200);
    expect(await pub.text()).not.toContain('Côte secrète de test');
    // Tracé remplacé : l'enregistrement est signalé comme ancien.
    const fd = new FormData();
    fd.append('file', new File([GPX], 'parcours.gpx', { type: 'application/gpx+xml' }));
    expect((await json(`/api/admin/routes/${id}/gpx`, { method: 'PUT', body: fd, headers: h })).status).toBe(200);
    expect((await json(url, { headers: h })).body.stale).toBe(true);
    expect((await json(url, { method: 'DELETE', headers: h })).status).toBe(200);
    expect((await json(url, { headers: h })).status).toBe(404);
    // Supprimées avec le parcours.
    expect((await json(url, { method: 'PUT', json: { streets: false, climbs: [climb()] }, headers: h })).status).toBe(200);
    expect(await ((env as any).BUCKET as R2Bucket).head(`routes/${id}/climbs.json`)).not.toBeNull();
    expect((await json(`/api/admin/routes/${id}`, { method: 'DELETE', headers: h })).status).toBe(200);
    expect(await ((env as any).BUCKET as R2Bucket).head(`routes/${id}/climbs.json`)).toBeNull();
  });
});

describe('terrain autour du parcours (côtes de l’éditeur)', () => {
  const queries = () => (globalThis as unknown as { __overpassQueries?: string[] }).__overpassQueries ?? [];

  it('réservé à l’admin ; requête Overpass écrite par le serveur, serveur de secours, cache', async () => {
    const line = [
      [45.1, 5.1],
      [45.2, 5.15],
    ];
    expect((await json('/api/admin/terrain/roads', { method: 'POST', json: { line } })).status).toBe(401);
    expect((await api('/api/admin/terrain/dem/12/2113/1468')).status).toBe(401);
    const h = adminHeaders(await editorAdminCookie());
    const post = (body: unknown) => json('/api/admin/terrain/roads', { method: 'POST', json: body, headers: h });
    // Lignes refusées : un seul point, coordonnées impossibles, morceau trop long, requête Overpass fournie par le client.
    expect((await post({ line: [[45, 5]] })).status).toBe(400);
    expect((await post({ line: [[95, 5], [45, 5]] })).status).toBe(400);
    expect((await post({ line: [[45, 5], [46, 5]] })).status).toBe(400);
    expect((await post({ query: 'out;' })).status).toBe(400);
    const before = queries().length;
    const r = await post({ line });
    expect(r.status).toBe(200);
    expect(r.body.elements).toHaveLength(1);
    expect(queries()).toHaveLength(before + 1);
    const q = queries()[before];
    expect(q).toContain('(around:10000,45.1,5.1,45.2,5.15)');
    expect(q).toContain('way[highway~');
    expect(q).not.toContain('residential');
    expect(r.body.elements[0].id).toBe(1);
    // Même morceau : servi par le cache, sans nouvelle requête.
    const again = await api('/api/admin/terrain/roads', { method: 'POST', json: { line }, headers: h });
    expect(again.status).toBe(200);
    expect(again.headers.get('X-Cache')).toBe('HIT');
    expect(queries()).toHaveLength(before + 1);
    // Réponse incomplète (délai dépassé côté Overpass) : erreur, rien en cache.
    const bad = await post({ line: [[0, 0], [0, 0.1]] });
    expect(bad.status).toBe(502);
    expect(bad.body.error).toBe('Les serveurs OpenStreetMap sont saturés en ce moment.');
    expect(bad.body.details).toEqual([
      'overpass1.test : HTTP 504 en 0 s (surcharge)',
      expect.stringMatching(/^overpass2\.test : réponse incomplète \(\d+ octets\) \(runtime error: Query timed out\)$/),
    ]);
    // Rues des villes et villages sur demande : autre requête, autre cache.
    const withStreets = await api('/api/admin/terrain/roads', { method: 'POST', json: { line, streets: true }, headers: h });
    expect(withStreets.headers.get('X-Cache')).toBe('MISS');
    expect(withStreets.headers.get('X-Overpass-Server')).toBe('overpass2.test 0s');
    expect(decodeURIComponent(withStreets.headers.get('X-Overpass-Tries')!)).toBe('overpass1.test : HTTP 504 en 0 s (surcharge)');
    expect(queries()[queries().length - 1]).toContain('|residential|living_street)$');
  });

  it('tuiles d’altitude : bornes vérifiées, tuile absente, PNG relayé', async () => {
    const h = adminHeaders(await editorAdminCookie());
    const tile = await api('/api/admin/terrain/dem/12/2113/1468', { headers: h });
    expect(tile.status).toBe(200);
    expect(tile.headers.get('Content-Type')).toBe('image/png');
    expect(new Uint8Array(await tile.arrayBuffer()).slice(1, 4)).toEqual(new Uint8Array([80, 78, 71]));
    for (const bad of ['/dem/20/1/1', '/dem/12/5000/1', '/dem/12/-1/1', '/dem/12/1/abc']) {
      expect((await api(`/api/admin/terrain${bad}`, { headers: h })).status).toBe(400);
    }
    expect((await api('/api/admin/terrain/dem/12/1/0', { headers: h })).status).toBe(404);
  });

  it('altitudes IGN : tuile BIL convertie au format compact, hors couverture en 404 gardé en cache', async () => {
    expect((await api('/api/admin/terrain/ign/12/4000/1000')).status).toBe(401);
    const h = adminHeaders(await editorAdminCookie());
    const requests = () => (globalThis as { __ignRequests?: string[] }).__ignRequests ?? [];
    const first = await api('/api/admin/terrain/ign/12/4000/1000', { headers: h });
    expect(first.status).toBe(200);
    expect(first.headers.get('X-Cache')).toBe('MISS');
    const q = new URL(requests()[requests().length - 1]).searchParams;
    expect(Object.fromEntries(q)).toMatchObject({
      REQUEST: 'GetTile',
      LAYER: 'ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES',
      TILEMATRIXSET: 'WGS84G',
      TILEMATRIX: '12',
      TILEROW: '1000',
      TILECOL: '4000',
      FORMAT: 'image/x-bil;bits=32',
    });
    const bytes = new Uint8Array(await first.arrayBuffer());
    expect(bytes.length).toBeLessThan(256 * 256 * 4);
    const { values } = await decodeElevationTile(bytes);
    expect(values[0]).toBeCloseTo(150, 1);
    expect(Math.abs(values[3 * 256 + 10] - (150 + 5 + 0.75))).toBeLessThanOrEqual(0.051);
    const n = requests().length;
    const again = await api('/api/admin/terrain/ign/12/4000/1000', { headers: h });
    expect(again.headers.get('X-Cache')).toBe('HIT');
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(bytes);
    // Hors de la couche (exception TileOutOfRange) ou tuile sans donnée : 404, sans redemander à l'IGN.
    for (const col of [4001, 4003]) {
      expect((await api(`/api/admin/terrain/ign/12/${col}/1000`, { headers: h })).status).toBe(404);
      expect((await api(`/api/admin/terrain/ign/12/${col}/1000`, { headers: h })).status).toBe(404);
    }
    expect(requests().length).toBe(n + 2);
    // Demande refusée pour une autre raison, service indisponible : erreur, pas mise en cache.
    for (const col of [4002, 4004]) {
      expect((await api(`/api/admin/terrain/ign/12/${col}/1000`, { headers: h })).status).toBe(502);
      expect((await api(`/api/admin/terrain/ign/12/${col}/1000`, { headers: h })).status).toBe(502);
    }
    expect(requests().length).toBe(n + 6);
    for (const bad of ['/ign/20/1/1', '/ign/12/8192/1', '/ign/12/1/4096', '/ign/12/1/abc', '/ign/5/1/1']) {
      expect((await api(`/api/admin/terrain${bad}`, { headers: h })).status).toBe(400);
    }
  });
});

describe('nombre de replays sur la sélection du niveau', () => {
  it('sorties terminées et simulations ; vraies sorties cachées si le direct n’est pas public', async () => {
    const cookie = await editorAdminCookie();
    const created = await createRoute(cookie, 'Parcours des replays');
    expect(created.status).toBe(201);
    const id = (created.body.route as { id: string }).id;
    const db = (env as unknown as { DB: D1Database }).DB;
    const now = Date.now();
    const add = (sid: string, status: string, sim: number | null) =>
      db
        .prepare('INSERT INTO sessions (id, route_id, status, share_token, started_at, sim_factor) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(sid, id, status, `tok-${sid}`, now, sim)
        .run();
    await add(`rp-a-${id}`, 'finished', null);
    await add(`rp-b-${id}`, 'finished', null);
    await add(`rp-c-${id}`, 'finished', 60);
    await add(`rp-d-${id}`, 'active', null);

    const settings = (await json('/api/admin/settings', { headers: adminHeaders(cookie) })).body as Record<string, unknown>;
    const counts = async (headers: Record<string, string> = {}) => {
      const r = await json('/api/routes', { headers });
      expect(r.status).toBe(200);
      return (r.body.routes as { id: string; replays: unknown }[]).find((x) => x.id === id)!.replays;
    };
    try {
      await json('/api/admin/settings', { method: 'PUT', headers: adminHeaders(cookie), json: { ...settings, visibility: 'secret' } });
      expect(await counts()).toEqual({ rides: 0, sims: 1 });
      expect(await counts(adminHeaders(cookie))).toEqual({ rides: 2, sims: 1 });
      await json('/api/admin/settings', { method: 'PUT', headers: adminHeaders(cookie), json: { ...settings, visibility: 'public' } });
      expect(await counts()).toEqual({ rides: 2, sims: 1 });
    } finally {
      await json('/api/admin/settings', { method: 'PUT', headers: adminHeaders(cookie), json: settings });
      await json(`/api/admin/routes/${id}`, { method: 'DELETE', headers: adminHeaders(cookie) });
    }
  });
});

describe('Strava', () => {
  it('liaison du compte, envoi automatique d’une simulation lancée depuis l’appli, doublon, export GPX', async () => {
    const cookie = await editorAdminCookie();
    const g = globalThis as any;
    const db = (env as unknown as { DB: D1Database }).DB;
    try {
      // Rien de réglé : liaison impossible ; réservé à l'admin et à l'appareil.
      expect((await json('/api/device/strava')).status).toBe(401);
      expect((await json('/api/admin/strava')).status).toBe(401);
      const empty = await json('/api/device/strava', { headers: DEVICE });
      expect(empty.body).toMatchObject({ configured: false, linked: false, canUpload: false, callbackDomain: 'velo.test', prefs: { rides: true, sims: true } });
      expect((await json('/api/device/strava/link', { method: 'POST', headers: DEVICE })).status).toBe(409);

      // Clés de l'application : validées, secret jamais renvoyé ni stocké en clair.
      expect((await json('/api/admin/strava/app', { method: 'PUT', headers: adminHeaders(cookie), json: { clientId: 'abc', clientSecret: 'x' } })).status).toBe(400);
      expect((await json('/api/admin/strava/app', { method: 'PUT', headers: adminHeaders(cookie), json: { clientId: '12345', clientSecret: '' } })).status).toBe(400);
      const saved = await json('/api/admin/strava/app', { method: 'PUT', headers: adminHeaders(cookie), json: { clientId: '12345', clientSecret: 'secretdetest42' } });
      expect(saved.status).toBe(200);
      expect(saved.body).toMatchObject({ configured: true, clientId: '12345', linked: false });
      expect(JSON.stringify(saved.body)).not.toContain('secretdetest42');
      const rows = await db.prepare("SELECT value FROM settings WHERE key LIKE 'strava.%'").all<{ value: string }>();
      expect(rows.results.map((r) => r.value).join()).not.toContain('secretdetest42');
      // Secret vide : on garde le précédent.
      expect((await json('/api/device/strava/app', { method: 'PUT', headers: DEVICE, json: { clientId: '12345', clientSecret: '' } })).status).toBe(200);

      // Lien d'autorisation (depuis l'appli) puis retour de Strava.
      const link = await json('/api/device/strava/link', { method: 'POST', headers: DEVICE });
      const url = new URL(link.body.url);
      expect(url.origin + url.pathname).toBe('http://strava.test/oauth/authorize');
      expect(url.searchParams.get('client_id')).toBe('12345');
      expect(url.searchParams.get('redirect_uri')).toBe('https://velo.test/api/strava/callback');
      expect(url.searchParams.get('scope')).toContain('activity:write');
      const state = url.searchParams.get('state')!;
      const callback = (q: Record<string, string>) => api(`/api/strava/callback?${new URLSearchParams(q)}`);
      const forged = await callback({ state: 'strava-link:app.9999999999999.abc', code: 'bon-code', scope: 'read,activity:write' });
      expect(forged.status).toBe(400);
      expect(await forged.text()).toContain('Lien expiré');
      const noWrite = await callback({ state, code: 'bon-code', scope: 'read' });
      expect(await noWrite.text()).toContain('Importer vos activités');
      const badCode = await callback({ state, code: 'mauvais', scope: 'read,activity:write' });
      expect(badCode.status).toBe(400);
      const ok = await callback({ state, code: 'bon-code', scope: 'read,activity:write' });
      expect(ok.status).toBe(200);
      expect(ok.headers.get('Content-Security-Policy')).toContain("default-src 'none'");
      const page = await ok.text();
      expect(page).toContain('STRAVA RELIÉ');
      expect(page).toContain('quedeswatts://strava');
      const linked = await json('/api/admin/strava', { headers: adminHeaders(cookie) });
      expect(linked.body).toMatchObject({ linked: true, canUpload: true, athleteName: 'Cycliste Test' });
      expect(JSON.stringify(linked.body)).not.toMatch(/acc-|ref-/);

      // Simulation lancée depuis le téléphone, menée jusqu'à l'arrivée.
      const route = (await createRoute(cookie, 'Col Strava')).body.route;
      expect((await json(`/api/device/routes/${route.id}/simulate`, { method: 'POST', headers: DEVICE, json: { factor: 7, flatKmh: 25 } })).status).toBe(400);
      const sim = await json(`/api/device/routes/${route.id}/simulate`, { method: 'POST', headers: DEVICE, json: { factor: 300, flatKmh: 25 } });
      expect(sim.status).toBe(201);
      const sid = sim.body.session.id;
      expect((await json('/api/device/simulation', { headers: DEVICE })).body.session.id).toBe(sid);
      const ns = (env as any).LIVE as DurableObjectNamespace;
      const stub = ns.get(ns.idFromName(sid));
      const origNow = Date.now;
      const t0 = origNow();
      try {
        Date.now = () => t0 + 10 * 60_000;
        await runDurableObjectAlarm(stub);
      } finally {
        Date.now = origNow;
      }
      expect((await json('/api/device/simulation', { headers: DEVICE })).body.session).toBeNull();
      const stravaOf = async (id: string) => {
        const list = await json('/api/device/sessions', { headers: DEVICE });
        return list.body.sessions.find((x: Json) => x.id === id);
      };
      // L'alarme peut aussi partir d'elle-même : on la force et on attend l'état voulu.
      const until = async (id: string, ok: (st: Json) => boolean) => {
        for (let i = 0; i < 40; i++) {
          const st = (await stravaOf(id)).strava;
          if (ok(st)) return st;
          await runDurableObjectAlarm(stub);
          await new Promise((r) => setTimeout(r, 25));
        }
        return (await stravaOf(id)).strava;
      };
      const settle = (id: string) => until(id, (st) => !!st.status && st.status !== 'queued' && st.status !== 'uploading');
      const done = await settle(sid);
      expect(done).toMatchObject({ status: 'done', activityId: '5555', url: 'https://www.strava.com/activities/5555', error: null });
      const up = g.__strava.uploads.at(-1);
      expect(up).toMatchObject({ name: 'SIMULATION · Col Strava', data_type: 'gpx.gz', external_id: `qdw-${sid}`, fileName: `${sid}.gpx.gz` });
      expect(up.description).toContain('SIMULÉE');
      expect(up.description).toContain(`Replay : https://velo.test/replay/${sid}`);
      expect(up.description).toMatch(/Parcours « Col Strava » : 10,0\skm/);
      expect(up.gpx).toContain('<type>cycling</type>');
      // Trace décalée pour finir à l'heure de fin (l'horloge simulée était en avance).
      const times = [...up.gpx.matchAll(/<time>([^<]+)<\/time>/g)].map((m: RegExpMatchArray) => Date.parse(m[1]));
      expect(times.at(-1)).toBe((await stravaOf(sid)).endedAt);
      expect(times.at(-1)! - times[0]).toBeGreaterThan(15 * 60_000);
      // Jeton rafraîchi avant l'envoi ; type de sport fixé, simulation hors du fil des abonnés.
      expect(g.__strava.tokens).toContain('refresh_token');
      expect(g.__strava.auth.every((a: string) => a === 'Bearer acc-2')).toBe(true);
      expect(g.__strava.puts.at(-1)).toEqual({ sport_type: 'VirtualRide', hide_from_home: true });
      expect((await json('/api/admin/sessions', { headers: adminHeaders(cookie) })).body.sessions.find((x: Json) => x.id === sid).strava.status).toBe('done');
      // Déjà envoyée : pas de second envoi.
      expect((await json(`/api/device/sessions/${sid}/strava`, { method: 'POST', headers: DEVICE })).status).toBe(409);

      // GPX pour Garmin Connect.
      const gpx = await api(`/api/device/sessions/${sid}/export.gpx`, { headers: DEVICE });
      expect(gpx.status).toBe(200);
      expect(gpx.headers.get('Content-Disposition')).toContain('-simulation.gpx');
      expect(await gpx.text()).toContain('<type>cycling</type>');

      // Nouvel essai à la main : panne passagère puis doublon reconnu.
      await db.prepare('UPDATE sessions SET strava_status = NULL, strava_activity_id = NULL WHERE id = ?').bind(sid).run();
      g.__stravaFail = 503;
      expect((await json(`/api/admin/sessions/${sid}/strava`, { method: 'POST', headers: adminHeaders(cookie) })).status).toBe(202);
      const waiting = await until(sid, (st) => String(st.error ?? '').includes('Nouvel essai'));
      expect(waiting.status).toBe('queued');
      expect(waiting.error).toContain('Nouvel essai');
      g.__stravaFail = 0;
      g.__stravaDuplicate = true;
      expect(await settle(sid)).toMatchObject({ status: 'duplicate', activityId: '777' });

      // Préférences, puis retrait de la liaison.
      const prefs = await json('/api/device/strava/prefs', { method: 'PUT', headers: DEVICE, json: { sims: false } });
      expect(prefs.body.prefs).toEqual({ rides: true, sims: false });
      const deauth = g.__strava.deauth;
      const unlinked = await json('/api/admin/strava', { method: 'DELETE', headers: adminHeaders(cookie) });
      expect(unlinked.body).toMatchObject({ configured: true, linked: false });
      expect(g.__strava.deauth).toBe(deauth + 1);
      const refused = await json(`/api/device/sessions/${sid}/strava`, { method: 'POST', headers: DEVICE });
      expect(refused.status).toBe(409);
      expect(refused.body.error).toContain('Reliez');
    } finally {
      g.__stravaFail = 0;
      g.__stravaDuplicate = false;
      await json('/api/admin/strava/app', { method: 'DELETE', headers: adminHeaders(cookie) });
      await json('/api/admin/strava/prefs', { method: 'PUT', headers: adminHeaders(cookie), json: { rides: true, sims: true } });
    }
  });
});

describe('Appairage du téléphone', () => {
  it('QR code de l’admin : code à usage unique échangé contre le jeton d’appareil', async () => {
    const cookie = await editorAdminCookie();
    expect((await json('/api/admin/device/pairing', { method: 'POST' })).status).toBe(401);
    const made = await json('/api/admin/device/pairing', { method: 'POST', headers: adminHeaders(cookie) });
    expect(made.status).toBe(201);
    const code = made.body.code as string;
    expect(code).toMatch(/^[A-Za-z0-9_-]{30,}$/);
    expect(made.body).toMatchObject({ server: 'https://velo.test', pageUrl: `https://velo.test/appairer#${code}` });
    expect(made.body.appLink).toBe(`quedeswatts://setup?server=${encodeURIComponent('https://velo.test')}&code=${code}`);
    expect(JSON.stringify(made.body)).not.toContain('jeton-appareil-de-test');

    // Un mauvais code ne grille pas le bon ; le bon ne sert qu'une fois.
    expect((await json('/api/pair', { method: 'POST', json: { code: 'x' } })).status).toBe(400);
    expect((await json('/api/pair', { method: 'POST', json: { code: 'A'.repeat(32) } })).status).toBe(404);
    const claimed = await json('/api/pair', { method: 'POST', json: { code } });
    expect(claimed.status).toBe(200);
    // Sans précision : la personne principale ; le téléphone reçoit un jeton propre (pas le secret DEVICE_TOKEN).
    expect(claimed.body).toMatchObject({ server: 'https://velo.test', athlete: { id: 'main', main: true } });
    const token = claimed.body.token as string;
    expect(token).toMatch(/^qdw_[A-Za-z0-9_-]{40,}$/);
    expect((await json('/api/device/ping', { headers: { Authorization: `Bearer ${token}` } })).body.athlete.id).toBe('main');
    expect((await json('/api/pair', { method: 'POST', json: { code } })).status).toBe(404);

    // Un nouveau code remplace l'ancien ; le nouveau téléphone déconnecte l'ancien (DEVICE_TOKEN reste valable).
    const first = (await json('/api/admin/device/pairing', { method: 'POST', headers: adminHeaders(cookie) })).body.code as string;
    const second = (await json('/api/admin/device/pairing', { method: 'POST', headers: adminHeaders(cookie) })).body.code as string;
    expect((await json('/api/pair', { method: 'POST', json: { code: first } })).status).toBe(404);
    expect((await json('/api/pair', { method: 'POST', json: { code: second } })).status).toBe(200);
    const old = await json('/api/device/ping', { headers: { Authorization: `Bearer ${token}` } });
    expect(old.status).toBe(401);
    expect(old.body.error).toContain('QR code');
    expect((await json('/api/device/ping', { headers: DEVICE })).status).toBe(200);
  });
});

describe('Notifications', () => {
  const b64u = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const unb64u = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (ch) => ch.charCodeAt(0));
  const te = new TextEncoder();
  const cat = (...p: Uint8Array[]) => {
    const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
    let o = 0;
    for (const x of p) (out.set(x, o), (o += x.length));
    return out;
  };
  const hmac = async (key: Uint8Array, data: Uint8Array) =>
    new Uint8Array(await crypto.subtle.sign('HMAC', await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']), data));

  /** Côté navigateur : déchiffre un message reçu (RFC 8291). */
  async function decrypt(body: Uint8Array, browser: { keys: CryptoKeyPair; pub: Uint8Array; auth: Uint8Array }) {
    const salt = body.slice(0, 16);
    const idlen = body[20];
    const asPublic = body.slice(21, 21 + idlen);
    const asKey = await crypto.subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const secret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey } as any, browser.keys.privateKey, 256));
    const ikm = await hmac(await hmac(browser.auth, secret), cat(te.encode('WebPush: info\0'), browser.pub, asPublic, new Uint8Array([1])));
    const prk = await hmac(salt, ikm);
    const cek = (await hmac(prk, cat(te.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16);
    const nonce = (await hmac(prk, cat(te.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12);
    const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, body.slice(21 + idlen)));
    expect(plain.at(-1)).toBe(2);
    return JSON.parse(new TextDecoder().decode(plain.slice(0, -1)));
  }

  it('abonnement, essai, envoi depuis l’appli, départ et arrivée envoyés par lots', async () => {
    const cookie = await editorAdminCookie();
    const g = globalThis as any;
    const db = (env as unknown as { DB: D1Database }).DB;
    const hubNs = (env as any).PUSH as DurableObjectNamespace;
    const hub = hubNs.get(hubNs.idFromName('hub'));
    const sent = () => (g.__push ?? []) as { url: string; headers: Record<string, string>; body: Uint8Array }[];
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 40 && !ok(); i++) {
        await runDurableObjectAlarm(hub);
        await new Promise((r) => setTimeout(r, 25));
      }
      return ok();
    };

    // Clé publique VAPID créée au premier besoin, toujours la même ensuite.
    const key = (await json('/api/push')).body.publicKey as string;
    expect(unb64u(key)).toHaveLength(65);
    expect((await json('/api/push')).body.publicKey).toBe(key);
    const vapid = (await db.prepare("SELECT value FROM settings WHERE key = 'push.vapid'").first<{ value: string }>())!.value;
    expect(vapid).not.toContain('"d"');

    // Un navigateur : clés ECDH P-256 et secret.
    const keys = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const pub = new Uint8Array((await crypto.subtle.exportKey('raw', keys.publicKey)) as ArrayBuffer);
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const browser = { keys, pub, auth };
    const sub = (endpoint: string) => ({ endpoint, expirationTime: null, keys: { p256dh: b64u(pub), auth: b64u(auth) } });
    const subscribe = (endpoint: string) => json('/api/push/subscribe', { method: 'POST', json: sub(endpoint) });

    expect((await subscribe('https://evil.example/push')).status).toBe(400);
    expect((await json('/api/push/subscribe', { method: 'POST', json: { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'abc', auth: 'x' } } })).status).toBe(400);
    const me = 'https://fcm.googleapis.com/fcm/send/moi';
    expect((await subscribe(me)).status).toBe(201);
    expect((await subscribe(me)).status).toBe(201); // de nouveau : pas de doublon

    // Essai : ce navigateur seul, contenu chiffré pour lui, signé VAPID.
    expect((await json('/api/push/test', { method: 'POST', json: { endpoint: 'https://fcm.googleapis.com/fcm/send/inconnu' } })).status).toBe(404);
    expect((await json('/api/push/test', { method: 'POST', json: { endpoint: me } })).status).toBe(200);
    const test = sent().at(-1)!;
    expect(test.url).toBe(me);
    expect(test.headers['content-encoding']).toBe('aes128gcm');
    expect(test.headers.ttl).toBe('600');
    const m = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(test.headers.authorization)!;
    expect(m[4]).toBe(key);
    expect(JSON.parse(new TextDecoder().decode(unb64u(m[2])))).toMatchObject({ aud: 'https://fcm.googleapis.com', sub: 'https://velo.test' });
    const vkey = await crypto.subtle.importKey('raw', unb64u(key), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, vkey, unb64u(m[3]), te.encode(`${m[1]}.${m[2]}`))).toBe(true);
    expect(await decrypt(test.body, browser)).toMatchObject({ title: '🔔 ALERTES ACTIVÉES', url: '/', tag: 'test' });

    // 20 abonnements au plus par connexion (d'autres navigateurs de la même maison).
    const mine = (await db.prepare('SELECT ip_hash FROM push_subscriptions WHERE endpoint = ?').bind(me).first<{ ip_hash: string }>())!.ip_hash;
    expect(mine).toMatch(/^[0-9a-f]{24}$/);
    for (let i = 0; i < 19; i++) {
      await db
        .prepare('INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at, ip_hash) VALUES (?, ?, ?, ?, ?)')
        .bind(`https://updates.push.services.mozilla.com/wpush/v2/ami${i}`, b64u(pub), b64u(auth), Date.now(), mine)
        .run();
    }
    const tooMany = await subscribe('https://updates.push.services.mozilla.com/wpush/v2/de-trop');
    expect(tooMany.status).toBe(429);
    expect(tooMany.body.error).toContain('depuis cette connexion');
    // D'autres amis (autres connexions), dont un abonnement retiré et un service en panne : 45 en tout.
    for (let i = 0; i < 25; i++) {
      const endpoint = i === 3 ? 'https://fcm.googleapis.com/fcm/send/parti' : i === 4 ? 'https://fcm.googleapis.com/fcm/send/panne' : `https://fcm.googleapis.com/fcm/send/autre${i}`;
      await db
        .prepare('INSERT INTO push_subscriptions (endpoint, p256dh, auth, created_at, ip_hash) VALUES (?, ?, ?, ?, ?)')
        .bind(endpoint, b64u(pub), b64u(auth), Date.now(), `ip${i}`)
        .run();
    }

    // Appli et admin : nombre d'abonnés, préférences, message écrit à la main.
    expect((await json('/api/device/push')).status).toBe(401);
    expect((await json('/api/device/push', { headers: DEVICE })).body).toEqual({ subscribers: 45, prefs: { start: true, finish: true, sims: true } });
    expect((await json('/api/device/push', { method: 'POST', headers: DEVICE, json: { text: '' } })).status).toBe(400);
    g.__push = [];
    const manual = await json('/api/device/push', { method: 'POST', headers: DEVICE, json: { text: 'Je passe au col dans 10 min !' } });
    expect(manual.status).toBe(202);
    expect(manual.body.subscribers).toBe(45);
    expect((await json('/api/admin/push', { method: 'POST', headers: adminHeaders(cookie), json: { text: 'Encore ?' } })).status).toBe(429);
    expect(await until(() => new Set(sent().map((p) => p.url)).size === 45)).toBe(true);
    expect(await decrypt(sent().find((p) => p.url === me)!.body, browser)).toMatchObject({ title: expect.stringMatching(/ 📣$/), body: 'Je passe au col dans 10 min !', tag: 'manual' });
    expect(sent().find((p) => p.url === me)!.headers.urgency).toBe('high');
    // L'abonnement retiré (410) est oublié ; la panne est comptée.
    expect((await json('/api/admin/push', { headers: adminHeaders(cookie) })).body.subscribers).toBe(44);
    expect((await db.prepare("SELECT failures FROM push_subscriptions WHERE endpoint LIKE '%panne'").first<{ failures: number }>())!.failures).toBe(1);

    // Départ d'une vraie sortie puis arrivée : tout le monde est prévenu.
    const route = (await createRoute(cookie, 'Col des alertes')).body.route;
    g.__push = [];
    const ride = await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } });
    expect(ride.status).toBe(201);
    expect(await until(() => new Set(sent().map((p) => p.url)).size === 44)).toBe(true);
    expect(await decrypt(sent().find((p) => p.url === me)!.body, browser)).toMatchObject({ title: "🚴 C'EST PARTI !", url: '/', tag: 'start' });
    expect(sent()[0].headers.topic).toBe('start');
    g.__push = [];
    expect((await json(`/api/device/sessions/${ride.body.session.id}/stop`, { method: 'POST', headers: DEVICE })).status).toBe(200);
    expect(await until(() => new Set(sent().map((p) => p.url)).size === 44)).toBe(true);
    const fin = await decrypt(sent().find((p) => p.url === me)!.body, browser);
    expect(fin).toMatchObject({ tag: 'finish', url: `/replay/${ride.body.session.id}` });
    expect(fin.body).toContain('« Col des alertes »');

    // Préférences : les simulations préviennent par défaut ; ici plus d'alerte au départ ni pour les simulations.
    expect((await json('/api/admin/push', { headers: adminHeaders(cookie) })).body.prefs).toEqual({ start: true, finish: true, sims: true });
    expect((await json('/api/admin/push/prefs', { method: 'PUT', headers: adminHeaders(cookie), json: { start: false, sims: false } })).body.prefs).toEqual({ start: false, finish: true, sims: false });
    g.__push = [];
    const sim = await json(`/api/device/routes/${route.id}/simulate`, { method: 'POST', headers: DEVICE, json: { factor: 300, flatKmh: 25 } });
    expect(sim.status).toBe(201);
    await json('/api/device/simulation/stop', { method: 'POST', headers: DEVICE });
    await until(() => false);
    expect(sent()).toHaveLength(0);
    await json('/api/admin/push/prefs', { method: 'PUT', headers: adminHeaders(cookie), json: { start: true } });

    // Plusieurs personnes : un ami ne suit que Bea ; les alertes de Bea vont à lui et à ceux qui suivent tout le monde.
    const bea = (await json('/api/admin/athletes', { method: 'POST', headers: adminHeaders(cookie), json: { name: 'Bea Alertes' } })).body.athlete;
    const onlyBea = 'https://fcm.googleapis.com/fcm/send/que-bea';
    const elsewhere = { 'CF-Connecting-IP': '203.0.113.9' }; // un ami chez lui
    expect((await json('/api/push/subscribe', { method: 'POST', headers: elsewhere, json: { ...sub(onlyBea), athletes: ['a_inconnue0000'] } })).status).toBe(400);
    expect((await json('/api/push/subscribe', { method: 'POST', headers: elsewhere, json: { ...sub(onlyBea), athletes: [bea.id, 'a_inconnue0000', bea.id] } })).status).toBe(201);
    expect((await db.prepare('SELECT athletes FROM push_subscriptions WHERE endpoint = ?').bind(onlyBea).first<{ athletes: string }>())!.athletes).toBe(JSON.stringify([bea.id]));
    expect((await json('/api/device/push', { headers: DEVICE })).body.subscribers).toBe(44);
    expect((await json(`/api/admin/push?athlete=${bea.id}`, { headers: adminHeaders(cookie) })).body).toEqual({ subscribers: 45, prefs: { start: true, finish: true, sims: true } });
    expect((await json('/api/admin/push?athlete=a_inconnue0000', { headers: adminHeaders(cookie) })).status).toBe(404);
    // Préférences propres à chacun.
    await json(`/api/admin/push/prefs?athlete=${bea.id}`, { method: 'PUT', headers: adminHeaders(cookie), json: { finish: false } });
    expect((await json('/api/device/push', { headers: DEVICE })).body.prefs.finish).toBe(true);
    g.__push = [];
    const beaMsg = await json(`/api/admin/push?athlete=${bea.id}`, { method: 'POST', headers: adminHeaders(cookie), json: { text: 'Bea part !' } });
    expect(beaMsg.body.subscribers).toBe(45);
    expect(await until(() => new Set(sent().map((p) => p.url)).size === 45)).toBe(true);
    expect(await decrypt(sent().find((p) => p.url === onlyBea)!.body, browser)).toMatchObject({ title: 'Bea Alertes 📣', url: `/p/${bea.slug}`, tag: 'manual' });
    // Au plus un message toutes les 15 s, pour chaque personne.
    expect((await json(`/api/admin/push?athlete=${bea.id}`, { method: 'POST', headers: adminHeaders(cookie), json: { text: 'Encore Bea' } })).status).toBe(429);
    await db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').bind(onlyBea).run();
    expect((await json(`/api/admin/athletes/${bea.id}`, { method: 'DELETE', headers: adminHeaders(cookie) })).status).toBe(200);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM settings WHERE key LIKE ?').bind(`%@${bea.id}`).first<{ n: number }>())!.n).toBe(0);

    // Désabonnement.
    expect((await json('/api/push/unsubscribe', { method: 'POST', json: { endpoint: me } })).body).toEqual({ ok: true });
    expect((await json('/api/push/unsubscribe', { method: 'POST', json: { endpoint: me } })).body).toEqual({ ok: false });
    expect((await json('/api/device/push', { headers: DEVICE })).body.subscribers).toBe(43);
  });

  it('admin : appareils abonnés, essai, réglages par appareil (départ, arrivée, chat, message répété), retrait', async () => {
    const cookie = await editorAdminCookie();
    const g = globalThis as any;
    const db = (env as unknown as { DB: D1Database }).DB;
    const hubNs = (env as any).PUSH as DurableObjectNamespace;
    const hub = hubNs.get(hubNs.idFromName('hub'));
    const sent = () => (g.__push ?? []) as { url: string; headers: Record<string, string>; body: Uint8Array }[];
    const keys = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const pub = new Uint8Array((await crypto.subtle.exportKey('raw', keys.publicKey)) as ArrayBuffer);
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const browser = { keys, pub, auth };
    const iphone = 'https://fcm.googleapis.com/fcm/send/iphone-de-lea';
    const ua = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    // Liste repartie de zéro (le test précédent laisse ses abonnés), depuis une autre connexion.
    await db.prepare('DELETE FROM push_subscriptions').run();
    const subscribe = (endpoint: string, headers: Record<string, string> = {}) =>
      json('/api/push/subscribe', {
        method: 'POST',
        headers: { 'CF-Connecting-IP': '198.51.100.77', ...headers },
        json: { endpoint, expirationTime: null, keys: { p256dh: b64u(pub), auth: b64u(auth) } },
      });
    expect((await subscribe(iphone, { 'User-Agent': ua })).status).toBe(201);
    expect((await subscribe('https://updates.push.services.mozilla.com/wpush/v2/pc')).status).toBe(201);

    // Liste : appareil (libellé seulement), personnes suivies, dates ; jamais l'adresse ni les clés.
    expect((await json('/api/admin/subscribers')).status).toBe(401);
    const list = await json('/api/admin/subscribers', { headers: adminHeaders(cookie) });
    expect(list.body.total).toBe(2);
    const byDevice = new Map((list.body.subscribers as { id: number; device: string; follows: unknown }[]).map((x) => [x.device, x]));
    expect(byDevice.get('iPhone')).toMatchObject({ follows: null, failures: 0, lastOkAt: null });
    expect(byDevice.has('Firefox')).toBe(true);
    expect(JSON.stringify(list.body)).not.toContain('iphone-de-lea');
    // Sans en-tête du navigateur (anciens abonnés) : d'après le service de notifications.
    const { deviceLabel } = await import('../src/lib/push');
    expect(deviceLabel(null, 'https://web.push.apple.com/QGabc')).toBe('Apple (iPhone, iPad ou Mac)');
    expect(deviceLabel('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36')).toBe('Android · Chrome');
    expect(deviceLabel('Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0')).toBe('Windows · Firefox');
    expect(JSON.stringify(list.body)).not.toContain(b64u(auth));
    const iphoneId = byDevice.get('iPhone')!.id;

    // Essai vers ce seul appareil.
    g.__push = [];
    expect((await json(`/api/admin/subscribers/${iphoneId}/test`, { method: 'POST', headers: adminHeaders(cookie) })).status).toBe(200);
    expect(sent().map((p) => p.url)).toEqual([iphone]);
    expect(await decrypt(sent()[0].body, browser)).toMatchObject({ title: '🔔 ESSAI', tag: 'test' });
    expect((await json('/api/admin/subscribers/999999/test', { method: 'POST', headers: adminHeaders(cookie) })).status).toBe(404);

    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 40 && !ok(); i++) {
        await runDurableObjectAlarm(hub);
        await new Promise((r) => setTimeout(r, 25));
      }
      return ok();
    };
    // Réglages de l'appareil : départ et arrivée par défaut, pas le chat ; message répété à écrire.
    const firefox = 'https://updates.push.services.mozilla.com/wpush/v2/pc';
    expect(byDevice.get('iPhone')).toMatchObject({ prefs: { start: true, finish: true, chat: false }, repeatMin: null, repeatText: null });
    const patch = (id: number, body: object) => json(`/api/admin/subscribers/${id}`, { method: 'PATCH', headers: adminHeaders(cookie), json: body });
    expect((await patch(iphoneId, { repeatMin: 2 })).status).toBe(400);
    expect((await patch(iphoneId, { repeatMin: 10 })).status).toBe(400); // message manquant
    expect((await patch(999999, { prefs: { start: true, finish: true, chat: true } })).status).toBe(404);
    const set = await patch(iphoneId, { prefs: { start: false, finish: true, chat: true }, repeatMin: 10, repeatText: '  Bois un coup 💧 ' });
    expect(set.status).toBe(200);
    expect(set.body.subscriber).toMatchObject({ prefs: { start: false, finish: true, chat: true }, repeatMin: 10, repeatText: 'Bois un coup 💧' });

    // Pas de sortie en cours : aucun message répété.
    const { collectDueRepeats, nextRepeatAt } = await import('../src/lib/pushRepeat');
    expect(await nextRepeatAt(env as any)).toBeNull();

    // Départ : l'iPhone ne veut pas l'alerte de départ, Firefox si.
    await json('/api/admin/settings', { method: 'PUT', headers: adminHeaders(cookie), json: { messagesEnabled: true } });
    const route = (await createRoute(cookie, 'Col des réglages')).body.route;
    g.__push = [];
    const ride = await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } });
    expect(ride.status).toBe(201);
    expect(await until(() => sent().length >= 1)).toBe(true);
    await until(() => false);
    expect(sent().map((p) => p.url)).toEqual([firefox]);

    // Message d'un ami dans le chat : seulement à l'iPhone, qui l'a demandé.
    g.__push = [];
    const msg = await json(`/api/live/${ride.body.session.id}/messages`, { method: 'POST', headers: { 'X-Live-Token': ride.body.shareToken, 'CF-Connecting-IP': '198.51.100.78' }, json: { author: 'Léa', text: 'Allez Quentin !' } });
    expect(msg.status).toBe(201);
    expect(await until(() => sent().length >= 1)).toBe(true);
    await until(() => false);
    expect(sent().map((p) => p.url)).toEqual([iphone]);
    expect(await decrypt(sent()[0].body, browser)).toMatchObject({ title: '💬 Léa', body: 'Allez Quentin !', tag: 'chat' });
    // Message de la personne elle-même (depuis l'appli) : aussi une alerte du chat.
    g.__push = [];
    expect((await json(`/api/device/sessions/${ride.body.session.id}/messages`, { method: 'POST', headers: DEVICE, json: { text: 'Sommet atteint !' } })).status).toBe(201);
    expect(await until(() => sent().length >= 1)).toBe(true);
    expect(sent().map((p) => p.url)).toEqual([iphone]);
    expect(await decrypt(sent()[0].body, browser)).toMatchObject({ body: 'Sommet atteint !', tag: 'chat' });

    // Message répété : 10 min après le départ, à l'iPhone seul ; rien avant ; puis 10 min plus tard.
    const started = ride.body.session.startedAt as number;
    expect(await nextRepeatAt(env as any)).toBe(started + 600_000);
    expect((await collectDueRepeats(env as any, '', started + 599_000)).messages).toHaveLength(0);
    const due = await collectDueRepeats(env as any, '', started + 600_000);
    expect(due.messages.map((d) => d.endpoint)).toEqual([iphone]);
    expect(due.messages[0].msg).toMatchObject({ kind: 'repeat', body: 'Bois un coup 💧', url: '/' });
    expect(due.next).toBe(started + 1_200_000);
    expect((await collectDueRepeats(env as any, '', started + 700_000)).messages).toHaveLength(0);
    // Envoi réel par le PushHub à l'échéance.
    await db.prepare('UPDATE push_subscriptions SET repeat_last_at = NULL WHERE id = ?').bind(iphoneId).run();
    await db.prepare('UPDATE sessions SET started_at = ? WHERE id = ?').bind(Date.now() - 660_000, ride.body.session.id).run();
    await json(`/api/admin/subscribers/${iphoneId}`, { method: 'PATCH', headers: adminHeaders(cookie), json: {} });
    g.__push = [];
    for (let i = 0; i < 20 && sent().length < 1; i++) {
      await runDurableObjectAlarm(hub);
      await new Promise((r) => setTimeout(r, 25));
    }
    expect(sent().map((p) => p.url)).toEqual([iphone]);
    expect(await decrypt(sent()[0].body, browser)).toMatchObject({ body: 'Bois un coup 💧', tag: 'repeat' });

    // Arrivée : plus de message répété ; durée vidée = plus de message.
    expect((await json(`/api/device/sessions/${ride.body.session.id}/stop`, { method: 'POST', headers: DEVICE })).status).toBe(200);
    expect(await nextRepeatAt(env as any)).toBeNull();
    expect((await patch(iphoneId, { repeatMin: null })).body.subscriber).toMatchObject({ repeatMin: null, repeatText: null });
    await until(() => false);

    // Retrait d'un appareil.
    expect((await json(`/api/admin/subscribers/${iphoneId}`, { method: 'DELETE', headers: adminHeaders(cookie) })).status).toBe(200);
    expect((await json('/api/admin/subscribers', { headers: adminHeaders(cookie) })).body.total).toBe(1);
    expect((await json(`/api/admin/subscribers/${iphoneId}`, { method: 'DELETE', headers: adminHeaders(cookie) })).status).toBe(404);

    // Vrai iPhone (service d'Apple) : sans en-tête Topic, qu'Apple refuse (« BadWebPushTopic »).
    expect((await subscribe('https://web.push.apple.com/QGessai-iphone', { 'User-Agent': ua })).status).toBe(201);
    const appleId = ((await json('/api/admin/subscribers', { headers: adminHeaders(cookie) })).body.subscribers as { id: number; device: string }[]).find(
      (x) => x.device === 'iPhone',
    )!.id;
    g.__push = [];
    expect((await json(`/api/admin/subscribers/${appleId}/test`, { method: 'POST', headers: adminHeaders(cookie) })).status).toBe(200);
    expect(sent()).toHaveLength(1);
    expect(sent()[0].headers.topic).toBeUndefined();
    expect(sent()[0].headers.urgency).toBe('high');
    // Photos et vidéos : alerte par défaut, à couper par appareil.
    expect(((await patch(appleId, { prefs: { media: false } })).body.subscriber as { prefs: object }).prefs).toEqual({ start: true, finish: true, chat: false, media: false });
    await json(`/api/admin/subscribers/${appleId}`, { method: 'DELETE', headers: adminHeaders(cookie) });
  });
});

describe('sport du parcours', () => {
  it('vélo par défaut, trail ou rando au choix ; simulation et trace selon le sport', async () => {
    const cookie = await editorAdminCookie();
    const fd = new FormData();
    fd.append('name', 'Crêtes à pied');
    fd.append('sport', 'trail');
    fd.append('file', new File([GPX], 'parcours.gpx', { type: 'application/gpx+xml' }));
    const created = await json('/api/admin/routes', { method: 'POST', body: fd, headers: adminHeaders(cookie) });
    expect(created.status).toBe(201);
    expect(created.body.route.sport).toBe('trail');
    expect((await createRoute(cookie, 'Route à vélo')).body.route.sport).toBe('bike');
    const id = created.body.route.id;

    const bad = await json(`/api/admin/routes/${id}`, { method: 'PATCH', headers: adminHeaders(cookie), json: { sport: 'ski' } });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toContain('Sport invalide');
    const hike = await json(`/api/admin/routes/${id}`, { method: 'PATCH', headers: adminHeaders(cookie), json: { sport: 'hike' } });
    expect(hike.body.route.sport).toBe('hike');
    expect((await json('/api/routes')).body.routes.find((r: Json) => r.id === id)?.sport).toBe('hike');

    // Simulation : vitesse sur le plat dans les bornes du sport (rando 2,5 à 8 km/h).
    const tooFast = await json(`/api/device/routes/${id}/simulate`, { method: 'POST', headers: DEVICE, json: { factor: 300, flatKmh: 25 } });
    expect(tooFast.status).toBe(400);
    expect(tooFast.body.error).toContain('Rando');
    const sim = await json(`/api/device/routes/${id}/simulate`, { method: 'POST', headers: DEVICE, json: { factor: 300, flatKmh: 4.8 } });
    expect(sim.status).toBe(201);
    expect(sim.body.session.sport).toBe('hike');
    const gpx = await api(`/api/admin/sessions/${sim.body.session.id}/gpx`, { headers: adminHeaders(cookie) });
    expect(await gpx.text()).toContain('<type>hiking</type>');
    await json('/api/device/simulation/stop', { method: 'POST', headers: DEVICE });
  });
});

describe('mise à jour de l’appli', () => {
  it('sert la dernière APK publiée au téléphone et à l’admin, jamais au public', async () => {
    const bucket = (env as unknown as { BUCKET: R2Bucket }).BUCKET;
    expect((await json('/api/device/app', { headers: DEVICE })).body.latest).toBeNull();
    expect((await api('/api/device/app', {})).status).toBe(401);

    const apk = new Uint8Array([0x50, 0x4b, 3, 4, 1, 2, 3, 4]);
    const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', apk))].map((b) => b.toString(16).padStart(2, '0')).join('');
    await bucket.put('app/que-des-watts-12.apk', apk);
    await bucket.put('app/latest.json', JSON.stringify({ versionCode: 12, versionName: '1.0.12', size: apk.length, sha256: sha, publishedAt: 1 }));

    const latest = (await json('/api/device/app', { headers: DEVICE })).body.latest;
    expect(latest).toEqual({ versionCode: 12, versionName: '1.0.12', size: 8, sha256: sha, publishedAt: 1 });
    const dl = await api('/api/device/app/12/apk', { headers: DEVICE });
    expect(dl.status).toBe(200);
    expect(dl.headers.get('Content-Type')).toBe('application/vnd.android.package-archive');
    expect(new Uint8Array(await dl.arrayBuffer())).toEqual(apk);
    // Seule la dernière version est servie ; ni le public ni un jeton faux n'y ont accès.
    expect((await api('/api/device/app/11/apk', { headers: DEVICE })).status).toBe(404);
    expect((await api('/api/device/app/12/apk', { headers: { Authorization: 'Bearer faux' } })).status).toBe(401);

    const cookie = await editorAdminCookie();
    expect((await json('/api/admin/app', { headers: adminHeaders(cookie) })).body.latest.versionCode).toBe(12);
    expect((await api('/api/admin/app/12/apk', { headers: adminHeaders(cookie) })).status).toBe(200);
    expect((await api('/api/admin/app/12/apk', {})).status).toBe(401);

    // Fiche abîmée : aucune mise à jour proposée.
    await bucket.put('app/latest.json', '{"versionCode":"x"}');
    expect((await json('/api/device/app', { headers: DEVICE })).body.latest).toBeNull();
    await bucket.delete(['app/latest.json', 'app/que-des-watts-12.apk']);
  });
});

describe('plusieurs personnes', () => {
  it('une fiche et un QR code par personne, directs simultanés, chacun ses sorties, son poids et son Strava', async () => {
    const cookie = await editorAdminCookie();
    const A = adminHeaders(cookie);
    const db = (env as unknown as { DB: D1Database }).DB;

    // Liste : la personne principale d'abord ; création, adresse de page unique, suppression.
    expect((await json('/api/admin/athletes')).status).toBe(401);
    expect((await json('/api/admin/athletes', { headers: A })).body.athletes[0]).toMatchObject({ id: 'main', main: true });
    expect((await json('/api/admin/athletes', { method: 'POST', headers: A, json: { name: ' ' } })).status).toBe(400);
    const made = await json('/api/admin/athletes', { method: 'POST', headers: A, json: { name: 'Zoé Trail', color: '#37e8a0', massKg: 58 } });
    expect(made.status).toBe(201);
    const zoe = made.body.athlete;
    expect(zoe).toMatchObject({ slug: 'zoe-trail', name: 'Zoé Trail', color: '#37e8a0', main: false });
    expect(zoe.id).toMatch(/^a_[A-Za-z0-9_-]{8,}$/);
    const twin = (await json('/api/admin/athletes', { method: 'POST', headers: A, json: { name: 'Zoé Trail' } })).body.athlete;
    expect(twin.slug).toBe('zoe-trail-2');
    expect((await json(`/api/admin/athletes/${twin.id}`, { method: 'PATCH', headers: A, json: { slug: 'zoe-trail' } })).status).toBe(409);
    const renamed = await json(`/api/admin/athletes/${twin.id}`, { method: 'PATCH', headers: A, json: { slug: 'Zozo 2' } });
    expect(renamed.body.athletes.find((a: Json) => a.id === twin.id)).toMatchObject({ slug: 'zozo-2', pageUrl: 'https://velo.test/p/zozo-2' });
    expect((await json(`/api/admin/athletes/${twin.id}`, { method: 'DELETE', headers: A })).status).toBe(200);
    expect((await json('/api/admin/athletes/main', { method: 'DELETE', headers: A })).status).toBe(409);
    expect((await json('/api/athletes')).body.athletes.map((a: Json) => a.slug)).toContain('zoe-trail');

    // QR code de Zoé : son téléphone reçoit son propre jeton, dont seule l'empreinte est gardée.
    expect((await json('/api/admin/device/pairing', { method: 'POST', headers: A, json: { athleteId: 'a_inconnue0000' } })).status).toBe(404);
    const pairing = await json('/api/admin/device/pairing', { method: 'POST', headers: A, json: { athleteId: zoe.id } });
    expect(pairing.body.athlete.id).toBe(zoe.id);
    const claimed = await json('/api/pair', { method: 'POST', json: { code: pairing.body.code } });
    expect(claimed.body.athlete).toMatchObject({ id: zoe.id, slug: 'zoe-trail' });
    const Z = { Authorization: `Bearer ${claimed.body.token}` };
    expect((await json('/api/device/ping', { headers: Z })).body.athlete.id).toBe(zoe.id);
    const row = (await db.prepare('SELECT token_hash, paired_at FROM athletes WHERE id = ?').bind(zoe.id).first<{ token_hash: string; paired_at: number }>())!;
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.paired_at).toBeGreaterThan(0);
    expect((await json('/api/admin/athletes', { headers: A })).body.athletes.find((a: Json) => a.id === zoe.id).pairedAt).toBe(row.paired_at);

    // Poids réglé depuis l'appli.
    expect((await json('/api/device/me', { headers: Z })).body).toMatchObject({ massKg: 58, pageUrl: 'https://velo.test/p/zoe-trail', athlete: { id: zoe.id } });
    expect((await json('/api/device/me', { method: 'PUT', headers: Z, json: { massKg: 10 } })).status).toBe(400);
    expect((await json('/api/device/me', { method: 'PUT', headers: Z, json: { massKg: 61.5 } })).body.massKg).toBe(61.5);

    // Deux directs en même temps, sur le même parcours.
    const route = (await createRoute(cookie, 'Col à deux')).body.route;
    const mine = await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } });
    const hers = await json('/api/device/sessions', { method: 'POST', headers: Z, json: { routeId: route.id } });
    expect(mine.status).toBe(201);
    expect(hers.status).toBe(201);
    const mid = mine.body.session.id;
    const hid = hers.body.session.id;
    expect(hid).not.toBe(mid);
    expect(hers.body.session).toMatchObject({ athleteId: zoe.id, athleteSlug: 'zoe-trail', athleteName: 'Zoé Trail', athleteColor: '#37e8a0' });
    expect(hers.body.shareUrl).toBe(`https://velo.test/p/zoe-trail?k=${encodeURIComponent(hers.body.shareToken)}`);
    await sendPoints(hid, ride(ROUTE, 3, Date.now() - 3600_000, 0, 1500), Z);

    // Chacun ne voit et ne touche que ses sorties.
    expect((await json('/api/device/session', { headers: Z })).body.session.id).toBe(hid);
    expect((await json('/api/device/session', { headers: DEVICE })).body.session.id).toBe(mid);
    expect((await json(`/api/device/sessions/${mid}/points`, { method: 'POST', headers: Z, json: { points: ride(ROUTE, 3, Date.now() - 600_000, 0, 60) } })).status).toBe(404);
    expect((await json(`/api/device/sessions/${mid}/stop`, { method: 'POST', headers: Z })).status).toBe(404);
    expect((await api(`/api/device/sessions/${mid}/ws`, { headers: { ...Z, Upgrade: 'websocket' } })).status).toBe(404);

    // Site : les deux directs ensemble, ou la page de Zoé seule.
    const state = await json('/api/state', { headers: A });
    expect(state.body.mode).toBe('live');
    expect(state.body.lives.map((l: Json) => l.session.athleteId).sort()).toEqual(['main', zoe.id].sort());
    expect(state.body.athletes.find((a: Json) => a.id === zoe.id)).toMatchObject({ live: true, slug: 'zoe-trail' });
    const page = await json('/api/state?athlete=zoe-trail', { headers: A });
    expect(page.body).toMatchObject({ mode: 'live', riderName: 'Zoé Trail', athlete: { id: zoe.id }, session: { id: hid } });
    expect(page.body.lives).toHaveLength(1);
    expect((await json('/api/state?athlete=personne')).status).toBe(404);
    const metaApp = new Hono<AppEnv>();
    metaApp.get('*', async (c) => c.json(await pageMeta(c, new URL(c.req.url).pathname)));
    const meta = async (path: string) => (await (await metaApp.fetch(new Request(BASE + path), env as any)).json()) as Json;
    expect((await meta('/p/zoe-trail')).title).toContain('EN DIRECT');
    expect((await meta('/p/personne')).title).toBe('Que des watts');
    // Le replay garde le nom et le poids de sa personne.
    expect((await json(`/api/sessions/${hid}`, { headers: A })).body.settings).toMatchObject({ riderName: 'Zoé Trail', massKg: 61.5 });

    // Admin : tous les directs ; pas de simulation pour Zoé pendant son vrai direct.
    expect((await json('/api/admin/live', { headers: A })).body.sessions).toHaveLength(2);
    const blocked = await json(`/api/admin/routes/${route.id}/simulate`, { method: 'POST', headers: A, json: { factor: 300, flatKmh: 25, athleteId: zoe.id } });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain('Zoé Trail');
    expect((await json(`/api/admin/athletes/${zoe.id}`, { method: 'DELETE', headers: A })).status).toBe(409);

    expect((await json(`/api/device/sessions/${hid}/stop`, { method: 'POST', headers: Z })).status).toBe(200);
    expect((await json(`/api/device/sessions/${mid}/stop`, { method: 'POST', headers: DEVICE })).status).toBe(200);
    expect((await json('/api/device/sessions', { headers: Z })).body.sessions.map((s: Json) => s.id)).toEqual([hid]);
    expect((await json('/api/device/sessions', { headers: DEVICE })).body.sessions.map((s: Json) => s.id)).not.toContain(hid);
    expect((await meta('/p/zoe-trail')).title).toBe('Zoé Trail — Que des watts');
    // Page de Zoé : ses replays seulement (les vraies sorties pour l'admin ou si le direct est public).
    const zpage = await json('/api/athletes/zoe-trail', { headers: A });
    expect(zpage.body.athlete.id).toBe(zoe.id);
    expect(zpage.body.sessions.map((s: Json) => s.id)).toEqual([hid]);
    expect((await json('/api/athletes/personne')).status).toBe(404);

    // Strava : les clés et la liaison de Zoé sont les siennes.
    const before = (await json('/api/device/strava', { headers: DEVICE })).body;
    expect((await json('/api/device/strava', { headers: Z })).body).toMatchObject({ configured: false, linked: false });
    const app = await json('/api/device/strava/app', { method: 'PUT', headers: Z, json: { clientId: '424242', clientSecret: 'secretdezoe1234567890' } });
    expect(app.body).toMatchObject({ configured: true, clientId: '424242' });
    expect((await json('/api/device/strava', { headers: DEVICE })).body.clientId).toBe(before.clientId);
    expect((await json(`/api/admin/strava?athlete=${zoe.id}`, { headers: A })).body.clientId).toBe('424242');
    const stored = (await db.prepare('SELECT value FROM settings WHERE key = ?').bind(`strava.app@${zoe.id}`).first<{ value: string }>())!.value;
    expect(stored).not.toContain('secretdezoe');
    const link = await json('/api/device/strava/link', { method: 'POST', headers: Z });
    const state2 = new URL(link.body.url).searchParams.get('state')!;
    expect(state2.startsWith(`strava-link:app:${zoe.id}.`)).toBe(true);
    // Un état trafiqué (autre personne) est refusé.
    const forged = state2.replace(zoe.id, 'a_inconnue0000');
    expect((await api(`/api/strava/callback?code=x&scope=read,activity:write&state=${encodeURIComponent(forged)}`)).status).toBe(400);

    // Téléphone déconnecté par l'admin.
    expect((await json(`/api/admin/athletes/${zoe.id}/unpair`, { method: 'POST', headers: A })).status).toBe(200);
    expect((await json('/api/device/ping', { headers: Z })).status).toBe(401);
  });

  it('simulation de plusieurs personnes ensemble, puis suppression d’une personne de test', async () => {
    const cookie = await editorAdminCookie();
    const A = adminHeaders(cookie);
    const db = (env as unknown as { DB: D1Database }).DB;
    const person = async (name: string) => (await json('/api/admin/athletes', { method: 'POST', headers: A, json: { name } })).body.athlete;
    const leo = await person('Léo Groupe');
    const mia = await person('Mia Groupe');
    const route = (await createRoute(cookie, 'Sortie de groupe')).body.route;
    const group = (body: unknown, headers: Record<string, string> = A) => json(`/api/admin/routes/${route.id}/simulate-group`, { method: 'POST', headers, json: body });
    const liveIds = async () => ((await json('/api/admin/live', { headers: A })).body.sessions as Json[]).map((x) => x.session.athleteId as string);

    // Contrôles avant tout lancement.
    expect((await group({ factor: 300, riders: [{ athleteId: 'main', flatKmh: 25 }] }, {})).status).toBe(401);
    expect((await group({ factor: 300, riders: [] })).status).toBe(400);
    expect((await group({ factor: 300, riders: [{ athleteId: mia.id, flatKmh: 25 }, { athleteId: mia.id, flatKmh: 30 }] })).body.error).toContain('double');
    const slow = await group({ factor: 300, riders: [{ athleteId: 'main', flatKmh: 25 }, { athleteId: mia.id, flatKmh: 5 }] });
    expect(slow.status).toBe(400);
    expect(slow.body.error).toContain('vitesse sur le plat');
    expect((await group({ factor: 300, riders: [{ athleteId: 'a_inconnue0000', flatKmh: 25 }] })).status).toBe(404);
    expect(await liveIds()).toEqual([]);

    // Léo est en vrai direct : rien n'est lancé, pas même pour Mia.
    const pairing = await json('/api/admin/device/pairing', { method: 'POST', headers: A, json: { athleteId: leo.id } });
    const L = { Authorization: `Bearer ${(await json('/api/pair', { method: 'POST', json: { code: pairing.body.code } })).body.token}` };
    const real = (await json('/api/device/sessions', { method: 'POST', headers: L, json: { routeId: route.id } })).body.session.id;
    const blocked = await group({ factor: 300, riders: [{ athleteId: mia.id, flatKmh: 25 }, { athleteId: leo.id, flatKmh: 25 }] });
    expect(blocked.status).toBe(409);
    expect(blocked.body.error).toContain('Léo Groupe');
    expect(await liveIds()).toEqual([leo.id]);
    expect((await json(`/api/device/sessions/${real}/stop`, { method: 'POST', headers: L })).status).toBe(200);

    // Deux personnes lancées ensemble : deux directs simulés, visibles de tous sur la carte commune.
    const both = await group({ factor: 300, riders: [{ athleteId: 'main', flatKmh: 25 }, { athleteId: mia.id, flatKmh: 32 }], strava: false });
    expect(both.status).toBe(201);
    expect(both.body.sessions.map((x: Json) => x.session.athleteId)).toEqual(['main', mia.id]);
    expect(both.body.sessions.every((x: Json) => x.session.simFactor === 300 && x.session.routeId === route.id)).toBe(true);
    expect(both.body.sessions[1].shareUrl).toMatch(/^https:\/\/velo\.test\/p\/mia-groupe/);
    expect((await json('/api/state')).body.lives.length).toBe(2);

    // Relancer Mia seule remplace sa simulation, sans toucher à l'autre.
    const again = await group({ factor: 60, riders: [{ athleteId: mia.id, flatKmh: 20 }] });
    const miaSim = again.body.sessions[0].session.id;
    expect(miaSim).not.toBe(both.body.sessions[1].session.id);
    expect((await liveIds()).sort()).toEqual(['main', mia.id].sort());

    // Une personne de test part avec ses simulations ; jamais avec de vraies sorties.
    expect((await json(`/api/admin/athletes/${mia.id}`, { method: 'DELETE', headers: A })).body.error).toContain('Arrêtez');
    for (const x of [miaSim, both.body.sessions[0].session.id]) expect((await json(`/api/admin/sessions/${x}/stop`, { method: 'POST', headers: A })).status).toBe(200);
    expect((await json(`/api/admin/athletes/${mia.id}`, { method: 'DELETE', headers: A })).status).toBe(200);
    expect((await db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE athlete_id = ?').bind(mia.id).first<{ n: number }>())!.n).toBe(0);
    expect((await json(`/api/admin/athletes/${leo.id}`, { method: 'DELETE', headers: A })).body.error).toContain('vraies sorties');
    expect(await liveIds()).toEqual([]);
  });
});

describe('sorties annoncées', () => {
  it('annonce, affichage public, rappels la veille et une heure avant, fin à la sortie', async () => {
    const cookie = await editorAdminCookie();
    const A = adminHeaders(cookie);
    const route = (await createRoute(cookie, 'Boucle annoncée')).body.route;
    const now = Date.now();
    const inDays = (d: number) => {
      const t = new Date(now + d * 86_400_000);
      return Date.UTC(t.getUTCFullYear(), t.getUTCMonth(), t.getUTCDate(), 8); // 9 h ou 10 h à Paris
    };
    const startsAt = inDays(3);
    const post = (body: unknown, headers: Record<string, string> = A) => json('/api/admin/announcements', { method: 'POST', headers, json: body });

    // Contrôles : admin, heure à venir et pas trop lointaine, parcours connu, mot court.
    expect((await post({ routeId: route.id, startsAt }, {})).status).toBe(401);
    expect((await post({ routeId: route.id, startsAt: now - 60_000 })).body.error).toContain('à venir');
    expect((await post({ routeId: route.id, startsAt: now + 90 * 86_400_000 })).body.error).toContain('60 jours');
    expect((await post({ routeId: 'r_inconnu', startsAt })).status).toBe(404);
    expect((await post({ routeId: route.id, startsAt, note: 'x'.repeat(141) })).status).toBe(400);

    const made = await post({ routeId: route.id, startsAt, note: '  Café   au départ ☕ ' });
    expect(made.status).toBe(201);
    const ann = made.body.announcement;
    expect(ann).toMatchObject({ athleteId: 'main', routeId: route.id, routeName: 'Boucle annoncée', startsAt, note: 'Café au départ ☕', notify: true, sport: 'bike' });

    // Visible de tous : accueil, page du parcours, page de la personne.
    expect((await json('/api/state')).body.upcoming.map((x: Json) => x.id)).toContain(ann.id);
    expect((await json(`/api/routes/${route.slug}`)).body.upcoming.map((x: Json) => x.id)).toEqual([ann.id]);
    const main = (await json('/api/athletes')).body.athletes.find((a: Json) => a.main);
    expect((await json(`/api/athletes/${main.slug}`)).body.upcoming.map((x: Json) => x.id)).toContain(ann.id);

    // Textes des alertes (heure de Paris).
    const row = (await getAnnouncement(env as any, ann.id))!;
    const created = announcementPush(row, 'new', BASE, now);
    expect(created).toMatchObject({ kind: 'announce', title: '📅 SORTIE PRÉVUE', url: '/', athleteId: 'main' });
    expect(created.body).toContain('sortie vélo sur « Boucle annoncée »');
    expect(created.body).toContain('Café au départ ☕');

    // Rappels : la veille à 19 h (Paris), puis une heure avant ; chacun une seule fois.
    const eve = eveReminderAt(startsAt);
    expect(new Intl.DateTimeFormat('fr-FR', { timeZone: 'Europe/Paris', hour: 'numeric' }).format(eve)).toMatch(/^19/);
    expect(eve).toBeLessThan(startsAt);
    const ours = (r: { messages: { body: string }[] }) => r.messages.filter((m) => m.body.includes('Boucle annoncée'));
    let r = await collectDueReminders(env as any, eve - 60_000);
    expect(ours(r)).toEqual([]);
    expect(r.next).toBeLessThanOrEqual(eve);
    r = await collectDueReminders(env as any, eve + 60_000);
    expect(ours(r).map((m: Json) => m.title)).toEqual(["🔔 C'EST DEMAIN"]);
    expect(ours(await collectDueReminders(env as any, eve + 120_000))).toEqual([]);
    r = await collectDueReminders(env as any, startsAt - 3600_000 + 60_000);
    expect(ours(r).map((m: Json) => m.title)).toEqual(['⏰ DÉPART DANS 1 H']);
    expect((await getAnnouncement(env as any, ann.id))!.reminded).toBe(3);

    // Le hub programme le prochain rappel (une autre annonce, sans alerte : aucun rappel pour elle).
    const quiet = (await post({ routeId: route.id, startsAt: inDays(5), notify: false })).body.announcement;
    expect(quiet.notify).toBe(false);
    expect((await getAnnouncement(env as any, quiet.id))!.reminded).toBe(3);
    const hubNs = (env as any).PUSH as DurableObjectNamespace;
    const planned = await (hubNs.get(hubNs.idFromName('hub')) as any).planReminders();
    expect(planned.remindAt === null || planned.remindAt > now).toBe(true);

    // Annoncée moins de 30 min avant le rappel : pas de rappel en double.
    const soon = (await post({ routeId: route.id, startsAt: now + 40 * 60_000 })).body.announcement;
    expect((await getAnnouncement(env as any, soon.id))!.reminded).toBe(3);

    // Le téléphone annonce pour sa personne, et ne supprime que les siennes.
    const mine = await json('/api/device/announcements', { method: 'POST', headers: DEVICE, json: { routeId: route.id, startsAt: inDays(7), athleteId: 'a_autre000000' } });
    expect(mine.status).toBe(201);
    expect(mine.body.announcement.athleteId).toBe('main');
    const zed = (await json('/api/admin/athletes', { method: 'POST', headers: A, json: { name: 'Zed Annonce' } })).body.athlete;
    const hers = (await post({ routeId: route.id, startsAt: inDays(8), athleteId: zed.id })).body.announcement;
    expect(hers.athleteSlug).toBe('zed-annonce');
    expect(announcementPush((await getAnnouncement(env as any, hers.id))!, 'new', BASE, now).url).toBe('/p/zed-annonce');
    expect((await json(`/api/device/announcements/${hers.id}`, { method: 'DELETE', headers: DEVICE })).status).toBe(404);
    expect((await json('/api/device/announcements', { headers: DEVICE })).body.announcements.map((x: Json) => x.id)).not.toContain(hers.id);
    expect((await json(`/api/athletes/zed-annonce`)).body.upcoming.map((x: Json) => x.id)).toEqual([hers.id]);
    // Supprimer la personne emporte ses annonces.
    expect((await json(`/api/admin/athletes/${zed.id}`, { method: 'DELETE', headers: A })).status).toBe(200);
    expect(await getAnnouncement(env as any, hers.id)).toBeNull();

    // La sortie commence : l'annonce disparaît (le direct prend le relais).
    expect((await json(`/api/device/announcements/${mine.body.announcement.id}`, { method: 'DELETE', headers: DEVICE })).status).toBe(200);
    const live = await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } });
    expect((await json(`/api/routes/${route.slug}`)).body.upcoming.map((x: Json) => x.id)).not.toContain(soon.id);
    expect((await json(`/api/device/sessions/${live.body.session.id}/stop`, { method: 'POST', headers: DEVICE })).status).toBe(200);

    // Supprimer le parcours emporte ses annonces.
    expect((await json(`/api/admin/announcements/${quiet.id}`, { method: 'DELETE', headers: A })).status).toBe(200);
    expect((await json(`/api/admin/announcements/${quiet.id}`, { method: 'DELETE', headers: A })).status).toBe(404);
    expect((await json(`/api/admin/routes/${route.id}`, { method: 'DELETE', headers: A })).status).toBe(200);
    expect(await getAnnouncement(env as any, ann.id)).toBeNull();
  });
});

describe('photos et vidéos de la sortie', () => {
  const upload = (sessionId: string, file: Uint8Array, name: string, extra: Record<string, string | File> = {}, headers: Record<string, string> = DEVICE) => {
    const fd = new FormData();
    fd.append('file', new File([file], name));
    for (const [k, v] of Object.entries(extra)) fd.append(k, v);
    return json(`/api/device/sessions/${sessionId}/media`, { method: 'POST', body: fd, headers });
  };
  const bytesOf = async (r: Response) => new Uint8Array(await r.arrayBuffer());

  it('envoi depuis le téléphone : nettoyées, placées sur la trace, diffusées, modérées, supprimées', async () => {
    const cookie = await editorAdminCookie();
    const A = adminHeaders(cookie);
    const route = (await createRoute(cookie)).body.route;
    const zone = { name: 'Maison', lat: ROUTE[0].lat, lon: ROUTE[0].lon, radiusM: 500 };
    await json('/api/admin/settings', { method: 'PUT', headers: A, json: { visibility: 'public', broadcastDelayMin: 0, privacyZones: [zone] } });
    const sessionId = (await json('/api/device/sessions', { method: 'POST', headers: DEVICE, json: { routeId: route.id } })).body.session.id;
    const pts = ride(ROUTE, 6, Date.now() - 20 * 60_000, 0, 1500);
    await sendPoints(sessionId, pts);
    const viewer = await openWs(`/api/live/${sessionId}/ws`);
    await viewer.waitFor((m) => m.type === 'snapshot');

    // Photo hors zone : placée sur la trace à l'heure de la prise de vue, métadonnées retirées.
    const at = pts[200];
    const photo = await upload(sessionId, fakeJpeg(1600, 1200), 'photo.jpg', { t: String(at.t), caption: '  Le col !  ' });
    expect(photo.status).toBe(201);
    expect(photo.body.message).toMatchObject({ text: 'Le col !', fromRider: true, media: { kind: 'photo', w: 1600, h: 1200, t: at.t } });
    expect(photo.body.message.media.lat).toBeCloseTo(at.lat, 4);
    expect(photo.body.message.media.lon).toBeCloseTo(at.lon, 4);
    const pushed = await viewer.waitFor((m) => m.type === 'message' && m.message.id === photo.body.message.id);
    expect(pushed.message.media.kind).toBe('photo');
    const file = await api(`/api/sessions/${sessionId}/media/${photo.body.message.id}`);
    expect(file.status).toBe(200);
    expect(file.headers.get('Content-Type')).toBe('image/jpeg');
    expect(file.headers.get('X-Content-Type-Options')).toBe('nosniff');
    const served = await bytesOf(file);
    expect(contains(served, 'GPSLatitude')).toBe(false);
    expect(served.length).toBe(photo.body.message.media.bytes);
    const part = await api(`/api/sessions/${sessionId}/media/${photo.body.message.id}`, { headers: { Range: 'bytes=0-9' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('Content-Range')).toBe(`bytes 0-9/${served.length}`);
    expect((await bytesOf(part)).length).toBe(10);

    // Dans la zone de confidentialité : aucune position.
    const home = await upload(sessionId, fakeJpeg(800, 600), 'maison.jpg', { t: String(pts[10].t) });
    expect(home.status).toBe(201);
    expect(home.body.message.media.lat).toBeUndefined();

    // Vidéo tournée (téléphone tenu droit) avec son image d'attente ; lieu retiré du MP4.
    const video = await upload(sessionId, fakeMp4(1920, 1080, 8, true), 'clip.mp4', { t: String(pts[240].t), poster: new File([fakeJpeg(320, 180)], 'p.jpg') });
    expect(video.status).toBe(201);
    expect(video.body.message.media).toMatchObject({ kind: 'video', w: 1080, h: 1920, durS: 8, poster: true });
    const clip = await api(`/api/sessions/${sessionId}/media/${video.body.message.id}`);
    expect(clip.headers.get('Content-Type')).toBe('video/mp4');
    expect(contains(await bytesOf(clip), '+45.1234')).toBe(false);
    expect((await api(`/api/sessions/${sessionId}/media/${video.body.message.id}/poster`)).status).toBe(200);
    expect((await api(`/api/sessions/${sessionId}/media/${photo.body.message.id}/poster`)).status).toBe(404);

    // Refus : autre format, vidéo trop longue, heure hors sortie, simulation, téléphone d'une autre personne.
    expect((await upload(sessionId, new TextEncoder().encode('<svg onload=alert(1)>'), 'x.svg')).status).toBe(415);
    expect((await upload(sessionId, fakeMp4(1280, 720, 120), 'long.mp4')).status).toBe(400);
    expect((await upload(sessionId, fakeJpeg(10, 10), 'vieux.jpg', { t: String(Date.now() - 3 * 86_400_000) })).status).toBe(400);
    const other = (await json('/api/admin/athletes', { method: 'POST', headers: A, json: { name: 'Autre Photo' } })).body.athlete;
    const code = (await json('/api/admin/device/pairing', { method: 'POST', headers: A, json: { athleteId: other.id } })).body.code;
    const token = (await json('/api/pair', { method: 'POST', json: { code } })).body.token;
    expect((await upload(sessionId, fakeJpeg(10, 10), 'a.jpg', {}, { Authorization: `Bearer ${token}` })).status).toBe(404);

    // Liste (direct et replay), dans l'ordre des prises de vue.
    const list = await json(`/api/sessions/${sessionId}/media`);
    expect(list.body.media.map((m: Json) => m.id)).toEqual([home.body.message.id, photo.body.message.id, video.body.message.id]);

    // Modération : masquée → plus servie ni listée (l'admin la voit encore).
    await json(`/api/admin/messages/${home.body.message.id}`, { method: 'PATCH', headers: A, json: { hidden: true } });
    expect((await api(`/api/sessions/${sessionId}/media/${home.body.message.id}`)).status).toBe(404);
    expect((await api(`/api/sessions/${sessionId}/media/${home.body.message.id}`, { headers: { Cookie: cookie } })).status).toBe(200);
    expect((await json(`/api/sessions/${sessionId}/media`)).body.media).toHaveLength(2);
    // Le téléphone supprime sa vidéo : fichiers effacés, retirée du direct.
    expect((await json(`/api/device/media/${video.body.message.id}`, { method: 'DELETE', headers: DEVICE })).status).toBe(200);
    await viewer.waitFor((m) => m.type === 'message_hidden' && m.id === video.body.message.id);
    expect((await api(`/api/sessions/${sessionId}/media/${video.body.message.id}`, { headers: { Cookie: cookie } })).status).toBe(404);
    expect(await (env as any).BUCKET.get(`sessions/${sessionId}/media/${video.body.message.id}.mp4`)).toBeNull();
    // L'admin supprime une photo : son fichier part aussi.
    expect((await json(`/api/admin/messages/${home.body.message.id}`, { method: 'DELETE', headers: A })).status).toBe(200);
    expect(await (env as any).BUCKET.get(`sessions/${sessionId}/media/${home.body.message.id}.jpg`)).toBeNull();

    // Différé de diffusion : la photo attend que les spectateurs aient rattrapé son heure.
    await json('/api/admin/settings', { method: 'PUT', headers: A, json: { broadcastDelayMin: 10 } });
    const late = await upload(sessionId, fakeJpeg(640, 480), 'direct.jpg');
    expect(late.status).toBe(201);
    expect((await json(`/api/sessions/${sessionId}/media`)).body.media.map((m: Json) => m.id)).not.toContain(late.body.message.id);
    expect((await api(`/api/sessions/${sessionId}/media/${late.body.message.id}`)).status).toBe(404);
    expect((await json(`/api/sessions/${sessionId}/media`, { headers: { Cookie: cookie } })).body.media.map((m: Json) => m.id)).toContain(late.body.message.id);
    // Fin de la sortie : tout devient visible ; une photo envoyée après coup est placée sur la trace archivée.
    await json(`/api/device/sessions/${sessionId}/stop`, { method: 'POST', headers: DEVICE });
    expect((await json(`/api/sessions/${sessionId}/media`)).body.media.map((m: Json) => m.id)).toContain(late.body.message.id);
    const after = await upload(sessionId, fakeJpeg(640, 480), 'apres.jpg', { t: String(pts[100].t) });
    expect(after.status).toBe(201);
    expect(after.body.message.media.lat).toBeCloseTo(pts[100].lat, 4);
    const inZone = await upload(sessionId, fakeJpeg(640, 480), 'apres-maison.jpg', { t: String(pts[5].t) });
    expect(inZone.body.message.media.lat).toBeUndefined();

    // Suppression du parcours : sorties et fichiers effacés.
    await json('/api/admin/settings', { method: 'PUT', headers: A, json: { broadcastDelayMin: 0, privacyZones: [] } });
    expect((await json(`/api/admin/routes/${route.id}`, { method: 'DELETE', headers: A })).status).toBe(200);
    expect(await (env as any).BUCKET.get(`sessions/${sessionId}/media/${photo.body.message.id}.jpg`)).toBeNull();
    expect((await json(`/api/admin/athletes/${other.id}`, { method: 'DELETE', headers: A })).status).toBe(200);
  });
});
