// Météo du départ : prévisions des 7 prochains jours le long du parcours. Pour chaque heure de départ,
// ce que le sportif rencontrera à l'heure où il passera à chaque endroit (vent de face ou de dos selon sa
// direction, pluie reçue, températures), noté de 0 à 100 en moyenne sur le temps passé en route ; meilleurs
// départs et détail du départ choisi.
import {
  bestDepartures,
  DEPARTURE_WINDOW_H,
  departureForecast,
  departureVerdict,
  fmtDistance,
  HOUR_MS,
  SPORT_INFO,
  type Sport,
  type DepartureForecast,
  type RouteForecast,
  type RouteProfile,
} from '@pixel-ride/shared';
import { useEffect, useMemo, useState } from 'preact/hooks';
import { errorText } from '../lib/api';
import { adminApi, Field } from './ui';

/** Vitesses moyennes proposées selon le sport (km/h, pauses comprises). */
const SPEEDS: Record<Sport, number[]> = {
  bike: Array.from({ length: 21 }, (_, i) => 15 + i),
  trail: Array.from({ length: 11 }, (_, i) => 4 + i),
  hike: Array.from({ length: 9 }, (_, i) => 2 + i / 2),
};
/** Dernière vitesse choisie, retenue pour chaque sport (le vélo garde l'ancienne clé). */
const speedKey = (sport: Sport) => (sport === 'bike' ? 'qdw.forecast.speed' : `qdw.forecast.speed.${sport}`);

