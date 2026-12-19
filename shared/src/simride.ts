// Cycliste virtuel du mode simulation : une sortie plausible sur un parcours (vitesse selon la
// pente, arrêts aux ravitos et aux sommets), déterministe pour une graine donnée. Rien n'est
// envoyé au serveur : le site rejoue ces points dans le même moteur que le vrai direct.
import { destination } from './geo';
import { profileAt, routeHeadingAt } from './profile';
import { SPORT_INFO, sportSpeedFactor, type Sport } from './sport';
import type { Checkpoint, RouteProfile, TrackPoint } from './types';

export interface SimRideOptions {
  /** Sport du parcours (vélo par défaut) : vitesse sur le plat et effet de la pente. */
  sport?: Sport;
  /** Vitesse sur le plat (km/h). */
  flatKmh?: number;
  /** Un point toutes les stepS secondes (temps simulé). */
  stepS?: number;
  /** Arrêt à chaque ravito (s). */
  ravitoStopS?: number;
  /** Pause photo à chaque sommet (s). */
  summitStopS?: number;
  seed?: number;
}

/** Facteur de vitesse selon la pente (%) : lent en montée, rapide en descente (comme le simulateur en ligne de commande). */
export function simSpeedFactor(grade: number, sport: Sport = 'bike'): number {
  return sportSpeedFactor(sport, grade);
}

/** Générateur pseudo-aléatoire reproductible (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Points d'une sortie simulée sur tout le parcours, à partir de l'instant t0 (ms). */
export function planRide(profile: RouteProfile, checkpoints: Checkpoint[], t0: number, opts: SimRideOptions = {}): TrackPoint[] {
  const sport = opts.sport ?? 'bike';
  const flat = Math.max(2, Math.min(60, opts.flatKmh ?? SPORT_INFO[sport].simFlatKmh)) / 3.6;
  const stepS = Math.max(1, opts.stepS ?? 2);
  const random = rng(opts.seed ?? 1);
  const stops = checkpoints
    .filter((c) => c.kind === 'ravito' || c.kind === 'sommet')
    .map((c) => ({ at: c.distM, s: c.kind === 'ravito' ? (opts.ravitoStopS ?? 300) : (opts.summitStopS ?? 60) }))
    .filter((s) => s.s > 0 && s.at > 50 && s.at < profile.totalDist - 50)
    .sort((a, b) => a.at - b.at);
  const out: TrackPoint[] = [];
  let bat = 96;
  let t = t0;
  let d = 0;
  let v = flat * simSpeedFactor(profileAt(profile, 0).grade, sport);
  const emit = (dist: number, speed: number) => {
    const at = profileAt(profile, dist);
    const heading = routeHeadingAt(profile, dist);
    // Imprécision du GPS : quelques mètres dans une direction quelconque.
    const n = destination(at.lat, at.lon, random() * 360, random() * 4);
    bat = Math.max(5, bat - 0.0008 * stepS);
    out.push({
      t,
      lat: Math.round(n.lat * 1e6) / 1e6,
      lon: Math.round(n.lon * 1e6) / 1e6,
      ele: Math.round((at.ele + (random() - 0.5)) * 10) / 10,
      spd: Math.round(speed * 100) / 100,
      acc: 4 + Math.round(random() * 4),
      brg: Math.round(heading),
      bat: Math.round(bat),
    });
  };
  let next = 0;
  while (d < profile.totalDist) {
    while (next < stops.length && stops[next].at <= d) {
      for (let s = 0; s < stops[next].s; s += stepS) {
        emit(d, 0);
        t += stepS * 1000;
      }
      v = flat * 0.4; // redémarrage
      next++;
    }
    emit(d, v);
    const target = Math.max(sport === 'bike' ? 1.5 : 0.6, flat * simSpeedFactor(profileAt(profile, d).grade, sport) * (0.92 + random() * 0.16));
    v += (target - v) * 0.35; // pas d'à-coups : la vitesse rejoint la cible en quelques secondes
    d = Math.min(profile.totalDist, d + v * stepS);
    t += stepS * 1000;
  }
  emit(profile.totalDist, 0);
  return out;
}
