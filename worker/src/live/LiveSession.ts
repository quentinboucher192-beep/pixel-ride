import { DurableObject } from 'cloudflare:workers';
import {
  asSport,
  type Sport,
  DEFAULT_SETTINGS,
  encodeTrack,
  haversine,
  inPrivacyZone,
  isValidLatLon,
  LiveEngine,
  planRide,
  type ChatMessage,
  type MessageMedia,
  type Checkpoint,
  type ControlAction,
  type ControlEvent,
  type DeviceEvent,
  type EngineEvent,
  type LiveStats,
  type RouteProfile,
  type Segment,
  type SessionInfo,
  type SessionStatus,
  type SessionSummary,
  type Settings,
  type TrackPoint,
  type TrackResponse,
  type ViewerEvent,
  type Weather,
} from '@pixel-ride/shared';
import type { Env } from '../env';
import { getSession, loadProfile, recentMessages, undeliveredMessages } from '../lib/db';
import { POSITION_WINDOW_MS, positionAt, type TracePoint } from '../lib/media';
import { notifyRide } from '../lib/push';
import { fetchWeather } from '../lib/openmeteo';
import { runStravaJob, type StravaJob } from '../lib/strava';
import { newId } from '../lib/util';

export interface LiveMeta {
  id: string;
  routeId: string;
  routeSlug: string;
  routeName: string;
  profileKey: string;
  /** Sport du parcours au départ (absent des directs lancés avant son ajout : vélo). */
  sport?: Sport;
  startedAt: number;
  status: SessionStatus;
  /**
   * Direct simulé : le serveur génère lui-même les points d'un cycliste virtuel.
   * `strava` : choix fait au lancement (envoyer ou non l'activité), sinon les préférences.
   */
  sim?: { factor: number; flatKmh: number; seed: number; strava?: boolean };
}

export interface LiveConfig {
  settings: Settings;
  checkpoints: Checkpoint[];
  segments: Segment[];
}

/** Photo ou vidéo rangée, montrée aux spectateurs à visibleAt (différé de diffusion). */
interface PendingMedia {
  visibleAt: number;
  message: ChatMessage;
}

interface LiveState {
  lastT: number;
  lastControlT: number;
  /** Heure (serveur) de réception de la dernière commande. */
  lastControlRecv: number;
  releasedPointT: number;
  releasedCtlT: number;
  lastReceivedAt: number | null;
  /** Dernières statistiques publiées hors zone de confidentialité (base des stats masquées). */
  visibleStats?: LiveStats | null;
  signalLost: boolean;
  lastWeatherAt: number;
  lastWeatherDist: number;
  syncedPasses: number;
  syncedResults: number;
}

const DEFAULT_STATE: LiveState = {
  lastT: 0,
  lastControlT: 0,
  lastControlRecv: 0,
  releasedPointT: 0,
  releasedCtlT: 0,
  lastReceivedAt: null,
  signalLost: false,
  lastWeatherAt: 0,
  lastWeatherDist: -Infinity,
  syncedPasses: 0,
  syncedResults: 0,
};

export interface RpcError {
  error: string;
  status: 400 | 404 | 409 | 410;
}

export interface PointsResult {
  ack: number;
  accepted: number;
  rejected: number;
  stats: LiveStats | null;
  messages: ChatMessage[];
}

type PointRow = {
  t: number;
  lat: number;
  lon: number;
  ele: number | null;
  spd: number | null;
  acc: number | null;
  brg: number | null;
  bat: number | null;
  hidden: number;
  recv: number;
};

const ALARM_MS = 20_000;
const SIGNAL_LOST_MS = 60_000;
const WEATHER_MS = 5 * 60_000;
const WEATHER_DIST = 3000;
const AUTO_STOP_MS = 12 * 3600_000;
const MAX_SPEED_MS = 120 / 3.6;
/** Simulation : un lot de points toutes les 2 s (5 s à vitesse réelle), un point toutes les 4 s simulées. */
const SIM_TICK_MS = 2000;
const SIM_STEP_S = 4;

const NOT_LIVE: RpcError = { error: "Cette session n'est pas (ou plus) en direct.", status: 410 };

function rowToPoint(r: PointRow): TrackPoint {
  return { t: r.t, lat: r.lat, lon: r.lon, ele: r.ele, spd: r.spd, acc: r.acc, brg: r.brg, bat: r.bat };
}

