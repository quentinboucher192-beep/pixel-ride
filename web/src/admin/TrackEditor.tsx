// Éditeur du tracé GPX : déplacer ou supprimer des points, prolonger, supprimer / garder / redessiner une
// portion, supprimer les points d'un carré dessiné sur la carte, inverser le sens ; annuler / rétablir ; aperçu du profil ; enregistrement côté serveur (altitudes
// des portions modifiées complétées par un modèle de terrain, checkpoints et segments recalés).
import {
  buildProfile,
  cumulativeDistances,
  deleteInBox,
  deleteRange,
  deleteVertex,
  extend,
  fmtGrade,
  fmtKm,
  fmtMeters,
  fromCompactPoints,
  keepRange,
  profileAt,
  replaceRange,
  reverseTrack,
  runsInBox,
  segmentStats,
  simplifyIndices,
  softMove,
  toCompactPoints,
  type Checkpoint,
  type CompactTrackPoints,
  type FoundClimb,
  type GpxPoint,
  type LatLonBox,
  type RouteProfile,
} from '@pixel-ride/shared';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import type { MutableRef } from 'preact/hooks';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { C, CHECKPOINT_COLORS } from '../lib/palette';
import { flagIcon, rangeLatLngs, routeLatLngs, textEl, tileLayer } from '../live/RealMap';
import { attachTwoFingerHint, isTouchOnly } from '../lib/touch';
import type { RouteCard } from '../pages/Levels';
import { ClimbCard } from './ClimbsPanel';
import { climbsKey, latestClimbs, loadSavedClimbs, progressText, searchClimbs, type ClimbProgress } from './climbs';
import { ClimbOverlay } from './climbOverlay';
import { trackSavedText, type TrackSaveResult } from './trackSave';
import { kmLabel, ProfileSelect } from './ProfileSelect';
import { adminApi, useAction } from './ui';

type Mode = 'move' | 'extend-start' | 'extend-end' | 'redraw' | 'select';

interface Version {
  points: GpxPoint[];
  profile: RouteProfile;
  label: string;
}

const MAX_HISTORY = 60;
/** Au-delà, les poignées encombreraient la carte : on demande de zoomer. */
const MAX_HANDLES = 400;

export interface TrackEditorProps {
  route: RouteCard;
  profile: RouteProfile;
  checkpoints: Checkpoint[];
  /** Côtes affichées dans l'éditeur du parcours (filtres compris), s'il y en a. */
  climbs?: FoundClimb[] | null;
  /** Côte choisie dans l'éditeur du parcours : reste choisie ici. */
  selectedClimb?: FoundClimb | null;
  /** saved : message à afficher après enregistrement, null si on quitte sans enregistrer. */
  onClose: (saved: string | null) => void | Promise<void>;
}

/** D+ minimum des côtes montées ici quand elles ne viennent pas du panneau des côtes (même réglage par défaut). */
const CLIMB_MIN_GAIN = 40;

/**
 * Côtes autour du parcours pour l'éditeur de tracé : celles du panneau CÔTES si elles sont affichées,
 * sinon celles enregistrées, sinon la dernière recherche ; sinon une recherche à la demande.
 */
function useTrackClimbs(routeId: string, original: RouteProfile, given: FoundClimb[] | null | undefined) {
  const [climbs, setClimbs] = useState<FoundClimb[] | null>(() => {
    if (given?.length) return given;
    const mem = latestClimbs(routeId);
    return mem ? mem.climbs.filter((c) => c.gainM >= CLIMB_MIN_GAIN) : null;
  });
  const [checking, setChecking] = useState(climbs == null);
  const [progress, setProgress] = useState<ClimbProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => {
    if (climbs) return;
    const ctl = new AbortController();
    loadSavedClimbs(routeId, ctl.signal)
      .then((r) => !ctl.signal.aborted && r && setClimbs(r.climbs.filter((c) => c.gainM >= CLIMB_MIN_GAIN)))
      .catch(() => {})
      .finally(() => !ctl.signal.aborted && setChecking(false));
    return () => {
      ctl.abort();
      abort.current?.abort();
    };
  }, [routeId]);
  const search = () => {
    const ctl = new AbortController();
    abort.current = ctl;
    setError(null);
    setProgress({ step: 'routes', done: 0, total: 1 });
    searchClimbs(climbsKey(routeId, original, false), original, false, setProgress, ctl.signal)
      .then((r) => !ctl.signal.aborted && setClimbs(r.climbs.filter((c) => c.gainM >= CLIMB_MIN_GAIN)))
      .catch((e: Error) => !ctl.signal.aborted && e.name !== 'AbortError' && setError(e.message))
      .finally(() => !ctl.signal.aborted && setProgress(null));
  };
  const cancel = () => {
    abort.current?.abort();
    setProgress(null);
  };
  return { climbs, checking, progress, error, search, cancel };
}

