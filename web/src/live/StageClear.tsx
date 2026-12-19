// Écran STAGE CLEAR : récapitulatif de la sortie, temps par segment, passages aux checkpoints.
import { asSport, fmtChrono, fmtClock, fmtDuration, fmtInt, fmtKm, fmtMeters, fmtPaceOrSpeed, SPORT_INFO, type SessionSummary, type Sport } from '@pixel-ride/shared';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';

/** « 12,4 km/h » ou, à pied, « 6'12 /km ». */
export function speedText(kmh: number, sport: Sport | undefined): string {
  const f = fmtPaceOrSpeed(kmh, SPORT_INFO[asSport(sport)].pace);
  return `${f.value} ${f.unit}`;
}

export function SummaryTable({ summary, sport }: { summary: SessionSummary; sport?: Sport }) {
  const pace = SPORT_INFO[asSport(sport)].pace;
  const rows: [string, string][] = [
    ['Distance', fmtKm(summary.distM)],
    ['Temps total', fmtChrono(summary.elapsedS)],
    ['En mouvement', fmtChrono(summary.movingS)],
    ['Pauses', `${fmtDuration(summary.pauseS)} (${summary.pauseCount})`],
    [pace ? 'Allure (mouvement)' : 'Moyenne (mouvement)', speedText(summary.avgMovingKmh, sport)],
    [pace ? 'Allure (globale)' : 'Moyenne (globale)', speedText(summary.avgTotalKmh, sport)],
    [pace ? 'Meilleure allure' : 'Vitesse max', speedText(summary.maxSpeedKmh, sport)],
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

type ResultSort = { key: 'ordre' | 'temps' | 'moy'; desc: boolean };

/** En-tête cliquable : tri par cette colonne, un second clic inverse le sens. */
function SortTh(props: { label: string; title: string; col: ResultSort['key']; sort: ResultSort; onSort: (s: ResultSort) => void; num?: boolean; firstDesc?: boolean }) {
  const active = props.sort.key === props.col;
  return (
    <th class={props.num ? 'num' : undefined} aria-sort={active ? (props.sort.desc ? 'descending' : 'ascending') : 'none'}>
      <button
        type="button"
        class="th-sort"
        title={props.title}
        onClick={() => props.onSort(active ? { key: props.col, desc: !props.sort.desc } : { key: props.col, desc: !!props.firstDesc })}
      >
        {props.label}
        {active ? (props.sort.desc ? ' ▼' : ' ▲') : ''}
      </button>
    </th>
  );
}

export function SegmentsTable({ summary, sport }: { summary: SessionSummary; sport?: Sport }) {
  const [sort, setSort] = useState<ResultSort>({ key: 'ordre', desc: false });
  if (!summary.segments.length) return null;
  const rows = summary.segments.map((s, i) => ({ s, i }));
  const value = (r: (typeof rows)[number]) => (sort.key === 'temps' ? r.s.durationS : sort.key === 'moy' ? r.s.avgSpeedKmh : r.i);
  rows.sort((a, b) => (value(a) - value(b)) * (sort.desc ? -1 : 1) || a.i - b.i);
  return (
    <table class="scores">
      <thead>
        <tr>
          <SortTh label="SEGMENT" title="Trier dans l'ordre du parcours" col="ordre" sort={sort} onSort={setSort} />
          <SortTh label="TEMPS" title="Trier par temps" col="temps" sort={sort} onSort={setSort} num />
          <SortTh
            label={SPORT_INFO[asSport(sport)].pace ? 'ALLURE' : 'MOY.'}
            title="Trier par vitesse moyenne (la plus rapide d'abord)"
            col="moy"
            sort={sort}
            onSort={setSort}
            num
            firstDesc
          />
        </tr>
      </thead>
      <tbody>
        {rows.map(({ s }) => (
          <tr key={s.segmentId}>
            <td>
              {s.kind === 'boss' ? '☠ ' : ''}
              {s.name}
            </td>
            <td class="num">{fmtChrono(s.durationS)}</td>
            <td class="num">{speedText(s.avgSpeedKmh, sport)}</td>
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
  sport?: Sport;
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
        <SummaryTable summary={summary} sport={props.sport} />
        <SegmentsTable summary={summary} sport={props.sport} />
        <PassesTable summary={summary} />
        {props.children}
      </div>
    </div>
  );
}
