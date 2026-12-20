// Lecteur commun au direct et aux replays : trace, chronologie recalculée côté client,
// WebSocket (direct), curseur de rembobinage et lecture accélérée.
import {
  LiveEngine,
  SPORT_INFO,
  TimelineBuilder,
  asSport,
  decodeProfile,
  decodeTrack,
  fmtChrono,
  planRide,
  type ChatMessage,
  type CheckpointPass,
  type Checkpoint,
  type CompactProfile,
  type CompactTrack,
  type ControlEvent,
  type EngineEvent,
  type LiveStats,
  type RouteProfile,
  type Segment,
  type SegmentKind,
  type SessionInfo,
  type SessionStatus,
  type SessionSummary,
  type Sport,
  type TrackPoint,
  type ViewerEvent,
  type Weather,
} from '@pixel-ride/shared';
import { api } from '../lib/api';
import { getLiveToken } from '../lib/token';
import { sfx } from '../lib/sound';

/** « Cycliste virtuel », « Traileur virtuel », « Randonneur virtuel ». */
export function virtualName(sport: Sport): string {
  return `${SPORT_INFO[sport].athlete.replace(/^Le /, '').replace(/^./, (c) => c.toUpperCase())} virtuel`;
}

export interface RouteInfo {
  id: string;
  slug: string;
  name: string;
  description: string;
  color: string;
  distanceM: number;
  gainM: number;
  lossM: number;
  minEle: number;
  maxEle: number;
  stars: number;
  bbox: [number, number, number, number];
  /** Sport du parcours (vélo si absent). */
  sport?: Sport;
}

interface SessionResponse {
  session: SessionInfo;
  summary: SessionSummary | null;
  route: RouteInfo;
  profile: CompactProfile;
  checkpoints: Checkpoint[];
  segments: Segment[];
  settings: { pauseSpeedKmh: number; pauseDelayS: number; riderName: string; massKg?: number };
}

interface TrackResponse {
  session: SessionInfo;
  track: CompactTrack;
  controls: ControlEvent[];
  weather: Weather[];
}

/** Vitesse de lecture du replay (et accélération de l'aperçu simulé). */
export type Speed = number;
export const SPEEDS: Speed[] = [1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1200];

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'cp' | 'warn' | 'msg' | 'raidard' | 'big';
}

/**
 * Annonce du début d'un segment. Avec un parcours découpé bout à bout, seuls les montées et les
 * boss sont annoncés : plats et descentes passent sans bruit (ils restent dans le récap).
 */
export function segmentStartAnnounce(kind: SegmentKind | undefined, name: string): { text: string; kind: Toast['kind']; sound?: () => void } | null {
  switch (kind) {
    case 'plat':
    case 'descente':
      return null;
    case 'boss':
      return { text: `BOSS : ${name} !`, kind: 'warn', sound: sfx.warn };
    case 'raidard':
      return { text: `RAIDARD ! ${name}`, kind: 'raidard', sound: sfx.raidard };
    case 'grosse_montee':
      return { text: `GROSSE MONTÉE : ${name}`, kind: 'big', sound: sfx.bigClimb };
    case 'montee':
      return { text: `MONTÉE : ${name}`, kind: 'info' };
    default:
      return { text: `SEGMENT : ${name}`, kind: 'info' };
  }
}

/** Fin d'un segment : temps des montées et des boss, rien pour les plats et les descentes. */
export function segmentEndAnnounce(kind: SegmentKind | undefined, name: string, durationS: number | null): string | null {
  if (kind === 'plat' || kind === 'descente') return null;
  return durationS != null ? `${name} bouclé en ${fmtChrono(durationS)}` : `${name} bouclé`;
}

export interface ViewState {
  /** Instant affiché (ms). */
  t: number;
  stats: LiveStats | null;
  /** Nombre de points de la trace visibles à cet instant. */
  count: number;
  /** Position affichée (null : inconnue ou masquée). */
  pos: { lat: number; lon: number } | null;
  weather: Weather | null;
}

