// Page d'une personne (/p/<slug>) quand elle n'est pas en direct : ses sorties et simulations en replay.
import { asSport, fmtChrono, fmtDate, fmtKm, fmtPaceOrSpeed, SPORT_INFO, type Announcement, type AthleteInfo, type SessionInfo, type SessionSummary } from '@pixel-ride/shared';
import { useEffect, useState } from 'preact/hooks';
import { api, errorText } from '../lib/api';
import { personPath, useAthletes } from '../lib/athletes';
import { linkProps } from '../lib/router';
import { Footer, TopBar } from './Layout';
import { Upcoming } from './Upcoming';

interface PersonDetail {
  athlete: AthleteInfo;
  sessions: (SessionInfo & { summary: SessionSummary | null })[];
  upcoming?: Announcement[];
}

export function PersonPage({ slug }: { slug: string }) {
  const [data, setData] = useState<PersonDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const athletes = useAthletes();

  useEffect(() => {
    setData(null);
    setError(null);
    api<PersonDetail>(`/api/athletes/${encodeURIComponent(slug)}`)
      .then(setData)
      .catch((e) => setError(errorText(e)));
  }, [slug]);

  const others = (athletes ?? []).filter((a) => a.slug !== slug);
  return (
    <>
      <TopBar />
      <main class="page person-page">
        {error && <div class="error-box">{error}</div>}
        {!data && !error && <div class="blink">CHARGEMENT…</div>}
        {data && (
          <>
            <h1 class="person-title">
              <span class="swatch" style={{ background: data.athlete.color }} aria-hidden="true" />
              <span>{data.athlete.name}</span>
            </h1>
            <p class="wrap">Pas de sortie en direct pour l'instant. Activez les 🔔 ALERTES pour être prévenu du prochain départ.</p>
            <Upcoming items={data.upcoming ?? []} title={(data.upcoming?.length ?? 0) > 1 ? 'PROCHAINES SORTIES' : 'PROCHAINE SORTIE'} />
            <section class="panel stack">
              <h2>SORTIES ET REPLAYS</h2>
              {data.sessions.length === 0 && <div class="muted">Aucune sortie visible pour l'instant.</div>}
              <div class="list">
                {data.sessions.map((s) => {
                  const sport = SPORT_INFO[asSport(s.sport)];
                  const speed = s.summary ? fmtPaceOrSpeed(s.summary.avgMovingKmh, sport.pace) : null;
                  return (
                    <div class="list-item" key={s.id}>
                      <span class="grow">
                        {s.simFactor ? (
                          <>
                            <span class="chip sun">SIMULATION</span>{' '}
                          </>
                        ) : null}
                        <strong>
                          {sport.emoji} {s.routeName}
                        </strong>
                        <span class="block muted">
                          {fmtDate(s.startedAt)}
                          {s.summary && speed && (
                            <>
                              {' '}
                              · {fmtKm(s.summary.distM)} · {fmtChrono(s.summary.elapsedS)} · {speed.value} {speed.unit}
                              {s.summary.arrived ? ' · STAGE CLEAR' : ''}
                            </>
                          )}
                        </span>
                      </span>
                      <a class="btn small go" {...linkProps(`/replay/${s.id}`)} style={{ textDecoration: 'none' }}>
                        ▶ REPLAY
                      </a>
                    </div>
                  );
                })}
              </div>
            </section>
          </>
        )}
        {others.length > 0 && (
          <section class="stack">
            <h2>LES AUTRES</h2>
            <div class="people-chips" style={{ justifyContent: 'flex-start' }}>
              {others.map((a) => (
                <a key={a.id} class="btn small secondary" {...linkProps(personPath(a.slug))}>
                  <span class="swatch" style={{ background: a.color }} aria-hidden="true" /> {a.name}
                  {a.live ? ' · EN DIRECT' : ''}
                </a>
              ))}
            </div>
          </section>
        )}
      </main>
      <Footer />
    </>
  );
}
