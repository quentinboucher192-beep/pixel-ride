// Écran du lecteur : direct (prise de focus du site) ou replay d'une sortie terminée.
import { fmtAgo, fmtDate, type ChatMessage, fmtDuration, isClimbKind, nearestHour, routeWindClasses, simSpeedLabel, SPORT_INFO, uniformField, type WindField } from '@pixel-ride/shared';
import type { FunctionComponent } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ApiError, errorText } from '../lib/api';
import { useNow, usePrefs, useSubscribe } from '../lib/hooks';
import { setPrefs } from '../lib/prefs';
import { sfx } from '../lib/sound';
import { MusicButton, SoundButton } from '../pages/Layout';
import { AlertsButton } from './Alerts';
import { broadcastSimulation, nearestSimFactor } from '../lib/simlive';
import type { ZoomControls } from './canvas';
import { Chat } from './Chat';
import { MediaGallery, MediaViewer, mediaLabel } from './Media';
import { Hud } from './Hud';
import { Player, virtualName } from './player';
import { ProfileView } from './ProfileView';
import type { RealMapProps } from './RealMap';
import { RetroView } from './RetroView';
import { ShareModal } from './Share';
import { PassesTable, SegmentsTable, SummaryTable } from './StageClear';
import { Timeline } from './Timeline';
import { WindFlow, type WindViewSource } from './WindFlow';
import { loadWindField } from '../lib/windfield';
import { WIND_TRACE_COLORS } from '../lib/palette';

export interface PlayerScreenProps {
  sessionId: string;
  messagesEnabled: boolean;
  turnstileSiteKey: string | null;
  shareUrl: string | null;
  /** Le direct vient de se terminer (le site repasse en STAGE CLEAR). */
  onFinished?: () => void;
  /** Accès refusé (jeton manquant ou périmé). */
  onForbidden?: () => void;
  backLink?: { label: string; onClick: () => void };
  /** Mode simulation : cycliste virtuel sur ce parcours (identifiant d'URL), rien n'est envoyé. */
  simulateSlug?: string;
}

let realMapModule: Promise<FunctionComponent<RealMapProps>> | null = null;
function loadRealMap() {
  realMapModule ??= import('./RealMap').then((m) => m.default);
  return realMapModule;
}

export function PlayerScreen(props: PlayerScreenProps) {
  const [player, setPlayer] = useState<Player | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let p: Player | null = null;
    let cancelled = false;
    setPlayer(null);
    setError(null);
    (props.simulateSlug ? Player.simulate(props.simulateSlug) : Player.load(props.sessionId))
      .then((loaded) => {
        if (cancelled) loaded.destroy();
        else {
          p = loaded;
          setPlayer(loaded);
        }
      })
      .catch((e) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 403) props.onForbidden?.();
        setError(errorText(e));
      });
    return () => {
      cancelled = true;
      p?.destroy();
    };
  }, [props.sessionId, props.simulateSlug]);

  if (error) {
    return (
      <div class="page">
        <div class="error-box">{error}</div>
        {props.backLink && (
          <button class="btn secondary" onClick={props.backLink.onClick}>
            {props.backLink.label}
          </button>
        )}
      </div>
    );
  }
  if (!player) {
    return (
      <div class="title-screen">
        <div class="title blink">CHARGEMENT…</div>
      </div>
    );
  }
  return <PlayerView player={player} {...props} />;
}

