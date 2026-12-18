// Petits sons 8 bits générés en WebAudio (aucun fichier). Coupés par défaut.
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
  clear: () =>
    seq([
      [N(3), 0.1], [N(7), 0.1], [N(10), 0.1], [N(15), 0.2], [0, 0.06],
      [N(12), 0.1], [N(15), 0.3],
    ]),
  /** Débloque l'audio après un geste de l'utilisateur. */
  unlock: () => {
    audio();
  },
};
