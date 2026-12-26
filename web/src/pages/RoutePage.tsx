// Page d'un parcours : carte, profil, checkpoints, segments, sorties terminées avec replay.
import {
  asSport,
  decodeProfile,
  fmtChrono,
  fmtDate,
  fmtDistance,
  fmtGrade,
  fmtKm,
  fmtMeters,
  fmtPaceOrSpeed,
  SPORT_INFO,
  type Checkpoint,
  type CompactProfile,
  type RouteProfile,
  type Segment,
  type SessionInfo,
  type SessionSummary,
  type Announcement,
} from '@pixel-ride/shared';
import type { FunctionComponent } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ZoomControls } from '../live/canvas';
import { ProfileView } from '../live/ProfileView';
import type { RouteMapProps } from '../live/RouteMap';
import { api, errorText } from '../lib/api';
import { CHECKPOINT_COLORS, CHECKPOINT_LABELS, SEGMENT_LABELS } from '../lib/palette';
import { useAthletes } from '../lib/athletes';
import { linkProps } from '../lib/router';
import { setAdminFlag } from '../lib/admin';
import { broadcastSimulation } from '../lib/simlive';
import { Footer, TopBar } from './Layout';
import { Upcoming } from './Upcoming';
import { virtualName } from '../live/player';
import { SegmentSortBar, sortSegments, useSegmentSort } from './SegmentSort';
import { Stars, type RouteCard } from './Levels';

interface RouteDetail {
  route: RouteCard;
  profile: CompactProfile;
  checkpoints: Checkpoint[];
  segments: Segment[];
  sessions: (SessionInfo & { summary: SessionSummary | null })[];
  isAdmin?: boolean;
  /** Sorties annoncées sur ce parcours. */
  upcoming?: Announcement[];
}

/** « 12,3 » (km, une décimale). */
function kmText(m: number): string {
  return (m / 1000).toFixed(1).replace('.', ',');
}

