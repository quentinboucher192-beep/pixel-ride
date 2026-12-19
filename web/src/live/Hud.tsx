// HUD façon jeu : toutes les valeurs du direct (ou de l'instant rembobiné).
import {
  asSport,
  fmtPace,
  SPORT_INFO,
  type Sport,
  compassLabel,
  fmtChrono,
  fmtClock,
  fmtDistance,
  fmtDuration,
  fmtGrade,
  fmtInt,
  fmtKm,
  fmtMeters,
  fmtSpeed,
  fmtTemp,
  relativeWind,
  SEGMENT_KIND_COLORS,
  weatherLabel,
  type LiveStats,
  type Weather,
} from '@pixel-ride/shared';
import type { ComponentChildren } from 'preact';
import { CHECKPOINT_LABELS, SEGMENT_LABELS, gradeColor } from '../lib/palette';

export interface HudProps {
  stats: LiveStats | null;
  weather: Weather | null;
  live: boolean;
  /** Secondes à ajouter au chrono (extrapolation entre deux mises à jour). */
  extraS: number;
  ageS: number | null;
  viewers: number | null;
  delayMin: number;
  /** Aperçu simulé (sur ce PC) : l'heure affichée est celle de la simulation. */
  sim?: boolean;
  /** Direct simulé diffusé par le serveur : accélération du temps (×N). */
  simFactor?: number | null;
  /** Poids de la personne pour l'estimation des kcal. */
  massKg?: number;
  /** Sport de la sortie : allure (min/km) à pied, vitesse à vélo. */
  sport?: Sport;
  /** Le parcours a-t-il des montées (segments) ? Sinon, pas de tuile « prochaine montée ». */
  climbs?: boolean;
}

function Tile(props: { label: string; children: ComponentChildren; sub?: ComponentChildren; wide?: boolean; id?: string; color?: string }) {
  return (
    <div class={`hud-tile${props.wide ? ' wide' : ''}`} data-hud={props.id}>
      <div class="lbl">{props.label}</div>
      <div class="val" style={props.color ? { color: props.color } : undefined}>
        {props.children}
      </div>
      {props.sub != null && <div class="sub">{props.sub}</div>}
    </div>
  );
}

