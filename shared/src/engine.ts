import { bearing, haversine } from './geo';
import { RouteMatcher } from './matcher';
import { profileAt, routeHeadingAt } from './profile';
import {
  DEFAULT_ENGINE_SETTINGS,
  type Checkpoint,
  type CheckpointPass,
  type ControlAction,
  type EngineEvent,
  type EngineSettings,
  type LiveStats,
  type RouteProfile,
  type Segment,
  type SegmentResult,
  type TrackPoint,
} from './types';

type SegState = 'todo' | 'active' | 'done';

/**
 * Moteur de statistiques du direct. Déterministe : alimenté avec les mêmes points et commandes,
 * il donne les mêmes résultats côté serveur (Durable Object) et côté navigateur (rembobinage).
 */
export class LiveEngine {
  readonly settings: EngineSettings;
  private readonly matcher: RouteMatcher;
  private readonly cps: Checkpoint[];
  private readonly segs: Segment[];

  private first: TrackPoint | null = null;
  private last: TrackPoint | null = null;
  private now = 0;
  private distDone = 0;
  private distOnRoute = 0;
  private offset = 0;
  private speedWindow: { t: number; v: number }[] = [];
  private speed = 0;
  private maxSpeed = 0;
  private paused = false;
  private manual = false;
  private pauseStart = 0;
  private pauseTotalMs = 0;
  private pauseCount = 0;
  private lowSince: number | null = null;
  private resumeAt = 0;
  private offRoute = false;
  private offSince: number | null = null;
  private nextCp = 0;
  private segState: SegState[];
  private segStartT: number[];
  private eleHist: { d: number; e: number }[] = [];
  private heading: number | null = null;
  private battery: number | null = null;
  private lastEle: number | null = null;
  private arrived = false;
  readonly passes: CheckpointPass[] = [];
  readonly results: SegmentResult[] = [];

  constructor(
    readonly profile: RouteProfile,
    checkpoints: Checkpoint[] = [],
    segments: Segment[] = [],
    settings: Partial<EngineSettings> = {},
  ) {
    this.settings = { ...DEFAULT_ENGINE_SETTINGS, ...settings };
    this.matcher = new RouteMatcher(profile);
    this.cps = [...checkpoints].sort((a, b) => a.distM - b.distM);
    this.segs = [...segments].sort((a, b) => a.startM - b.startM);
    this.segState = this.segs.map(() => 'todo');
    this.segStartT = this.segs.map(() => 0);
  }

  get hasData(): boolean {
    return this.first !== null;
  }

  get lastPoint(): TrackPoint | null {
    return this.last;
  }

  get currentTime(): number {
    return this.now;
  }

  get isManualPause(): boolean {
    return this.manual;
  }

  get distanceDone(): number {
    return this.distDone;
  }