/** Valide un point reçu de l'appareil (null si refusé). */
export function sanitizePoint(raw: unknown, now: number): TrackPoint | null {
  if (!raw || typeof raw !== 'object') return null;
  const o = raw as Record<string, unknown>;
  const t = Number(o.t);
  const lat = Number(o.lat);
  const lon = Number(o.lon);
  if (!Number.isFinite(t) || !isValidLatLon(lat, lon)) return null;
  if (t > now + 60_000 || t < now - 7 * 86_400_000) return null;
  const opt = (v: unknown, min: number, max: number): number | null => {
    if (v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= min && n <= max ? n : null;
  };
  const acc = opt(o.acc, 0, 100_000);
  if (acc !== null && acc > 100) return null;
  const spd = opt(o.spd, 0, 1000);
  if (spd !== null && spd > MAX_SPEED_MS) return null;
  return {
    t: Math.round(t),
    lat,
    lon,
    ele: opt(o.ele, -500, 9000),
    spd,
    acc,
    brg: opt(o.brg, 0, 360),
    bat: opt(o.bat, 0, 100),
  };
}

/**
 * Un Durable Object par enregistrement : source de vérité du direct.
 * Stocke les points (SQLite), calcule les statistiques, diffuse aux spectateurs (WebSocket hibernation),
 * relaie les messages vers l'appareil et rafraîchit la météo par alarme.
 */
export class LiveSession extends DurableObject<Env> {
  private sql: SqlStorage;
  private loading: Promise<boolean> | null = null;
  private meta: LiveMeta | null = null;
  private config!: LiveConfig;
  private profile!: RouteProfile;
  private engine!: LiveEngine;
  private pub!: LiveEngine;
  private st: LiveState = { ...DEFAULT_STATE };
  private weather: Weather | null = null;
  private lastPubHidden = false;
  /** Étape d'envoi sur Strava en cours (jamais deux à la fois). */
  private stravaRunning = false;
    /** Sortie du cycliste virtuel (simulation), recalculée à l'identique après une éviction. */
  private simPlan: TrackPoint[] | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.createTables();
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  private createTables() {
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS points (t INTEGER PRIMARY KEY, lat REAL NOT NULL, lon REAL NOT NULL, ele REAL, spd REAL, acc REAL, brg REAL, bat REAL, hidden INTEGER NOT NULL DEFAULT 0, recv INTEGER NOT NULL)',
    );
    this.sql.exec('CREATE TABLE IF NOT EXISTS controls (t INTEGER NOT NULL, action TEXT NOT NULL)');
    this.sql.exec('CREATE TABLE IF NOT EXISTS weather (t INTEGER PRIMARY KEY, json TEXT NOT NULL)');
  }

  private kvGet<T>(key: string): T | null {
    const rows = this.sql.exec<{ value: string }>('SELECT value FROM kv WHERE key = ?', key).toArray();
    return rows.length ? (JSON.parse(rows[0].value) as T) : null;
  }

  private kvSet(key: string, value: unknown) {
    this.sql.exec(
      'INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key,
      JSON.stringify(value),
    );
  }

  private saveState() {
    this.kvSet('state', this.st);
  }

  private ensureLoaded(): Promise<boolean> {
    if (this.meta) return Promise.resolve(true);
    if (!this.loading) this.loading = this.load().finally(() => (this.loading = null));
    return this.loading;
  }

  private async load(): Promise<boolean> {
    const meta = this.kvGet<LiveMeta>('meta');
    if (!meta) return false;
    this.config = this.kvGet<LiveConfig>('config')!;
    this.st = { ...DEFAULT_STATE, ...(this.kvGet<LiveState>('state') ?? {}) };
    this.profile = await loadProfile(this.env, meta.profileKey);
    this.engine = this.buildEngine(Infinity, Infinity);
    this.pub = this.buildEngine(this.st.releasedPointT, this.st.releasedCtlT);
    const w = this.sql.exec<{ json: string }>('SELECT json FROM weather ORDER BY t DESC LIMIT 1').toArray();
    this.weather = w.length ? (JSON.parse(w[0].json) as Weather) : null;
    const lastPub = this.sql
      .exec<{ hidden: number }>('SELECT hidden FROM points WHERE t <= ? ORDER BY t DESC LIMIT 1', this.st.releasedPointT)
      .toArray();
    this.lastPubHidden = lastPub.length ? !!lastPub[0].hidden : false;
    this.meta = meta;
    return true;
  }

  private engineSettings() {
    const st = this.config.settings;
    return { sport: this.sport, pauseSpeedKmh: st.pauseSpeedKmh, pauseDelayS: st.pauseDelayS, massKg: st.massKg ?? DEFAULT_SETTINGS.massKg };
  }

  private get sport(): Sport {
    return asSport(this.meta?.sport ?? this.kvGet<LiveMeta>('meta')?.sport);
  }

  /** Rejoue le stockage dans l'ordre chronologique (points jusqu'à maxPointT, commandes jusqu'à maxCtlT). */
  private buildEngine(maxPointT: number, maxCtlT: number): LiveEngine {
    const e = new LiveEngine(this.profile, this.config.checkpoints, this.config.segments, this.engineSettings());
    const pts = this.sql
      .exec<PointRow>('SELECT * FROM points WHERE t <= ? ORDER BY t', Number.isFinite(maxPointT) ? maxPointT : Number.MAX_SAFE_INTEGER)
      .toArray();
    const ctls = this.sql
      .exec<{ t: number; action: string }>(
        'SELECT t, action FROM controls WHERE t <= ? ORDER BY t, rowid',
        Number.isFinite(maxCtlT) ? maxCtlT : Number.MAX_SAFE_INTEGER,
      )
      .toArray();
    let i = 0;
    let j = 0;
    while (i < pts.length || j < ctls.length) {
      if (j < ctls.length && (i >= pts.length || ctls[j].t < pts[i].t)) {
        if (e.hasData) e.control(ctls[j].t, ctls[j].action as ControlAction);
        j++;
      } else {
        e.push(rowToPoint(pts[i]));
        i++;
      }
    }
    return e;
  }

  private info(): SessionInfo {
    const m = this.meta!;
    return {
      id: m.id,
      routeId: m.routeId,
      routeSlug: m.routeSlug,
      routeName: m.routeName,
      status: m.status,
      startedAt: m.startedAt,
      endedAt: null,
      simFactor: m.sim?.factor ?? null,
    };
  }

  /** Heure de la simulation : elle part du début du direct et avance `factor` fois plus vite. */
  private simClock(now: number): number {
    const m = this.meta!;
    return m.startedAt + (now - m.startedAt) * (m.sim?.factor ?? 1);
  }

  /** Limite de diffusion : maintenant moins le différé, ou l'heure simulée (sans différé). */
  private cutoff(now: number): number {
    if (now === Infinity) return Number.MAX_SAFE_INTEGER;
    if (this.meta?.sim) return this.simClock(now);
    return now - Math.max(0, this.config.settings.broadcastDelayMin) * 60_000;
  }

  private viewers(): number {
    return this.ctx.getWebSockets('viewer').length;
  }

  private broadcast(ev: ViewerEvent) {
    const msg = JSON.stringify(ev);
    for (const ws of this.ctx.getWebSockets('viewer')) {
      try {
        ws.send(msg);
      } catch {
        /* socket fermée */
      }
    }
  }

  private toDevice(ev: DeviceEvent) {
    const msg = JSON.stringify(ev);
    for (const ws of this.ctx.getWebSockets('device')) {
      try {
        ws.send(msg);
      } catch {
        /* socket fermée */
      }
    }
  }

  private pubStats(): LiveStats | null {
    const s = this.pub.stats({ hidden: this.lastPubHidden });
    if (!s) return null;
    if (!s.hidden) {
      this.st.visibleStats = s;
      return s;
    }
    return maskHiddenStats(s, this.st.visibleStats ?? null, this.profile);
  }

  private broadcastStats() {
    const stats = this.pubStats();
    if (stats) this.broadcast({ type: 'stats', stats, viewers: this.viewers(), receivedAt: this.st.lastReceivedAt ?? 0 });
  }

  private broadcastEngineEvents(events: EngineEvent[]) {
    for (const ev of events) {
      switch (ev.type) {
        case 'checkpoint':
          this.broadcast({ type: 'checkpoint', pass: ev.pass });
          break;
        case 'segment_start':
          this.broadcast({ type: 'segment', event: 'start', segmentId: ev.segmentId, name: ev.name });
          break;
        case 'segment_end':
          this.broadcast({ type: 'segment', event: 'end', segmentId: ev.result.segmentId, name: ev.result.name, result: ev.result });
          break;
        case 'pause':
          this.broadcast({ type: 'pause', t: ev.t, manual: ev.manual });
          break;
        case 'resume':
          this.broadcast({ type: 'resume', t: ev.t, pauseS: ev.pauseS });
          break;
        case 'off_route':
          this.broadcast({ type: 'off_route', on: ev.on, distM: ev.distM });
          break;
        default:
          break;
      }
    }
  }

  /** Diffuse aux spectateurs ce qui est devenu public (délai de diffusion éventuel). */
  private release(now: number) {
    this.releaseMedia(now);
    const cutoff = this.cutoff(now);
    const pts = this.sql
      .exec<PointRow>('SELECT * FROM points WHERE t > ? AND t <= ? ORDER BY t', this.st.releasedPointT, cutoff)
      .toArray();
    const ctls = this.sql
      .exec<{ t: number; action: string }>(
        'SELECT t, action FROM controls WHERE t > ? AND t <= ? ORDER BY t, rowid',
        this.st.releasedCtlT,
        cutoff,
      )
      .toArray();
    if (!pts.length && !ctls.length) return;
    const rebuild = pts.length > 0 && pts[0].t < this.st.releasedCtlT;
    const events: EngineEvent[] = [];
    const visible: TrackPoint[] = [];
    let i = 0;
    let j = 0;
    while (i < pts.length || j < ctls.length) {
      if (j < ctls.length && (i >= pts.length || ctls[j].t < pts[i].t)) {
        const c = ctls[j++];
        if (this.pub.hasData) events.push(...this.pub.control(c.t, c.action as ControlAction));
        this.broadcast({ type: 'control', t: c.t, action: c.action as ControlAction });
        this.st.releasedCtlT = Math.max(this.st.releasedCtlT, c.t);
      } else {
        const r = pts[i++];
        const p = rowToPoint(r);
        const evs = this.pub.push(p);
        // Dans une zone de confidentialité, seuls les débuts et fins de pause sont diffusés
        // (un passage de checkpoint ou de segment trahirait la position).
        events.push(...(r.hidden ? evs.filter((e) => e.type === 'pause' || e.type === 'resume') : evs));
        this.lastPubHidden = !!r.hidden;
        if (!r.hidden) visible.push(p);
        this.st.releasedPointT = r.t;
      }
    }
    if (rebuild) this.pub = this.buildEngine(this.st.releasedPointT, this.st.releasedCtlT);
    if (visible.length) this.broadcast({ type: 'point', track: encodeTrack(visible) });
    if (!rebuild) this.broadcastEngineEvents(events);
    this.broadcastStats();
  }

  private async syncProgress(all: boolean) {
    const id = this.meta!.id;
    const passes = all ? this.engine.passes : this.engine.passes.slice(this.st.syncedPasses);
    const results = all ? this.engine.results : this.engine.results.slice(this.st.syncedResults);
    if (!passes.length && !results.length) return;
    const stmts: D1PreparedStatement[] = [];
    for (const p of passes) {
      stmts.push(
        this.env.DB.prepare(
          'INSERT OR IGNORE INTO checkpoint_passes (session_id, checkpoint_id, name, passed_at, elapsed_s) VALUES (?, ?, ?, ?, ?)',
        ).bind(id, p.checkpointId, p.name, p.t, p.elapsedS),
      );
    }
    for (const r of results) {
      stmts.push(
        this.env.DB.prepare(
          'INSERT OR REPLACE INTO segment_results (session_id, segment_id, name, kind, started_at, ended_at, duration_s, avg_speed) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        ).bind(id, r.segmentId, r.name, r.kind, r.startedAt, r.endedAt, r.durationS, r.avgSpeedKmh),
      );
    }
    await this.env.DB.batch(stmts);
    this.st.syncedPasses = this.engine.passes.length;
    this.st.syncedResults = this.engine.results.length;
  }

  private alarmMs(): number {
    const sim = this.meta?.sim;
    if (!sim) return ALARM_MS;
    return sim.factor <= 1 ? 5000 : SIM_TICK_MS;
  }

  private async ensureAlarm() {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + this.alarmMs());
  }

  private async refreshWeather(now: number) {
    const last = this.engine.lastPoint;
    if (!last) return;
    const dist = this.engine.distanceDone;
    if (this.meta?.sim) {
      // En temps accéléré, la distance défile vite : au plus une demande par minute réelle.
      if (now - this.st.lastWeatherAt < 60_000) return;
    } else if (now - this.st.lastWeatherAt < WEATHER_MS && dist - this.st.lastWeatherDist < WEATHER_DIST) return;
    this.st.lastWeatherAt = now;
    this.st.lastWeatherDist = dist;
    const w = await fetchWeather(this.env, last.lat, last.lon, last.t);
    if (!w || !this.meta) {
      // Nouvel essai dans une minute environ.
      this.st.lastWeatherAt = now - WEATHER_MS + 60_000;
      this.saveState();
      return;
    }
    this.sql.exec('INSERT OR REPLACE INTO weather (t, json) VALUES (?, ?)', w.t, JSON.stringify(w));
    this.weather = w;
    this.saveState();
    this.broadcast({ type: 'weather', weather: w });
  }

  // ---------------- RPC ----------------

  async init(meta: LiveMeta, config: LiveConfig): Promise<{ ok: true }> {
    if (!this.kvGet<LiveMeta>('meta')) {
      this.kvSet('meta', meta);
      this.kvSet('config', config);
      this.kvSet('state', DEFAULT_STATE);
    }
    await this.ensureLoaded();
    // Simulation : le cycliste virtuel est au départ dès le lancement.
    if (this.meta?.sim) await this.feedSim(Date.now());
    await this.ensureAlarm();
    return { ok: true };
  }

  async points(batch: unknown[]): Promise<PointsResult | RpcError> {
    if (!(await this.ensureLoaded()) || !this.meta) return NOT_LIVE;
    if (this.meta.sim) return { error: 'Cette session est une simulation.', status: 409 };
    const now = Date.now();
    const valid: TrackPoint[] = [];
    let rejected = 0;
    for (const raw of batch) {
      const p = sanitizePoint(raw, now);
      if (p) valid.push(p);
      else rejected++;
    }
    const res = await this.ingest(valid, now);
    const messages = await undeliveredMessages(this.env, this.meta.id);
    return { ack: this.st.lastT, accepted: res.accepted, rejected: rejected + res.rejected, stats: this.engine.stats(), messages };
  }

  /** Enregistre des points valides (appareil ou cycliste virtuel), met à jour le moteur et diffuse. */
  private async ingest(batch: TrackPoint[], now: number): Promise<{ accepted: number; rejected: number }> {
    let accepted = 0;
    let rejected = 0;
    let prev = this.engine.lastPoint;
    let rebuild = false;
    const zones = this.config.settings.privacyZones;
    for (const p of batch) {
      if (p.t <= this.st.lastT) continue; // déjà reçu : envoi idempotent
      if (prev) {
        const dt = (p.t - prev.t) / 1000;
        if (dt > 0 && dt < 300 && haversine(prev.lat, prev.lon, p.lat, p.lon) / dt > MAX_SPEED_MS) {
          rejected++;
          continue;
        }
      }
      const hidden = inPrivacyZone(p.lat, p.lon, zones) ? 1 : 0;
      this.sql.exec(
        'INSERT OR IGNORE INTO points (t, lat, lon, ele, spd, acc, brg, bat, hidden, recv) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        p.t,
        p.lat,
        p.lon,
        p.ele ?? null,
        p.spd ?? null,
        p.acc ?? null,
        p.brg ?? null,
        p.bat ?? null,
        hidden,
        now,
      );
      if (p.t < this.st.lastControlT) rebuild = true;
      else this.engine.push(p);
      this.st.lastT = p.t;
      prev = p;
      accepted++;
    }
    if (rebuild) this.engine = this.buildEngine(Infinity, Infinity);
    if (accepted) {
      const wasLost = this.st.signalLost;
      this.st.lastReceivedAt = now;
      this.st.signalLost = false;
      if (wasLost) this.broadcast({ type: 'signal_lost', lost: false, since: null });
    }
    await this.syncProgress(rebuild);
    this.release(now);
    this.saveState();
    await this.ensureAlarm();
    this.ctx.waitUntil(this.refreshWeather(now));
    return { accepted, rejected };
  }

  /** Simulation : « reçoit » les points du cycliste virtuel jusqu'à l'heure simulée ; true à l'arrivée. */
  private async feedSim(now: number): Promise<boolean> {
    const m = this.meta!;
    const sim = m.sim!;
    this.simPlan ??= planRide(this.profile, this.config.checkpoints, m.startedAt, { sport: asSport(m.sport), flatKmh: sim.flatKmh, seed: sim.seed, stepS: SIM_STEP_S });
    const plan = this.simPlan;
    const clock = this.simClock(now);
    const due = plan.filter((p) => p.t > this.st.lastT && p.t <= clock);
    if (due.length) await this.ingest(due, now);
    return this.st.lastT >= plan[plan.length - 1].t;
  }

  async control(action: ControlAction, tReq?: number | null): Promise<{ ok: true; status: SessionStatus } | RpcError> {
    if (!(await this.ensureLoaded()) || !this.meta) return NOT_LIVE;
    const now = Date.now();
    const already = action === 'pause' ? this.engine.isManualPause : !this.engine.isManualPause;
    if (already) return { ok: true, status: this.meta.status };
    let t = typeof tReq === 'number' && Number.isFinite(tReq) ? Math.min(tReq, now + 60_000) : now;
    t = Math.max(t, this.st.lastT, this.st.lastControlT);
    this.sql.exec('INSERT INTO controls (t, action) VALUES (?, ?)', t, action);
    this.st.lastControlT = t;
    this.st.lastControlRecv = now;
    if (this.engine.hasData) this.engine.control(t, action);
    this.meta.status = action === 'pause' ? 'paused' : 'live';
    this.kvSet('meta', this.meta);
    await this.env.DB.prepare('UPDATE sessions SET status = ? WHERE id = ?').bind(this.meta.status, this.meta.id).run();
    this.release(now);
    this.saveState();
    return { ok: true, status: this.meta.status };
  }

  async stop(status: 'finished' | 'aborted' = 'finished'): Promise<{ ok: true; status: SessionStatus; summary: SessionSummary } | RpcError> {
    if (!(await this.ensureLoaded()) || !this.meta) return NOT_LIVE;
    const summary = await this.finish(status);
    return { ok: true, status, summary };
  }

  private async summary(): Promise<SessionSummary> {
    const s = this.engine.stats();
    const count = await this.env.DB.prepare('SELECT COUNT(*) AS n FROM messages WHERE session_id = ? AND hidden = 0')
      .bind(this.meta!.id)
      .first<{ n: number }>();
    return {
      distM: s?.distDoneM ?? 0,
      elapsedS: s?.elapsedS ?? 0,
      movingS: s?.movingS ?? 0,
      pauseS: s?.pauseS ?? 0,
      pauseCount: s?.pauseCount ?? 0,
      avgMovingKmh: s?.avgMovingKmh ?? 0,
      avgTotalKmh: s?.avgTotalKmh ?? 0,
      maxSpeedKmh: s?.maxSpeedKmh ?? 0,
      gainDoneM: s?.gainDoneM ?? 0,
      kcal: s?.kcal ?? 0,
      arrived: s?.arrived ?? false,
      passes: [...this.engine.passes],
      segments: [...this.engine.results],
      messagesCount: count?.n ?? 0,
    };
  }

  private async finish(status: 'finished' | 'aborted'): Promise<SessionSummary> {
    const meta = this.meta!;
    const now = Date.now();
    this.release(Infinity);
    // Fin du différé : les photos encore en attente deviennent visibles (comme les derniers points).
    await this.env.DB.prepare('UPDATE messages SET visible_at = ? WHERE session_id = ? AND visible_at > ?').bind(now, meta.id, now).run();
    const summary = await this.summary();
    const rows = this.sql.exec<PointRow>('SELECT * FROM points ORDER BY t').toArray();
    const controls: ControlEvent[] = this.sql
      .exec<{ t: number; action: string }>('SELECT t, action FROM controls ORDER BY t, rowid')
      .toArray()
      .map((c) => ({ t: c.t, action: c.action as ControlAction }));
    const weather = this.sql
      .exec<{ json: string }>('SELECT json FROM weather ORDER BY t')
      .toArray()
      .map((w) => JSON.parse(w.json) as Weather);
    const key = `sessions/${meta.id}/`;
    const opts = { httpMetadata: { contentType: 'application/json' } };
    const full = { track: encodeTrack(rows.map(rowToPoint)), controls, weather };
    const pub = { track: encodeTrack(rows.filter((r) => !r.hidden).map(rowToPoint)), controls, weather };
    await this.env.BUCKET.put(`${key}full.json`, JSON.stringify(full), opts);
    await this.env.BUCKET.put(`${key}public.json`, JSON.stringify(pub), opts);
    await this.syncProgress(true);
    await this.env.DB.prepare('UPDATE sessions SET status = ?, ended_at = ?, summary_json = ?, track_key = ? WHERE id = ?')
      .bind(status, now, JSON.stringify(summary), key, meta.id)
      .run();
    this.broadcast({ type: 'finished', summary, status });
    this.toDevice({ type: 'stopped' });
    for (const ws of this.ctx.getWebSockets()) {
      try {
        ws.close(1000, 'Fin du direct');
      } catch {
        /* déjà fermée */
      }
    }
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.createTables();
    this.meta = null;
    this.simPlan = null;
    this.st = { ...DEFAULT_STATE };
    // Sortie terminée : alerte « arrivée » aux abonnés, puis envoi sur Strava (si le compte est
    // relié et les préférences le veulent).
    if (status === 'finished') {
      const row = await getSession(this.env, meta.id);
      if (row) await notifyRide(this.env, 'finish', row, this.env.PUBLIC_URL ?? '');
      this.kvSet('strava', { sessionId: meta.id, step: 'upload', manual: false, want: meta.sim?.strava, tries: 0, polls: 0 } satisfies StravaJob);
      await this.ctx.storage.setAlarm(Date.now() + 1500);
    }
    return summary;
  }

  /** Envoi sur Strava demandé à la main pour cette sortie terminée. */
  async queueStrava(sessionId: string): Promise<{ ok: boolean }> {
    if ((await this.ensureLoaded()) && this.meta) return { ok: false }; // direct en cours
    this.kvSet('strava', { sessionId, step: 'upload', manual: true, tries: 0, polls: 0 } satisfies StravaJob);
    await this.ctx.storage.setAlarm(Date.now() + 200);
    return { ok: true };
  }

  /** Une étape de l'envoi sur Strava, puis la suivante programmée par l'alarme (une seule à la fois). */
  private async runStrava(): Promise<void> {
    if (this.stravaRunning) return; // l'étape en cours programmera la suivante
    const job = this.kvGet<StravaJob>('strava');
    if (!job) return;
    this.stravaRunning = true;
    try {
      const res = await runStravaJob(this.env, job);
      // Une nouvelle demande (bouton) arrivée pendant l'étape remplace la suite de l'ancienne.
      const current = this.kvGet<StravaJob>('strava');
      if (current && JSON.stringify(current) !== JSON.stringify(job)) return;
      if ('done' in res) {
        this.sql.exec("DELETE FROM kv WHERE key = 'strava'");
        return;
      }
      this.kvSet('strava', res.job);
      await this.ctx.storage.setAlarm(Date.now() + res.retryInMs);
    } finally {
      this.stravaRunning = false;
    }
  }

  async postMessage(input: { author: string; text: string; ipHash: string; fromRider: boolean }): Promise<{ message: ChatMessage } | RpcError> {
    if (!(await this.ensureLoaded()) || !this.meta) return NOT_LIVE;
    const now = Date.now();
    const message: ChatMessage = {
      id: newId('m'),
      author: input.author,
      text: input.text,
      fromRider: input.fromRider,
      createdAt: now,
      // Simulation : pas de téléphone, le message est tenu pour remis tout de suite.
      deliveredAt: input.fromRider || this.meta.sim ? now : null,
    };
    await this.env.DB.prepare(
      'INSERT INTO messages (id, session_id, author, text, from_rider, created_at, delivered_at, ip_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
      .bind(message.id, this.meta.id, message.author, message.text, input.fromRider ? 1 : 0, now, message.deliveredAt, input.ipHash)
      .run();
    this.broadcast({ type: 'message', message });
    if (!input.fromRider) this.toDevice({ type: 'message', message });
    return { message };
  }

  /**
   * Photo ou vidéo de la personne (fichier déjà rangé dans R2) : placée sur la trace à l'heure de la
   * prise de vue (rien dans une zone de confidentialité), puis montrée aux spectateurs quand le différé
   * de diffusion a passé cette heure.
   */
  async postMedia(input: { id: string; author: string; text: string; media: Omit<MessageMedia, 'lat' | 'lon'> }): Promise<{ message: ChatMessage } | RpcError> {
    if (!(await this.ensureLoaded()) || !this.meta) return NOT_LIVE;
    const now = Date.now();
    const t = input.media.t;
    const near = this.sql
      .exec<{ t: number; lat: number; lon: number; hidden: number }>(
        'SELECT t, lat, lon, hidden FROM points WHERE t BETWEEN ? AND ? ORDER BY ABS(t - ?) LIMIT 1',
        t - POSITION_WINDOW_MS,
        t + POSITION_WINDOW_MS,
        t,
      )
      .toArray()
      .map((p): TracePoint => ({ t: p.t, lat: p.lat, lon: p.lon, hidden: !!p.hidden }));
    const pos = positionAt(near, t);
    const media: MessageMedia = { ...input.media, ...(pos ?? {}) };
    const message: ChatMessage = { id: input.id, author: input.author, text: input.text, fromRider: true, createdAt: now, deliveredAt: now, media };
    const delayMs = this.meta.sim ? 0 : Math.max(0, this.config.settings.broadcastDelayMin) * 60_000;
    const visibleAt = Math.max(now, t + delayMs);
    await this.env.DB.prepare(
      'INSERT INTO messages (id, session_id, author, text, from_rider, created_at, delivered_at, ip_hash, media, visible_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?)',
    )
      .bind(message.id, this.meta.id, message.author, message.text, now, now, '', JSON.stringify(media), visibleAt)
      .run();
    if (visibleAt <= now) this.broadcast({ type: 'message', message });
    else this.kvSet('media_pending', [...(this.kvGet<PendingMedia[]>('media_pending') ?? []), { visibleAt, message }]);
    return { message };
  }

  /** Photos en attente du différé de diffusion : envoyées aux spectateurs quand leur heure est passée. */
  private releaseMedia(now: number) {
    const pending = this.kvGet<PendingMedia[]>('media_pending');
    if (!pending?.length) return;
    const due = pending.filter((p) => p.visibleAt <= now);
    if (!due.length) return;
    this.kvSet(
      'media_pending',
      pending.filter((p) => p.visibleAt > now),
    );
    for (const p of due) this.broadcast({ type: 'message', message: p.message });
  }

  /** Accusé de réception d'un message par l'appareil. */
  async ack(messageId: string): Promise<{ ok: boolean; deliveredAt: number | null }> {
    const loaded = await this.ensureLoaded();
    const now = Date.now();
    const res = await this.env.DB.prepare(
      'UPDATE messages SET delivered_at = ? WHERE id = ? AND delivered_at IS NULL AND from_rider = 0',
    )
      .bind(now, messageId)
      .run();
    if (res.meta.changes > 0) {
      if (loaded) this.broadcast({ type: 'message_delivered', id: messageId, deliveredAt: now });
      return { ok: true, deliveredAt: now };
    }
    const row = await this.env.DB.prepare('SELECT delivered_at FROM messages WHERE id = ?').bind(messageId).first<{ delivered_at: number | null }>();
    return { ok: !!row, deliveredAt: row?.delivered_at ?? null };
  }

  async hideMessage(messageId: string): Promise<void> {
    if (!(await this.ensureLoaded())) return;
    const pending = this.kvGet<PendingMedia[]>('media_pending');
    if (pending?.some((p) => p.message.id === messageId))
      this.kvSet(
        'media_pending',
        pending.filter((p) => p.message.id !== messageId),
      );
    this.broadcast({ type: 'message_hidden', id: messageId });
  }

  async track(from: number, role: 'viewer' | 'admin'): Promise<Omit<TrackResponse, 'session'> | RpcError> {
    if (!(await this.ensureLoaded()) || !this.meta) return NOT_LIVE;
    const isAdmin = role === 'admin';
    const maxT = isAdmin ? Number.MAX_SAFE_INTEGER : this.st.releasedPointT;
    const maxCtl = isAdmin ? Number.MAX_SAFE_INTEGER : this.st.releasedCtlT;
    const rows = this.sql
      .exec<PointRow>(
        `SELECT * FROM points WHERE t > ? AND t <= ? ${isAdmin ? '' : 'AND hidden = 0'} ORDER BY t`,
        Math.max(0, from),
        maxT,
      )
      .toArray();
    const controls = this.sql
      .exec<{ t: number; action: string }>('SELECT t, action FROM controls WHERE t <= ? ORDER BY t, rowid', maxCtl)
      .toArray()
      .map((c) => ({ t: c.t, action: c.action as ControlAction }));
    const weather = this.sql
      .exec<{ json: string }>('SELECT json FROM weather ORDER BY t')
      .toArray()
      .map((w) => JSON.parse(w.json) as Weather);
    return { track: encodeTrack(rows.map(rowToPoint)), controls, weather };
  }

  async updateSettings(settings: Settings): Promise<void> {
    if (!(await this.ensureLoaded()) || !this.meta) return;
    const old = this.config.settings;
    this.config.settings = settings;
    this.kvSet('config', this.config);
    if (old.pauseSpeedKmh !== settings.pauseSpeedKmh || old.pauseDelayS !== settings.pauseDelayS) {
      this.engine = this.buildEngine(Infinity, Infinity);
      this.pub = this.buildEngine(this.st.releasedPointT, this.st.releasedCtlT);
    }
    this.release(Date.now());
    this.saveState();
  }

  async reloadRoute(checkpoints: Checkpoint[], segments: Segment[]): Promise<void> {
    if (!(await this.ensureLoaded()) || !this.meta) return;
    this.config.checkpoints = checkpoints;
    this.config.segments = segments;
    this.kvSet('config', this.config);
    this.engine = this.buildEngine(Infinity, Infinity);
    this.pub = this.buildEngine(this.st.releasedPointT, this.st.releasedCtlT);
    await this.syncProgress(true);
    this.saveState();
    this.broadcastStats();
  }

  async status(): Promise<{ live: boolean; stats: LiveStats | null; viewers: number }> {
    const loaded = await this.ensureLoaded();
    return { live: loaded && !!this.meta, stats: loaded && this.meta ? this.engine.stats() : null, viewers: this.viewers() };
  }

  // ---------------- WebSocket ----------------

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/ws') return new Response('Introuvable', { status: 404 });
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket attendu', { status: 426 });
    }
    if (!(await this.ensureLoaded()) || !this.meta) return new Response('Direct terminé', { status: 410 });
    const role = request.headers.get('X-Role') === 'device' ? 'device' : 'viewer';
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [role]);
    if (role === 'viewer') {
      const messages = await recentMessages(this.env, this.meta.id, 50);
      const snapshot: ViewerEvent = {
        type: 'snapshot',
        session: this.info(),
        stats: this.pubStats(),
        weather: this.weather,
        messages,
        lastT: this.st.releasedPointT,
        signalLost: this.st.signalLost,
        lastReceivedAt: this.st.lastReceivedAt,
        viewers: this.viewers(),
        delayMin: this.config.settings.broadcastDelayMin,
      };
      server.send(JSON.stringify(snapshot));
    } else {
      server.send(JSON.stringify({ type: 'hello', sessionId: this.meta.id } satisfies DeviceEvent));
      for (const message of await undeliveredMessages(this.env, this.meta.id)) {
        server.send(JSON.stringify({ type: 'message', message } satisfies DeviceEvent));
      }
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== 'string') return;
    if (!this.ctx.getTags(ws).includes('device')) return;
    try {
      const cmd = JSON.parse(message) as { type?: string; id?: unknown };
      if (cmd.type === 'ack' && typeof cmd.id === 'string' && cmd.id.length < 100) await this.ack(cmd.id);
    } catch {
      /* message ignoré */
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'Au revoir');
    } catch {
      /* déjà fermée */
    }
  }

  override async alarm(): Promise<void> {
    if (!(await this.ensureLoaded()) || !this.meta) {
      await this.runStrava();
      return;
    }
    const now = Date.now();
    if (this.meta.sim) {
      if (await this.feedSim(now)) {
        await this.finish('finished');
        return;
      }
      this.release(now);
      this.saveState();
      await this.ctx.storage.setAlarm(now + this.alarmMs());
      return;
    }
    this.release(now);
    const delayMs = this.config.settings.broadcastDelayMin * 60_000;
    if (this.engine.isManualPause) {
      // La pause dure : on avance l'horloge du moteur depuis l'heure de la commande.
      const pausedFor = now - this.st.lastControlRecv;
      this.engine.tick(this.st.lastControlT + pausedFor);
      if (this.pub.isManualPause) {
        this.pub.tick(this.st.lastControlT + Math.max(0, pausedFor - delayMs));
        this.broadcastStats();
      }
    }
    const last = this.st.lastReceivedAt;
    if (!this.engine.isManualPause && last !== null && now - last > SIGNAL_LOST_MS && !this.st.signalLost) {
      this.st.signalLost = true;
      this.broadcast({ type: 'signal_lost', lost: true, since: last });
    }
    await this.refreshWeather(now);
    if (now - (last ?? this.meta.startedAt) > AUTO_STOP_MS) {
      await this.finish(last === null ? 'aborted' : 'finished');
      return;
    }
    this.saveState();
    await this.ctx.storage.setAlarm(now + ALARM_MS);
  }
}