function Bar({ value, color }: { value: number; color?: string }) {
  const pct = Math.max(0, Math.min(100, value * 100));
  return (
    <div class="bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)}>
      <i style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

function WindArrow({ deg }: { deg: number }) {
  return (
    <svg class="wind-arrow" viewBox="0 0 12 12" shape-rendering="crispEdges" aria-hidden="true">
      <g transform={`rotate(${deg} 6 6)`} fill="currentColor">
        <rect x="5" y="2" width="2" height="9" />
        <rect x="4" y="3" width="4" height="1" />
        <rect x="3" y="4" width="6" height="1" />
        <rect x="5" y="1" width="2" height="1" />
      </g>
    </svg>
  );
}

function spectators(n: number | null): string {
  const v = n ?? 0;
  return `${v} spectateur${v > 1 ? 's' : ''}`;
}

function NextClimbTile({ stats, climbs }: { stats: LiveStats; climbs: boolean }) {
  const nc = stats.nextClimb;
  // Statistiques d'avant la fonction (undefined) ou parcours sans montée : pas de tuile.
  if (nc === undefined || (!nc && !climbs) || stats.hidden || stats.arrived) return null;
  return (
    <div class="hud-tile wide" data-hud="next-climb">
      <div class="lbl">{nc?.kind === 'boss' ? 'PROCHAIN BOSS' : 'PROCHAINE MONTÉE'}</div>
      {nc ? (
        <>
          <div class="val ellipsis" style={{ color: SEGMENT_KIND_COLORS[nc.kind] }}>
            {nc.name}
          </div>
          <div class="sub">
            {SEGMENT_LABELS[nc.kind] ?? ''} · {nc.distM < 50 ? 'au pied' : `dans ${fmtDistance(nc.distM)}`}
            {nc.eta && nc.distM >= 50 ? ` · vers ${fmtClock(nc.eta)}` : ''}
          </div>
          <div class="sub">
            {fmtDistance(nc.lengthM)} à {fmtGrade(nc.avgGrade)} · D+ {fmtMeters(nc.gainM)} · max {fmtGrade(nc.maxGrade)}
          </div>
        </>
      ) : (
        <div class="sub">Plus de montée avant l’arrivée</div>
      )}
    </div>
  );
}

export function Hud({ stats, weather, live, extraS, ageS, viewers, delayMin, sim, simFactor, massKg, climbs, sport }: HudProps) {
  const info = SPORT_INFO[asSport(sport)];
  if (!stats) {
    return (
      <div class="hud">
        <div class="hud-tile wide">
          <div class="lbl">EN ATTENTE</div>
          <div class="sub wrap">{info.athlete} n'a pas encore envoyé de position.</div>
        </div>
      </div>
    );
  }
  const hidden = stats.hidden;
  const dash = '—';
  const elapsed = stats.elapsedS + extraS;
  const pauseCur = stats.paused ? stats.pauseCurrentS + extraS : 0;
  const pauseTotal = stats.pauseS + (stats.paused ? extraS : 0);
  const moving = stats.movingS + (stats.paused ? 0 : extraS);
  const wind = weather ? relativeWind(weather.windDirDeg, weather.windKmh, hidden ? null : stats.headingDeg) : null;
  const windText = wind
    ? stats.headingDeg == null || hidden
      ? `${fmtInt(weather!.windKmh)} km/h ${compassLabel(weather!.windDirDeg)}`
      : `${wind.label} ${fmtInt(weather!.windKmh)}`
    : dash;
  const cp = stats.nextCheckpoint;
  const seg = stats.segment;

  return (
    <div class="hud" aria-live="off">
      {info.pace ? (
        <>
          <Tile id="speed" label="ALLURE" sub={`meilleure ${fmtPace(stats.maxSpeedKmh)} /km`}>
            {hidden ? dash : fmtPace(stats.speedKmh)} <span class="small">/km</span>
          </Tile>
          <Tile id="avg" label="ALLURE MOY. / GLOB." sub={`globale ${fmtPace(stats.avgTotalKmh)} /km`}>
            {fmtPace(stats.avgMovingKmh)} <span class="small">/km</span>
          </Tile>
        </>
      ) : (
        <>
          <Tile id="speed" label="VITESSE" sub={`max ${fmtSpeed(stats.maxSpeedKmh)} km/h`}>
            {hidden ? dash : `${fmtSpeed(stats.speedKmh)}`} <span class="small">km/h</span>
          </Tile>
          <Tile id="avg" label="MOY. MOUV. / GLOB." sub={`globale ${fmtSpeed(stats.avgTotalKmh)} km/h`}>
            {fmtSpeed(stats.avgMovingKmh)} <span class="small">km/h</span>
          </Tile>
        </>
      )}
      <Tile id="grade" label="PENTE" color={hidden ? undefined : gradeColor(stats.gradePct)} sub={stats.eleM != null && !hidden ? `alt. ${fmtMeters(stats.eleM)}` : ' '}>
        {hidden ? dash : fmtGrade(stats.gradePct)}
      </Tile>
      <Tile id="gain" label="D+ RESTANT" sub={`fait ${fmtMeters(stats.gainDoneM)} · D− ${fmtMeters(stats.lossRemainingM)}`}>
        {fmtMeters(stats.gainRemainingM)}
      </Tile>
      <div class="hud-tile wide" data-hud="distance">
        <div class="lbl">DISTANCE / RESTANT</div>
        <div class="row nowrap-row" style={{ justifyContent: 'space-between' }}>
          <span class="val">{fmtKm(stats.distDoneM)}</span>
          <span class="sub">reste {fmtKm(stats.distRemainingM)}</span>
        </div>
        <Bar value={stats.progress} />
      </div>
      <Tile id="temp" label="TEMP." sub={weather ? `ressentie ${fmtTemp(weather.feelsC)} · ${weatherLabel(weather.code)}` : 'météo en attente'}>
        {weather ? fmtTemp(weather.tempC) : dash}
      </Tile>
      <Tile id="wind" label="VENT" sub={weather ? `rafales ${fmtInt(weather.gustKmh)} km/h` : ' '}>
        {wind && stats.headingDeg != null && !hidden && <WindArrow deg={wind.arrowDeg} />}
        {windText}
      </Tile>
      <Tile id="pause" label="PAUSES" sub={stats.paused ? `en pause depuis ${fmtDuration(pauseCur)}` : `${stats.pauseCount} arrêt${stats.pauseCount > 1 ? 's' : ''}`}>
        {fmtDuration(pauseTotal)}
      </Tile>
      <Tile id="chrono" label="CHRONO" sub={`en mouvement ${fmtChrono(moving)}`}>
        {fmtChrono(elapsed)}
      </Tile>
      {stats.kcal != null && (
        <Tile id="kcal" label="ÉNERGIE" sub={massKg ? `estimation · ${fmtInt(massKg)} kg` : 'estimation'}>
          ~{fmtInt(stats.kcal)} <span class="small">kcal</span>
        </Tile>
      )}
      <Tile id="eta" label="ARRIVÉE ESTIMÉE" sub={stats.arrived ? 'STAGE CLEAR' : 'au rythme moyen'}>
        {stats.arrived ? 'ARRIVÉ' : stats.eta ? fmtClock(stats.eta) : dash}
      </Tile>
      {stats.battery != null && (
        <Tile id="battery" label="BATTERIE TÉL." color={stats.battery < 20 ? '#e5484d' : undefined}>
          {fmtInt(stats.battery)} %
        </Tile>
      )}
      {simFactor ? (
        <Tile id="age" label="HEURE SIMULÉE" sub={`${spectators(viewers)} · temps ×${simFactor}`}>
          {fmtClock(stats.t + (live ? extraS * 1000 : 0))}
        </Tile>
      ) : (
        <Tile
          id="age"
          label={sim ? 'HEURE SIMULÉE' : live ? 'DERNIER POINT' : 'INSTANT'}
          sub={sim ? 'aperçu local' : live ? `${spectators(viewers)}${delayMin ? ` · différé ${delayMin} min` : ''}` : 'instant affiché'}
        >
          {live && ageS != null ? (ageS < 5 ? 'à l’instant' : fmtDuration(ageS)) : fmtClock(stats.t)}
        </Tile>
      )}
      <div class="hud-tile wide" data-hud="checkpoint">
        <div class="lbl">PROCHAIN CHECKPOINT</div>
        {cp && !hidden ? (
          <>
            <div class="val ellipsis">{cp.name}</div>
            <div class="sub">
              {CHECKPOINT_LABELS[cp.kind] ?? ''} · dans {fmtDistance(cp.distM)} · D+ {fmtMeters(cp.gainM)}
              {cp.eta ? ` · vers ${fmtClock(cp.eta)}` : ''}
            </div>
          </>
        ) : (
          <div class="sub">{hidden ? 'Position masquée (zone privée)' : 'Plus de checkpoint avant l’arrivée'}</div>
        )}
      </div>
      {seg && !hidden && (
        <div class="hud-tile wide" data-hud="segment">
          <div class="lbl">{seg.kind === 'boss' ? 'BOSS EN COURS' : `SEGMENT : ${SEGMENT_LABELS[seg.kind] ?? ''}`}</div>
          <div class="val ellipsis" style={{ color: seg.kind === 'boss' ? '#e5484d' : undefined }}>
            {seg.name}
          </div>
          <Bar value={seg.progress} color={seg.kind === 'boss' ? '#e5484d' : SEGMENT_KIND_COLORS[seg.kind] ?? '#ffd23f'} />
          <div class="sub">
            reste {fmtDistance(seg.remainingM)} · moy. {fmtGrade(seg.avgGrade)} · max {fmtGrade(seg.maxGrade)} · {fmtChrono(seg.elapsedS)}
          </div>
        </div>
      )}
      <NextClimbTile stats={stats} climbs={!!climbs} />
    </div>
  );
}
