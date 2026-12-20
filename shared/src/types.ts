import type { Sport } from './sport';
// Types partagés entre le Worker, le Durable Object, le site et (par documentation) l'APK.

export interface LatLon {
  lat: number;
  lon: number;
}

/** Point brut lu dans un fichier GPX. */
export interface GpxPoint extends LatLon {
  ele?: number;
}

export interface ParsedGpx {
  name?: string;
  points: GpxPoint[];
  hasElevation: boolean;
}

/** Parcours rééchantillonné (~10 m) avec altitude lissée, pentes et cumul de dénivelé. */
export interface RouteProfile {
  v: 1;
  step: number;
  dist: number[];
  lat: number[];
  lon: number[];
  ele: number[];
  /** Pente en % sur une fenêtre de ~100 m. */
  grade: number[];
  /** D+ cumulé depuis le départ (m). */
  cumGain: number[];
  /** D- cumulé depuis le départ (m, positif). */
  cumLoss: number[];
  totalDist: number;
  totalGain: number;
  totalLoss: number;
  minEle: number;
  maxEle: number;
  /** [minLat, minLon, maxLat, maxLon] */
  bbox: [number, number, number, number];
  /** Indices du tracé simplifié (Douglas-Peucker) pour l'affichage. */
  simple: number[];
}

export type CheckpointKind = 'ravito' | 'sommet' | 'ville' | 'point_de_vue' | 'danger' | 'autre';
export const CHECKPOINT_KINDS: CheckpointKind[] = ['ravito', 'sommet', 'ville', 'point_de_vue', 'danger', 'autre'];
export const CHECKPOINT_LABELS: Record<CheckpointKind, string> = {
  ravito: 'Ravito',
  sommet: 'Sommet',
  ville: 'Ville',
  point_de_vue: 'Point de vue',
  danger: 'Danger',
  autre: 'Autre',
};

export interface Checkpoint {
  id: string;
  name: string;
  kind: CheckpointKind;
  lat: number;
  lon: number;
  distM: number;
  note: string;
}

export type SegmentKind = 'montee' | 'grosse_montee' | 'raidard' | 'descente' | 'plat' | 'boss';
export const SEGMENT_KINDS: SegmentKind[] = ['montee', 'grosse_montee', 'raidard', 'descente', 'plat', 'boss'];
/** Segments qui comptent comme des montées (annoncées dans le direct, « prochaine montée »). */
export const CLIMB_KINDS: readonly SegmentKind[] = ['montee', 'grosse_montee', 'raidard', 'boss'];
export const isClimbKind = (kind: SegmentKind | undefined): boolean => kind != null && CLIMB_KINDS.includes(kind);
export const SEGMENT_KIND_LABELS: Record<SegmentKind, string> = {
  montee: 'Montée',
  grosse_montee: 'Grosse montée',
  raidard: 'Raidard',
  descente: 'Descente',
  plat: 'Plat',
  boss: 'BOSS',
};
/** Couleur par défaut de chaque type (de la plus douce à la plus dure). */
export const SEGMENT_KIND_COLORS: Record<SegmentKind, string> = {
  plat: '#9be564',
  montee: '#ff9f1c',
  grosse_montee: '#e5484d',
  raidard: '#b15cff',
  descente: '#2ec4b6',
  boss: '#ff3864',
};

export interface Segment {
  id: string;
  name: string;
  kind: SegmentKind;
  color: string;
  startM: number;
  endM: number;
  gainM: number;
  avgGrade: number;
  maxGrade: number;
}

export interface SegmentStats {
  lengthM: number;
  gainM: number;
  lossM: number;
  avgGrade: number;
  maxGrade: number;
}

export interface ClimbSuggestion extends SegmentStats {
  name: string;
  kind: SegmentKind;
  startM: number;
  endM: number;
}

/** Point envoyé par l'appareil. t en millisecondes depuis l'époque Unix. */
export interface TrackPoint {
  t: number;
  lat: number;
  lon: number;
  /** Altitude GPS (m). */
  ele?: number | null;
  /** Vitesse GPS (m/s). */
  spd?: number | null;
  /** Précision horizontale (m). */
  acc?: number | null;
  /** Cap GPS (degrés). */
  brg?: number | null;
  /** Batterie du téléphone (%). */
  bat?: number | null;
}

export type ControlAction = 'pause' | 'resume';

export interface ControlEvent {
  t: number;
  action: ControlAction;
}

export interface PrivacyZone {
  name: string;
  lat: number;
  lon: number;
  radiusM: number;
}

export interface Settings {
  /** 'secret' : le direct n'est visible qu'avec le lien de partage. */
  visibility: 'secret' | 'public';
  privacyZones: PrivacyZone[];
  /** Délai de diffusion aux spectateurs, en minutes (0 à 15). */
  broadcastDelayMin: number;
  pauseSpeedKmh: number;
  pauseDelayS: number;
  messagesEnabled: boolean;
  /** Durée d'affichage de l'écran STAGE CLEAR après l'arrivée, en heures. */
  stageClearHours: number;
  /** Nom affiché du cycliste (titre du direct, réponses aux messages). */
  riderName: string;
  /** Poids de la personne (kg), sans le vélo ni le sac (ajoutés selon le sport) : estimation des kcal. */
  massKg: number;
}

