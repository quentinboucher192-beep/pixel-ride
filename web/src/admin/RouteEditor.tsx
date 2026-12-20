// Éditeur d'un parcours : infos, GPX, checkpoints (clic / glisser), segments (profil / 2 clics / découpage
// automatique), montées proposées.
import {
  asSport,
  type Sport,
  CHECKPOINT_KINDS,
  RouteMatcher,
  SEGMENT_KINDS,
  SEGMENT_KIND_COLORS,
  decodeProfile,
  fmtDistance,
  fmtGrade,
  fmtKm,
  fmtMeters,
  profileAt,
  segmentStats,
  type Checkpoint,
  type CheckpointKind,
  type AutoSegment,
  type ClimbSuggestion,
  type CompactProfile,
  type FoundClimb,
  type Segment,
  type SegmentKind,
} from '@pixel-ride/shared';
import { useMemo, useRef, useState } from 'preact/hooks';
import { CHECKPOINT_LABELS, SEGMENT_LABELS } from '../lib/palette';
import type { RouteCard } from '../pages/Levels';
import { SegmentSortBar, sortSegments, useSegmentSort } from '../pages/SegmentSort';
import { AutoSegmentsPanel } from './AutoSegments';
import { ClimbCard, ClimbsPanel } from './ClimbsPanel';
import { ForecastPanel } from './ForecastPanel';
import { EditorMap, type EditorMapApi } from './EditorMap';
import { ProfileSelect, type ProfileSelectApi } from './ProfileSelect';
import { SimLive } from './SimLive';
import { AnnouncePanel } from './AnnouncePanel';
import { TrackEditor } from './TrackEditor';
import { trackSavedText, type TrackSaveResult } from './trackSave';
import { adminApi, Field, SportField, useAction, useLoad, val } from './ui';

interface EditorData {
  route: RouteCard;
  profile: CompactProfile;
  checkpoints: Checkpoint[];
  segments: Segment[];
  climbs: ClimbSuggestion[];
}

const SEGMENT_DEFAULT_COLORS: Record<SegmentKind, string> = SEGMENT_KIND_COLORS;

type Tool = 'none' | 'checkpoint' | 'segment';

/** Portion repérée sur le profil et la carte (montée proposée ou segment). */
interface Focus {
  key: string;
  title: string;
  startM: number;
  endM: number;
  color: string;
}

const CLIMB_COLOR = '#ffd23f';

function km(m: number) {
  return (m / 1000).toFixed(2).replace('.', ',');
}

function rejectedKey(routeId: string) {
  return `pixelride.rejectedClimbs.${routeId}`;
}
function loadRejected(routeId: string): string[] {
  try {
    return JSON.parse(localStorage.getItem(rejectedKey(routeId)) ?? '[]') as string[];
  } catch {
    return [];
  }
}