  push(p: TrackPoint): EngineEvent[] {
    const ev: EngineEvent[] = [];
    if (!this.first || !this.last) {
      this.first = p;
      this.last = p;
      this.now = p.t;
      this.battery = p.bat ?? null;
      this.lastEle = p.ele ?? null;
      const m = this.matcher.match(p.lat, p.lon, null);
      this.distOnRoute = m.dist;
      this.offset = m.offset;
      // Départ en cours de parcours : on saute ce qui est déjà derrière.
      while (this.nextCp < this.cps.length && this.cps[this.nextCp].distM < this.distOnRoute - 500) this.nextCp++;
      this.segs.forEach((s, k) => {
        if (s.endM <= this.distOnRoute || this.distOnRoute > s.startM + 100) this.segState[k] = 'done';
      });
      this.heading = this.offset <= this.settings.offRouteM ? routeHeadingAt(this.profile, this.distOnRoute) : p.brg ?? null;
      this.progressEvents(p.t, ev);
      return ev;
    }
    const last = this.last;
    if (p.t <= last.t) return ev;
    const afterManual = last.t < this.resumeAt;
    const fromT = afterManual ? this.resumeAt : last.t;
    const dt = Math.max(0.001, (p.t - fromT) / 1000);
    const d = haversine(last.lat, last.lon, p.lat, p.lon);
    const vInst = p.spd != null && p.spd >= 0 ? p.spd : d / Math.max(0.001, (p.t - last.t) / 1000);
    const pauseSpeed = this.settings.pauseSpeedKmh / 3.6;

    if (this.manual) {
      // Pause manuelle : ni distance ni mouvement comptés.
    } else if (afterManual) {
      this.speedWindow = [{ t: p.t, v: vInst }];
      this.speed = vInst;
      this.lowSince = null;
    } else if (dt > 15) {
      // Trou dans les données : immobile ou en mouvement selon la vitesse moyenne sur le trou.
      const avg = d / dt;
      if (avg < pauseSpeed) {
        if (!this.paused) {
          this.paused = true;
          this.pauseStart = last.t;
          this.pauseCount++;
          ev.push({ type: 'pause', t: last.t, manual: false });
        }
      } else {
        if (this.paused) this.endPause(last.t, ev);
        this.distDone += d;
      }
      this.lowSince = null;
      this.speedWindow = [{ t: p.t, v: vInst }];
      this.speed = vInst;
    } else {
      this.speedWindow.push({ t: p.t, v: vInst });
      while (this.speedWindow.length > 1 && this.speedWindow[0].t < p.t - 5000) this.speedWindow.shift();
      let sum = 0;
      for (const s of this.speedWindow) sum += s.v;
      this.speed = sum / this.speedWindow.length;
      if (this.speed < pauseSpeed) {
        this.lowSince ??= last.t;
        if (!this.paused && p.t - this.lowSince >= this.settings.pauseDelayS * 1000) {
          this.paused = true;
          this.pauseStart = this.lowSince;
          this.pauseCount++;
          ev.push({ type: 'pause', t: this.lowSince, manual: false });
        }
      } else {
        this.lowSince = null;
        if (this.paused) this.endPause(last.t, ev);
      }
      if (!this.paused) this.distDone += d;
      if (this.speedWindow.length >= 3 && !this.paused) {
        this.maxSpeed = Math.max(this.maxSpeed, Math.min(this.speed, 120 / 3.6));
      }
    }

    this.last = p;
    this.now = Math.max(this.now, p.t);
    if (p.bat != null) this.battery = p.bat;
    if (p.ele != null) {
      this.lastEle = p.ele;
      this.eleHist.push({ d: this.distDone, e: p.ele });
      while (this.eleHist.length > 2 && this.eleHist[1].d < this.distDone - 400) this.eleHist.shift();
    }

    const m = this.matcher.match(p.lat, p.lon, this.distOnRoute);
    this.distOnRoute = m.dist;
    this.offset = m.offset;

    // Hors parcours.
    if (this.offset > this.settings.offRouteM) {
      this.offSince ??= p.t;
      if (!this.offRoute && p.t - this.offSince >= this.settings.offRouteDelayS * 1000) {
        this.offRoute = true;
        ev.push({ type: 'off_route', t: p.t, on: true, distM: Math.round(this.offset) });
      }
    } else {
      this.offSince = null;
      if (this.offRoute) {
        this.offRoute = false;
        ev.push({ type: 'off_route', t: p.t, on: false, distM: Math.round(this.offset) });
      }
    }

    if (this.offset <= this.settings.offRouteM) this.heading = routeHeadingAt(this.profile, this.distOnRoute);
    else if (p.brg != null) this.heading = p.brg;
    else if (d > 3) this.heading = bearing(last.lat, last.lon, p.lat, p.lon);

    this.progressEvents(p.t, ev);
    return ev;
  }

  private endPause(t: number, ev: EngineEvent[]) {
    const pauseMs = Math.max(0, t - this.pauseStart);
    this.pauseTotalMs += pauseMs;
    this.paused = false;
    ev.push({ type: 'resume', t, pauseS: Math.round(pauseMs / 1000) });
  }

  private progressEvents(t: number, ev: EngineEvent[]) {
    const onRoute = this.offset <= 100;
    while (this.nextCp < this.cps.length) {
      const cp = this.cps[this.nextCp];
      if (onRoute && this.distOnRoute >= cp.distM - this.settings.checkpointRadiusM) {
        const pass: CheckpointPass = {
          checkpointId: cp.id,
          name: cp.name,
          t,
          elapsedS: Math.round((t - (this.first?.t ?? t)) / 1000),
        };
        this.passes.push(pass);
        ev.push({ type: 'checkpoint', pass });
        this.nextCp++;
      } else break;
    }
    if (onRoute) {
      this.segs.forEach((s, k) => {
        if (this.segState[k] === 'todo') {
          if (this.distOnRoute >= s.startM && this.distOnRoute < s.endM) {
            this.segState[k] = 'active';
            this.segStartT[k] = t;
            ev.push({ type: 'segment_start', t, segmentId: s.id, name: s.name, kind: s.kind });
          } else if (this.distOnRoute >= s.endM) {
            this.segState[k] = 'done';
          }
        } else if (this.segState[k] === 'active' && this.distOnRoute >= s.endM) {
          this.segState[k] = 'done';
          const durationS = Math.max(1, Math.round((t - this.segStartT[k]) / 1000));
          const result: SegmentResult = {
            segmentId: s.id,
            name: s.name,
            kind: s.kind,
            startedAt: this.segStartT[k],
            endedAt: t,
            durationS,
            avgSpeedKmh: Math.round(((s.endM - s.startM) / durationS) * 3.6 * 10) / 10,
          };
          this.results.push(result);
          ev.push({ type: 'segment_end', result });
        }
      });
    }
    if (!this.arrived && onRoute && this.profile.totalDist - this.distOnRoute <= 50 && this.distDone > 100) {
      this.arrived = true;
      ev.push({ type: 'arrived', t });
    }
  }