export class Player {
  readonly session: SessionInfo;
  readonly route: RouteInfo;
  readonly profile: RouteProfile;
  readonly checkpoints: Checkpoint[];
  readonly segments: Segment[];
  readonly riderName: string;
  private readonly engineSettings: { sport: Sport; pauseSpeedKmh: number; pauseDelayS: number; massKg: number };
  /** Sport de la sortie (celui du parcours au départ). */
  readonly sport: Sport;
  /** Poids cycliste + vélo utilisé pour l'estimation des kcal. */
  readonly massKg: number;

  points: TrackPoint[] = [];
  controls: ControlEvent[] = [];
  weather: Weather[] = [];
  messages: ChatMessage[] = [];
  /** Photos et vidéos de la personne, dans l'ordre des prises de vue (carte, galerie, replay). */
  media: ChatMessage[] = [];
  passes: CheckpointPass[] = [];
  toasts: Toast[] = [];
  private timeline: TimelineBuilder;

  // Direct
  readonly isLive: boolean;
  status: SessionStatus;
  summary: SessionSummary | null;
  liveStats: LiveStats | null = null;
  liveReceivedAt = 0;
  /** Heure locale de réception des dernières statistiques (extrapolation du chrono). */
  statsClientAt = 0;
  viewers = 0;
  signalLost = false;
  lostSince: number | null = null;
  delayMin = 0;
  connected = false;
  private ws: WebSocket | null = null;
  private retry = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private catchingUp: Promise<void> | null = null;

  // Rembobinage / replay
  mode: 'live' | 'replay';
  cursor = 0;
  playing = false;
  dir: 1 | -1 = 1;
  speed: Speed = 10;
  private raf = 0;
  private lastFrame = 0;

  private listeners = new Set<() => void>();
  private toastId = 0;

  // Simulation (aucun échange avec le serveur : points générés et rejoués ici)
  readonly isSim: boolean;
  /** Vitesse du cycliste virtuel sur le plat (km/h) : celle du sport au départ. */
  simFlatKmh = 25;
  /** Aperçu ouvert par l'admin : il peut diffuser la simulation à tous. */
  canBroadcast = false;
  /** Horloge de la simulation en pause (le temps simulé ne s'écoule plus). */
  simHeld = false;
  private simAll: TrackPoint[] = [];
  private simIndex = 0;
  private simT = 0;
  private simEngine: LiveEngine | null = null;
  private simRaf = 0;
  private simLastFrame = 0;

  private constructor(data: SessionResponse, track: TrackResponse | null) {
    this.session = data.session;
    this.route = data.route;
    this.profile = decodeProfile(data.profile);
    this.checkpoints = [...data.checkpoints].sort((a, b) => a.distM - b.distM);
    this.segments = data.segments;
    this.sport = asSport(data.session.sport ?? data.route.sport);
    this.riderName = data.session.simFactor ? virtualName(this.sport) : data.settings.riderName;
    this.massKg = data.settings.massKg ?? 75;
    this.engineSettings = { sport: this.sport, pauseSpeedKmh: data.settings.pauseSpeedKmh, pauseDelayS: data.settings.pauseDelayS, massKg: this.massKg };
    this.simFlatKmh = SPORT_INFO[this.sport].simFlatKmh;
    this.status = data.session.status;
    this.summary = data.summary;
    this.passes = data.summary?.passes ?? [];
    this.isLive = this.status === 'live' || this.status === 'paused';
    this.isSim = track === null;
    this.mode = this.isLive ? 'live' : 'replay';
    this.timeline = this.newTimeline();
    if (track) this.addTrack(track);
    this.cursor = this.isLive ? this.endT : this.startT;
  }

  /** Direct simulé sur un parcours : cycliste virtuel, temps accéléré, rien n'est envoyé. */
  static async simulate(slug: string): Promise<Player> {
    const d = await api<{ route: RouteInfo; profile: CompactProfile; checkpoints: Checkpoint[]; segments: Segment[]; isAdmin?: boolean }>(
      `/api/routes/${encodeURIComponent(slug)}`,
    );
    const now = Date.now();
    const sport = asSport(d.route.sport);
    const session: SessionInfo = { id: 'simulation', routeId: d.route.id, routeSlug: d.route.slug, routeName: d.route.name, status: 'live', startedAt: now, endedAt: null, sport };
    const p = new Player(
      {
        session,
        summary: null,
        route: d.route,
        profile: d.profile,
        checkpoints: d.checkpoints,
        segments: d.segments,
        settings: { pauseSpeedKmh: 3, pauseDelayS: 20, riderName: virtualName(sport) },
      },
      null,
    );
    p.speed = 60;
    p.canBroadcast = !!d.isAdmin;
    p.startSim();
    return p;
  }