export const DEFAULT_SETTINGS: Settings = {
  visibility: 'secret',
  privacyZones: [],
  broadcastDelayMin: 0,
  pauseSpeedKmh: 3,
  pauseDelayS: 20,
  messagesEnabled: true,
  stageClearHours: 6,
  riderName: 'Le cycliste',
  massKg: 75,
};

export interface EngineSettings {
  /** Sport du parcours : seuil de pause, sauts GPS et calcul de l'énergie. */
  sport: Sport;
  /** Seuil de pause réglé dans l'admin (vélo) ; à pied, celui du sport s'il est plus bas. */
  pauseSpeedKmh: number;
  pauseDelayS: number;
  offRouteM: number;
  offRouteDelayS: number;
  checkpointRadiusM: number;
  /** Poids de la personne (kg) ; le matériel du sport (vélo, sac) est ajouté. */
  massKg: number;
}

export const DEFAULT_ENGINE_SETTINGS: EngineSettings = {
  sport: 'bike',
  pauseSpeedKmh: 3,
  pauseDelayS: 20,
  offRouteM: 50,
  offRouteDelayS: 20,
  massKg: 75,
  checkpointRadiusM: 30,
};

export interface NextCheckpointInfo {
  id: string;
  name: string;
  kind: CheckpointKind;
  /** Distance restante jusqu'au checkpoint (m). */
  distM: number;
  /** D+ jusqu'au checkpoint (m). */
  gainM: number;
  eta: number | null;
}

/** Prochaine montée pas encore commencée (segment de type montée, grosse montée, raidard ou boss). */
export interface NextClimbInfo {
  id: string;
  name: string;
  kind: SegmentKind;
  /** Distance jusqu'au pied (m). */
  distM: number;
  lengthM: number;
  gainM: number;
  avgGrade: number;
  maxGrade: number;
  /** Heure estimée d'arrivée au pied, au rythme moyen. */
  eta: number | null;
}

export interface CurrentSegmentInfo {
  id: string;
  name: string;
  kind: SegmentKind;
  progress: number;
  remainingM: number;
  avgGrade: number;
  maxGrade: number;
  elapsedS: number;
}

export interface LiveStats {
  /** Heure du dernier point pris en compte (ms). */
  t: number;
  startedAt: number;
  lat: number | null;
  lon: number | null;
  /** Vrai si la position est dans une zone de confidentialité (lat/lon masqués). */
  hidden: boolean;
  speedKmh: number;
  maxSpeedKmh: number;
  avgMovingKmh: number;
  avgTotalKmh: number;
  /** Énergie dépensée estimée (kcal) : roulement, air et dénivelé, au poids réglé dans l'admin. */
  kcal: number;
  elapsedS: number;
  movingS: number;
  pauseS: number;
  pauseCount: number;
  paused: boolean;
  manualPause: boolean;
  pauseCurrentS: number;
  distDoneM: number;
  distOnRouteM: number;
  distRemainingM: number;
  progress: number;
  gainDoneM: number;
  gainRemainingM: number;
  lossRemainingM: number;
  gradePct: number;
  eleM: number | null;
  headingDeg: number | null;
  offRoute: boolean;
  offRouteM: number;
  nextCheckpoint: NextCheckpointInfo | null;
  segment: CurrentSegmentInfo | null;
  /** Absent des statistiques enregistrées avant son ajout. */
  nextClimb?: NextClimbInfo | null;
  eta: number | null;
  battery: number | null;
  arrived: boolean;
}

export interface CheckpointPass {
  checkpointId: string;
  name: string;
  t: number;
  elapsedS: number;
}

export interface SegmentResult {
  segmentId: string;
  name: string;
  kind: SegmentKind;
  startedAt: number;
  endedAt: number;
  durationS: number;
  avgSpeedKmh: number;
}

export type EngineEvent =
  | { type: 'checkpoint'; pass: CheckpointPass }
  | { type: 'segment_start'; t: number; segmentId: string; name: string; kind: SegmentKind }
  | { type: 'segment_end'; result: SegmentResult }
  | { type: 'pause'; t: number; manual: boolean }
  | { type: 'resume'; t: number; pauseS: number }
  | { type: 'off_route'; t: number; on: boolean; distM: number }
  | { type: 'arrived'; t: number };

export interface Weather {
  t: number;
  tempC: number;
  feelsC: number;
  windKmh: number;
  /** Direction d'où vient le vent (degrés, convention météo). */
  windDirDeg: number;
  gustKmh: number;
  code: number;
  precipMm: number;
}

export interface ChatMessage {
  id: string;
  author: string;
  text: string;
  fromRider: boolean;
  createdAt: number;
  deliveredAt: number | null;
  /** Photo ou vidéo envoyée par la personne pendant la sortie (texte = légende). */
  media?: MessageMedia;
}

