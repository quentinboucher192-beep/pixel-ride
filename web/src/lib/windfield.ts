// Champs de vent réels (grilles Open-Meteo servies par le serveur), gardés en mémoire par heure.
import type { WindField } from '@pixel-ride/shared';
import { api } from './api';

const cache = new Map<string, Promise<WindField | null>>();

/** Charge un champ de vent ; null si le serveur n'en a pas (prévision indisponible). */
export function loadWindField(path: string): Promise<WindField | null> {
  let p = cache.get(path);
  if (!p) {
    p = api<WindField>(path)
      .then((f) => (Array.isArray(f.grids) && f.grids.length ? f : null))
      .catch(() => null);
    cache.set(path, p);
    // Échec : nouvel essai possible deux minutes plus tard.
    p.then((f) => {
      if (!f) setTimeout(() => cache.delete(path), 120_000);
    });
    if (cache.size > 60) cache.delete(cache.keys().next().value!);
  }
  return p;
}
