import './styles.css';
import { loadFonts } from './lib/fonts';

import { asSport, type Announcement, type AthleteInfo, type SessionInfo, type SessionSummary } from '@pixel-ride/shared';
import { render } from 'preact';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { MultiLiveScreen } from './live/MultiLive';
import { PlayerScreen } from './live/PlayerScreen';
import { virtualName } from './live/player';
import { StageClear } from './live/StageClear';
import { api, errorText } from './lib/api';
import { setAdminFlag } from './lib/admin';
import { personPath, personSlug, type PublicAthlete } from './lib/athletes';
import { initMusic } from './lib/music';
import { applyCrt } from './lib/prefs';
import { syncAlerts } from './lib/alerts';
import { navigate, usePath } from './lib/router';
import { installUiSounds } from './lib/sound';
import { captureLiveToken, getLiveToken, setLiveToken, shareLink } from './lib/token';
import { LevelsPage } from './pages/Levels';
import { Footer } from './pages/Layout';
import { PairPage } from './pages/Pair';
import { PersonPage } from './pages/Person';
import { RoutePage } from './pages/RoutePage';
import { TitleScreen } from './pages/Title';

export interface SiteState {
  mode: 'idle' | 'live' | 'stage_clear';
  session: SessionInfo | null;
  summary?: SessionSummary | null;
  needsToken: boolean;
  shareToken?: string | null;
  messagesEnabled: boolean;
  turnstileSiteKey: string | null;
  isAdmin: boolean;
  delayMin: number;
  riderName: string;
  /** Tous les directs en cours (session à null : direct privé, il faut le lien d'invitation). */
  lives?: { session: SessionInfo | null; needsToken: boolean; shareToken?: string | null }[];
  athletes?: PublicAthlete[];
  /** Sorties annoncées à venir (toutes les personnes, ou celle de la page). */
  upcoming?: Announcement[];
  /** Personne de la page (/p/<slug>), sinon null. */
  athlete?: AthleteInfo | null;
}

const POLL_MS = 30_000;
const DISMISS_KEY = 'pixelride.stageClearSeen';