export function RoutePage({ slug }: { slug: string }) {
  const athletes = useAthletes();
  const [data, setData] = useState<{ detail: RouteDetail; profile: RouteProfile } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [MapComp, setMapComp] = useState<FunctionComponent<RouteMapProps> | null>(null);
  const controls = useRef<ZoomControls | null>(null);

  const [deleting, setDeleting] = useState<string | null>(null);
  const [launching, setLaunching] = useState(false);
  const [segSort, setSegSort] = useSegmentSort('parcours');

  const launchSim = async (detail: RouteDetail) => {
    setLaunching(true);
    try {
      const sport = asSport(detail.route.sport);
      await broadcastSimulation(detail.route.id, detail.route.name, 60, SPORT_INFO[sport].simFlatKmh, sport);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setLaunching(false);
    }
  };

  const removeReplay = async (s: SessionInfo) => {
    const what = s.simFactor ? 'cette simulation' : 'cette sortie';
    if (!confirm(`Supprimer définitivement ${what} du ${fmtDate(s.startedAt)} (trace, messages, temps) ?`)) return;
    setDeleting(s.id);
    try {
      await api(`/api/admin/sessions/${encodeURIComponent(s.id)}`, { method: 'DELETE', noToken: true });
      setData((cur) => (cur ? { ...cur, detail: { ...cur.detail, sessions: cur.detail.sessions.filter((x) => x.id !== s.id) } } : cur));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setDeleting(null);
    }
  };

  useEffect(() => {
    setData(null);
    setError(null);
    api<RouteDetail>(`/api/routes/${encodeURIComponent(slug)}`)
      .then((d) => {
        setAdminFlag(!!d.isAdmin);
        setData({ detail: d, profile: decodeProfile(d.profile) });
      })
      .catch((e) => setError(errorText(e)));
    import('../live/RouteMap')
      .then((m) => setMapComp(() => m.default))
      .catch(() => setError('Impossible de charger la carte.'));
  }, [slug]);

  const d = data?.detail;
  const sport = asSport(d?.route.sport);
  // Plusieurs personnes suivies : chaque sortie dit de qui elle est.
  const several = (athletes?.length ?? 0) > 1;
  const speedLine = (kmh: number) => {
    const v = fmtPaceOrSpeed(kmh, SPORT_INFO[sport].pace);
    return `${v.value} ${v.unit}`;
  };
  return (
    <>
      <TopBar />
      <main class="page">
        {error && <div class="error-box">{error}</div>}
        {!data && !error && <div class="blink">CHARGEMENT…</div>}
        {d && data && (
          <>
            <div class="stack" style={{ gap: '6px' }}>
              <h1>{d.route.name}</h1>
              <div class="kv">
                <span>{fmtKm(d.route.distanceM)}</span>
                <span>D+ {fmtMeters(d.route.gainM)}</span>
                <span>D− {fmtMeters(d.route.lossM)}</span>
                <span>
                  alt. {fmtMeters(d.route.minEle)} → {fmtMeters(d.route.maxEle)}
                </span>
                <Stars n={d.route.stars} />
                <span class="chip">
                  {SPORT_INFO[sport].emoji} {SPORT_INFO[sport].label.toUpperCase()}
                </span>
              </div>
              {d.route.description && <p>{d.route.description}</p>}
              <Upcoming items={d.upcoming ?? []} title="SORTIE PRÉVUE SUR CE PARCOURS" showPerson={several} showRoute={false} />
              <div class="row">
                {d.isAdmin && (
                  <button class="btn go" disabled={launching} onClick={() => void launchSim(d)}>
                    ▶ SIMULER EN DIRECT POUR TOUS
                  </button>
                )}
                <a class={`btn ${d.isAdmin ? 'secondary' : 'go'}`} {...linkProps(`/simulation/${d.route.slug}`)} style={{ textDecoration: 'none' }}>
                  ▶ APERÇU LOCAL
                </a>
                <a
                  class="btn secondary"
                  href={`/api/routes/${encodeURIComponent(d.route.slug)}/export.gpx`}
                  download={`${d.route.slug}.gpx`}
                  style={{ textDecoration: 'none' }}
                  aria-label={`Télécharger le parcours « ${d.route.name} » en GPX`}
                >
                  ⬇ GPX
                </a>
                <span class="muted">
                  Un {virtualName(sport).toLowerCase()} {SPORT_INFO[sport].verb} le parcours en temps accéléré.{' '}
                  {d.isAdmin
                    ? `En direct : visible par tous (×60, ${SPORT_INFO[sport].simFlatKmh.toLocaleString('fr-FR')} km/h sur le plat). Aperçu : sur ce navigateur seulement.`
                    : 'Aperçu sur ce navigateur seulement.'}
                </span>
              </div>
            </div>
            <div class="viewport">
              <div class="stage" style={{ height: 'min(50vh, 420px)' }}>{MapComp && <MapComp profile={data.profile} checkpoints={d.checkpoints} segments={d.segments} color={d.route.color} />}</div>
              <div class="profile">
                <ProfileView
                  profile={data.profile}
                  checkpoints={d.checkpoints}
                  segments={d.segments}
                  routeColor={d.route.color}
                  distOnRouteM={0}
                  moving={false}
                  passed={new Set()}
                  controls={controls}
                  fit
                  showRider={false}
                />
                <div class="overlay-tools" style={{ flexDirection: 'row', top: '4px' }}>
                  <button class="btn icon small" onClick={() => controls.current?.zoomIn()} aria-label="Zoomer sur le profil">
                    +
                  </button>
                  <button class="btn icon small" onClick={() => controls.current?.zoomOut()} aria-label="Dézoomer le profil">
                    −
                  </button>
                  <button class="btn icon small secondary" onClick={() => controls.current?.recenter()} aria-label="Voir tout le profil">
                    ⌖
                  </button>
                </div>
              </div>
            </div>

            <section class="panel stack">
              <h2>SAVE POINTS</h2>
              {d.checkpoints.length === 0 && <div class="muted">Aucun checkpoint défini.</div>}
              <div class="list">
                {d.checkpoints.map((c) => (
                  <div class="list-item" key={c.id}>
                    <span class="swatch" style={{ background: CHECKPOINT_COLORS[c.kind] }} />
                    <span class="nowrap">km {fmtKm(c.distM).replace(/\u00a0km$/, '')}</span>
                    <span class="grow">
                      <strong>{c.name}</strong> · {CHECKPOINT_LABELS[c.kind]}
                      {c.note && <span class="muted"> — {c.note}</span>}
                    </span>
                  </div>
                ))}
              </div>
            </section>

            <section class="panel stack">
              <h2>SEGMENTS</h2>
              {d.segments.length === 0 && <div class="muted">Aucun segment défini.</div>}
              {d.segments.length > 1 && <SegmentSortBar sort={segSort} onChange={setSegSort} />}
              <div class="list seg-list">
                {sortSegments(d.segments, segSort).map((s) => (
                  <div class="list-item" key={s.id}>
                    <span class="swatch" style={{ background: s.color }} />
                    <span class="grow">
                      <strong>{s.name}</strong> · {SEGMENT_LABELS[s.kind]}
                    </span>
                    <span class="muted">
                      km {kmText(s.startM)} → {kmText(s.endM)} · {fmtDistance(s.endM - s.startM)} · D+ {fmtMeters(s.gainM)} · {fmtGrade(s.avgGrade)} (max{' '}
                      {fmtGrade(s.maxGrade)})
                    </span>
                  </div>
                ))}
              </div>
            </section>

            <section class="panel stack">
              <h2>SORTIES ET REPLAYS</h2>
              {d.sessions.length === 0 && <div class="muted">Aucune sortie terminée visible sur ce parcours (les simulations terminées apparaissent ici aussi).</div>}
              <div class="list">
                {d.sessions.map((s) => (
                  <div class="list-item" key={s.id}>
                    <span class="grow">
                      {s.simFactor ? (
                        <>
                          <span class="chip sun">SIMULATION</span>{' '}
                        </>
                      ) : null}
                      {several && s.athleteName && !s.simFactor ? (
                        <>
                          <span class="swatch" style={{ background: s.athleteColor }} aria-hidden="true" /> <strong>{s.athleteName}</strong> ·{' '}
                        </>
                      ) : null}
                      <strong>{fmtDate(s.startedAt)}</strong>
                      {s.summary && (
                        <span class="muted">
                          {' '}
                          · {fmtKm(s.summary.distM)} · {fmtChrono(s.summary.elapsedS)} · {speedLine(s.summary.avgMovingKmh)}
                          {s.summary.arrived ? ' · STAGE CLEAR' : ''}
                        </span>
                      )}
                    </span>
                    <a class="btn small go" {...linkProps(`/replay/${s.id}`)} style={{ textDecoration: 'none' }}>
                      ▶ REPLAY
                    </a>
                    {d.isAdmin && (
                      <button class="btn small danger" disabled={deleting === s.id} onClick={() => void removeReplay(s)}>
                        SUPPRIMER
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
      </main>
      <Footer />
    </>
  );
}
