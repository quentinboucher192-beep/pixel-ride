// Préférences locales du spectateur.

export interface Prefs {
  sound: boolean;
  /** Musique de fond chiptune (coupée par défaut). */
  music: boolean;
  crt: boolean;
  view: 'retro' | 'map';
  layer: 'osm' | 'cyclosm' | 'topo';
  retroMap: boolean;
  /** Flèches de vent sur la carte (affichées par défaut). */
  wind: boolean;
  pseudo: string;
}

const KEY = 'pixelride.prefs';
const DEFAULTS: Prefs = { sound: false, music: false, crt: true, view: 'retro', layer: 'cyclosm', retroMap: false, wind: true, pseudo: '' };

let current: Prefs = load();
const listeners = new Set<() => void>();

function load(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Prefs>) };
  } catch {
    /* ignoré */
  }
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  return { ...DEFAULTS, crt: !reduced };
}

export function prefs(): Prefs {
  return current;
}

export function setPrefs(patch: Partial<Prefs>) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    /* ignoré */
  }
  applyCrt();
  listeners.forEach((l) => l());
}

export function onPrefs(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function applyCrt() {
  document.body.classList.toggle('crt', current.crt);
}