  /** (Re)lance la simulation depuis le départ, à la vitesse simFlatKmh. */
  startSim(flatKmh = this.simFlatKmh) {
    if (!this.isSim) return;
    cancelAnimationFrame(this.simRaf);
    cancelAnimationFrame(this.raf);
    this.simFlatKmh = flatKmh;
    const t0 = Date.now();
    this.simAll = planRide(this.profile, this.checkpoints, t0, { sport: this.sport, flatKmh, seed: t0 >>> 0 });
    this.simIndex = 0;
    this.simT = t0;
    this.simHeld = false;
    this.simEngine = new LiveEngine(this.profile, this.checkpoints, this.segments, this.engineSettings);
    this.points = [];
    this.passes = [];
    this.toasts = [];
    this.summary = null;
    this.liveStats = null;
    this.status = 'live';
    this.mode = 'live';
    this.playing = false;
    this.connected = true;
    this.timeline = this.newTimeline();
    this.feedSim();
    this.cursor = this.endT;
    sfx.start();
    this.simLastFrame = performance.now();
    this.simRaf = requestAnimationFrame(this.simTick);
    this.emit();
  }

  /** Suspend ou reprend l'écoulement du temps simulé. */
  toggleSimHold() {
    this.simHeld = !this.simHeld;
    this.emit();
  }

  private simTick = (now: number) => {
    if (this.closed || !this.stillLive) return;
    const dt = Math.min(250, now - this.simLastFrame);
    this.simLastFrame = now;
    if (!this.simHeld) {
      this.simT += dt * this.speed;
      this.feedSim();
      if (this.mode === 'live') this.cursor = this.endT;
      this.emit();
    }
    if (this.stillLive) this.simRaf = requestAnimationFrame(this.simTick);
  };

  /** « Reçoit » les points simulés jusqu'à l'horloge de la simulation. */
  private feedSim() {
    const engine = this.simEngine!;
    const batch: TrackPoint[] = [];
    while (this.simIndex < this.simAll.length && (this.simAll[this.simIndex].t <= this.simT || this.simIndex === 0)) {
      const p = this.simAll[this.simIndex++];
      batch.push(p);
      for (const ev of engine.push(p)) this.onSimEvent(ev);
    }
    if (!batch.length) return;
    this.addPoints(batch, true);
    this.timeline.finish(Infinity);
    this.liveStats = engine.stats();
    this.statsClientAt = Date.now();
    if (this.simIndex >= this.simAll.length) {
      const st = engine.stats();
      this.status = 'finished';
      this.summary = {
        distM: st?.distDoneM ?? 0,
        elapsedS: st?.elapsedS ?? 0,
        movingS: st?.movingS ?? 0,
        pauseS: st?.pauseS ?? 0,
        pauseCount: st?.pauseCount ?? 0,
        avgMovingKmh: st?.avgMovingKmh ?? 0,
        avgTotalKmh: st?.avgTotalKmh ?? 0,
        maxSpeedKmh: st?.maxSpeedKmh ?? 0,
        gainDoneM: st?.gainDoneM ?? 0,
        kcal: st?.kcal ?? 0,
        arrived: st?.arrived ?? false,
        passes: [...engine.passes],
        segments: [...engine.results],
        messagesCount: 0,
      };
      this.timeline.finish(this.endT);
      this.mode = 'replay';
      this.cursor = this.endT;
      this.toast('SIMULATION TERMINÉE', 'cp');
      sfx.clear();
    }
  }

