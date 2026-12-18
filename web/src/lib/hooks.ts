import { useEffect, useReducer, useState } from 'preact/hooks';
import { adminFlag, onAdminFlag } from './admin';
import { onPrefs, prefs, type Prefs } from './prefs';

/** Abonnement à une source externe qui expose subscribe(fn) → désabonnement. */
export function useSubscribe(subscribe: (fn: () => void) => () => void) {
  const [, force] = useReducer((x: number) => x + 1, 0);
  useEffect(() => subscribe(() => force(undefined)), [subscribe]);
}

/** Le visiteur est-il connecté à l'administration ? */
export function useIsAdmin(): boolean {
  useSubscribe(onAdminFlag);
  return adminFlag();
}

export function usePrefs(): Prefs {
  useSubscribe(onPrefs);
  return prefs();
}

/** Re-rendu périodique (horloge des « il y a X s »). */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const fn = () => setMatch(m.matches);
    m.addEventListener('change', fn);
    return () => m.removeEventListener('change', fn);
  }, [query]);
  return match;
}