  /** Pause ou reprise manuelle (commande de l'appli). */
  control(t: number, action: ControlAction): EngineEvent[] {
    const ev: EngineEvent[] = [];
    const at = Math.max(t, this.now);
    this.now = at;
    if (action === 'pause') {
      if (this.manual) return ev;
      this.manual = true;
      if (!this.paused) {
        this.paused = true;
        this.pauseStart = at;
        this.pauseCount++;
        ev.push({ type: 'pause', t: at, manual: true });
      }
    } else {
      if (!this.manual) return ev;
      this.manual = false;
      this.endPause(at, ev);
      this.resumeAt = at;
      this.lowSince = null;
      this.speedWindow = [];
      this.speed = 0;
    }
    return ev;
  }

  /** Avance l'horloge (sans point) : sert à faire durer une pause en cours. */
  tick(t: number) {
    if (t > this.now) this.now = t;
  }

  private gradeFromHistory(): number {
    const h = this.eleHist;
    if (h.length < 2) return 0;
    const lastH = h[h.length - 1];
    let ref = h[0];
    for (let i = h.length - 1; i >= 0; i--) {
      if (lastH.d - h[i].d >= 100) {
        ref = h[i];
        break;
      }
    }
    const dd = lastH.d - ref.d;
    if (dd < 30) return 0;
    return Math.max(-30, Math.min(30, ((lastH.e - ref.e) / dd) * 100));
  }

  stats(opts: { hidden?: boolean } = {}): LiveStats | null {
    if (!this.first || !this.last) return null;
    const now = this.now;
    const elapsedS = Math.max(0, (now - this.first.t) / 1000);
    const pauseMs = this.pauseTotalMs + (this.paused ? Math.max(0, now - this.pauseStart) : 0);
    const pauseS = pauseMs / 1000;
    const movingS = Math.max(0, elapsedS - pauseS);
    const avgMovingMs = movingS > 0 ? this.distDone / movingS : 0;
    const at = profileAt(this.profile, this.distOnRoute);
    const distRemainingM = Math.max(0, this.profile.totalDist - this.distOnRoute);
    const etaFor = (remaining: number) =>
      movingS >= 60 && avgMovingMs > 1 ? Math.round(now + (remaining / avgMovingMs) * 1000) : null;

    const cp = this.cps[this.nextCp];
    const nextCheckpoint = cp
      ? {
          id: cp.id,
          name: cp.name,
          kind: cp.kind,
          distM: Math.max(0, Math.round(cp.distM - this.distOnRoute)),
          gainM: Math.max(0, Math.round(profileAt(this.profile, cp.distM).cumGain - at.cumGain)),
          eta: etaFor(Math.max(0, cp.distM - this.distOnRoute)),
        }
      : null;

    let segment: LiveStats['segment'] = null;
    const k = this.segState.indexOf('active');
    if (k >= 0) {
      const s = this.segs[k];
      const len = Math.max(1, s.endM - s.startM);
      segment = {
        id: s.id,
        name: s.name,
        kind: s.kind,
        progress: Math.max(0, Math.min(1, (this.distOnRoute - s.startM) / len)),
        remainingM: Math.max(0, Math.round(s.endM - this.distOnRoute)),
        avgGrade: s.avgGrade,
        maxGrade: s.maxGrade,
        elapsedS: Math.round((now - this.segStartT[k]) / 1000),
      };
    }
    const hidden = !!opts.hidden;
    const r1 = (v: number) => Math.round(v * 10) / 10;
    return {
      t: now,
      startedAt: this.first.t,
      lat: hidden ? null : this.last.lat,
      lon: hidden ? null : this.last.lon,
      hidden,
      speedKmh: this.paused ? 0 : r1(this.speed * 3.6),
      maxSpeedKmh: r1(this.maxSpeed * 3.6),
      avgMovingKmh: r1(avgMovingMs * 3.6),
      avgTotalKmh: r1(elapsedS > 0 ? (this.distDone / elapsedS) * 3.6 : 0),
      elapsedS: Math.round(elapsedS),
      movingS: Math.round(movingS),
      pauseS: Math.round(pauseS),
      pauseCount: this.pauseCount,
      paused: this.paused,
      manualPause: this.manual,
      pauseCurrentS: this.paused ? Math.round((now - this.pauseStart) / 1000) : 0,
      distDoneM: Math.round(this.distDone),
      distOnRouteM: Math.round(this.distOnRoute),
      distRemainingM: Math.round(distRemainingM),
      progress: this.profile.totalDist > 0 ? Math.max(0, Math.min(1, this.distOnRoute / this.profile.totalDist)) : 0,
      gainDoneM: Math.round(at.cumGain),
      gainRemainingM: Math.max(0, Math.round(this.profile.totalGain - at.cumGain)),
      lossRemainingM: Math.max(0, Math.round(this.profile.totalLoss - at.cumLoss)),
      gradePct: r1(this.offRoute ? this.gradeFromHistory() : at.grade),
      eleM: this.offRoute ? (this.lastEle != null ? Math.round(this.lastEle) : null) : Math.round(at.ele),
      headingDeg: this.heading != null ? Math.round(this.heading) : null,
      offRoute: this.offRoute,
      offRouteM: Math.round(this.offset),
      nextCheckpoint,
      segment,
      eta: etaFor(distRemainingM),
      battery: this.battery,
      arrived: this.arrived,
    };
  }
}
