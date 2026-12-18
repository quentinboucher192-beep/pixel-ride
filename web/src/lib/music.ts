// Musique de fond chiptune, composée pour Que des watts et jouée en WebAudio (aucun fichier).
// Coupée par défaut ; le bouton MUSIQUE la lance ou la coupe, le choix est retenu.
// Les navigateurs n'autorisent le son qu'après un geste : si la musique était restée allumée,
// elle reprend au premier clic ou à la première touche.
import { onPrefs, prefs } from './prefs';

const BPM = 132;
const STEP_S = 60 / BPM / 4; // une double croche
const STEPS_PER_BAR = 16;

/** Une mesure : accord (basse) et ligne mélodique en doubles croches (« - » tenue, « . » silence). */
interface Bar {
  root: string;
  lead: string;
}

const SONG: Bar[] = [
  // A : la mineur, fa, do, sol
  { root: 'A2', lead: 'E5 - . A5 - . C6 - B5 - A5 - E5 - - -' },
  { root: 'F2', lead: 'F5 - . A5 - . C6 - D6 - C6 - A5 - - -' },
  { root: 'C3', lead: 'G5 - . C6 - . E6 - D6 - C6 - G5 - E5 -' },
  { root: 'G2', lead: 'D5 - G5 - B5 - D6 - - - B5 - G5 - - -' },
  // A' : même grille, la mélodie monte
  { root: 'A2', lead: 'E5 - A5 - C6 - E6 - D6 - C6 - B5 - A5 -' },
  { root: 'F2', lead: 'C6 - A5 - F5 - A5 - C6 - F6 - E6 - C6 -' },
  { root: 'C3', lead: 'E6 - - - D6 - C6 - G5 - - - E5 - G5 -' },
  { root: 'E2', lead: 'B5 - - - D6 - - - G#5 - - - B5 - - -' },
  // B : fa, sol, mi mineur, la mineur, puis montée vers mi
  { root: 'F2', lead: 'A5 - - - C6 - - - F6 - E6 - D6 - C6 -' },
  { root: 'G2', lead: 'B5 - - - D6 - - - G6 - F6 - E6 - D6 -' },
  { root: 'E2', lead: 'E6 - - - B5 - G5 - E5 - G5 - B5 - E6 -' },
  { root: 'A2', lead: 'C6 - - - - - - - A5 - - - - - . .' },
  { root: 'F2', lead: 'A5 - C6 - F6 - - - E6 - D6 - C6 - A5 -' },
  { root: 'G2', lead: 'B5 - D6 - G6 - - - F6 - E6 - D6 - B5 -' },
  { root: 'E2', lead: 'G#5 - B5 - E6 - - - D6 - B5 - G#5 - E5 -' },
  { root: 'E2', lead: 'B5 - - - - - - - . . . . E5 - G#5 -' },
];

const SEMITONE: Record<string, number> = { C: -9, 'C#': -8, D: -7, 'D#': -6, E: -5, F: -4, 'F#': -3, G: -2, 'G#': -1, A: 0, 'A#': 1, B: 2 };