export function RouteEditor({ id }: { id: string }) {
  const { data, error, reload } = useLoad<EditorData>(`/routes/${id}`);
  const profile = useMemo(() => (data ? decodeProfile(data.profile) : null), [data?.profile]);
  const matcher = useMemo(() => (profile ? new RouteMatcher(profile) : null), [profile]);
  const act = useAction();
  const [tool, setTool] = useState<Tool>('none');
  const [firstClick, setFirstClick] = useState<number | null>(null);
  const [draftCp, setDraftCp] = useState<{ lat: number; lon: number; distM: number } | null>(null);
  const [cpForm, setCpForm] = useState<{ name: string; kind: CheckpointKind; note: string }>({ name: '', kind: 'ravito', note: '' });
  const [draftSeg, setDraftSeg] = useState<{ startM: number; endM: number } | null>(null);
  const [segForm, setSegForm] = useState<{ name: string; kind: SegmentKind; color: string }>({ name: '', kind: 'montee', color: SEGMENT_DEFAULT_COLORS.montee });
  const [rejected, setRejected] = useState<string[]>(() => loadRejected(id));
  const [pinned, setPinned] = useState<Focus | null>(null);
  const [hovered, setHovered] = useState<Focus | null>(null);
  const [editingTrack, setEditingTrack] = useState(false);
  const [autoOpen, setAutoOpen] = useState(false);
  const [autoPreview, setAutoPreview] = useState<Segment[] | null>(null);
  const [segSort, setSegSort] = useSegmentSort('editeur');
  // Côtes autour du parcours : panneau ouvert, côtes affichées sur la carte, côte choisie.
  const [climbsOpen, setClimbsOpen] = useState(false);
  const [forecastOpen, setForecastOpen] = useState(false);
  const [shownClimbs, setShownClimbs] = useState<FoundClimb[] | null>(null);
  const [climb, setClimb] = useState<FoundClimb | null>(null);
  const mapBox = useRef<HTMLDivElement>(null);
  const mapApi = useRef<EditorMapApi | null>(null);
  const profileApi = useRef<ProfileSelectApi | null>(null);
  const checkpoints = useMemo(() => (data ? [...data.checkpoints].sort((a, b) => a.distM - b.distM) : []), [data?.checkpoints]);

  if (error) return <div class="error-box">{error}</div>;
  if (!data || !profile || !matcher) return <div class="blink">CHARGEMENT…</div>;
  const route = data.route;

  const focus = hovered ?? pinned;
  const focusStats = focus ? segmentStats(profile, focus.startM, focus.endM) : null;
  /** Survol ou focus clavier d'une ligne : aperçu ; clic sur « VOIR » : épinglé et zoom sur la carte. */
  const focusHandlers = (f: Focus) => ({
    onMouseEnter: () => setHovered(f),
    onMouseLeave: () => setHovered(null),
    onFocusIn: () => setHovered(f),
    onFocusOut: () => setHovered(null),
  });
  const togglePin = (f: Focus) => {
    if (pinned?.key === f.key) {
      setPinned(null);
      return;
    }
    setPinned(f);
    mapApi.current?.fitRange(f.startM, f.endM);
    // Le profil s'étire aussi sur la portion.
    profileApi.current?.zoomTo(f.startM, f.endM);
  };

  if (editingTrack) {
    return (
      <TrackEditor
        route={route}
        profile={profile}
        checkpoints={checkpoints}
        // Côtes du panneau CÔTES (filtres compris), sans les montées du tracé qui va changer.
        climbs={climbsOpen ? shownClimbs?.filter((c) => c.source !== 'route') : null}
        selectedClimb={climbsOpen && climb?.source !== 'route' ? climb : null}
        onClose={async (saved) => {
          setEditingTrack(false);
          setPinned(null);
          setHovered(null);
          if (saved) {
            act.setOk(saved);
            await reload();
          }
        }}
      />
    );
  }

  const onMapClick = (lat: number, lon: number) => {
    const d = matcher.global(lat, lon, null).dist;
    if (tool === 'checkpoint') {
      const at = profileAt(profile, d);
      setDraftCp({ lat: at.lat, lon: at.lon, distM: d });
    } else if (tool === 'segment') {
      if (firstClick == null) {
        setFirstClick(d);
        setDraftSeg(null);
      } else {
        selectRange(Math.min(firstClick, d), Math.max(firstClick, d));
        setFirstClick(null);
      }
    }
  };

  const selectRange = (startM: number, endM: number) => {
    setDraftSeg({ startM, endM });
    const st = segmentStats(profile, startM, endM);
    const kind: SegmentKind = st.avgGrade >= 3 ? 'montee' : st.avgGrade <= -3 ? 'descente' : 'plat';
    setSegForm((f) => ({ ...f, kind, color: SEGMENT_DEFAULT_COLORS[kind] }));
  };

  const openAuto = () => {
    setAutoOpen(true);
    setTool('none');
    setFirstClick(null);
    setDraftCp(null);
    setDraftSeg(null);
  };
  const closeAuto = () => {
    setAutoOpen(false);
    setAutoPreview(null);
    if (pinned?.key.startsWith('auto-')) setPinned(null);
    setHovered(null);
  };
  const saveAuto = async (segs: AutoSegment[]) => {
    const ok = await act.run(
      () => adminApi(`/routes/${route.id}/segments`, { method: 'PUT', body: { segments: segs.map((s) => ({ name: s.name, kind: s.kind, startM: s.startM, endM: s.endM })) } }),
      `Découpage enregistré : ${segs.length} segments.`,
    );
    if (ok) {
      closeAuto();
      void reload();
    }
  };

  const saveCheckpoint = async (e: Event) => {
    e.preventDefault();
    if (!draftCp) return;
    const ok = await act.run(
      () => adminApi(`/routes/${route.id}/checkpoints`, { body: { ...cpForm, distM: draftCp.distM } }),
      'Checkpoint ajouté.',
    );
    if (ok) {
      setDraftCp(null);
      setCpForm({ name: '', kind: cpForm.kind, note: '' });
      void reload();
    }
  };

  const saveSegment = async (e: Event) => {
    e.preventDefault();
    if (!draftSeg) return;
    const ok = await act.run(() => adminApi(`/routes/${route.id}/segments`, { body: { ...segForm, ...draftSeg } }), 'Segment ajouté.');
    if (ok) {
      setDraftSeg(null);
      setSegForm({ name: '', kind: 'montee', color: SEGMENT_DEFAULT_COLORS.montee });
      void reload();
    }
  };

  const climbKey = (c: ClimbSuggestion) => `${Math.round(c.startM)}-${Math.round(c.endM)}`;
  const overlaps = (c: ClimbSuggestion) =>
    data.segments.some((s) => Math.min(s.endM, c.endM) - Math.max(s.startM, c.startM) > 0.5 * (c.endM - c.startM));
  const climbs = data.climbs.filter((c) => !rejected.includes(climbKey(c)) && !overlaps(c));
  const draftStats = draftSeg ? segmentStats(profile, draftSeg.startM, draftSeg.endM) : null;

  return (
    <>
      <div class="row">
        <a class="btn small secondary" href="#/">
          ◀ PARCOURS
        </a>
        <h1 style={{ flex: '1 1 200px' }}>{route.name}</h1>
        <a class="btn small secondary" href={`/simulation/${route.slug}`} target="_blank" rel="noopener" title="Simulation visible seulement sur ce PC, rien n'est diffusé">
          APERÇU LOCAL
        </a>
      </div>
      <p class="muted">
        {fmtKm(route.distanceM)} · D+ {fmtMeters(route.gainM)} · D− {fmtMeters(route.lossM)} · alt. {fmtMeters(route.minEle)} → {fmtMeters(route.maxEle)}
      </p>
      <act.Feedback />
      <div class="admin-grid">
        <div class="stack">
          <div class="row">
            <button class={`btn small ${tool === 'checkpoint' ? 'on' : 'secondary'}`} onClick={() => { setTool(tool === 'checkpoint' ? 'none' : 'checkpoint'); setFirstClick(null); }} aria-pressed={tool === 'checkpoint'}>
              + CHECKPOINT
            </button>
            <button class={`btn small ${tool === 'segment' ? 'on' : 'secondary'}`} onClick={() => { setTool(tool === 'segment' ? 'none' : 'segment'); setDraftCp(null); setFirstClick(null); }} aria-pressed={tool === 'segment'}>
              + SEGMENT
            </button>
            <button
              class={`btn small ${autoOpen ? 'on' : 'secondary'}`}
              onClick={() => (autoOpen ? closeAuto() : openAuto())}
              aria-pressed={autoOpen}
              title="Découpage automatique du parcours : plats, montées, grosses montées, raidards et descentes"
            >
              DÉTECTER
            </button>
            <button
              class={`btn small ${climbsOpen ? 'on' : 'secondary'}`}
              onClick={() => {
                setClimbsOpen(!climbsOpen);
                setClimb(null);
              }}
              aria-pressed={climbsOpen}
              title="Côtes praticables à vélo à moins de 10 km du parcours : sur la carte, cliquables"
            >
              CÔTES
            </button>
            <button
              class={`btn small ${forecastOpen ? 'on' : 'secondary'}`}
              onClick={() => setForecastOpen(!forecastOpen)}
              aria-pressed={forecastOpen}
              title="Prévisions des 3 prochains jours le long du parcours, pour choisir l'heure de départ"
            >
              MÉTÉO
            </button>
            <button class="btn small blue" onClick={() => setEditingTrack(true)}>
              MODIFIER LE TRACÉ
            </button>
            <span class="tool-help">
              {tool === 'checkpoint' && 'Cliquez sur la carte : le point sera recalé sur le tracé.'}
              {tool === 'segment' && (firstClick == null ? 'Cliquez le début du segment sur la carte, ou glissez sur le profil.' : `Début à km ${km(firstClick)} : cliquez la fin.`)}
              {tool === 'none' && 'Glissez un drapeau pour le déplacer le long du tracé ; glissez sur le profil pour créer un segment.'}
            </span>
          </div>
          <div class="admin-map" ref={mapBox}>
            <EditorMap
              profile={profile}
              color={route.color}
              checkpoints={checkpoints}
              segments={autoPreview ?? data.segments}
              draft={draftCp}
              draftRange={draftSeg}
              highlight={focus ? { startM: focus.startM, endM: focus.endM, color: focus.color, labels: pinned?.key === focus.key } : null}
              apiRef={mapApi}
              climbs={climbsOpen ? shownClimbs : null}
              selectedClimb={climbsOpen ? climb : null}
              onSelectClimb={setClimb}
              climbsInert={tool !== 'none'}
              onClick={onMapClick}
              onMoveCheckpoint={(cp, distM) => void act.run(async () => {
                await adminApi(`/checkpoints/${cp.id}`, { method: 'PATCH', body: { distM } });
                await reload();
              }, `« ${cp.name} » déplacé à km ${km(distM)}.`)}
            />
          </div>
          {climbsOpen && climb && <ClimbCard c={climb} profile={profile} onZoom={() => mapApi.current?.fitPath(climb.path)} onClose={() => setClimb(null)} />}
          <ProfileSelect
            profile={profile}
            checkpoints={checkpoints}
            segments={autoPreview ?? data.segments}
            selection={draftSeg}
            highlight={focus}
            onSelect={selectRange}
            onHover={(d) => mapApi.current?.setHover(d)}
            apiRef={profileApi}
          />
          {focus && focusStats && (
            <div class="focus-caption" aria-live="polite">
              <span class="swatch" style={{ background: focus.color }} />
              <span class="grow">
                <strong>{focus.title}</strong> · début km {km(focus.startM)} · fin km {km(focus.endM)} · {fmtDistance(focusStats.lengthM)} · D+{' '}
                {fmtMeters(focusStats.gainM)} · moy. {fmtGrade(focusStats.avgGrade)} · max {fmtGrade(focusStats.maxGrade)}
              </span>
              {pinned && pinned.key === focus.key && (
                <button class="btn small secondary" onClick={() => setPinned(null)} aria-label="Ne plus mettre en évidence">
                  ✕
                </button>
              )}
            </div>
          )}

          {forecastOpen && <ForecastPanel routeId={route.id} profile={profile} sport={asSport(route.sport)} onClose={() => setForecastOpen(false)} />}

          {climbsOpen && (
            <ClimbsPanel
              routeId={route.id}
              profile={profile}
              selectedId={climb?.id ?? null}
              onSelect={(c, fromList) => {
                setClimb(c);
                if (c && fromList) {
                  mapApi.current?.fitPath(c.path);
                  mapBox.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
                }
              }}
              onShown={setShownClimbs}
              onClose={() => {
                setClimbsOpen(false);
                setClimb(null);
              }}
            />
          )}

          {autoOpen && (
            <AutoSegmentsPanel
              profile={profile}
              existing={data.segments.length}
              busy={act.busy}
              focusKey={focus?.key ?? null}
              pinnedKey={pinned?.key ?? null}
              focusHandlers={focusHandlers}
              onPin={togglePin}
              onPreview={setAutoPreview}
              onSave={(segs) => void saveAuto(segs)}
              onClose={closeAuto}
            />
          )}

          {draftCp && (
            <form class="panel accent stack" onSubmit={saveCheckpoint}>
              <h3>NOUVEAU CHECKPOINT · km {km(draftCp.distM)}</h3>
              <div class="form-grid">
                <Field label="Nom">
                  <input value={cpForm.name} maxLength={60} required autofocus onInput={(e) => setCpForm({ ...cpForm, name: val(e) })} />
                </Field>
                <Field label="Type">
                  <select value={cpForm.kind} onChange={(e) => setCpForm({ ...cpForm, kind: val(e) as CheckpointKind })}>
                    {CHECKPOINT_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {CHECKPOINT_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Note" full>
                  <input value={cpForm.note} maxLength={200} onInput={(e) => setCpForm({ ...cpForm, note: val(e) })} />
                </Field>
              </div>
              <div class="row">
                <button class="btn go" type="submit" disabled={act.busy}>
                  ENREGISTRER
                </button>
                <button class="btn secondary" type="button" onClick={() => setDraftCp(null)}>
                  ANNULER
                </button>
              </div>
            </form>
          )}

          {draftSeg && draftStats && (
            <form class="panel accent stack" onSubmit={saveSegment}>
              <h3>
                NOUVEAU SEGMENT · km {km(draftSeg.startM)} → {km(draftSeg.endM)}
              </h3>
              <p class="muted">
                {fmtDistance(draftStats.lengthM)} · D+ {fmtMeters(draftStats.gainM)} · moy. {fmtGrade(draftStats.avgGrade)} · max {fmtGrade(draftStats.maxGrade)}
              </p>
              <div class="form-grid">
                <Field label="Nom">
                  <input value={segForm.name} maxLength={60} required autofocus onInput={(e) => setSegForm({ ...segForm, name: val(e) })} />
                </Field>
                <Field label="Type">
                  <select
                    value={segForm.kind}
                    onChange={(e) => {
                      const kind = val(e) as SegmentKind;
                      setSegForm({ ...segForm, kind, color: SEGMENT_DEFAULT_COLORS[kind] });
                    }}
                  >
                    {SEGMENT_KINDS.map((k) => (
                      <option key={k} value={k}>
                        {SEGMENT_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Couleur">
                  <input type="color" value={segForm.color} onInput={(e) => setSegForm({ ...segForm, color: val(e) })} />
                </Field>
                <Field label="Début (km)">
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    max={profile.totalDist / 1000}
                    value={(draftSeg.startM / 1000).toFixed(2)}
                    onChange={(e) => setDraftSeg({ ...draftSeg, startM: Math.max(0, Number(val(e)) * 1000) })}
                  />
                </Field>
                <Field label="Fin (km)">
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    max={profile.totalDist / 1000}
                    value={(draftSeg.endM / 1000).toFixed(2)}
                    onChange={(e) => setDraftSeg({ ...draftSeg, endM: Math.min(profile.totalDist, Number(val(e)) * 1000) })}
                  />
                </Field>
              </div>
              <div class="row">
                <button class="btn go" type="submit" disabled={act.busy}>
                  ENREGISTRER
                </button>
                <button class="btn secondary" type="button" onClick={() => setDraftSeg(null)}>
                  ANNULER
                </button>
              </div>
            </form>
          )}
        </div>

        <div class="stack">
          <RouteMeta route={route} onSaved={reload} />
          <SimLive routeId={route.id} routeName={route.name} distanceM={route.distanceM} sport={asSport(route.sport)} />
          <AnnouncePanel routeId={route.id} routeName={route.name} />

          {climbs.length > 0 && (
            <section class="panel stack">
              <h3>MONTÉES PROPOSÉES</h3>
              <div class="list">
                {climbs.map((c) => {
                  const f: Focus = { key: `climb-${climbKey(c)}`, title: c.name, startM: c.startM, endM: c.endM, color: c.kind === 'boss' ? '#ff3864' : CLIMB_COLOR };
                  return (
                  <div class={`list-item${focus?.key === f.key ? ' focused' : ''}`} key={climbKey(c)} {...focusHandlers(f)}>
                    <span class="grow">
                      <button class="link-btn" onClick={() => togglePin(f)} aria-pressed={pinned?.key === f.key} title="Voir sur le profil et la carte">
                        <strong>{c.kind === 'boss' ? '☠ ' : ''}{c.name}</strong>
                      </button>
                      <br />
                      <span class="muted">
                        km {km(c.startM)} → {km(c.endM)} · {fmtDistance(c.lengthM)} · D+ {fmtMeters(c.gainM)} · {fmtGrade(c.avgGrade)}
                      </span>
                    </span>
                    <button class={`btn small ${pinned?.key === f.key ? 'on' : 'secondary'}`} onClick={() => togglePin(f)} aria-pressed={pinned?.key === f.key}>
                      VOIR
                    </button>
                    <button
                      class="btn small go"
                      disabled={act.busy}
                      onClick={async () => {
                        if (await act.run(() => adminApi(`/routes/${route.id}/segments`, { body: { name: c.name, kind: c.kind, startM: c.startM, endM: c.endM } }), 'Montée ajoutée aux segments.')) {
                          if (pinned?.key === f.key) setPinned(null);
                          setHovered(null);
                          void reload();
                        }
                      }}
                    >
                      AJOUTER
                    </button>
                    <button
                      class="btn small secondary"
                      onClick={() => {
                        const next = [...rejected, climbKey(c)];
                        setRejected(next);
                        localStorage.setItem(rejectedKey(route.id), JSON.stringify(next));
                        if (pinned?.key === f.key) setPinned(null);
                        setHovered(null);
                      }}
                    >
                      REJETER
                    </button>
                  </div>
                  );
                })}
              </div>
            </section>
          )}

          <section class="panel stack">
            <h3>CHECKPOINTS ({checkpoints.length})</h3>
            {checkpoints.length === 0 && <div class="muted">Activez « + CHECKPOINT » puis cliquez sur la carte.</div>}
            <div class="list">
              {checkpoints.map((cp) => (
                <CheckpointRow key={`${cp.id}-${cp.distM}`} cp={cp} onChanged={reload} />
              ))}
            </div>
          </section>

          <section class="panel stack">
            <div class="row">
              <h3 class="grow">SEGMENTS ({data.segments.length})</h3>
              {!autoOpen && (
                <button class="btn small secondary" onClick={openAuto} title="Découpage automatique : plats, montées, grosses montées, raidards et descentes">
                  DÉTECTER
                </button>
              )}
            </div>
            {data.segments.length === 0 && <div class="muted">Glissez sur le profil, « + SEGMENT » et deux clics sur la carte, ou « DÉTECTER » pour tout découper.</div>}
            {data.segments.length > 1 && <SegmentSortBar sort={segSort} onChange={setSegSort} />}
            <div class="list seg-list">
              {sortSegments(data.segments, segSort)
                .map((s) => {
                  const f: Focus = { key: `seg-${s.id}`, title: s.name, startM: s.startM, endM: s.endM, color: s.color };
                  return (
                    <SegmentRow
                      key={`${s.id}-${s.startM}-${s.endM}`}
                      seg={s}
                      onChanged={reload}
                      focused={focus?.key === f.key}
                      pinned={pinned?.key === f.key}
                      onPin={() => togglePin(f)}
                      focusHandlers={focusHandlers(f)}
                    />
                  );
                })}
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

function RouteMeta({ route, onSaved }: { route: RouteCard; onSaved: () => Promise<void> }) {
  const act = useAction();
  const [name, setName] = useState(route.name);
  const [description, setDescription] = useState(route.description);
  const [color, setColor] = useState(route.color);
  const [sport, setSport] = useState<Sport>(asSport(route.sport));
  const [file, setFile] = useState<File | null>(null);
  return (
    <section class="panel stack">
      <h3>INFOS DU PARCOURS</h3>
      <form
        class="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await act.run(() => adminApi(`/routes/${route.id}`, { method: 'PATCH', body: { name, description, color, sport } }), 'Infos enregistrées.')) await onSaved();
        }}
      >
        <div class="form-grid">
          <Field label="Nom">
            <input value={name} maxLength={80} required onInput={(e) => setName(val(e))} />
          </Field>
          <Field label="Couleur">
            <input type="color" value={color} onInput={(e) => setColor(val(e))} />
          </Field>
          <SportField value={sport} onChange={setSport} />
          <Field label="Description" full>
            <textarea rows={2} maxLength={500} value={description} onInput={(e) => setDescription(val(e))} />
          </Field>
        </div>
        <div class="row">
          <button class="btn go small" type="submit" disabled={act.busy}>
            ENREGISTRER
          </button>
        </div>
      </form>
      <form
        class="stack"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!file) return;
          if (!confirm('Remplacer le tracé ? Checkpoints et segments seront recalés sur le nouveau tracé (même endroit, ou même distance du départ s\'ils en sont loin).')) return;
          const form = new FormData();
          form.set('file', file);
          let result: TrackSaveResult | null = null;
          const ok = await act.run(async () => {
            result = await adminApi<TrackSaveResult>(`/routes/${route.id}/gpx`, { method: 'PUT', form });
          });
          if (ok && result) {
            act.setOk(trackSavedText('Tracé remplacé.', result));
            await onSaved();
          }
        }}
      >
        <Field label="Remplacer le GPX">
          <input type="file" accept=".gpx,application/gpx+xml,application/xml,text/xml" onChange={(e) => setFile((e.target as HTMLInputElement).files?.[0] ?? null)} />
        </Field>
        <div class="row">
          <button class="btn small" type="submit" disabled={act.busy || !file}>
            REMPLACER LE TRACÉ
          </button>
          <a class="btn small secondary" href={`/api/admin/routes/${route.id}/export.gpx`} download={`${route.slug}.gpx`}>
            EXPORTER EN GPX
          </a>
        </div>
      </form>
      <act.Feedback />
    </section>
  );
}

function CheckpointRow({ cp, onChanged }: { cp: Checkpoint; onChanged: () => Promise<void> }) {
  const act = useAction();
  const [name, setName] = useState(cp.name);
  const [kind, setKind] = useState<CheckpointKind>(cp.kind);
  const [note, setNote] = useState(cp.note);
  const dirty = name !== cp.name || kind !== cp.kind || note !== cp.note;
  return (
    <div class="list-item">
      <span class="nowrap">km {km(cp.distM)}</span>
      <input style={{ flex: '2 1 140px', width: 'auto' }} value={name} maxLength={60} aria-label="Nom du checkpoint" onInput={(e) => setName(val(e))} />
      <select style={{ flex: '1 1 160px', width: 'auto' }} value={kind} aria-label="Type" onChange={(e) => setKind(val(e) as CheckpointKind)}>
        {CHECKPOINT_KINDS.map((k) => (
          <option key={k} value={k}>
            {CHECKPOINT_LABELS[k]}
          </option>
        ))}
      </select>
      <input style={{ flex: '3 1 160px', width: 'auto' }} value={note} maxLength={200} placeholder="Note" aria-label="Note" onInput={(e) => setNote(val(e))} />
      <button class="btn small go" disabled={!dirty || act.busy} onClick={async () => {
        if (await act.run(() => adminApi(`/checkpoints/${cp.id}`, { method: 'PATCH', body: { name, kind, note } }))) await onChanged();
      }}>
        OK
      </button>
      <button class="btn small danger" disabled={act.busy} onClick={async () => {
        if (!confirm(`Supprimer le checkpoint « ${cp.name} » ?`)) return;
        if (await act.run(() => adminApi(`/checkpoints/${cp.id}`, { method: 'DELETE' }))) await onChanged();
      }}>
        ✕
      </button>
      {act.error && <div class="error-box" style={{ flexBasis: '100%' }}>{act.error}</div>}
    </div>
  );
}

function SegmentRow({
  seg,
  onChanged,
  focused,
  pinned,
  onPin,
  focusHandlers,
}: {
  seg: Segment;
  onChanged: () => Promise<void>;
  focused: boolean;
  pinned: boolean;
  onPin: () => void;
  focusHandlers: Record<string, () => void>;
}) {
  const act = useAction();
  const [name, setName] = useState(seg.name);
  const [kind, setKind] = useState<SegmentKind>(seg.kind);
  const [color, setColor] = useState(seg.color);
  const dirty = name !== seg.name || kind !== seg.kind || color !== seg.color;
  return (
    <div class={`list-item${focused ? ' focused' : ''}`} {...focusHandlers}>
      <input type="color" style={{ width: '44px', flex: 'none' }} value={color} aria-label="Couleur" onInput={(e) => setColor(val(e))} />
      <input style={{ flex: '2 1 140px', width: 'auto' }} value={name} maxLength={60} aria-label="Nom du segment" onInput={(e) => setName(val(e))} />
      <select style={{ flex: '1 1 160px', width: 'auto' }} value={kind} aria-label="Type" onChange={(e) => setKind(val(e) as SegmentKind)}>
        {SEGMENT_KINDS.map((k) => (
          <option key={k} value={k}>
            {SEGMENT_LABELS[k]}
          </option>
        ))}
      </select>
      <span class="muted" style={{ flex: '3 1 200px' }}>
        km {km(seg.startM)} → {km(seg.endM)} · D+ {fmtMeters(seg.gainM)} · {fmtGrade(seg.avgGrade)} (max {fmtGrade(seg.maxGrade)})
      </span>
      <button class={`btn small ${pinned ? 'on' : 'secondary'}`} onClick={onPin} aria-pressed={pinned}>
        VOIR
      </button>
      <button class="btn small go" disabled={!dirty || act.busy} onClick={async () => {
        if (await act.run(() => adminApi(`/segments/${seg.id}`, { method: 'PATCH', body: { name, kind, color } }))) await onChanged();
      }}>
        OK
      </button>
      <button class="btn small danger" disabled={act.busy} onClick={async () => {
        if (!confirm(`Supprimer le segment « ${seg.name} » ?`)) return;
        if (await act.run(() => adminApi(`/segments/${seg.id}`, { method: 'DELETE' }))) await onChanged();
      }}>
        ✕
      </button>
      {act.error && <div class="error-box" style={{ flexBasis: '100%' }}>{act.error}</div>}
    </div>
  );
}
