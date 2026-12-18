// Écran STAGE CLEAR : récapitulatif de la sortie, temps par segment, passages aux checkpoints.
import { fmtChrono, fmtClock, fmtDuration, fmtInt, fmtKm, fmtMeters, fmtSpeed, type SessionSummary } from '@pixel-ride/shared';
import type { ComponentChildren } from 'preact';

export function SummaryTable({ summary }: { summary: SessionSummary }) {
  const rows: [string, string][] = [
    ['Distance', fmtKm(summary.distM)],
    ['Temps total', fmtChrono(summary.elapsedS)],
    ['En mouvement', fmtChrono(summary.movingS)],
    ['Pauses', `${fmtDuration(summary.pauseS)} (${summary.pauseCount})`],
    ['Moyenne (mouvement)', `${fmtSpeed(summary.avgMovingKmh)} km/h`],
    ['Moyenne (globale)', `${fmtSpeed(summary.avgTotalKmh)} km/h`],
    ['Vitesse max', `${fmtSpeed(summary.maxSpeedKmh)} km/h`],
    ['D+', fmtMeters(summary.gainDoneM)],
    ...(summary.kcal != null ? ([['Énergie (estimation)', `~${fmtInt(summary.kcal)} kcal`]] as [string, string][]) : []),
    ['Messages reçus', String(summary.messagesCount)],
  ];
  return (
    <table class="scores">
      <tbody>
        {rows.map(([k, v]) => (
          <tr key={k}>
            <td>{k}</td>
            <td class="num">{v}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function SegmentsTable({ summary }: { summary: SessionSummary }) {
  if (!summary.segments.length) return null;
  return (
    <table class="scores">
      <thead>
        <tr>
          <th>SEGMENT</th>
          <th class="num">TEMPS</th>
          <th class="num">MOY.</th>
        </tr>
      </thead>
      <tbody>
        {summary.segments.map((s) => (
          <tr key={s.segmentId}>
            <td>
              {s.kind === 'boss' ? '☠ ' : ''}
              {s.name}
            </td>
            <td class="num">{fmtChrono(s.durationS)}</td>
            <td class="num">{fmtSpeed(s.avgSpeedKmh)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function PassesTable({ summary }: { summary: SessionSummary }) {
  if (!summary.passes.length) return null;
  return (
    <table class="scores">
      <thead>
        <tr>
          <th>SAVE POINT</th>
          <th class="num">HEURE</th>
          <th class="num">CHRONO</th>
        </tr>
      </thead>
      <tbody>
        {summary.passes.map((p) => (
          <tr key={p.checkpointId}>
            <td>{p.name}</td>
            <td class="num">{fmtClock(p.t)}</td>
            <td class="num">{fmtChrono(p.elapsedS)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function StageClear(props: {
  summary: SessionSummary;
  routeName: string;
  riderName: string;
  arrived: boolean;
  /** Fin d'un direct simulé (cycliste virtuel). */
  sim?: boolean;
  children?: ComponentChildren;
}) {
  const { summary } = props;
  return (
    <div class="page stage-clear">
      <div class="panel accent stack">
        {props.sim && (
          <p class="center">
            <span class="chip sun">SIMULATION</span>
          </p>
        )}
        <h1>{props.arrived ? 'STAGE CLEAR !' : 'FIN DE PARTIE'}</h1>
        <p class="center">
          {props.riderName} {props.arrived ? 'a bouclé' : 'a terminé sa sortie sur'} <strong>{props.routeName}</strong>.
        </p>
        <SummaryTable summary={summary} />
        <SegmentsTable summary={summary} />
        <PassesTable summary={summary} />
        {props.children}
      </div>
    </div>
  );
}
