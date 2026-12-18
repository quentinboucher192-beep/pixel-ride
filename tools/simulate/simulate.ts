#!/usr/bin/env -S npx tsx
// Faux appareil : rejoue un parcours vers l'API comme le ferait l'APK, pour tester le direct sans pédaler.
//
//   npm run simulate -- --url http://127.0.0.1:8787 --token <DEVICE_TOKEN> --route <id|slug> [options]
//
// Options :
//   --speed 25            vitesse moyenne sur le plat (km/h), plus lente en montée
//   --factor 10           accélération du temps (×1 à ×100)
//   --batch 5             envoi d'un lot toutes les N secondes (temps réel)
//   --pause 5:120         arrêt automatique (immobile) au km 5 pendant 120 s
//   --manual-pause 8:60   PAUSE / REPRENDRE manuels (boutons de l'appli) au km 8 pendant 60 s
//   --outage 12:120       coupure réseau de 120 s au km 12, puis rattrapage des points en attente
//   --offroute 15:300     sortie du parcours au km 15 (écart de 300 m sur ~600 m)
//   --gpx fichier.gpx     suit ce GPX (au lieu du tracé du parcours) — le parcours sert pour le direct
//   --from 0 --to 20      portion du parcours à rouler (km)
//   --reply               répond « Merci ! » à chaque message reçu
//   --no-stop             ne termine pas la sortie à la fin
// Variables d'environnement acceptées : PIXEL_RIDE_URL, DEVICE_TOKEN.
import {
  buildProfile,
  decodeProfile,
  destination,
  parseGpx,
  profileAt,
  routeHeadingAt,
  type ChatMessage,
  type CompactProfile,
  type RouteProfile,
  type TrackPoint,
} from '@pixel-ride/shared';
import { readFileSync } from 'node:fs';

interface Args {
  url: string;
  token: string;
  route: string;
  speed: number;
  factor: number;
  batch: number;
  pauses: [number, number][];
  manualPauses: [number, number][];
  outages: [number, number][];
  offroutes: [number, number][];
  gpx?: string;
  from: number;
  to: number;
  reply: boolean;
  stop: boolean;
}