/** État du site (ou de la page d'une personne), relu toutes les 30 s et au retour sur l'onglet. */
function useSiteState(slug: string | null) {
  const [state, setState] = useState<SiteState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setState(null);
    setError(null);
  }, [slug]);

  const refresh = useCallback(async () => {
    if (timer.current) clearTimeout(timer.current);
    try {
      const s = await api<SiteState>(slug ? `/api/state?athlete=${encodeURIComponent(slug)}` : '/api/state');
      setAdminFlag(!!s.isAdmin);
      setState(s);
      setError(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      timer.current = setTimeout(() => void refresh(), POLL_MS);
    }
  }, [slug]);

  useEffect(() => {
    void refresh();
    const onVis = () => {
      if (!document.hidden) void refresh();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [refresh]);

  return { state, error, refresh };
}

function InvitationScreen({ onToken }: { onToken: () => void }) {
  const [link, setLink] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const submit = (e: Event) => {
    e.preventDefault();
    const m = /[?&]k=([A-Za-z0-9_-]{8,200})/.exec(link.trim());
    if (!m) {
      setErr('Ce lien ne contient pas d’invitation. Collez le lien complet reçu (…/live?k=…).');
      return;
    }
    setLiveToken(m[1]);
    onToken();
  };
  return (
    <main class="title-screen">
      <h1 class="logo-big" style={{ fontSize: 'clamp(20px, 6vw, 40px)' }}>
        QUE DES WATTS
      </h1>
      <div class="panel accent stack" style={{ maxWidth: '520px', width: '100%' }}>
        <h2 class="blink">UN LIVE EST EN COURS</h2>
        <p>Accès sur invitation : ouvrez le lien qu’on vous a envoyé, ou collez-le ci-dessous.</p>
        <form class="stack" onSubmit={submit}>
          <label>
            <span class="lbl">Lien d'invitation</span>
            <input value={link} onInput={(e) => setLink((e.target as HTMLInputElement).value)} placeholder="https://…/live?k=…" autocomplete="off" />
          </label>
          {err && <div class="error-box">{err}</div>}
          <button class="btn go" type="submit">
            REJOINDRE LE DIRECT
          </button>
        </form>
      </div>
      <Footer />
    </main>
  );
}

function StageClearScreen({ state, onContinue }: { state: SiteState; onContinue: () => void }) {
  const s = state.session!;
  return (
    <main>
      <StageClear
        summary={state.summary!}
        routeName={s.routeName}
        riderName={s.simFactor ? `Le ${virtualName(asSport(s.sport)).toLowerCase()}` : s.athleteName || state.riderName}
        arrived={!!state.summary?.arrived}
        sim={!!s.simFactor}
        sport={s.sport}
      >
        <div class="row">
          <button class="btn go" onClick={() => navigate(`/replay/${s.id}`)}>
            ▶ VOIR LE REPLAY
          </button>
          <span class="spacer" />
          <button class="btn secondary" onClick={onContinue}>
            CONTINUER
          </button>
        </div>
      </StageClear>
      <Footer />
    </main>
  );
}

function App() {
  const path = usePath();
  const person = personSlug(path);
  const { state, error, refresh } = useSiteState(person);
  const [seen, setSeen] = useState<string | null>(() => sessionStorage.getItem(DISMISS_KEY));

  // Appairage du téléphone : jamais caché par un direct ou un écran de fin.
  if (path === '/appairer' || path === '/appairer/') return <PairPage />;

  if (!state) {
    return (
      <main class="title-screen">
        <h1 class="logo-big">
          QUE DES
          <br />
          WATTS
        </h1>
        {error ? (
          <>
            <div class="error-box">{error}</div>
            <div class="row" style={{ justifyContent: 'center' }}>
              <button class="btn" onClick={() => void refresh()}>
                RÉESSAYER
              </button>
              {person && (
                <button class="btn secondary" onClick={() => navigate('/')}>
                  ACCUEIL
                </button>
              )}
            </div>
          </>
        ) : (
          <div class="title blink">CHARGEMENT…</div>
        )}
      </main>
    );
  }

  // Prise de focus : pendant un direct, tout le site n'affiche que le direct ; plusieurs personnes en
  // direct : la carte commune, puis le direct de chacun sur sa page.
  if (state.mode === 'live') {
    const lives = state.lives ?? [];
    const visible = lives.map((l) => l.session).filter((s): s is SessionInfo => !!s);
    if (!person && visible.length >= 2) return <MultiLiveScreen sessions={visible} privateCount={lives.length - visible.length} onChange={() => void refresh()} />;
    if (state.needsToken || !state.session) return <InvitationScreen onToken={() => void refresh()} />;
    const token = state.shareToken ?? getLiveToken();
    const s = state.session;
    const othersLive = (state.athletes ?? []).some((a) => a.live && a.id !== s.athleteId);
    // Lien partagé : la page de la personne (celui de l'accueil pour la personne principale, comme avant).
    const page = s.athleteSlug && (person || s.athleteId !== 'main') ? personPath(s.athleteSlug) : null;
    return (
      <PlayerScreen
        key={s.id}
        sessionId={s.id}
        messagesEnabled={state.messagesEnabled}
        turnstileSiteKey={state.turnstileSiteKey}
        shareUrl={shareLink(token, page)}
        onFinished={() => void refresh()}
        onForbidden={() => void refresh()}
        backLink={person && othersLive ? { label: '◀ TOUS LES DIRECTS', onClick: () => navigate('/') } : undefined}
      />
    );
  }

  if (state.mode === 'stage_clear' && state.session && state.summary && seen !== state.session.id && !path.startsWith('/replay/')) {
    return (
      <StageClearScreen
        state={state}
        onContinue={() => {
          sessionStorage.setItem(DISMISS_KEY, state.session!.id);
          setSeen(state.session!.id);
          navigate(person ? personPath(person) : '/', true);
        }}
      />
    );
  }

  const replay = /^\/replay\/([A-Za-z0-9_-]+)\/?$/.exec(path);
  if (replay) {
    return (
      <PlayerScreen
        key={replay[1]}
        sessionId={replay[1]}
        messagesEnabled={false}
        turnstileSiteKey={null}
        shareUrl={null}
        backLink={{ label: '◀ RETOUR', onClick: () => (history.length > 1 ? history.back() : navigate('/niveaux')) }}
      />
    );
  }
  const sim = /^\/simulation\/([A-Za-z0-9_-]+)\/?$/.exec(path);
  if (sim) {
    return (
      <PlayerScreen
        key={`sim-${sim[1]}`}
        sessionId=""
        simulateSlug={sim[1]}
        messagesEnabled={false}
        turnstileSiteKey={null}
        shareUrl={null}
        backLink={{ label: '◀ PARCOURS', onClick: () => navigate(`/routes/${sim[1]}`) }}
      />
    );
  }
  const route = /^\/routes\/([A-Za-z0-9_-]+)\/?$/.exec(path);
  if (route) return <RoutePage slug={route[1]} />;
  if (path === '/niveaux' || path === '/niveaux/') return <LevelsPage />;
  if (person) return <PersonPage slug={person} />;
  return <TitleScreen athletes={state.athletes ?? []} upcoming={state.upcoming ?? []} />;
}

loadFonts();
captureLiveToken();
applyCrt();
initMusic();
installUiSounds();
void syncAlerts();
render(<App />, document.getElementById('app')!);