const fmtDay = (t: number) => new Date(t).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric', month: 'short' });
const fmtDayShort = (t: number) => new Date(t).toLocaleDateString('fr-FR', { weekday: 'short', day: 'numeric' });
const fmtHour = (t: number) => new Date(t).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }).replace(':', ' h ');
const fmtWhen = (t: number) => `${fmtDay(t)} à ${fmtHour(t)}`;
const fmtDuration = (ms: number) => {
  const min = Math.round(ms / 60_000);
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, '0')}`;
};
const fmtTemp = (v: number | null) => (v == null || !Number.isFinite(v) ? '—' : `${Math.round(v)} °C`);
const pct = (x: number) => `${Math.round(x * 100)} %`;

/** Classe de couleur d'une note (du rouge au vert). */
const scoreClass = (s: number) => `fc-s${s >= 80 ? 5 : s >= 65 ? 4 : s >= 45 ? 3 : s >= 25 ? 2 : 1}`;

function windText(d: DepartureForecast): string {
  const h = Math.abs(d.headKmh);
  if (h < 2) return 'neutre en moyenne (de côté ou faible)';
  return `${d.headKmh > 0 ? 'de face' : 'de dos'} en moyenne (${Math.round(h)} km/h)`;
}

function rainText(d: DepartureForecast): string {
  if (d.rainMm < 0.1 && d.wetShare < 0.01) return 'sec';
  return `≈ ${d.rainMm.toLocaleString('fr-FR')} mm en route · ${pct(d.wetShare)} du parcours sous la pluie`;
}

/** Flèche du vent par rapport au sportif (vers le haut : il pousse vers l'avant). */
function RelArrow({ deg, label }: { deg: number; label: string }) {
  return (
    <span class="fc-arrow" style={{ transform: `rotate(${deg}deg)` }} aria-hidden="true" title={label}>
      ↑
    </span>
  );
}

export function ForecastPanel({ routeId, profile, sport, onClose }: { routeId: string; profile: RouteProfile; sport: Sport; onClose: () => void }) {
  const [data, setData] = useState<RouteForecast | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  const speeds = SPEEDS[sport];
  const storedSpeed = () => {
    let v = NaN;
    try {
      v = Number(localStorage.getItem(speedKey(sport)));
    } catch {
      // Stockage indisponible : vitesse habituelle du sport.
    }
    return speeds.includes(v) ? v : SPORT_INFO[sport].typicalKmh;
  };
  const [speed, setSpeed] = useState(storedSpeed);
  useEffect(() => setSpeed(storedSpeed()), [sport]);
  const [chosen, setChosen] = useState<number | null>(null);

  useEffect(() => {
    const ctl = new AbortController();
    setError(null);
    adminApi<RouteForecast>(`/routes/${encodeURIComponent(routeId)}/forecast`, { signal: ctl.signal })
      .then((f) => !ctl.signal.aborted && setData(f))
      .catch((e) => !ctl.signal.aborted && (e as Error).name !== 'AbortError' && setError(errorText(e)));
    return () => ctl.abort();
  }, [routeId, run]);

  // Départs possibles : chaque heure ronde des 72 prochaines heures.
  const deps = useMemo(() => {
    if (!data) return [];
    const start = Math.ceil(Date.now() / HOUR_MS) * HOUR_MS;
    return Array.from({ length: DEPARTURE_WINDOW_H }, (_, h) => departureForecast(data, profile, start + h * HOUR_MS, speed));
  }, [data, profile, speed]);
  const best = useMemo(() => bestDepartures(deps, 3, 3), [deps]);
  const sel = deps.find((d) => d.departure === chosen) ?? best[0] ?? deps[0] ?? null;

  // Une ligne par jour, une colonne par heure (heure locale).
  const days = useMemo(() => {
    const rows: { label: string; short: string; cells: (DepartureForecast | null)[] }[] = [];
    for (const d of deps) {
      const label = fmtDay(d.departure);
      let row = rows[rows.length - 1];
      if (!row || row.label !== label) {
        row = { label, short: fmtDayShort(d.departure), cells: Array.from({ length: 24 }, () => null) };
        rows.push(row);
      }
      row.cells[new Date(d.departure).getHours()] = d;
    }
    return rows;
  }, [deps]);

  const changeSpeed = (v: number) => {
    setSpeed(v);
    try {
      localStorage.setItem(speedKey(sport), String(v));
    } catch {
      // Stockage indisponible : réglage gardé pour cette page seulement.
    }
  };

  return (
    <section class="panel accent stack forecast-panel" aria-busy={!data && !error}>
      <h3>MÉTÉO DU DÉPART · 7 PROCHAINS JOURS</h3>
      <p class="muted">
        Pour chaque heure de départ : le vent (de face ou de dos selon votre direction), la pluie et la température à l’heure où vous passerez à chaque
        endroit du parcours, à votre vitesse moyenne. La note (de 0, à éviter, à 100, idéal) est la moyenne, sur tout le temps passé en route, de la
        note des conditions à chaque instant.
      </p>
      {!data && !error && (
        <p class="blink" role="status">
          Prévisions le long du parcours…
        </p>
      )}
      {error && (
        <div class="stack">
          <div class="error-box">{error}</div>
          <div class="row">
            <button type="button" class="btn small" onClick={() => setRun((n) => n + 1)}>
              RÉESSAYER
            </button>
          </div>
        </div>
      )}
      {data && (
        <>
          <div class="form-grid">
            <Field label="Vitesse moyenne (pauses comprises)">
              <select value={speed} onChange={(e) => changeSpeed(Number((e.target as HTMLSelectElement).value))}>
                {speeds.map((v) => (
                  <option key={v} value={v}>
                    {v.toLocaleString('fr-FR')} km/h
                  </option>
                ))}
              </select>
            </Field>
            <div class="stack fc-duration">
              <span class="muted">Durée estimée</span>
              <strong>
                {fmtDuration((profile.totalDist / (speed / 3.6)) * 1000)} pour {fmtDistance(profile.totalDist)}
              </strong>
            </div>
          </div>

          {best.length > 0 && (
            <div class="stack">
              <h4>MEILLEURS DÉPARTS</h4>
              <div class="row">
                {best.map((d) => (
                  <button
                    key={d.departure}
                    type="button"
                    class={`btn small fc-best ${scoreClass(d.score)}`}
                    aria-pressed={sel?.departure === d.departure}
                    onClick={() => setChosen(d.departure)}
                  >
                    {fmtWhen(d.departure)} · {d.score}
                  </button>
                ))}
              </div>
            </div>
          )}

          <p class="muted fc-grid-help">
            Note des conditions selon le jour et l’heure de départ : cliquez une heure pour le détail. Les derniers jours sont les moins sûrs.
          </p>
          <div class="fc-grid-wrap">
            <table class="fc-grid">
              <caption class="sr-only">Note des conditions selon le jour et l’heure de départ</caption>
              <thead>
                <tr>
                  <th scope="col">
                    <span class="sr-only">Jour</span>
                  </th>
                  {Array.from({ length: 24 }, (_, h) => (
                    <th key={h} scope="col">
                      {h}h
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {days.map((row) => (
                  <tr key={row.label}>
                    <th scope="row" title={row.label}>
                      <span aria-hidden="true">{row.short}</span>
                      <span class="sr-only">{row.label}</span>
                    </th>
                    {row.cells.map((d, h) => (
                      <td key={h}>
                        {d && (
                          <button
                            type="button"
                            class={`fc-cell ${d.complete ? scoreClass(d.score) : 'fc-none'}`}
                            aria-pressed={sel?.departure === d.departure}
                            aria-label={
                              d.complete
                                ? `Départ ${fmtWhen(d.departure)} : conditions ${departureVerdict(d.score)}, ${d.score} sur 100`
                                : `Départ ${fmtWhen(d.departure)} : prévisions trop courtes pour toute la sortie`
                            }
                            title={d.complete ? `${fmtWhen(d.departure)} : ${departureVerdict(d.score)} (${d.score})` : 'Prévisions trop courtes pour toute la sortie'}
                            onClick={() => setChosen(d.departure)}
                          >
                            {d.complete ? d.score : '—'}
                          </button>
                        )}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {sel && (
            <div class="stack fc-detail" aria-live="polite">
              <h4>
                DÉPART {fmtWhen(sel.departure).toUpperCase()} · ARRIVÉE VERS {fmtHour(sel.arrival).toUpperCase()}
              </h4>
              <p class={`fc-verdict ${sel.complete ? scoreClass(sel.score) : 'fc-none'}`}>
                {sel.complete
                  ? `Conditions ${departureVerdict(sel.score)} : ${sel.score} / 100 en moyenne sur la sortie`
                  : 'Prévisions trop courtes pour toute la sortie : choisissez un départ plus tôt.'}
              </p>
              <dl class="climb-stats">
                <div>
                  <dt>Vent</dt>
                  <dd>{windText(sel)}</dd>
                  <dd class="climb-track">
                    vent moyen {sel.windMean} km/h · face {pct(sel.share.face)} · dos {pct(sel.share.dos)} · côté {pct(sel.share.cote)}
                  </dd>
                </div>
                <div>
                  <dt>Rafales</dt>
                  <dd>{sel.gustMean} km/h en moyenne</dd>
                  <dd class="climb-track">jusqu’à {sel.gustMax} km/h</dd>
                </div>
                <div>
                  <dt>Pluie</dt>
                  <dd>{rainText(sel)}</dd>
                  {sel.probMax > 0 && (
                    <dd class="climb-track">
                      risque max {sel.probMax} % (km {Math.round(sel.probMaxAtM / 1000)})
                    </dd>
                  )}
                </div>
                <div>
                  <dt>Température</dt>
                  <dd>{fmtTemp(sel.tempMean)} en moyenne</dd>
                  <dd class="climb-track">
                    {fmtTemp(sel.tempMin)} → {fmtTemp(sel.tempMax)} · ressenti {fmtTemp(sel.feelsMean)} en moyenne (min {fmtTemp(sel.feelsMin)})
                  </dd>
                </div>
                {sel.sky && (
                  <div>
                    <dt>Ciel</dt>
                    <dd>{sel.sky}</dd>
                  </div>
                )}
                <div>
                  <dt>Nuit</dt>
                  <dd>{sel.nightShare < 0.01 ? 'tout de jour' : sel.nightShare > 0.99 ? 'tout de nuit' : `${pct(sel.nightShare)} du parcours de nuit`}</dd>
                </div>
              </dl>
              <div class="table-wrap fc-table">
                <table class="admin">
                  <caption class="muted">Le long du parcours, à l’heure de votre passage (flèche : le vent par rapport à vous, vers le haut il pousse)</caption>
                  <thead>
                    <tr>
                      <th scope="col">Km</th>
                      <th scope="col">Note</th>
                      <th scope="col">Passage</th>
                      <th scope="col">Temp.</th>
                      <th scope="col">Pluie</th>
                      <th scope="col">Vent</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sel.samples.map((s) => (
                      <tr key={s.distM}>
                        <td>{Math.round(s.distM / 1000)}</td>
                        <td>
                          {s.score == null ? (
                            '—'
                          ) : (
                            <span class={`fc-mini ${scoreClass(s.score)}`} title={`Conditions ${departureVerdict(s.score)} à ce moment`}>
                              {s.score}
                            </span>
                          )}
                        </td>
                        <td class="fc-pass">
                          <span class="fc-hour">{fmtHour(s.t)}</span>
                          {s.night && <span class="fc-night"> · nuit</span>}
                        </td>
                        <td>{fmtTemp(s.temp)}</td>
                        <td class="fc-rain">
                          {s.rain == null ? '—' : s.rain < 0.1 ? 'sec' : `${s.rain.toLocaleString('fr-FR', { maximumFractionDigits: 1 })} mm/h`}
                          {s.prob != null && s.prob >= 20 ? ` (${Math.round(s.prob)} %)` : ''}
                        </td>
                        <td class={`fc-wind fc-${s.label === 'FACE' ? 'face' : s.label === 'DOS' ? 'dos' : 'cote'}`}>
                          {s.arrowDeg != null && <RelArrow deg={s.arrowDeg} label={s.label ?? ''} />}{' '}
                          {s.label ?? '—'} {s.wind != null ? `${s.wind} km/h` : ''}
                          {s.gust != null && s.gust >= 40 ? ` (rafales ${Math.round(s.gust)})` : ''}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <p class="muted small-print">
            Prévisions Open-Meteo.com (CC BY 4.0), mises à jour toutes les heures, en {data.points.length} points du parcours. Au-delà de deux ou
            trois jours, à prendre avec prudence : elles changent encore d’un jour à l’autre.
          </p>
        </>
      )}
      <div class="row">
        <button type="button" class="btn secondary" onClick={onClose}>
          FERMER
        </button>
      </div>
    </section>
  );
}
