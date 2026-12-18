// Préférences locales du spectateur.

export interface Prefs {
  /** Sons 8 bits de l'interface et du direct (activés par défaut). */
  sound: boolean;
  /** Version du réglage des sons : les anciens visiteurs (sons coupés par défaut) passent à activé une fois. */
  soundV?: number;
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
const SOUND_V = 2;
const DEFAULTS: Prefs = { sound: true, soundV: SOUND_V, music: false, crt: true, view: 'retro', layer: 'cyclosm', retroMap: false, wind: true, pseudo: '' };

let current: Prefs = load();
const listeners = new Set<() => void>();

function load(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<Prefs>;
      // Les sons étaient coupés par défaut avant les sons d'interface : on les active une fois.
      if (parsed.soundV !== SOUND_V) Object.assign(parsed, { sound: true, soundV: SOUND_V });
      return { ...DEFAULTS, ...parsed };
    }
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