  private onSimEvent(ev: EngineEvent) {
    switch (ev.type) {
      case 'checkpoint':
        this.passes.push(ev.pass);
        this.toast(`SAVE POINT : ${ev.pass.name}`, 'cp');
        sfx.checkpoint();
        break;
      case 'segment_start':
        this.announceStart(ev.kind, ev.name);
        break;
      case 'segment_end': {
        const text = segmentEndAnnounce(ev.result.kind, ev.result.name, ev.result.durationS);
        if (text) this.toast(text, 'info');
        break;
      }
      case 'pause':
        sfx.pause();
        break;
      case 'resume':
        sfx.resume();
        break;
      case 'off_route':
        this.toast(ev.on ? 'HORS PISTE !' : 'De retour sur le parcours', ev.on ? 'warn' : 'info');
        break;
      default:
        break;
    }
  }

  static async load(sessionId: string): Promise<Player> {
    const [data, track] = await Promise.all([
      api<SessionResponse>(`/api/sessions/${encodeURIComponent(sessionId)}`),
      api<TrackResponse>(`/api/sessions/${encodeURIComponent(sessionId)}/track`),
    ]);
    const p = new Player(data, track);
    if (p.isLive) p.connect();
    void p.loadMedia();
    return p;
  }

  /** Photos et vidéos déjà envoyées (une erreur n'empêche pas de suivre la sortie). */
  private async loadMedia() {
    try {
      const r = await api<{ media: ChatMessage[] }>(`/api/sessions/${encodeURIComponent(this.session.id)}/media`);
      for (const m of r.media) this.addMedia(m);
      this.emit();
    } catch {
      /* pas de photos */
    }
  }

  private addMedia(m: ChatMessage) {
    if (!m.media || this.media.some((x) => x.id === m.id)) return;
    this.media = [...this.media, m].sort((a, b) => a.media!.t - b.media!.t);
  }

