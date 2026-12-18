// Petits sons 8 bits générés en WebAudio (aucun fichier), coupables avec le bouton SON.
import { prefs } from './prefs';

let ctx: AudioContext | null = null;

function audio(): AudioContext | null {
  if (!prefs().sound) return null;
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function seq(notes: [number, number][], type: OscillatorType = 'square', volume = 0.06) {
  const a = audio();
  if (!a) return;
  let t = a.currentTime + 0.02;
  for (const [freq, dur] of notes) {
    if (freq > 0) {
      const o = a.createOscillator();
      const g = a.createGain();
      o.type = type;
      o.frequency.value = freq;
      g.gain.setValueAtTime(volume, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur * 0.95);
      o.connect(g).connect(a.destination);
      o.start(t);
      o.stop(t + dur);
    }
    t += dur;
  }
}

const N = (semitonesFromA4: number) => 440 * Math.pow(2, semitonesFromA4 / 12);

export const sfx = {
  start: () => seq([[N(3), 0.08], [N(7), 0.08], [N(10), 0.12]]),
  checkpoint: () => seq([[N(3), 0.07], [N(7), 0.07], [N(10), 0.07], [N(15), 0.16]]),
  message: () => seq([[N(12), 0.06], [N(19), 0.09]], 'triangle', 0.08),
  pause: () => seq([[N(7), 0.1], [N(0), 0.14]]),
  resume: () => seq([[N(0), 0.08], [N(7), 0.12]]),
  warn: () => seq([[N(-2), 0.12], [0, 0.05], [N(-2), 0.12]], 'sawtooth', 0.04),
  /** Raidard : alarme courte qui monte, en dents de scie. */
  raidard: () => seq([[N(5), 0.06], [N(10), 0.06], [N(5), 0.06], [N(10), 0.06], [N(17), 0.16]], 'square', 0.05),
  /** Grosse montée : fanfare grave qui s'élève lentement. */
  bigClimb: () => seq([[N(-7), 0.14], [N(-2), 0.14], [N(2), 0.14], [N(5), 0.26]], 'square', 0.05),
  clear: () =>
    seq([
      [N(3), 0.1], [N(7), 0.1], [N(10), 0.1], [N(15), 0.2], [0, 0.06],
      [N(12), 0.1], [N(15), 0.3],
    ]),
  /** Débloque l'audio après un geste de l'utilisateur. */
  unlock: () => {
    audio();
  },
  /** Son d'interface (clic, bascule, validation…), plus discret que les sons du direct. */
  ui: (kind: UiSound) => {
    const now = performance.now();
    // Un même geste peut produire deux événements (clic puis changement) : un seul son.
    if (now - lastUi < 60) return;
    lastUi = now;
    const [notes, type, volume] = UI_SOUNDS[kind];
    seq(notes, type, volume);
  },
};

export type UiSound = 'click' | 'on' | 'off' | 'confirm' | 'back' | 'danger';

let lastUi = -Infinity;

const UI_SOUNDS: Record<UiSound, [[number, number][], OscillatorType, number]> = {
  // Curseur de menu : un seul bip bref.
  click: [[[N(15), 0.04]], 'square', 0.035],
  // Bascule : deux notes qui montent (activé) ou descendent (désactivé).
  on: [[[N(10), 0.045], [N(17), 0.07]], 'square', 0.035],
  off: [[[N(17), 0.045], [N(10), 0.07]], 'square', 0.035],
  // Validation (bouton vert, envoi d'un formulaire) : petit arpège.
  confirm: [[[N(10), 0.05], [N(14), 0.05], [N(17), 0.05], [N(22), 0.09]], 'square', 0.035],
  // Retour, fermer, annuler : deux notes qui retombent, plus douces.
  back: [[[N(8), 0.05], [N(1), 0.09]], 'triangle', 0.07],
  // Supprimer : grave et grinçant.
  danger: [[[N(-4), 0.07], [N(-9), 0.12]], 'sawtooth', 0.03],
};

const CLICKABLE =
  'button, a[href], [role=button], [role=tab], [role=menuitem], [role=option], [role=switch], summary, input[type=checkbox], input[type=radio]';

/** Quel son pour un clic sur cet élément ? `data-sfx` (sur lui ou un parent) l'impose ; « none » le coupe. */
export function uiSoundFor(el: Element): UiSound | null {
  const forced = el.closest('[data-sfx]')?.getAttribute('data-sfx');
  if (forced) return forced === 'none' ? null : (forced as UiSound);
  if (el.getAttribute('aria-disabled') === 'true') return null;
  // Case à cocher : l'état est déjà inversé quand le clic arrive.
  if (el instanceof HTMLInputElement) return el.checked ? 'on' : 'off';
  // Bouton bascule : l'état affiché est encore l'ancien.
  const pressed = el.getAttribute('aria-pressed') ?? el.getAttribute('aria-checked');
  if (pressed === 'true') return 'off';
  if (pressed === 'false') return 'on';
  if (el.classList.contains('danger')) return 'danger';
  const label = (el.getAttribute('aria-label') || el.textContent || '').trim().toUpperCase();
  if (/^(◀|✕|×|ANNULER|FERMER|RETOUR|NE PLUS)/.test(label)) return 'back';
  if (el.classList.contains('go') || (el instanceof HTMLButtonElement && el.type === 'submit' && el.form)) return 'confirm';
  return 'click';
}

let installed = false;

/** Sons sur tous les clics de l'interface (souris, toucher, Entrée ou Espace au clavier). */
export function installUiSounds() {
  if (installed) return;
  installed = true;
  // En capture : le son part avant que le bouton ne change d'état ou ne quitte la page.
  document.addEventListener(
    'click',
    (e) => {
      const el = (e.target as Element | null)?.closest?.(CLICKABLE);
      if (!el) return;
      const kind = uiSoundFor(el);
      if (kind) sfx.ui(kind);
    },
    true,
  );
  document.addEventListener(
    'change',
    (e) => {
      const el = e.target;
      if (el instanceof HTMLSelectElement || (el instanceof HTMLInputElement && el.type === 'range')) sfx.ui('click');
    },
    true,
  );
}
