import { lowerIndex, projectOnSegment } from './geo';
import type { RouteProfile } from './types';

export interface MatchResult {
  /** Distance le long du parcours (m). */
  dist: number;
  /** Écart au tracé (m). */
  offset: number;
  /** Indice du segment de profil retenu. */
  index: number;
}

/**
 * Projette des positions sur le parcours.
 * Recherche locale autour de la dernière distance connue (boucles, allers-retours qui se croisent),
 * puis recherche globale si la position est trop loin du tracé local.
 */
export class RouteMatcher {
  constructor(
    private readonly profile: RouteProfile,
    private readonly opts: { backM: number; aheadM: number; localMaxOffset: number; tieM: number } = {
      backM: 300,
      aheadM: 3000,
      localMaxOffset: 100,
      tieM: 25,
    },
  ) {}

  private scan(lat: number, lon: number, i0: number, i1: number): MatchResult {
    const { lat: la, lon: lo, dist } = this.profile;
    let best: MatchResult = { dist: dist[i0], offset: Infinity, index: i0 };
    for (let i = i0; i < i1; i++) {
      const { offset, frac } = projectOnSegment(lat, lon, la[i], lo[i], la[i + 1], lo[i + 1]);
      if (offset < best.offset) best = { dist: dist[i] + (dist[i + 1] - dist[i]) * frac, offset, index: i };
    }
    return best;
  }

  /** Recherche sur tout le parcours ; parmi les candidats quasi aussi proches, garde le plus proche de hint. */
  global(lat: number, lon: number, hint: number | null): MatchResult {
    const { lat: la, lon: lo, dist } = this.profile;
    const n = dist.length;
    const offsets = new Float64Array(n - 1);
    const fracs = new Float64Array(n - 1);
    let bestOffset = Infinity;
    for (let i = 0; i < n - 1; i++) {
      const { offset, frac } = projectOnSegment(lat, lon, la[i], lo[i], la[i + 1], lo[i + 1]);
      offsets[i] = offset;
      fracs[i] = frac;
      if (offset < bestOffset) bestOffset = offset;
    }
    const limit = bestOffset + this.opts.tieM;
    // Regroupe les segments consécutifs proches en « passages » ; un candidat par passage.
    let chosen: MatchResult | null = null;
    let chosenScore = Infinity;
    let i = 0;
    while (i < n - 1) {
      if (offsets[i] > limit) {
        i++;
        continue;
      }
      let bi = i;
      while (i < n - 1 && offsets[i] <= limit) {
        if (offsets[i] < offsets[bi]) bi = i;
        i++;
      }
      const d = dist[bi] + (dist[bi + 1] - dist[bi]) * fracs[bi];
      // Sans indice : le passage le plus tôt sur le parcours ; avec indice : le plus proche de l'indice.
      const score = hint === null ? d : Math.abs(d - hint);
      if (score < chosenScore) {
        chosenScore = score;
        chosen = { dist: d, offset: offsets[bi], index: bi };
      }
    }
    return chosen ?? { dist: 0, offset: Infinity, index: 0 };
  }

  match(lat: number, lon: number, hint: number | null): MatchResult {
    const { dist } = this.profile;
    if (dist.length < 2) return { dist: 0, offset: Infinity, index: 0 };
    if (hint === null) return this.global(lat, lon, null);
    const i0 = lowerIndex(dist, Math.max(0, hint - this.opts.backM));
    const i1 = Math.min(dist.length - 1, lowerIndex(dist, hint + this.opts.aheadM) + 1);
    const local = this.scan(lat, lon, i0, Math.max(i0 + 1, i1));
    if (local.offset <= this.opts.localMaxOffset) return local;
    const g = this.global(lat, lon, hint);
    return g.offset < local.offset ? g : local;
  }
}
