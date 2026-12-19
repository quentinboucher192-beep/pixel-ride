// Plusieurs personnes en direct en même temps : une carte commune (parcours et positions dans la
// couleur de chacun) et une fiche par direct ; SUIVRE ouvre le direct de la personne (/p/<slug>).
import { asSport, fmtKm, fmtPaceOrSpeed, SPORT_INFO, type SessionInfo } from '@pixel-ride/shared';
import type { FunctionComponent } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { personPath } from '../lib/athletes';
import { navigate } from '../lib/router';
import { Footer, TopBar } from '../pages/Layout';
import { useLiveFeeds, type LiveFeed } from './multiLive';
import type { MultiMapProps } from './MultiMap';

let mapModule: Promise<FunctionComponent<MultiMapProps>> | null = null;

function follow(s: SessionInfo) {
  navigate(s.athleteSlug ? personPath(s.athleteSlug) : `/replay/${s.id}`);
}

function LiveCard({ s, feed }: { s: SessionInfo; feed: LiveFeed | undefined }) {
  const sport = SPORT_INFO[asSport(s.sport)];
  const st = feed?.stats;
  const speed = st ? fmtPaceOrSpeed(st.paused ? 0 : st.speedKmh, sport.pace) : null;
  return (
    <div class="list-item live-card">
      <span class="swatch" style={{ background: s.athleteColor || undefined }} aria-hidden="true" />
      <span class="grow">
        <strong>{s.athleteName || sport.athlete}</strong>
        {s.simFactor ? <span class="chip sun">SIMULATION ×{s.simFactor}</span> : null}
        <span class="block muted">
          {sport.emoji} {s.routeName}
        </span>
        {st && (
          <span class="block">
            {fmtKm(st.distDoneM)} / {fmtKm(st.distDoneM + st.distRemainingM)}
            {st.paused ? ' · EN PAUSE' : speed ? ` · ${speed.value} ${speed.unit}` : ''}
            {st.hidden ? ' · position masquée' : ''}
          </span>
        )}
        {feed?.finished && <span class="block muted">Arrivée : direct terminé.</span>}
      </span>
      <button class="btn small go" onClick={() => follow(s)}>
        SUIVRE ▶
      </button>
    </div>
  );
}

export function MultiLiveScreen({ sessions, privateCount, onChange }: { sessions: SessionInfo[]; privateCount: number; onChange: () => void }) {
  const feeds = useLiveFeeds(sessions, onChange);
  const [MapView, setMap] = useState<FunctionComponent<MultiMapProps> | null>(null);
  const [mapError, setMapError] = useState(false);

  useEffect(() => {
    mapModule ??= import('./MultiMap').then((m) => m.default);
    mapModule.then(
      (m) => setMap(() => m),
      () => setMapError(true),
    );
  }, []);

  return (
    <>
      <TopBar />
      <main class="page multi-live">
        <h1 class="row" style={{ gap: '8px' }}>
          <span class="live-dot blink" aria-hidden="true" />
          {sessions.length} DIRECTS EN COURS
        </h1>
        <div class="multi-map panel dark">
          {MapView ? <MapView sessions={sessions} feeds={feeds} onPick={follow} /> : <div class="blink">{mapError ? 'Carte indisponible.' : 'CHARGEMENT…'}</div>}
        </div>
        <div class="list">
          {sessions.map((s) => (
            <LiveCard key={s.id} s={s} feed={feeds[s.id]} />
          ))}
        </div>
        {privateCount > 0 && (
          <p class="muted wrap">{privateCount === 1 ? 'Un autre direct est privé' : `${privateCount} autres directs sont privés`} : il faut le lien d'invitation reçu.</p>
        )}
      </main>
      <Footer />
    </>
  );
}