function PlayerView(props: PlayerScreenProps & { player: Player }) {
  const { player } = props;
  useSubscribe(player.subscribe);
  const prefs = usePrefs();
  const now = useNow(1000);
  const [share, setShare] = useState(false);
  const [openMedia, setOpenMedia] = useState<ChatMessage | null>(null);
  const [follow, setFollow] = useState(true);
  const [RealMap, setRealMap] = useState<FunctionComponent<RealMapProps> | null>(null);
  const [mapError, setMapError] = useState<string | null>(null);
  const stageControls = useRef<ZoomControls | null>(null);
  const profileControls = useRef<ZoomControls | null>(null);
  const windView: WindViewSource = useRef(null);
  const finishedNotified = useRef(false);

  const view = player.view();
  const stats = view.stats;
  const live = player.mode === 'live';
  const liveRun = player.stillLive;
  const passed = useMemo(() => player.passedIds(view.t, stats), [view.t, stats, player.passes.length]);

  useEffect(() => {
    if (prefs.view === 'map' && !RealMap) {
      loadRealMap()
        .then((C) => setRealMap(() => C))
        .catch(() => setMapError('Impossible de charger la carte. Vérifiez la connexion.'));
    }
  }, [prefs.view]);

  useEffect(() => {
    if (player.isLive && !liveRun && !finishedNotified.current) {
      finishedNotified.current = true;
      const id = setTimeout(() => props.onFinished?.(), 2500);
      return () => clearTimeout(id);
    }
  }, [liveRun]);

  // Raccourcis clavier : ← → espace L M V + − (attachés dès l'affichage, sans attendre l'image suivante)
  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey) return;
      if (tag === 'BUTTON' && (e.key === ' ' || e.key === 'Enter')) return;
      switch (e.key) {
        case 'ArrowLeft':
          player.pause();
          player.step(-1);
          break;
        case 'ArrowRight':
          player.pause();
          player.step(1);
          break;
        case ' ':
          sfx.ui('click');
          player.togglePlay();
          break;
        case 'l':
        case 'L':
          sfx.ui('confirm');
          player.goLive();
          break;
        case 'm':
        case 'M':
          sfx.ui('click');
          setPrefs({ view: prefs.view === 'map' ? 'retro' : 'map' });
          break;
        case 'v':
        case 'V':
          sfx.ui(prefs.wind ? 'off' : 'on');
          setPrefs({ wind: !prefs.wind });
          break;
        case '+':
        case '=':
          sfx.ui('click');
          stageControls.current?.zoomIn();
          break;
        case '-':
        case '_':
          sfx.ui('click');
          stageControls.current?.zoomOut();
          break;
        default:
          return;
      }
      e.preventDefault();
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [player, prefs.view]);

  // Direct simulé par le serveur : le temps du cycliste virtuel avance `simFactor` fois plus vite.
  const simFactor = player.isSim ? null : (player.session.simFactor ?? null);
  const extraS =
    live && liveRun && !player.isSim && !player.signalLost && player.statsClientAt
      ? simFactor
        ? Math.min(5, Math.max(0, (now - player.statsClientAt) / 1000)) * simFactor
        : Math.min(60, Math.max(0, (now - player.statsClientAt) / 1000))
      : 0;
  const ageS = stats ? Math.max(0, (now - stats.t) / 1000) : null;
  const heading = stats && !stats.hidden ? stats.headingDeg : null;
  const distOnRoute = stats?.distOnRouteM ?? 0;
  const moving = !!stats && !stats.paused && stats.speedKmh > 1 && (player.playing || (live && liveRun && !player.signalLost));

  // Vent réel autour du parcours à l'heure affichée (direct, simulation, aperçu ou replay) ;
  // à défaut, la mesure faite à la position du cycliste, appliquée partout.
  const weather = view.weather;
  const windHour = nearestHour(view.t || Date.now());
  const windPath = player.isSim
    ? `/api/routes/${encodeURIComponent(player.route.slug)}/wind?t=${windHour}`
    : `/api/sessions/${encodeURIComponent(player.session.id)}/wind?t=${windHour}`;
  const [gridField, setGridField] = useState<WindField | null>(null);
  useEffect(() => {
    let alive = true;
    loadWindField(windPath).then((f) => {
      if (alive && f) setGridField(f);
    });
    return () => {
      alive = false;
    };
  }, [windPath]);
  const pointField = useMemo(
    () => (weather ? uniformField(weather.t, weather.windKmh, weather.windDirDeg) : null),
    [weather?.t, weather?.windKmh, weather?.windDirDeg],
  );
  const windField = gridField ?? pointField;
  const windOn = prefs.wind && !!windField;
  // Trace colorée selon le vent : de dos (bleu), de côté (gris) ou de face (rouge), au vent réel de l'heure affichée.
  const windClasses = useMemo(
    () => (windOn && windField ? routeWindClasses(player.profile.lat, player.profile.lon, player.profile.step, windField) : null),
    [windOn, windField, player.profile],
  );
  const windTitle = gridField
    ? 'Flux de vent réels (prévisions Open-Meteo), couleur selon la force ; trace colorée : de dos en bleu, de face en rouge (V)'
    : 'Vent mesuré à sa position (Open-Meteo), couleur selon la force ; trace colorée : de dos en bleu, de face en rouge (V)';
  // Repères 📷 de la carte : toutes les photos en direct, celles déjà prises à l'instant affiché en replay.
  const mapMedia = useMemo(
    () =>
      player.media
        .filter((m) => m.media!.lat != null && m.media!.lon != null && (live || m.media!.t <= view.t))
        .map((m) => ({ id: m.id, lat: m.media!.lat!, lon: m.media!.lon!, label: mediaLabel(m, player.riderName) })),
    [player.media, live, live ? 0 : Math.floor(view.t / 5000)],
  );
  const openMediaId = (id: string) => setOpenMedia(player.media.find((m) => m.id === id) ?? null);
  const viewerItem = openMedia && player.media.find((m) => m.id === openMedia.id);

  const commonViewProps = {
    profile: player.profile,
    checkpoints: player.checkpoints,
    segments: player.segments,
    routeColor: player.route.color,
    points: player.points,
    count: view.count,
    pos: view.pos,
    heading,
    distOnRouteM: distOnRoute,
    passed,
    controls: stageControls,
    onFollowChange: setFollow,
    windView,
    windClasses,
  };

  return (
    <div class="live-screen">
      <div class="main stack" style={{ gap: '0' }}>
        <div class="live-head" style={{ marginBottom: '8px' }}>
          {props.backLink && (
            <button class="btn small secondary" onClick={props.backLink.onClick}>
              {props.backLink.label}
            </button>
          )}
          <div class="route-name">
            {player.isSim ? (
              <span class="chip sun" title="Simulation calculée dans ce navigateur seulement">
                APERÇU LOCAL
              </span>
            ) : liveRun ? (
              <span class="nowrap">
                <span class={`live-dot${live ? ' blink' : ''}`} aria-hidden="true" />
                LIVE ·{' '}
              </span>
            ) : (
              <span class="chip sun">REPLAY</span>
            )}{' '}
            {simFactor && (
              <>
                <span class="chip sun" title={`${player.riderName} lancé depuis l'administration`}>
                  SIMULATION ×{simFactor}
                </span>{' '}
              </>
            )}
            {player.route.name}
          </div>
          <AlertsButton />
          <SoundButton />
          <MusicButton />
          <button class={`btn small ${prefs.crt ? 'on' : 'secondary'}`} onClick={() => setPrefs({ crt: !prefs.crt })} aria-pressed={prefs.crt} title="Effet écran cathodique">
            CRT
          </button>
          <button class="btn small blue" onClick={() => setPrefs({ view: prefs.view === 'map' ? 'retro' : 'map' })} title="Changer de vue (M)">
            {prefs.view === 'map' ? 'VUE RÉTRO' : 'CARTE'}
          </button>
          {liveRun && props.shareUrl && (
            <button class="btn small go" onClick={() => setShare(true)}>
              PARTAGER
            </button>
          )}
        </div>

        <div class="viewport">
          <div class="stage" data-view={prefs.view}>
            {prefs.view === 'map' ? (
              RealMap ? (
                <RealMap {...commonViewProps} layer={prefs.layer} retro={prefs.retroMap} media={mapMedia} onMediaOpen={openMediaId} />
              ) : (
                <div class="title-screen" style={{ minHeight: '100%' }}>
                  <div class="title small">{mapError ?? 'CHARGEMENT DE LA CARTE…'}</div>
                </div>
              )
            ) : (
              <RetroView {...commonViewProps} />
            )}
            {windOn && (prefs.view !== 'map' || RealMap) && (
              <>
                <WindFlow field={windField!} source={windView} halo={prefs.view === 'map'} />
                <div class="wind-legend">
                  <span class="wind-keys" aria-label="Trace : vent de dos en bleu, de côté en gris, de face en rouge">
                    <span>
                      <i style={{ background: WIND_TRACE_COLORS[0] }} />
                      DOS
                    </span>
                    <span>
                      <i style={{ background: WIND_TRACE_COLORS[2] }} />
                      CÔTÉ
                    </span>
                    <span>
                      <i style={{ background: WIND_TRACE_COLORS[4] }} />
                      FACE
                    </span>
                  </span>
                  <a class="wind-credit" href="https://open-meteo.com/" target="_blank" rel="noopener noreferrer">
                    Vent : Open-Meteo
                  </a>
                </div>
              </>
            )}
            <div class="overlay-tools">
              <button class="btn icon small" onClick={() => stageControls.current?.zoomIn()} aria-label="Zoomer" title="Zoomer (+)">
                +
              </button>
              <button class="btn icon small" onClick={() => stageControls.current?.zoomOut()} aria-label="Dézoomer" title="Dézoomer (−)">
                −
              </button>
              <button
                class={`btn icon small ${follow ? 'on' : 'secondary'}`}
                onClick={() => stageControls.current?.recenter()}
                aria-label="Suivre la position"
                title="Suivre la position"
                aria-pressed={follow}
              >
                ⌖
              </button>
              {windField && (
                <button
                  class={`btn icon small wind-btn ${prefs.wind ? 'on' : 'secondary'}`}
                  onClick={() => setPrefs({ wind: !prefs.wind })}
                  aria-label="Flux de vent"
                  title={windTitle}
                  aria-pressed={prefs.wind}
                >
                  <svg width="16" height="16" viewBox="0 0 8 8" shape-rendering="crispEdges" fill="currentColor" aria-hidden="true">
                    <rect x="4" y="1" width="1" height="1" />
                    <rect x="5" y="2" width="1" height="1" />
                    <rect x="0" y="3" width="7" height="1" />
                    <rect x="5" y="4" width="1" height="1" />
                    <rect x="4" y="5" width="1" height="1" />
                    <rect x="1" y="6" width="3" height="1" />
                    <rect x="2" y="0" width="2" height="1" />
                  </svg>
                </button>
              )}
            </div>
            {prefs.view === 'map' && (
              <div class="overlay-tools left" style={{ top: 'auto', bottom: '28px' }}>
                <select
                  aria-label="Fond de carte"
                  value={prefs.layer}
                  onChange={(e) => setPrefs({ layer: (e.target as HTMLSelectElement).value as typeof prefs.layer })}
                  style={{ width: 'auto', fontSize: '16px', padding: '2px 4px' }}
                >
                  <option value="cyclosm">CyclOSM</option>
                  <option value="osm">OSM</option>
                  <option value="topo">OpenTopoMap</option>
                </select>
                <button class={`btn small ${prefs.retroMap ? 'on' : 'secondary'}`} onClick={() => setPrefs({ retroMap: !prefs.retroMap })} aria-pressed={prefs.retroMap}>
                  FILTRE RÉTRO
                </button>
              </div>
            )}
            <div class="banners">
              {!live && (
                <div class="banner replay">
                  {liveRun ? (player.isSim ? 'RETOUR ARRIÈRE — ● LIVE pour revenir à la simulation' : 'REPLAY — ● LIVE pour revenir au direct') : 'REPLAY'}
                </div>
              )}
              {live && player.isSim && player.simHeld && <div class="banner pause">SIMULATION SUSPENDUE</div>}
              {live && liveRun && player.signalLost ? (
                <div class="banner lost">
                  SIGNAL PERDU…
                  {player.lostSince ? ` dernière position ${fmtAgo((now - player.lostSince) / 1000)}` : ''}
                </div>
              ) : (
                stats?.paused && !stats.arrived && <div class="banner pause">PAUSE · {fmtDuration(stats.pauseCurrentS + extraS)}</div>
              )}
              {stats?.offRoute && !stats.hidden && <div class="banner off">HORS PISTE ({stats.offRouteM} m)</div>}
              {stats?.hidden && <div class="banner private">ZONE PRIVÉE : position masquée</div>}
            </div>
            <div class="toasts" aria-live="polite">
              {player.toasts.map((t) => (
                <div key={t.id} class={`toast ${t.kind}`}>
                  {t.text}
                </div>
              ))}
            </div>
          </div>
          <div class="profile">
            <ProfileView
              profile={player.profile}
              checkpoints={player.checkpoints}
              segments={player.segments}
              routeColor={player.route.color}
              distOnRouteM={distOnRoute}
              moving={moving}
              passed={passed}
              controls={profileControls}
              showRider={!stats?.hidden}
              sport={player.sport}
            />
            <div class="overlay-tools" style={{ flexDirection: 'row', top: '4px' }}>
              <button class="btn icon small" onClick={() => profileControls.current?.zoomIn()} aria-label="Zoomer sur le profil">
                +
              </button>
              <button class="btn icon small" onClick={() => profileControls.current?.zoomOut()} aria-label="Dézoomer le profil">
                −
              </button>
              <button class="btn icon small secondary" onClick={() => profileControls.current?.recenter()} aria-label="Recentrer le profil sur la position">
                ⌖
              </button>
            </div>
          </div>
        </div>
        <Timeline player={player} t={view.t} />
      </div>

      <div class="side stack">
        <Hud
          stats={stats}
          weather={view.weather}
          live={live && liveRun && !player.isSim}
          sim={player.isSim}
          simFactor={simFactor}
          massKg={player.massKg}
          sport={player.sport}
          climbs={player.segments.some((s) => isClimbKind(s.kind))}
          extraS={extraS}
          ageS={ageS}
          viewers={player.viewers}
          delayMin={player.delayMin}
        />
        <div class="side-rest">
          {live && liveRun && !player.isSim && !player.connected && <div class="warn-box">Connexion au direct perdue, reconnexion…</div>}
          {player.isSim && <SimPanel player={player} />}
          {player.isLive && !player.isSim ? (
            <Chat player={player} enabled={props.messagesEnabled} siteKey={props.turnstileSiteKey} onOpenMedia={setOpenMedia} />
          ) : (
            player.summary && (
              <div class="panel stack">
                <h3>RÉCAP · {fmtDate(player.session.startedAt)}</h3>
                <SummaryTable summary={player.summary} sport={player.sport} />
                <SegmentsTable summary={player.summary} sport={player.sport} />
                <PassesTable summary={player.summary} />
              </div>
            )
          )}
          {!player.isSim && <MediaGallery sessionId={player.session.id} items={player.media} riderName={player.riderName} onOpen={setOpenMedia} />}
        </div>
      </div>

      {viewerItem && (
        <MediaViewer
          sessionId={player.session.id}
          items={player.media}
          current={viewerItem}
          riderName={player.riderName}
          onChange={setOpenMedia}
          onClose={() => setOpenMedia(null)}
          onSeek={(t) => player.seek(t)}
        />
      )}
      {share && props.shareUrl && <ShareModal url={props.shareUrl} title={`Que des watts — ${player.route.name}`} onClose={() => setShare(false)} />}
    </div>
  );
}


