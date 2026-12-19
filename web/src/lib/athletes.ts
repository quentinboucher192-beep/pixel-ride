// Personnes suivies : liste publique (nom, page, couleur, en direct ou non) et adresse de leur page.
import type { AthleteInfo } from '@pixel-ride/shared';
import { useEffect, useState } from 'preact/hooks';
import { api } from './api';

export interface PublicAthlete extends AthleteInfo {
  live: boolean;
}

export const personPath = (slug: string) => `/p/${encodeURIComponent(slug)}`;

/** Adresse de page d'une personne dans le chemin du site (/p/<slug>), sinon null. */
export function personSlug(path: string): string | null {
  return /^\/p\/([a-z0-9-]{1,40})\/?$/.exec(path)?.[1] ?? null;
}

/** Liste des personnes (une seule requête, gardée le temps de la page). */
let cache: Promise<PublicAthlete[]> | null = null;
export function loadAthletes(): Promise<PublicAthlete[]> {
  cache ??= api<{ athletes: PublicAthlete[] }>('/api/athletes', { noToken: true }).then(
    (r) => r.athletes,
    (e) => {
      cache = null;
      throw e;
    },
  );
  return cache;
}

export function useAthletes(): PublicAthlete[] | null {
  const [list, setList] = useState<PublicAthlete[] | null>(null);
  useEffect(() => {
    let alive = true;
    loadAthletes().then(
      (l) => alive && setList(l),
      () => alive && setList([]),
    );
    return () => {
      alive = false;
    };
  }, []);
  return list;
}