function parseArgs(argv: string[]): Args {
  const a: Args = {
    url: process.env.PIXEL_RIDE_URL ?? 'http://127.0.0.1:8787',
    token: process.env.DEVICE_TOKEN ?? '',
    route: '',
    speed: 25,
    factor: 10,
    batch: 5,
    pauses: [],
    manualPauses: [],
    outages: [],
    offroutes: [],
    from: 0,
    to: Infinity,
    reply: false,
    stop: true,
  };
  const pair = (v: string): [number, number] => {
    const [x, y] = v.split(':').map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`Valeur attendue « km:nombre », reçu « ${v} »`);
    return [x, y];
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const v = () => {
      const x = argv[++i];
      if (x === undefined) throw new Error(`Valeur manquante pour ${k}`);
      return x;
    };
    switch (k) {
      case '--url': a.url = v(); break;
      case '--token': a.token = v(); break;
      case '--route': a.route = v(); break;
      case '--speed': a.speed = Number(v()); break;
      case '--factor': a.factor = Math.max(1, Math.min(100, Number(v()))); break;
      case '--batch': a.batch = Math.max(1, Number(v())); break;
      case '--pause': a.pauses.push(pair(v())); break;
      case '--manual-pause': a.manualPauses.push(pair(v())); break;
      case '--outage': a.outages.push(pair(v())); break;
      case '--offroute': a.offroutes.push(pair(v())); break;
      case '--gpx': a.gpx = v(); break;
      case '--from': a.from = Number(v()); break;
      case '--to': a.to = Number(v()); break;
      case '--reply': a.reply = true; break;
      case '--no-stop': a.stop = false; break;
      case '--help':
      case '-h':
        console.log(readFileSync(new URL(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
        process.exit(0);
        break;
      default:
        throw new Error(`Option inconnue : ${k}`);
    }
  }
  if (!a.token) throw new Error('Jeton d’appareil manquant (--token ou DEVICE_TOKEN).');
  return a;
}

class Api {
  constructor(private base: string, private token: string) {}
  async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await fetch(`${this.base.replace(/\/$/, '')}/api/device${path}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${String(data.error ?? '')}`);
    return data as T;
  }
}

/** Facteur de vitesse selon la pente (lent en montée, rapide en descente). */
function gradeFactor(g: number): number {
  if (g > 0) return Math.max(0.3, 1 - g * 0.075);
  return Math.min(1.7, 1 - g * 0.05);
}

interface Planned {
  t: number;
  p: TrackPoint;
  distM: number;
}

/** Construit la sortie simulée : 1 point par seconde, avec pauses et sortie de parcours. */
function plan(args: Args, follow: RouteProfile, t0: number): { points: Planned[]; manual: { t: number; action: 'pause' | 'resume' }[] } {
  const points: Planned[] = [];
  const manual: { t: number; action: 'pause' | 'resume' }[] = [];
  const startM = Math.max(0, args.from * 1000);
  const endM = Math.min(follow.totalDist, args.to * 1000);
  let d = startM;
  let t = t0;
  let bat = 96;
  const pauses = [...args.pauses].map(([km, s]) => ({ at: km * 1000, s, done: false }));
  const manualPauses = [...args.manualPauses].map(([km, s]) => ({ at: km * 1000, s, done: false }));
  const noise = () => (Math.random() - 0.5) * 6;
  const emit = (dist: number, spdMs: number) => {
    const at = profileAt(follow, dist);
    let lat = at.lat;
    let lon = at.lon;
    for (const [km, m] of args.offroutes) {
      const c = km * 1000;
      const half = 300;
      const k = 1 - Math.abs(dist - c) / half;
      if (k > 0) {
        const off = destination(lat, lon, routeHeadingAt(follow, dist) + 90, m * Math.min(1, k * 1.6));
        lat = off.lat;
        lon = off.lon;
      }
    }
    const n = destination(lat, lon, Math.random() * 360, Math.abs(noise()));
    bat = Math.max(5, bat - 0.0015);
    points.push({
      t,
      distM: dist,
      p: {
        t,
        lat: Math.round(n.lat * 1e6) / 1e6,
        lon: Math.round(n.lon * 1e6) / 1e6,
        ele: Math.round((at.ele + noise() * 0.5) * 10) / 10,
        spd: Math.round(spdMs * 100) / 100,
        acc: 4 + Math.round(Math.random() * 4),
        brg: Math.round(routeHeadingAt(follow, dist)),
        bat: Math.round(bat),
      },
    });
  };
  while (d < endM) {
    for (const p of pauses) {
      if (!p.done && d >= p.at) {
        p.done = true;
        for (let i = 0; i < p.s; i++) {
          emit(d, 0);
          t += 1000;
        }
      }
    }
    for (const p of manualPauses) {
      if (!p.done && d >= p.at) {
        p.done = true;
        manual.push({ t, action: 'pause' });
        t += p.s * 1000;
        manual.push({ t, action: 'resume' });
      }
    }
    const g = profileAt(follow, d).grade;
    const v = Math.max(1.5, (args.speed / 3.6) * gradeFactor(g) * (0.92 + Math.random() * 0.16));
    emit(d, v);
    d += v;
    t += 1000;
  }
  emit(endM, 0);
  return { points, manual };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const api = new Api(args.url, args.token);
  await api.call('GET', '/ping');
  const { routes } = await api.call<{ routes: { id: string; slug: string; name: string }[] }>('GET', '/routes');
  if (!routes.length) throw new Error('Aucun parcours sur le serveur : importez un GPX dans /admin.');
  const route = routes.find((r) => r.id === args.route || r.slug === args.route) ?? (args.route ? undefined : routes[0]);
  if (!route) throw new Error(`Parcours « ${args.route} » introuvable. Disponibles : ${routes.map((r) => r.slug).join(', ')}`);
  const detail = await api.call<{ profile: CompactProfile }>('GET', `/routes/${route.id}`);
  const routeProfile = decodeProfile(detail.profile);
  const follow = args.gpx ? buildProfile(parseGpx(readFileSync(args.gpx, 'utf8')).points) : routeProfile;

  // La chronologie simulée se termine « maintenant » : aucun horodatage n'est dans le futur.
  const { points, manual } = plan(args, follow, 0);
  const simDuration = points.length ? points[points.length - 1].t : 0;
  const realDuration = simDuration / args.factor;
  const t0 = Date.now() - simDuration + realDuration;
  for (const x of points) {
    x.t += t0;
    x.p.t += t0;
  }
  for (const m of manual) m.t += t0;
  const simEnd = points[points.length - 1].t;
  console.log(`▶ ${route.name} : ${points.length} points, ${(simDuration / 60000).toFixed(0)} min simulées en ${(realDuration / 60000).toFixed(1)} min (×${args.factor}).`);

  const created = await api.call<{ session: { id: string }; shareUrl: string }>('POST', '/sessions', { routeId: route.id });
  const sessionId = created.session.id;
  console.log(`● Direct ouvert : ${created.shareUrl}`);

  const outages = args.outages.map(([km, s]) => {
    const p = points.find((x) => x.distM >= km * 1000);
    return { from: p?.t ?? Infinity, to: (p?.t ?? Infinity) + s * 1000 };
  });
  const startReal = Date.now();
  const simNow = () => t0 + (Date.now() - startReal) * args.factor;
  let sent = 0;
  let manualIdx = 0;
  const seen = new Set<string>();
  const handleMessages = async (messages: ChatMessage[] | undefined) => {
    for (const m of messages ?? []) {
      if (seen.has(m.id) || m.fromRider) continue;
      seen.add(m.id);
      console.log(`✉ ${m.author} : ${m.text}`);
      await api.call('POST', `/messages/${m.id}/ack`).catch((e) => console.warn(`  accusé de réception impossible : ${(e as Error).message}`));
      if (args.reply) await api.call('POST', `/sessions/${sessionId}/messages`, { text: 'Merci !' }).catch(() => undefined);
    }
  };

  while (sent < points.length || manualIdx < manual.length) {
    const now = Math.min(simNow(), simEnd + 1);
    const offline = outages.some((o) => now >= o.from && now < o.to);
    while (manualIdx < manual.length && manual[manualIdx].t <= now && !offline) {
      // Les points antérieurs partent d'abord, pour garder l'ordre chronologique.
      const before: TrackPoint[] = [];
      while (sent < points.length && points[sent].t <= manual[manualIdx].t) before.push(points[sent++].p);
      if (before.length) await api.call('POST', `/sessions/${sessionId}/points`, { points: before });
      const c = manual[manualIdx++];
      await api.call('POST', `/sessions/${sessionId}/${c.action}`, { t: c.t });
      console.log(c.action === 'pause' ? '❚❚ pause manuelle' : '▶ reprise');
    }
    if (!offline) {
      const batch: TrackPoint[] = [];
      while (sent < points.length && points[sent].t <= now && batch.length < 1000) batch.push(points[sent++].p);
      if (batch.length) {
        try {
          const res = await api.call<{ accepted: number; rejected: number; stats: { distDoneM: number; speedKmh: number } | null; messages?: ChatMessage[] }>(
            'POST',
            `/sessions/${sessionId}/points`,
            { points: batch },
          );
          const st = res.stats;
          console.log(
            `↑ ${batch.length} points (acceptés ${res.accepted}, rejetés ${res.rejected})${st ? ` — ${(st.distDoneM / 1000).toFixed(2)} km, ${st.speedKmh} km/h` : ''}`,
          );
          await handleMessages(res.messages);
        } catch (e) {
          console.warn(`✗ envoi raté (${(e as Error).message}), nouvel essai au prochain lot`);
          sent -= batch.length;
        }
      }
    } else if (Math.floor(Date.now() / 1000) % 10 === 0) console.log('… coupure réseau simulée, points en attente');
    if (sent >= points.length && manualIdx >= manual.length) break;
    await sleep(args.batch * 1000);
  }

  if (args.stop) {
    const res = await api.call<{ status: string }>('POST', `/sessions/${sessionId}/stop`);
    console.log(`■ Sortie terminée (${res.status}).`);
  } else console.log('■ Fin de la simulation, sortie laissée ouverte (--no-stop).');
}

main().catch((e) => {
  console.error(`Erreur : ${(e as Error).message}`);
  process.exit(1);
});