/**
 * Photo ou courte vidéo d'une sortie. Fichier : /api/sessions/<sortie>/media/<message>, image
 * d'attente d'une vidéo : …/poster (mêmes droits que la sortie, jeton « k » d'un direct privé).
 * Les métadonnées des fichiers (position GPS, appareil) sont retirées par le serveur.
 */
export interface MessageMedia {
  kind: 'photo' | 'video';
  /** Dimensions affichées (rotation de la vidéo comprise). */
  w: number;
  h: number;
  /** Durée d'une vidéo (s). */
  durS?: number;
  /** Heure de la prise de vue (ms). */
  t: number;
  /** Position sur la trace à cette heure (absente hors trace ou dans une zone de confidentialité). */
  lat?: number;
  lon?: number;
  /** Image d'attente d'une vidéo. */
  poster?: boolean;
  /** Taille du fichier (octets). */
  bytes: number;
}

export type SessionStatus = 'live' | 'paused' | 'finished' | 'aborted';

export interface SessionInfo {
  id: string;
  routeId: string;
  routeSlug: string;
  routeName: string;
  status: SessionStatus;
  startedAt: number;
  endedAt: number | null;
  /** Direct simulé (cycliste virtuel) : accélération du temps ; absent ou null pour une vraie sortie. */
  simFactor?: number | null;
  /** Sport de la sortie (vélo pour les anciennes). */
  sport?: Sport;
  /** Personne suivie (la personne principale pour les anciennes sorties). */
  athleteId?: string;
  athleteSlug?: string;
  athleteName?: string;
  athleteColor?: string;
}

/** Personne suivie, telle que le site la montre (page /p/<slug>). */
export interface AthleteInfo {
  id: string;
  slug: string;
  name: string;
  color: string;
  /** Personne principale (celle du secret DEVICE_TOKEN). */
  main: boolean;
}

/** Sortie annoncée à l'avance : qui, où, quand (affichée avec un compte à rebours). */
export interface Announcement {
  id: string;
  athleteId: string;
  athleteSlug: string;
  athleteName: string;
  athleteColor: string;
  routeId: string;
  routeSlug: string;
  routeName: string;
  sport: Sport;
  distanceM: number;
  gainM: number;
  /** Heure de départ prévue (ms). */
  startsAt: number;
  /** Mot libre (140 caractères au plus). */
  note: string;
  /** Alertes envoyées aux abonnés (à l'annonce, la veille, une heure avant). */
  notify: boolean;
}

export interface SessionSummary {
  distM: number;
  elapsedS: number;
  movingS: number;
  pauseS: number;
  pauseCount: number;
  avgMovingKmh: number;
  avgTotalKmh: number;
  maxSpeedKmh: number;
  gainDoneM: number;
  /** Énergie dépensée estimée (kcal) ; absente des sorties enregistrées avant son ajout. */
  kcal?: number;
  arrived: boolean;
  passes: CheckpointPass[];
  segments: SegmentResult[];
  messagesCount: number;
}

/** Trace compacte : colonnes, deltas entiers (coordonnées ×1e5, temps en ms). */
export interface CompactTrack {
  t0: number;
  dt: number[];
  la: number[];
  lo: number[];
  /** Altitude en décimètres (null si absente). */
  e: (number | null)[];
  /** Vitesse en 0,1 km/h (null si absente). */
  s: (number | null)[];
  /** Batterie en % (null si absente). */
  b: (number | null)[];
}

export interface TrackResponse {
  session: SessionInfo;
  track: CompactTrack;
  controls: ControlEvent[];
  weather: Weather[];
}

/** Messages WebSocket du serveur vers les spectateurs. */
export type ViewerEvent =
  | {
      type: 'snapshot';
      session: SessionInfo;
      stats: LiveStats | null;
      weather: Weather | null;
      messages: ChatMessage[];
      lastT: number;
      signalLost: boolean;
      lastReceivedAt: number | null;
      viewers: number;
      delayMin: number;
    }
  | { type: 'point'; track: CompactTrack }
  | { type: 'stats'; stats: LiveStats; viewers: number; receivedAt: number }
  | { type: 'weather'; weather: Weather }
  | { type: 'checkpoint'; pass: CheckpointPass }
  | { type: 'segment'; event: 'start' | 'end'; segmentId: string; name: string; result?: SegmentResult }
  | { type: 'pause'; t: number; manual: boolean }
  | { type: 'resume'; t: number; pauseS: number }
  | { type: 'control'; t: number; action: ControlAction }
  | { type: 'off_route'; on: boolean; distM: number }
  | { type: 'signal_lost'; lost: boolean; since: number | null }
  | { type: 'message'; message: ChatMessage }
  | { type: 'message_delivered'; id: string; deliveredAt: number }
  | { type: 'message_hidden'; id: string }
  | { type: 'finished'; summary: SessionSummary; status: SessionStatus };

/** Messages WebSocket du serveur vers l'appareil. */
export type DeviceEvent =
  | { type: 'hello'; sessionId: string }
  | { type: 'message'; message: ChatMessage }
  | { type: 'stopped' };

/** Messages WebSocket de l'appareil vers le serveur. */
export type DeviceCommand = { type: 'ack'; id: string } | { type: 'ping' };