function freq(name: string): number {
  const m = /^([A-G]#?)(\d)$/.exec(name);
  if (!m) throw new Error(`Note inconnue : ${name}`);
  return 440 * 2 ** ((SEMITONE[m[1]] + (Number(m[2]) - 4) * 12) / 12);
}

interface NoteEvent {
  freq: number;
  steps: number;
}

/** Notes de la mélodie, indexées par double croche depuis le début du morceau. */
const LEAD: (NoteEvent | null)[] = [];
for (const bar of SONG) {
  const tokens = bar.lead.split(/\s+/);
  if (tokens.length !== STEPS_PER_BAR) throw new Error(`Mesure de ${tokens.length} temps : ${bar.lead}`);
  const start = LEAD.length;
  tokens.forEach(() => LEAD.push(null));
  tokens.forEach((tok, i) => {
    if (tok === '-' || tok === '.') return;
    let len = 1;
    while (i + len < tokens.length && tokens[i + len] === '-') len++;
    LEAD[start + i] = { freq: freq(tok), steps: len };
  });
}
const TOTAL_STEPS = SONG.length * STEPS_PER_BAR;

class Chiptune {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private step = 0;
  private nextTime = 0;
  private waitingGesture = false;

  get playing(): boolean {
    return this.timer !== null;
  }

  /** Allume ou coupe selon la préférence (à appeler de préférence depuis un geste de l'utilisateur). */
  sync() {
    if (prefs().music && !document.hidden) this.start();
    else this.stop();
  }

  private start() {
    if (this.timer) return;
    let ctx: AudioContext;
    try {
      ctx = this.ctx ??= new AudioContext();
    } catch {
      return; // pas de WebAudio : le site reste muet
    }
    if (ctx.state === 'suspended') void ctx.resume();
    if (ctx.state !== 'running') {
      // Pas encore de geste : on attend le premier clic ou la première touche.
      this.waitForGesture();
      if (ctx.state === 'suspended') {
        void ctx.resume().then(() => {
          if (prefs().music && !this.timer && ctx.state === 'running') this.start();
        });
      }
      return;
    }
    if (!this.master) {
      this.master = ctx.createGain();
      this.master.connect(ctx.destination);
      const len = Math.floor(ctx.sampleRate * 0.25);
      this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
      const data = this.noise.getChannelData(0);
      let seed = 1234567;
      for (let i = 0; i < len; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        data[i] = (seed / 0x7fffffff) * 2 - 1;
      }
    }
    const now = ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setValueAtTime(0.0001, now);
    this.master.gain.exponentialRampToValueAtTime(0.5, now + 0.6);
    this.nextTime = now + 0.08;
    this.timer = setInterval(() => this.schedule(), 30);
    this.schedule();
  }

  private stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    const now = ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setValueAtTime(Math.max(0.0001, this.master.gain.value), now);
    this.master.gain.exponentialRampToValueAtTime(0.0001, now + 0.25);
  }

  private waitForGesture() {
    if (this.waitingGesture) return;
    this.waitingGesture = true;
    const go = () => {
      removeEventListener('pointerdown', go, true);
      removeEventListener('keydown', go, true);
      this.waitingGesture = false;
      if (prefs().music) {
        void this.ctx?.resume();
        this.sync();
      }
    };
    addEventListener('pointerdown', go, true);
    addEventListener('keydown', go, true);
  }

  /** Programme les notes des ~120 prochaines millisecondes. */
  private schedule() {
    const ctx = this.ctx;
    if (!ctx || !this.master) return;
    // Onglet resté longtemps en arrière-plan : on repart de maintenant plutôt que de rattraper.
    if (this.nextTime < ctx.currentTime - 0.2) this.nextTime = ctx.currentTime + 0.05;
    while (this.nextTime < ctx.currentTime + 0.12) {
      this.playStep(this.step, this.nextTime);
      this.nextTime += STEP_S;
      this.step = (this.step + 1) % TOTAL_STEPS;
    }
  }

  private playStep(step: number, t: number) {
    const inBar = step % STEPS_PER_BAR;
    const bar = SONG[Math.floor(step / STEPS_PER_BAR)];
    const lead = LEAD[step];
    if (lead) this.tone('square', lead.freq, t, lead.steps * STEP_S * 0.92, 0.045);
    // Basse en croches : fondamentale puis octave.
    if (inBar % 2 === 0) {
      const f = freq(bar.root) * (inBar % 4 === 2 ? 2 : 1);
      this.tone('triangle', f, t, STEP_S * 1.8, 0.16);
    }
    // Batterie : grosse caisse, caisse claire, charleston.
    if (inBar === 0 || inBar === 8 || (inBar === 10 && Math.floor(step / STEPS_PER_BAR) % 2 === 1)) this.kick(t);
    if (inBar === 4 || inBar === 12) this.hit(t, 1800, 0.12, 0.05);
    if (inBar % 4 === 2) this.hit(t, 7000, 0.035, 0.025);
  }

  private tone(type: OscillatorType, f: number, t: number, dur: number, vol: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f, t);
    g.gain.setValueAtTime(vol, t);
    g.gain.setValueAtTime(vol * 0.7, t + Math.min(0.05, dur / 2));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private kick(t: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    g.gain.setValueAtTime(0.22, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
    o.connect(g).connect(this.master!);
    o.start(t);
    o.stop(t + 0.16);
  }

  private hit(t: number, cutoff: number, dur: number, vol: number) {
    const ctx = this.ctx!;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const filter = ctx.createBiquadFilter();
    filter.type = 'highpass';
    filter.frequency.value = cutoff;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(filter).connect(g).connect(this.master!);
    src.start(t);
    src.stop(t + dur + 0.02);
  }
}

export const music = new Chiptune();

/** À appeler une fois au démarrage du site : suit la préférence et met en pause quand l'onglet est caché. */
export function initMusic() {
  onPrefs(() => music.sync());
  document.addEventListener('visibilitychange', () => music.sync());
  music.sync();
}