export function TrackEditor({ route, profile: original, checkpoints, climbs: givenClimbs, selectedClimb, onClose }: TrackEditorProps) {
  const act = useAction();
  const [history, setHistory] = useState<{ stack: Version[]; index: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('move');
  const [selection, setSelection] = useState<{ startM: number; endM: number } | null>(null);
  const [via, setVia] = useState<{ lat: number; lon: number }[]>([]);
  const [box, setBox] = useState<LatLonBox | null>(null);
  const mapApi = useRef<TrackMapApi | null>(null);
  const tc = useTrackClimbs(route.id, original, givenClimbs);
  const [showClimbs, setShowClimbs] = useState(true);
  const [climb, setClimb] = useState<FoundClimb | null>(selectedClimb ?? null);

  useEffect(() => {
    let alive = true;
    adminApi<{ track: CompactTrackPoints }>(`/routes/${route.id}/track`)
      .then((r) => {
        if (!alive) return;
        const points = fromCompactPoints(r.track);
        setHistory({ stack: [{ points, profile: buildProfile(points), label: 'chargement' }], index: 0 });
      })
      .catch((e: Error) => alive && setLoadError(e.message));
    return () => {
      alive = false;
    };
  }, [route.id]);

  const current = history ? history.stack[history.index] : null;
  const dirty = !!history && history.index > 0;
  const canUndo = !!history && history.index > 0;
  const canRedo = !!history && history.index < history.stack.length - 1;

  /** Applique une modification : refusée (message) si le tracé obtenu n'est pas valable. */
  const apply = (label: string, fn: (pts: GpxPoint[]) => GpxPoint[]) => {
    if (!history || !current) return false;
    let points: GpxPoint[];
    let profile: RouteProfile;
    try {
      points = fn(current.points);
      profile = buildProfile(points);
    } catch (e) {
      act.setError(e instanceof Error ? e.message : 'Modification impossible.');
      return false;
    }
    const stack = [...history.stack.slice(0, history.index + 1), { points, profile, label }].slice(-MAX_HISTORY);
    setHistory({ stack, index: stack.length - 1 });
    act.setError(null);
    act.setOk(null);
    return true;
  };

  const undo = () => {
    if (!history || !canUndo) return;
    setHistory({ ...history, index: history.index - 1 });
    setSelection(null);
    act.setOk(`Annulé : ${history.stack[history.index].label}.`);
  };
  const redo = () => {
    if (!history || !canRedo) return;
    setHistory({ ...history, index: history.index + 1 });
    setSelection(null);
    act.setOk(`Rétabli : ${history.stack[history.index + 1].label}.`);
  };

  // Points du tracé dans le carré dessiné (mode SÉLECTION AU CARRÉ).
  const boxRuns = useMemo(() => (box && current ? runsInBox(current.points, box) : []), [box, current]);
  const boxCount = boxRuns.reduce((n, [a, b]) => n + b - a + 1, 0);
  const deleteBox = () => {
    if (!box || !boxCount) return;
    const holes = boxRuns.filter(([a, b]) => a > 0 && current && b < current.points.length - 1).length;
    if (apply('suppression des points du carré', (pts) => deleteInBox(pts, box))) {
      setBox(null);
      setSelection(null);
      act.setOk(
        `${boxCount.toLocaleString('fr-FR')} point${boxCount > 1 ? 's' : ''} supprimé${boxCount > 1 ? 's' : ''}` +
          (holes ? `, ${holes} trou${holes > 1 ? 's' : ''} relié${holes > 1 ? 's' : ''} en ligne droite` : '') +
          ' (Ctrl+Z pour annuler).',
      );
    }
  };

  // Raccourcis : Ctrl+Z / Ctrl+Y (ou Ctrl+Maj+Z), Échap pour sortir d'un mode, Suppr pour effacer le carré.
  const keysRef = useRef({ undo, redo, escape: () => {}, del: () => {} });
  keysRef.current = {
    undo,
    redo,
    escape: () => {
      setMode('move');
      setVia([]);
      setBox(null);
    },
    del: () => {
      if (mode === 'select') deleteBox();
    },
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT')) return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z' && !e.shiftKey) {
        e.preventDefault();
        keysRef.current.undo();
      } else if ((e.ctrlKey || e.metaKey) && (k === 'y' || (k === 'z' && e.shiftKey))) {
        e.preventDefault();
        keysRef.current.redo();
      } else if (e.key === 'Escape') keysRef.current.escape();
      else if (e.key === 'Delete' || e.key === 'Backspace') keysRef.current.del();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Quitter la page avec des modifications non enregistrées : le navigateur demande confirmation.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  if (loadError) {
    return (
      <div class="stack">
        <div class="error-box">{loadError}</div>
        <div class="row">
          <button class="btn small secondary" onClick={() => void onClose(null)}>
            ◀ RETOUR
          </button>
        </div>
      </div>
    );
  }
  if (!history || !current) return <div class="blink">CHARGEMENT DU TRACÉ…</div>;

  const preview = current.profile;
  const sel = selection && selection.endM <= preview.totalDist ? selection : null;
  const selStats = sel ? segmentStats(preview, sel.startM, sel.endM) : null;

  const quit = () => {
    if (dirty && !confirm('Quitter l\'éditeur sans enregistrer les modifications du tracé ?')) return;
    void onClose(null);
  };

  const save = async () => {
    if (!confirm('Enregistrer le nouveau tracé ? Checkpoints et segments seront recalés (même endroit, ou même distance du départ s\'ils en sont loin).')) return;
    let result: TrackSaveResult | null = null;
    const ok = await act.run(async () => {
      result = await adminApi<TrackSaveResult>(`/routes/${route.id}/track`, { method: 'PUT', body: toCompactPoints(current.points) });
    });
    if (ok && result) await onClose(trackSavedText('Tracé enregistré.', result));
  };

  const onMapClick = (lat: number, lon: number) => {
    if (mode === 'extend-end') apply('prolongement de l\'arrivée', (pts) => extend(pts, [{ lat, lon }], 'end'));
    else if (mode === 'extend-start') apply('prolongement du départ', (pts) => extend(pts, [{ lat, lon }], 'start'));
    else if (mode === 'redraw') setVia((v) => [...v, { lat, lon }]);
  };

  // Côte choisie : son tracé exact (du pied au sommet) devient des points de passage ou un prolongement.
  const climbVia = (c: FoundClimb) => c.path.map(([lat, lon]) => ({ lat, lon }));
  const climbActions = (c: FoundClimb) => {
    if (mode === 'redraw' && sel)
      return (
        <div class="row">
          <button class="btn small go" onClick={() => setVia((v) => [...v, ...climbVia(c)])}>
            PASSER PAR CETTE CÔTE
          </button>
          <span class="muted grow">Ajoute son tracé, du pied au sommet, aux points de passage (puis VALIDER).</span>
        </div>
      );
    if (mode === 'extend-end' || mode === 'extend-start') {
      const end = mode === 'extend-end';
      return (
        <div class="row">
          <button
            class="btn small go"
            onClick={() => apply(end ? 'arrivée prolongée par une côte' : 'départ prolongé par une côte', (pts) => extend(pts, end ? climbVia(c) : climbVia(c).reverse(), end ? 'end' : 'start'))}
          >
            {end ? 'PROLONGER L’ARRIVÉE PAR CETTE CÔTE' : 'PROLONGER LE DÉPART PAR CETTE CÔTE'}
          </button>
          <span class="muted grow">
            {end ? 'Relie l’arrivée au pied de la côte, puis la monte jusqu’au sommet.' : 'Part du pied de la côte, la monte, puis rejoint le départ actuel.'}
          </span>
        </div>
      );
    }
    return (
      <p class="muted">
        Pour passer par cette côte : choisissez une portion sur le profil puis REDESSINER CETTE PORTION, ou PROLONGER LE DÉPART / L’ARRIVÉE, et cliquez la côte.
      </p>
    );
  };

  const setModeFresh = (m: Mode) => {
    setMode(mode === m ? 'move' : m);
    setVia([]);
    setBox(null);
  };

  const help: Record<Mode, string> = {
    move: 'Glissez une poignée (carré blanc) pour déplacer le tracé, ou un petit carré pour ajouter un virage ; clic droit sur une poignée pour la supprimer. Glissez sur le profil pour choisir une portion.',
    select: 'Cliquez-glissez sur la carte pour dessiner un carré : les points du tracé dedans sont choisis (molette ou + / − pour zoomer).',
    'extend-start': 'Cliquez sur la carte : chaque clic ajoute un point avant le départ.',
    'extend-end': 'Cliquez sur la carte : chaque clic ajoute un point après l\'arrivée.',
    redraw: sel
      ? `Cliquez dans l'ordre les points de passage entre km ${kmLabel(sel.startM)} et km ${kmLabel(sel.endM)}, puis VALIDER. Un clic sur une côte ouvre sa fiche : PASSER PAR CETTE CÔTE.`
      : 'Choisissez d\'abord une portion sur le profil.',
  };

  return (
    <>
      <div class="row">
        <button class="btn small secondary" onClick={quit}>
          ◀ QUITTER
        </button>
        <h1 style={{ flex: '1 1 200px' }}>TRACÉ · {route.name}</h1>
      </div>
      <div class="row">
        <button class="btn small secondary" onClick={undo} disabled={!canUndo} title="Ctrl+Z">
          ANNULER
        </button>
        <button class="btn small secondary" onClick={redo} disabled={!canRedo} title="Ctrl+Y">
          RÉTABLIR
        </button>
        <button class="btn small secondary" onClick={() => { if (apply('inversion du sens', reverseTrack)) setSelection(null); }}>
          INVERSER LE SENS
        </button>
        <button class="btn small go" onClick={() => void save()} disabled={!dirty || act.busy}>
          ENREGISTRER LE TRACÉ
        </button>
      </div>
      <p class="muted">
        Avant : {fmtKm(original.totalDist)} · D+ {fmtMeters(original.totalGain)} — maintenant : {fmtKm(preview.totalDist)} · D+ {fmtMeters(preview.totalGain)} ·{' '}
        {current.points.length.toLocaleString('fr-FR')} points. L'altitude des portions ajoutées ou déplacées est estimée ici et recalculée avec un modèle de terrain à
        l'enregistrement. Pas de suivi automatique des routes : posez assez de points.
      </p>
      <act.Feedback />
      <div class="stack">
        <div class="row">
          <button class={`btn small ${mode === 'move' ? 'on' : 'secondary'}`} onClick={() => setModeFresh('move')} aria-pressed={mode === 'move'}>
            DÉPLACER
          </button>
          <button class={`btn small ${mode === 'extend-start' ? 'on' : 'secondary'}`} onClick={() => setModeFresh('extend-start')} aria-pressed={mode === 'extend-start'}>
            PROLONGER LE DÉPART
          </button>
          <button class={`btn small ${mode === 'extend-end' ? 'on' : 'secondary'}`} onClick={() => setModeFresh('extend-end')} aria-pressed={mode === 'extend-end'}>
            PROLONGER L'ARRIVÉE
          </button>
          <button class={`btn small ${mode === 'select' ? 'on' : 'secondary'}`} onClick={() => setModeFresh('select')} aria-pressed={mode === 'select'}>
            SÉLECTION AU CARRÉ
          </button>
          <span class="tool-help">{help[mode]}</span>
        </div>
        <div class="row climbs-track-row">
          {tc.climbs ? (
            <label class="check">
              <input type="checkbox" checked={showClimbs} onChange={(e) => setShowClimbs((e.target as HTMLInputElement).checked)} />
              <span>
                Côtes autour du parcours sur la carte · {tc.climbs.length} (cliquez une côte pour sa fiche et pour passer par elle)
              </span>
            </label>
          ) : tc.progress ? (
            <>
              <span class="blink grow" role="status">
                {progressText(tc.progress)}
              </span>
              <button class="btn small secondary" onClick={tc.cancel}>
                ANNULER
              </button>
            </>
          ) : tc.checking ? (
            <span class="muted">Lecture des côtes enregistrées…</span>
          ) : (
            <>
              <button class="btn small" onClick={tc.search}>
                CHERCHER LES CÔTES AUTOUR
              </button>
              <span class="muted grow">Côtes praticables à vélo à moins de 10 km du tracé d’origine, pour passer par elles.</span>
            </>
          )}
          {tc.error && <div class="error-box">{tc.error}</div>}
        </div>
        <div class="admin-map">
          <TrackMap
            original={original}
            points={current.points}
            profile={preview}
            color={route.color}
            checkpoints={checkpoints}
            selection={sel}
            mode={mode}
            via={via}
            box={mode === 'select' ? box : null}
            boxRuns={mode === 'select' ? boxRuns : []}
            onBox={setBox}
            onDeleteHandle={(k, a, b) => {
              if (apply('suppression d\'un point', (pts) => deleteVertex(pts, k, a, b))) {
                setSelection(null);
                act.setOk(k <= a ? 'Départ supprimé (Ctrl+Z pour annuler).' : k >= b ? 'Arrivée supprimée (Ctrl+Z pour annuler).' : 'Point supprimé : le tracé va droit entre ses voisins (Ctrl+Z pour annuler).');
              }
            }}
            apiRef={mapApi}
            climbs={showClimbs ? tc.climbs : null}
            selectedClimb={showClimbs ? climb : null}
            onSelectClimb={setClimb}
            onClick={onMapClick}
            onMove={(k, lat, lon, a, b) => apply('déplacement', (pts) => softMove(pts, k, lat, lon, a, b))}
            onInsert={(a, b, lat, lon) =>
              apply('nouveau virage', (pts) => {
                if (b - a >= 2) {
                  // Point existant le plus proche du milieu, entraîné en douceur jusqu'aux poignées voisines.
                  const da = profileDistOf(pts, a);
                  const mid = (da + profileDistOf(pts, b)) / 2;
                  let k = a + 1;
                  let best = Infinity;
                  let acc = da;
                  for (let i = a + 1; i < b; i++) {
                    acc += L.latLng(pts[i - 1].lat, pts[i - 1].lon).distanceTo([pts[i].lat, pts[i].lon]);
                    if (Math.abs(acc - mid) < best) {
                      best = Math.abs(acc - mid);
                      k = i;
                    }
                  }
                  return softMove(pts, k, lat, lon, a, b);
                }
                return [...pts.slice(0, a + 1), { lat, lon }, ...pts.slice(b)];
              })
            }
          />
        </div>
        {showClimbs && climb && (
          <ClimbCard c={climb} onZoom={() => mapApi.current?.fitPath(climb.path)} onClose={() => setClimb(null)} actions={climbActions(climb)} />
        )}
        <ProfileSelect profile={preview} selection={sel} onSelect={(startM, endM) => setSelection({ startM, endM })} onHover={(d) => mapApi.current?.setHover(d)} />

        {sel && selStats && mode !== 'redraw' && (
          <section class="panel accent stack">
            <h3>
              PORTION · km {kmLabel(sel.startM)} → {kmLabel(sel.endM)}
            </h3>
            <p class="muted">
              {fmtKm(selStats.lengthM)} · D+ {fmtMeters(selStats.gainM)} · moy. {fmtGrade(selStats.avgGrade)}
            </p>
            <div class="row">
              <button
                class="btn small danger"
                onClick={() => {
                  if (apply('suppression d\'une portion', (pts) => deleteRange(pts, sel.startM, sel.endM))) setSelection(null);
                }}
              >
                SUPPRIMER LA PORTION
              </button>
              <button
                class="btn small"
                onClick={() => {
                  if (apply('rognage', (pts) => keepRange(pts, sel.startM, sel.endM))) setSelection(null);
                }}
              >
                GARDER SEULEMENT CETTE PORTION
              </button>
              <button class="btn small blue" onClick={() => { setMode('redraw'); setVia([]); }}>
                REDESSINER CETTE PORTION
              </button>
              <button class="btn small secondary" onClick={() => setSelection(null)}>
                DÉSÉLECTIONNER
              </button>
            </div>
            <p class="muted">« Supprimer » relie les deux bouts en ligne droite ; « Garder » coupe tout ce qui est avant et après.</p>
          </section>
        )}

        {mode === 'select' && (
          <section class="panel accent stack">
            <h3>SÉLECTION AU CARRÉ{box ? ` · ${boxCount.toLocaleString('fr-FR')} POINT${boxCount > 1 ? 'S' : ''}` : ''}</h3>
            <p class="muted">
              {!box
                ? 'Dessinez un carré sur la carte autour des points à supprimer.'
                : !boxCount
                  ? 'Aucun point du tracé dans ce carré : dessinez-en un autre.'
                  : `${boxRuns.length} portion${boxRuns.length > 1 ? 's' : ''} du tracé dans le carré (en rose) : ${boxRunsText(current.points, boxRuns)}. Chaque trou sera relié en ligne droite (pointillés blancs) du dernier point avant au premier point après ; une portion au départ ou à l'arrivée raccourcit le tracé.`}
            </p>
            <div class="row">
              <button class="btn small danger" disabled={!boxCount} onClick={deleteBox} title="Suppr">
                SUPPRIMER CES POINTS ET RELIER
              </button>
              <button class="btn small secondary" disabled={!box} onClick={() => setBox(null)}>
                EFFACER LE CARRÉ
              </button>
              <button class="btn small secondary" onClick={() => setModeFresh('move')}>
                TERMINER
              </button>
            </div>
          </section>
        )}

        {mode === 'redraw' && (
          <section class="panel accent stack">
            <h3>REDESSINER {sel ? `· km ${kmLabel(sel.startM)} → ${kmLabel(sel.endM)}` : ''}</h3>
            <p class="muted">
              {sel ? `${via.length} point${via.length > 1 ? 's' : ''} de passage. Le nouveau chemin relie les deux bouts de la portion en passant par ces points, dans l'ordre des clics.` : 'Choisissez d\'abord une portion en glissant sur le profil.'}
            </p>
            <div class="row">
              <button
                class="btn small go"
                disabled={!sel || via.length === 0}
                onClick={() => {
                  if (sel && apply('portion redessinée', (pts) => replaceRange(pts, sel.startM, sel.endM, via))) {
                    setSelection(null);
                    setVia([]);
                    setMode('move');
                  }
                }}
              >
                VALIDER
              </button>
              <button class="btn small secondary" disabled={via.length === 0} onClick={() => setVia(via.slice(0, -1))}>
                RETIRER LE DERNIER POINT
              </button>
              <button class="btn small secondary" onClick={() => { setVia([]); setMode('move'); }}>
                ANNULER
              </button>
            </div>
          </section>
        )}
      </div>
    </>
  );
}

/** « km 3,40 → 3,95 ; km 48,10 → 48,62 » pour les portions dans le carré (au plus 4 listées). */
function boxRunsText(pts: GpxPoint[], runs: [number, number][]): string {
  const dist = cumulativeDistances(pts);
  const parts = runs.slice(0, 4).map(([a, b]) => `km ${kmLabel(dist[a])} → ${kmLabel(dist[b])}`);
  return parts.join(' ; ') + (runs.length > 4 ? ` ; et ${runs.length - 4} autre${runs.length > 5 ? 's' : ''}` : '');
}

/** Distance cumulée jusqu'au point i (mètres). */
function profileDistOf(pts: GpxPoint[], i: number): number {
  let d = 0;
  for (let k = 1; k <= i; k++) d += L.latLng(pts[k - 1].lat, pts[k - 1].lon).distanceTo([pts[k].lat, pts[k].lon]);
  return d;
}

// ---------------------------------------------------------------- carte de l'éditeur de tracé

interface TrackMapApi {
  setHover(distM: number | null): void;
  fitPath(path: [number, number][]): void;
}

interface TrackMapProps {
  original: RouteProfile;
  points: GpxPoint[];
  profile: RouteProfile;
  color: string;
  checkpoints: Checkpoint[];
  selection: { startM: number; endM: number } | null;
  mode: Mode;
  via: { lat: number; lon: number }[];
  /** Carré dessiné et portions du tracé dedans (mode SÉLECTION AU CARRÉ). */
  box: LatLonBox | null;
  boxRuns: [number, number][];
  onBox: (box: LatLonBox) => void;
  /** Clic droit sur la poignée k (a, b : poignées voisines). */
  onDeleteHandle: (k: number, a: number, b: number) => void;
  apiRef: MutableRef<TrackMapApi | null>;
  /** Côtes autour du parcours d'origine (cliquables) et côte choisie. */
  climbs: FoundClimb[] | null;
  selectedClimb: FoundClimb | null;
  onSelectClimb: (c: FoundClimb) => void;
  onClick: (lat: number, lon: number) => void;
  /** Poignée k déplacée ; a et b : poignées voisines (le tracé entre elles suit en douceur). */
  onMove: (k: number, lat: number, lon: number, a: number, b: number) => void;
  /** Nouveau virage tiré entre les poignées a et b. */
  onInsert: (a: number, b: number, lat: number, lon: number) => void;
}

const handleIcon = L.divIcon({ className: 'track-handle', iconSize: [14, 14], iconAnchor: [7, 7] });
const ghostIcon = L.divIcon({ className: 'track-handle ghost', iconSize: [10, 10], iconAnchor: [5, 5] });

function TrackMap(props: TrackMapProps) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const base = useRef<L.LayerGroup | null>(null);
  const overlay = useRef<L.LayerGroup | null>(null);
  const handles = useRef<L.LayerGroup | null>(null);
  const hover = useRef<L.CircleMarker | null>(null);
  const climbOverlay = useRef<ClimbOverlay | null>(null);
  const propsRef = useRef(props);
  propsRef.current = props;
  const [handleNote, setHandleNote] = useState<string | null>(null);

  const coords = useMemo(() => ({ lat: props.points.map((p) => p.lat), lon: props.points.map((p) => p.lon) }), [props.points]);

  useEffect(() => {
    // Téléphone, tablette : un doigt fait défiler la page, deux doigts déplacent et zooment la carte
    // (les repères se glissent toujours d'un doigt).
    const touchOnly = isTouchOnly();
    const m = L.map(el.current!, { zoomSnap: 0.5, dragging: !touchOnly });
    const detachHint = touchOnly ? attachTwoFingerHint(el.current!, 'Deux doigts pour déplacer la carte') : () => {};
    m.attributionControl.setPrefix(false);
    tileLayer('cyclosm').addTo(m);
    const [a, b, c, d] = props.original.bbox;
    m.fitBounds([
      [a, b],
      [c, d],
    ], { padding: [20, 20] });
    base.current = L.layerGroup().addTo(m);
    overlay.current = L.layerGroup().addTo(m);
    handles.current = L.layerGroup().addTo(m);
    climbOverlay.current = new ClimbOverlay(m, (c) => propsRef.current.onSelectClimb(c));
    m.on('click', (e: L.LeafletMouseEvent) => propsRef.current.onClick(e.latlng.lat, e.latlng.lng));
    map.current = m;
    const ro = new ResizeObserver(() => m.invalidateSize());
    ro.observe(el.current!);
    props.apiRef.current = {
      setHover(distM) {
        if (distM == null) {
          hover.current?.remove();
          hover.current = null;
          return;
        }
        const at = profileAt(propsRef.current.profile, distM);
        if (!hover.current) {
          hover.current = L.circleMarker([at.lat, at.lon], { radius: 7, color: C.night, weight: 3, fillColor: C.snow, fillOpacity: 1, interactive: false }).addTo(m);
        } else hover.current.setLatLng([at.lat, at.lon]);
        hover.current.bringToFront();
      },
      fitPath(path) {
        climbOverlay.current?.fitPath(path);
      },
    };
    return () => {
      ro.disconnect();
      props.apiRef.current = null;
      detachHint();
      m.remove();
      map.current = null;
      hover.current = null;
      climbOverlay.current = null;
    };
  }, []);

  useEffect(() => climbOverlay.current?.setClimbs(props.climbs, true), [props.climbs]);
  useEffect(() => climbOverlay.current?.setSelected(props.selectedClimb), [props.selectedClimb]);

  // Tracé d'origine (pointillés), tracé modifié, départ / arrivée, checkpoints actuels.
  useEffect(() => {
    const g = base.current;
    if (!g) return;
    g.clearLayers();
    L.polyline(routeLatLngs(props.original), { color: C.mist, weight: 3, opacity: 0.7, dashArray: '6 8', interactive: false }).addTo(g);
    const line = routeLatLngs(props.profile);
    L.polyline(line, { color: C.night, weight: 7, interactive: false }).addTo(g);
    L.polyline(line, { color: props.color, weight: 4, interactive: false }).addTo(g);
    for (const cp of props.checkpoints) {
      L.marker([cp.lat, cp.lon], { icon: flagIcon(CHECKPOINT_COLORS[cp.kind] ?? C.sun, false), interactive: true, keyboard: false })
        .bindTooltip(textEl(cp.name))
        .addTo(g);
    }
    const first = props.points[0];
    const last = props.points[props.points.length - 1];
    L.circleMarker([first.lat, first.lon], { radius: 7, color: C.night, weight: 3, fillColor: C.green, fillOpacity: 1 }).bindTooltip(textEl('DÉPART')).addTo(g);
    L.circleMarker([last.lat, last.lon], { radius: 7, color: C.night, weight: 3, fillColor: C.red, fillOpacity: 1 }).bindTooltip(textEl('ARRIVÉE')).addTo(g);
  }, [props.profile, props.original, props.color, props.checkpoints]);

  // Portion choisie et chemin redessiné en cours.
  useEffect(() => {
    const g = overlay.current;
    if (!g) return;
    g.clearLayers();
    const sel = props.selection;
    if (sel) L.polyline(rangeLatLngs(props.profile, sel.startM, sel.endM), { color: C.pink, weight: 8, opacity: 0.85, interactive: false }).addTo(g);
    if (props.mode === 'redraw' && sel) {
      const a = profileAt(props.profile, sel.startM);
      const b = profileAt(props.profile, sel.endM);
      const chain: [number, number][] = [[a.lat, a.lon], ...props.via.map((v) => [v.lat, v.lon] as [number, number]), [b.lat, b.lon]];
      L.polyline(chain, { color: C.snow, weight: 4, dashArray: '8 6', interactive: false }).addTo(g);
      props.via.forEach((v, i) => {
        L.circleMarker([v.lat, v.lon], { radius: 6, color: C.night, weight: 3, fillColor: C.pink, fillOpacity: 1, interactive: true })
          .bindTooltip(textEl(`Point ${i + 1}`))
          .addTo(g);
      });
    }
    // Carré : portions qui seront supprimées (rose) et lignes droites qui relieront les trous (pointillés).
    const box = props.box;
    if (box) {
      L.rectangle(
        [
          [box.south, box.west],
          [box.north, box.east],
        ],
        { color: C.sun, weight: 2, dashArray: '6 4', fillColor: C.sun, fillOpacity: 0.08, interactive: false },
      ).addTo(g);
      const pts = props.points;
      for (const [a, b] of props.boxRuns) {
        if (b > a) L.polyline(pts.slice(a, b + 1).map((p) => [p.lat, p.lon] as [number, number]), { color: C.pink, weight: 8, opacity: 0.9, interactive: false }).addTo(g);
        else L.circleMarker([pts[a].lat, pts[a].lon], { radius: 5, color: C.night, weight: 2, fillColor: C.pink, fillOpacity: 1, interactive: false }).addTo(g);
        if (a > 0 && b < pts.length - 1)
          L.polyline(
            [
              [pts[a - 1].lat, pts[a - 1].lon],
              [pts[b + 1].lat, pts[b + 1].lon],
            ],
            { color: C.snow, weight: 3, dashArray: '6 6', interactive: false },
          ).addTo(g);
      }
    }
  }, [props.selection, props.mode, props.via, props.profile, props.box, props.boxRuns, props.points]);

  // Sélection au carré : cliquer-glisser dessine un rectangle (la carte ne se déplace plus ; molette et
  // boutons zooment toujours). Au doigt, un doigt dessine.
  useEffect(() => {
    const m = map.current;
    if (!m || props.mode !== 'select') return;
    const c = m.getContainer();
    const wasDragging = m.dragging.enabled();
    m.dragging.disable();
    m.boxZoom.disable();
    c.classList.add('box-select');
    const touchAction = c.style.touchAction;
    c.style.touchAction = 'none';
    let start: L.Point | null = null;
    let pointer = -1;
    let rect: L.Rectangle | null = null;
    const bounds = (a: L.Point, b: L.Point) => L.latLngBounds(m.containerPointToLatLng(a), m.containerPointToLatLng(b));
    const reset = () => {
      start = null;
      rect?.remove();
      rect = null;
    };
    const down = (e: PointerEvent) => {
      if (start || e.button !== 0 || (e.target as Element).closest('.leaflet-control')) return;
      start = m.mouseEventToContainerPoint(e);
      pointer = e.pointerId;
      c.setPointerCapture(e.pointerId);
      e.preventDefault();
    };
    const move = (e: PointerEvent) => {
      if (!start || e.pointerId !== pointer) return;
      const b = bounds(start, m.mouseEventToContainerPoint(e));
      if (rect) rect.setBounds(b);
      else rect = L.rectangle(b, { color: C.sun, weight: 2, dashArray: '6 4', fillColor: C.sun, fillOpacity: 0.12, interactive: false }).addTo(m);
    };
    const up = (e: PointerEvent) => {
      if (!start || e.pointerId !== pointer) return;
      const p = m.mouseEventToContainerPoint(e);
      const big = Math.abs(p.x - start.x) >= 8 && Math.abs(p.y - start.y) >= 8;
      const b = bounds(start, p);
      reset();
      if (big) propsRef.current.onBox({ south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() });
    };
    c.addEventListener('pointerdown', down);
    c.addEventListener('pointermove', move);
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', reset);
    return () => {
      c.removeEventListener('pointerdown', down);
      c.removeEventListener('pointermove', move);
      c.removeEventListener('pointerup', up);
      c.removeEventListener('pointercancel', reset);
      reset();
      if (wasDragging) m.dragging.enable();
      m.boxZoom.enable();
      c.classList.remove('box-select');
      c.style.touchAction = touchAction;
    };
  }, [props.mode]);

  // Poignées : sommets d'un tracé simplifié selon le zoom, seulement dans la vue, en mode DÉPLACER.
  useEffect(() => {
    const m = map.current;
    if (!m) return;
    const refresh = () => {
      const g = handles.current!;
      g.clearLayers();
      if (propsRef.current.mode !== 'move') {
        setHandleNote(null);
        return;
      }
      const center = m.getCenter();
      const mpp = (40_075_016.686 * Math.cos((center.lat * Math.PI) / 180)) / Math.pow(2, m.getZoom() + 8);
      const idx = simplifyIndices(coords.lat, coords.lon, Math.max(1, mpp * 6));
      const bounds = m.getBounds().pad(0.1);
      const visible: number[] = [];
      for (let j = 0; j < idx.length; j++) if (bounds.contains([coords.lat[idx[j]], coords.lon[idx[j]]])) visible.push(j);
      if (visible.length > MAX_HANDLES) {
        setHandleNote(`${visible.length} poignées dans la vue : zoomez pour les afficher.`);
        return;
      }
      setHandleNote(visible.length ? null : 'Aucun point du tracé dans la vue.');
      const pts = propsRef.current.points;
      const preview = L.polyline([], { color: C.snow, weight: 3, dashArray: '4 6', interactive: false });
      const showPreview = (a: number, ll: L.LatLng, b: number) => {
        preview.setLatLngs([[pts[a].lat, pts[a].lon], ll, [pts[b].lat, pts[b].lon]]);
        if (!g.hasLayer(preview)) preview.addTo(g);
      };
      for (const j of visible) {
        const k = idx[j];
        const a = idx[Math.max(0, j - 1)];
        const b = idx[Math.min(idx.length - 1, j + 1)];
        const mk = L.marker([pts[k].lat, pts[k].lon], { icon: handleIcon, draggable: true, keyboard: false, title: 'Glisser pour déplacer · clic droit pour supprimer' });
        mk.on('drag', () => showPreview(a, mk.getLatLng(), b));
        // Clic droit (ou appui long au doigt) : supprimer ce point.
        mk.on('contextmenu', (e: L.LeafletMouseEvent) => {
          L.DomEvent.preventDefault(e.originalEvent);
          L.DomEvent.stopPropagation(e);
          propsRef.current.onDeleteHandle(k, a, b);
        });
        mk.on('dragend', () => {
          const ll = mk.getLatLng();
          propsRef.current.onMove(k, ll.lat, ll.lng, a, b);
        });
        mk.addTo(g);
        // Petit carré au milieu de chaque tronçon : le tirer ajoute un virage.
        if (j + 1 < idx.length) {
          const kb = idx[j + 1];
          const mid = midPoint(pts, k, kb);
          const ghost = L.marker(mid, { icon: ghostIcon, draggable: true, keyboard: false });
          ghost.on('drag', () => showPreview(k, ghost.getLatLng(), kb));
          ghost.on('dragend', () => {
            const ll = ghost.getLatLng();
            propsRef.current.onInsert(k, kb, ll.lat, ll.lng);
          });
          ghost.addTo(g);
        }
      }
    };
    refresh();
    m.on('moveend', refresh);
    return () => {
      m.off('moveend', refresh);
    };
  }, [coords, props.mode]);

  return (
    <>
      <div ref={el} class="map" aria-label="Carte de l'éditeur de tracé" />
      {handleNote && <div class="map-note">{handleNote}</div>}
    </>
  );
}

/** Milieu (le long du tracé) entre les points a et b. */
function midPoint(pts: GpxPoint[], a: number, b: number): [number, number] {
  if (b - a < 2) return [(pts[a].lat + pts[b].lat) / 2, (pts[a].lon + pts[b].lon) / 2];
  const seg: number[] = [0];
  for (let i = a + 1; i <= b; i++) seg.push(seg[seg.length - 1] + L.latLng(pts[i - 1].lat, pts[i - 1].lon).distanceTo([pts[i].lat, pts[i].lon]));
  const half = seg[seg.length - 1] / 2;
  let i = 1;
  while (i < seg.length - 1 && seg[i] < half) i++;
  const f = seg[i] > seg[i - 1] ? (half - seg[i - 1]) / (seg[i] - seg[i - 1]) : 0;
  const p = pts[a + i - 1];
  const q = pts[a + i];
  return [p.lat + (q.lat - p.lat) * f, p.lon + (q.lon - p.lon) * f];
}
