// Activités Strava créées à la fin d'une sortie (vraie ou simulée) : nom, description et trace.
import { fmtDuration, fmtInt, fmtKm, fmtMeters, fmtSpeed } from './format';
import { isClimbKind, SEGMENT_KIND_LABELS, type SessionSummary, type TrackPoint } from './types';

/** Description limitée (Strava accepte plus, mais le fil reste lisible). */
export const STRAVA_DESCRIPTION_MAX = 1800;
/** Nombre de montées détaillées dans la description. */
const MAX_CLIMBS = 6;

export interface StravaActivityInput {
  routeName: string;
  /** Distance et D+ du parcours prévu. */
  routeDistM: number;
  routeGainM: number;
  summary: SessionSummary;
  /** Accélération de la simulation, null pour une vraie sortie. */
  simFactor: number | null;
  /** Lien du replay sur le site, s'il est visible par tous. */
  replayUrl?: string | null;
}

export function stravaActivityName(routeName: string, simFactor: number | null): string {
  const name = routeName.trim() || 'Sortie vélo';
  return (simFactor != null ? `SIMULATION · ${name}` : name).slice(0, 200);
}

/** Description en français : parcours, temps, vitesses, pauses, énergie, montées, messages, replay. */
export function stravaDescription(i: StravaActivityInput): string {
  const s = i.summary;
  const lines: string[] = [];
  if (i.simFactor != null) {
    lines.push(`Sortie SIMULÉE par Que des watts (cycliste virtuel, temps ×${i.simFactor}) : ce n'est pas une vraie sortie.`, '');
  }
  lines.push(`Parcours « ${i.routeName} » : ${fmtKm(i.routeDistM)} · D+ ${fmtMeters(i.routeGainM)}`);
  const done = `Réalisé : ${fmtKm(s.distM)} · D+ ${fmtMeters(s.gainDoneM)}`;
  lines.push(s.arrived ? `${done} · arrivée atteinte` : done);
  lines.push(`Temps en mouvement : ${fmtDuration(s.movingS)} (total ${fmtDuration(s.elapsedS)})`);
  lines.push(`Vitesse moyenne : ${fmtSpeed(s.avgMovingKmh)} km/h · max ${fmtSpeed(s.maxSpeedKmh)} km/h`);
  if (s.pauseCount > 0) lines.push(`Pauses : ${s.pauseCount} (${fmtDuration(s.pauseS)})`);
  if (s.kcal && s.kcal > 0) lines.push(`Énergie estimée : ${fmtInt(s.kcal)} kcal`);
  const climbs = s.segments.filter((r) => isClimbKind(r.kind));
  if (climbs.length) {
    lines.push('', 'Montées :');
    for (const r of climbs.slice(0, MAX_CLIMBS)) {
      lines.push(`• ${r.name} (${SEGMENT_KIND_LABELS[r.kind].toLowerCase()}) : ${fmtDuration(r.durationS)} à ${fmtSpeed(r.avgSpeedKmh)} km/h`);
    }
    if (climbs.length > MAX_CLIMBS) lines.push(`• … et ${climbs.length - MAX_CLIMBS} autre(s)`);
  }
  if (s.messagesCount > 0) {
    lines.push('', s.messagesCount > 1 ? `${s.messagesCount} messages des amis pendant la sortie` : '1 message des amis pendant la sortie');
  }
  if (i.replayUrl) lines.push('', `Replay : ${i.replayUrl}`);
  lines.push('', '— Que des watts');
  let text = lines.join('\n');
  if (text.length > STRAVA_DESCRIPTION_MAX) text = `${text.slice(0, STRAVA_DESCRIPTION_MAX - 1)}…`;
  return text;
}

/**
 * Trace d'une simulation : l'horloge simulée part du début du direct et avance plus vite que la
 * vraie, si bien que les derniers points tombent dans le futur. On décale toute la trace pour
 * qu'elle se termine à `endedAt` (durées et vitesses inchangées).
 */
export function shiftTrackToEnd(points: TrackPoint[], endedAt: number): TrackPoint[] {
  if (!points.length) return points;
  const dt = endedAt - points[points.length - 1].t;
  return dt === 0 ? points : points.map((p) => ({ ...p, t: p.t + dt }));
}