/**
 * Statistiques diffusées pendant que le cycliste est dans une zone de confidentialité :
 * tout ce qui dépend de la position (distance, D+, pente, cap, checkpoint, vitesse…) reste figé
 * sur la dernière valeur publiée hors zone ; seuls le temps, les pauses et la batterie avancent.
 */
export function maskHiddenStats(s: LiveStats, visible: LiveStats | null, profile: RouteProfile): LiveStats {
  const base: LiveStats = visible ?? {
    ...s,
    speedKmh: 0,
    maxSpeedKmh: 0,
    avgMovingKmh: 0,
    avgTotalKmh: 0,
    kcal: 0,
    distDoneM: 0,
    distOnRouteM: 0,
    distRemainingM: Math.round(profile.totalDist),
    progress: 0,
    gainDoneM: 0,
    gainRemainingM: Math.round(profile.totalGain),
    lossRemainingM: Math.round(profile.totalLoss),
    gradePct: 0,
    eleM: null,
    headingDeg: null,
    offRoute: false,
    offRouteM: 0,
    nextCheckpoint: null,
    segment: null,
    eta: null,
    arrived: false,
  };
  return {
    ...base,
    t: s.t,
    startedAt: s.startedAt,
    lat: null,
    lon: null,
    hidden: true,
    speedKmh: 0,
    elapsedS: s.elapsedS,
    movingS: s.movingS,
    pauseS: s.pauseS,
    pauseCount: s.pauseCount,
    paused: s.paused,
    manualPause: s.manualPause,
    pauseCurrentS: s.pauseCurrentS,
    battery: s.battery,
    offRoute: false,
    offRouteM: 0,
    segment: null,
  };
}