  // ---------- abonnement ----------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  private emit() {
    this.listeners.forEach((l) => l());
  }

  destroy() {
    this.closed = true;
    cancelAnimationFrame(this.raf);
    cancelAnimationFrame(this.simRaf);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.ws?.close(1000);
    this.ws = null;
    this.listeners.clear();
  }

  // ---------- trace et chronologie ----------

  private newTimeline(): TimelineBuilder {
    return new TimelineBuilder(this.profile, this.checkpoints, this.segments, this.engineSettings, 5000);
  }

  private rebuildTimeline() {
    this.timeline = this.newTimeline();
    this.timeline.addControls(this.controls);
    this.timeline.push(this.points);
    this.timeline.finish(this.liveEdge);
  }

  private addTrack(track: TrackResponse) {
    this.controls = mergeControls(this.controls, track.controls);
    for (const w of track.weather) this.addWeather(w, false);
    this.timeline.addControls(track.controls);
    this.addPoints(decodeTrack(track.track), true);
    this.timeline.finish(this.liveEdge);
  }

  private addPoints(pts: TrackPoint[], silent = false) {
    if (!pts.length) return;
    const last = this.points.length ? this.points[this.points.length - 1].t : -Infinity;
    const fresh = pts.filter((p) => p.t > last);
    const older = pts.filter((p) => p.t < last && !this.hasPointAt(p.t));
    if (older.length) {
      // Point arrivé en retard (rattrapage) : on réinsère dans l'ordre et on recalcule.
      this.points = [...this.points, ...older, ...fresh].sort((a, b) => a.t - b.t);
      this.rebuildTimeline();
    } else if (fresh.length) {
      this.points.push(...fresh);
      this.timeline.push(fresh);
    }
    if (!silent) this.emit();
  }

  private hasPointAt(t: number): boolean {
    const i = lowerT(this.points, t);
    return i < this.points.length && this.points[i].t === t;
  }

  private addWeather(w: Weather, emit = true) {
    if (this.weather.some((x) => x.t === w.t)) return;
    this.weather.push(w);
    this.weather.sort((a, b) => a.t - b.t);
    if (emit) this.emit();
  }

  get startT(): number {
    return this.points[0]?.t ?? this.liveStats?.startedAt ?? this.session.startedAt;
  }

  /** Dernier instant connu (direct) ou fin de la trace (replay). */
  get endT(): number {
    const lastPoint = this.points.length ? this.points[this.points.length - 1].t : this.session.startedAt;
    const lastCtl = this.controls.length ? this.controls[this.controls.length - 1].t : 0;
    return Math.max(lastPoint, lastCtl, this.liveStats?.t ?? 0, this.startT);
  }

  /** Le direct est-il toujours en cours ? */
  get stillLive(): boolean {
    return this.isLive && (this.status === 'live' || this.status === 'paused');
  }

  private get liveEdge(): number {
    return this.isLive ? Infinity : this.endT;
  }

  // ---------- direct (WebSocket) ----------

  private wsUrl(): string {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const token = getLiveToken();
    const k = token ? `?k=${encodeURIComponent(token)}` : '';
    return `${proto}//${location.host}/api/live/${encodeURIComponent(this.session.id)}/ws${k}`;
  }

  private connect() {
    if (this.closed || this.status === 'finished' || this.status === 'aborted') return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.wsUrl());
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.retry = 0;
      this.connected = true;
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send('ping');
      }, 30_000);
      this.emit();
    };
    ws.onmessage = (e) => {
      if (typeof e.data !== 'string' || e.data === 'pong') return;
      try {
        this.onEvent(JSON.parse(e.data) as ViewerEvent);
      } catch {
        /* message illisible ignoré */
      }
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      this.connected = false;
      if (this.pingTimer) clearInterval(this.pingTimer);
      this.emit();
      this.scheduleReconnect();
    };
    ws.onerror = () => ws.close();
  }

  private scheduleReconnect() {
    if (this.closed || this.status === 'finished' || this.status === 'aborted') return;
    const delay = Math.min(30_000, 1000 * 2 ** this.retry) + Math.random() * 500;
    this.retry++;
    this.retryTimer = setTimeout(() => this.connect(), delay);
  }

  /** Récupère les points diffusés pendant une coupure. */
  private catchUp(): Promise<void> {
    if (this.catchingUp) return this.catchingUp;
    const from = this.points.length ? this.points[this.points.length - 1].t : 0;
    this.catchingUp = api<TrackResponse>(`/api/sessions/${encodeURIComponent(this.session.id)}/track?from=${from}`)
      .then((tr) => {
        const newControls = tr.controls.filter((c) => !this.controls.some((x) => x.t === c.t && x.action === c.action));
        if (newControls.length) {
          this.controls = mergeControls(this.controls, newControls);
          const lastPointT = this.points.length ? this.points[this.points.length - 1].t : 0;
          if (newControls.some((c) => c.t < lastPointT)) this.rebuildTimeline();
          else this.timeline.addControls(newControls);
        }
        for (const w of tr.weather) this.addWeather(w, false);
        this.addPoints(decodeTrack(tr.track), true);
        this.timeline.finish(this.liveEdge);
        this.emit();
      })
      .catch(() => {
        /* nouvel essai à la prochaine reconnexion */
      })
      .finally(() => {
        this.catchingUp = null;
      });
    return this.catchingUp;
  }

  private onEvent(ev: ViewerEvent) {
    switch (ev.type) {
      case 'snapshot': {
        this.liveStats = ev.stats;
        this.statsClientAt = Date.now();
        this.liveReceivedAt = ev.lastReceivedAt ?? 0;
        this.viewers = ev.viewers;
        this.signalLost = ev.signalLost;
        this.lostSince = ev.signalLost ? ev.lastReceivedAt : null;
        this.delayMin = ev.delayMin;
        this.status = ev.session.status;
        if (ev.weather) this.addWeather(ev.weather, false);
        this.messages = mergeMessages([], ev.messages);
        for (const m of ev.messages) this.addMedia(m);
        const last = this.points.length ? this.points[this.points.length - 1].t : 0;
        if (ev.lastT > last) void this.catchUp();
        break;
      }
      case 'point':
        this.addPoints(decodeTrack(ev.track), true);
        break;
      case 'stats':
        this.liveStats = ev.stats;
        this.statsClientAt = Date.now();
        this.viewers = ev.viewers;
        this.liveReceivedAt = ev.receivedAt;
        if (this.signalLost) {
          this.signalLost = false;
          this.lostSince = null;
        }
        break;
      case 'weather':
        this.addWeather(ev.weather, false);
        break;
      case 'checkpoint':
        if (!this.passes.some((p) => p.checkpointId === ev.pass.checkpointId)) this.passes.push(ev.pass);
        this.toast(`SAVE POINT : ${ev.pass.name}`, 'cp');
        sfx.checkpoint();
        break;
      case 'segment': {
        const seg = this.segments.find((s) => s.id === ev.segmentId);
        if (ev.event === 'start') this.announceStart(seg?.kind, ev.name);
        else if (ev.result) {
          const text = segmentEndAnnounce(ev.result.kind ?? seg?.kind, ev.name, ev.result.durationS);
          if (text) this.toast(text, 'info');
        }
        break;
      }
      case 'pause':
        sfx.pause();
        break;
      case 'resume':
        sfx.resume();
        break;
      case 'control': {
        const c: ControlEvent = { t: ev.t, action: ev.action };
        if (!this.controls.some((x) => x.t === c.t && x.action === c.action)) {
          this.controls = mergeControls(this.controls, [c]);
          const lastPointT = this.points.length ? this.points[this.points.length - 1].t : 0;
          if (c.t < lastPointT) this.rebuildTimeline();
          else {
            this.timeline.addControls([c]);
            this.timeline.finish(Infinity);
          }
        }
        break;
      }
      case 'off_route':
        if (ev.on) {
          this.toast('HORS PISTE !', 'warn');
          sfx.warn();
        } else this.toast('De retour sur le parcours', 'info');
        break;
      case 'signal_lost':
        this.signalLost = ev.lost;
        this.lostSince = ev.lost ? ev.since : null;
        if (!ev.lost) void this.catchUp();
        break;
      case 'message':
        this.messages = mergeMessages(this.messages, [ev.message]);
        if (ev.message.media) {
          this.addMedia(ev.message);
          const what = ev.message.media.kind === 'video' ? 'une vidéo' : 'une photo';
          this.toast(`📷 ${this.riderName} envoie ${what}${ev.message.text ? ` : ${ev.message.text}` : ''}`, 'msg');
        } else if (ev.message.fromRider) this.toast(`${this.riderName} : ${ev.message.text}`, 'msg');
        sfx.message();
        break;
      case 'message_delivered':
        this.messages = this.messages.map((m) => (m.id === ev.id ? { ...m, deliveredAt: ev.deliveredAt } : m));
        break;
      case 'message_hidden':
        this.messages = this.messages.filter((m) => m.id !== ev.id);
        this.media = this.media.filter((m) => m.id !== ev.id);
        break;
      case 'finished':
        this.status = ev.status;
        this.summary = ev.summary;
        this.passes = ev.summary.passes;
        sfx.clear();
        this.ws?.close(1000);
        break;
      default:
        break;
    }
    if (this.mode === 'live') this.cursor = this.endT;
    this.emit();
  }

  /** Ajoute un message envoyé par ce spectateur (sans attendre l'écho du serveur). */
  addOwnMessage(m: ChatMessage) {
    this.messages = mergeMessages(this.messages, [m]);
    this.emit();
  }

  private announceStart(kind: SegmentKind | undefined, name: string) {
    const a = segmentStartAnnounce(kind, name);
    if (!a) return;
    this.toast(a.text, a.kind);
    a.sound?.();
  }

  toast(text: string, kind: Toast['kind']) {
    const id = ++this.toastId;
    this.toasts = [...this.toasts.slice(-2), { id, text, kind }];
    setTimeout(() => {
      this.toasts = this.toasts.filter((x) => x.id !== id);
      this.emit();
    }, 5000);
  }

  // ---------- rembobinage ----------

  /** État affiché à l'instant du curseur (ou en direct). */
  view(): ViewState {
    if (this.mode === 'live' && this.liveStats) {
      const s = this.liveStats;
      const pos = s.lat != null && s.lon != null ? { lat: s.lat, lon: s.lon } : null;
      return { t: s.t, stats: s, count: this.points.length, pos, weather: this.weatherAt(s.t) };
    }
    const t = this.mode === 'live' ? this.endT : this.cursor;
    const frame = this.timeline.at(t);
    const count = upperT(this.points, t);
    const pos = this.positionAt(t, count);
    let stats = frame?.stats ?? null;
    if (stats && this.mode === 'replay') stats = { ...stats, lat: pos?.lat ?? null, lon: pos?.lon ?? null };
    return { t, stats, count, pos, weather: this.weatherAt(t) };
  }

  private positionAt(t: number, count: number): { lat: number; lon: number } | null {
    if (!count) return null;
    const a = this.points[count - 1];
    const b = this.points[count];
    if (!b || b.t - a.t > 30_000) return { lat: a.lat, lon: a.lon };
    const k = (t - a.t) / (b.t - a.t);
    return { lat: a.lat + (b.lat - a.lat) * k, lon: a.lon + (b.lon - a.lon) * k };
  }

  weatherAt(t: number): Weather | null {
    let w: Weather | null = null;
    for (const x of this.weather) {
      if (x.t <= t + 60_000) w = x;
      else break;
    }
    return w ?? this.weather[0] ?? null;
  }

  /** Checkpoints franchis à l'instant t. */
  passedIds(t: number, stats: LiveStats | null): Set<string> {
    const ids = new Set<string>();
    for (const p of this.passes) if (p.t <= t) ids.add(p.checkpointId);
    if (stats) {
      for (const cp of this.checkpoints) if (cp.distM <= stats.distOnRouteM + 30 && stats.distDoneM > 0) ids.add(cp.id);
    }
    return ids;
  }

  seek(t: number) {
    const clamped = Math.max(this.startT, Math.min(this.endT, t));
    if (this.stillLive && clamped >= this.endT - 1000) {
      this.goLive();
      return;
    }
    this.mode = 'replay';
    this.cursor = clamped;
    this.emit();
  }

  step(direction: 1 | -1) {
    const stepMs = Math.max(30_000, this.speed * 5000);
    const base = this.mode === 'live' ? this.endT : this.cursor;
    this.mode = 'replay';
    this.cursor = Math.max(this.startT, Math.min(this.endT, base + direction * stepMs));
    this.emit();
  }

  goLive() {
    if (!this.stillLive) return;
    this.mode = 'live';
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.cursor = this.endT;
    this.emit();
  }

  setSpeed(s: Speed) {
    this.speed = s;
    this.emit();
  }

  cycleSpeed() {
    const i = SPEEDS.indexOf(this.speed);
    this.setSpeed(SPEEDS[(i + 1) % SPEEDS.length]);
  }

  play(direction: 1 | -1 = 1) {
    if (this.mode === 'live') {
      // En plein direct : ▶ rejoue depuis le départ, ◀◀ rembobine depuis maintenant.
      this.mode = 'replay';
      this.cursor = direction === 1 ? this.startT : this.endT;
    }
    if (direction === 1 && this.cursor >= this.endT - 500) this.cursor = this.startT;
    this.dir = direction;
    this.playing = true;
    this.lastFrame = performance.now();
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.tick);
    this.emit();
  }

  pause() {
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.emit();
  }

  togglePlay() {
    if (this.playing) this.pause();
    else this.play(1);
  }

  private tick = (now: number) => {
    if (!this.playing) return;
    const dt = Math.min(250, now - this.lastFrame);
    this.lastFrame = now;
    this.cursor += dt * this.speed * this.dir;
    if (this.cursor >= this.endT) {
      this.cursor = this.endT;
      if (this.stillLive) {
        this.goLive();
        return;
      }
      this.playing = false;
    } else if (this.cursor <= this.startT) {
      this.cursor = this.startT;
      this.playing = false;
    }
    this.emit();
    if (this.playing) this.raf = requestAnimationFrame(this.tick);
  };
}

function mergeControls(a: ControlEvent[], b: ControlEvent[]): ControlEvent[] {
  const out = [...a];
  for (const c of b) if (!out.some((x) => x.t === c.t && x.action === c.action)) out.push(c);
  return out.sort((x, y) => x.t - y.t);
}

function mergeMessages(a: ChatMessage[], b: ChatMessage[]): ChatMessage[] {
  const map = new Map(a.map((m) => [m.id, m]));
  for (const m of b) map.set(m.id, { ...map.get(m.id), ...m });
  return [...map.values()].sort((x, y) => x.createdAt - y.createdAt).slice(-200);
}

/** Premier indice dont t ≥ valeur. */
function lowerT(points: TrackPoint[], t: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Nombre de points dont t ≤ valeur. */
function upperT(points: TrackPoint[], t: number): number {
  let lo = 0;
  let hi = points.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
