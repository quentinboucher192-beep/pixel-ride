import { LiveEngine } from './engine';
import type { Checkpoint, ControlEvent, EngineSettings, LiveStats, RouteProfile, Segment, TrackPoint } from './types';

export interface TimelineFrame {
  t: number;
  stats: LiveStats;
  /** Nombre de points de la trace jusqu'à cet instant. */
  count: number;
}

/**
 * Construit une chronologie de statistiques (une image au plus toutes les stepMs) en rejouant
 * la trace et les commandes dans le moteur partagé. Sert au rembobinage et aux replays.
 */
export class TimelineBuilder {
  readonly frames: TimelineFrame[] = [];
  private engine: LiveEngine;
  private count = 0;
  private lastFrameT = -Infinity;
  private pendingControls: ControlEvent[] = [];

  constructor(
    profile: RouteProfile,
    checkpoints: Checkpoint[],
    segments: Segment[],
    settings: Partial<EngineSettings>,
    private readonly stepMs = 5000,
  ) {
    this.engine = new LiveEngine(profile, checkpoints, segments, settings);
  }

  addControls(controls: ControlEvent[]) {
    this.pendingControls.push(...controls);
    this.pendingControls.sort((a, b) => a.t - b.t);
  }

  private flushControls(upTo: number) {
    while (this.pendingControls.length && this.pendingControls[0].t <= upTo) {
      const c = this.pendingControls.shift()!;
      if (this.engine.hasData) this.engine.control(c.t, c.action);
      this.record(true);
    }
  }

  private record(force: boolean) {
    const st = this.engine.stats();
    if (!st) return;
    if (!force && st.t - this.lastFrameT < this.stepMs) return;
    const frame = { t: st.t, stats: st, count: this.count };
    const last = this.frames[this.frames.length - 1];
    if (last && last.t === frame.t) this.frames[this.frames.length - 1] = frame;
    else this.frames.push(frame);
    this.lastFrameT = st.t;
  }

  push(points: TrackPoint[]) {
    for (const p of points) {
      this.flushControls(p.t);
      const before = this.engine.lastPoint?.t ?? -Infinity;
      if (p.t <= before) continue;
      const ev = this.engine.push(p);
      this.count++;
      this.record(ev.length > 0 || this.count === 1);
    }
  }

  /** Force une image pour le dernier état (fin de trace). */
  finish(upTo = Infinity) {
    this.flushControls(upTo);
    this.record(true);
  }

  get lastT(): number {
    return this.frames.length ? this.frames[this.frames.length - 1].t : 0;
  }

  /** Image la plus récente à l'instant t (ou null avant le départ). */
  at(t: number): TimelineFrame | null {
    const f = this.frames;
    if (!f.length || t < f[0].t) return null;
    let lo = 0;
    let hi = f.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (f[mid].t <= t) lo = mid;
      else hi = mid - 1;
    }
    return f[lo];
  }
}