/** Réglages de l'aperçu local : suspendre le temps, vitesse du cycliste virtuel, recommencer, diffuser (admin). */
function SimPanel({ player }: { player: Player }) {
  const [kmh, setKmh] = useState(player.simFlatKmh);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = player.stillLive;
  const factor = nearestSimFactor(player.speed);
  return (
    <section class="panel stack" aria-label="Aperçu local">
      <h3>APERÇU LOCAL</h3>
      <p class="muted">
        {virtualName(player.sport)} : il parcourt ce tracé en temps accéléré, ralenti en montée, avec des arrêts aux ravitos et aux sommets. Cet aperçu tourne seulement dans
        ce navigateur : un autre onglet ou un autre appareil ne le voit pas.
      </p>
      {player.canBroadcast && (
        <div class="stack">
          <button
            class="btn go"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                await broadcastSimulation(player.route.id, player.route.name, factor, kmh, player.sport);
              } catch (e) {
                setError(errorText(e));
              } finally {
                setBusy(false);
              }
            }}
          >
            DIFFUSER À TOUS (×{factor})
          </button>
          <p class="muted">Lance la même simulation en vrai direct : tout le monde la voit sur la page d'accueil.</p>
          {error && <div class="error-box">{error}</div>}
        </div>
      )}
      <p class="muted">Accélération du temps : liste VITESSE sous l'écran (×1 à ×1200).</p>
      <div class="row">
        <button class={`btn small ${player.simHeld ? 'on' : 'secondary'}`} disabled={!running} onClick={() => player.toggleSimHold()} aria-pressed={player.simHeld}>
          {player.simHeld ? 'REPRENDRE' : 'SUSPENDRE'}
        </button>
      </div>
      <label>
        <span class="lbl">Vitesse sur le plat</span>
        <select value={kmh} onChange={(e) => setKmh(Number((e.target as HTMLSelectElement).value))}>
          {SPORT_INFO[player.sport].simSpeeds.map((v) => (
            <option key={v} value={v}>
              {simSpeedLabel(player.sport, v)}
            </option>
          ))}
        </select>
      </label>
      <div class="row">
        <button class="btn small go" onClick={() => player.startSim(kmh)}>
          {running ? 'RECOMMENCER' : 'REJOUER UNE SIMULATION'}
        </button>
      </div>
    </section>
  );
}
