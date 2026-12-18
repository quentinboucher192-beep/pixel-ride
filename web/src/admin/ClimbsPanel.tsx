// Côtes praticables à vélo autour du parcours : recherche, filtres, liste triable et fiche de la côte choisie
// (sur la carte, chaque côte se clique ; la fiche s'affiche sous la carte).
import {
  CLIMB_CATEGORY_LABELS,
  CLIMB_SEARCH_RADIUS_M,
  fmtDistance,
  fmtGrade,
  fmtMeters,
  routeClimbStats,
  SEGMENT_KIND_COLORS,
  SEGMENT_KIND_LABELS,
  type FoundClimb,
  type RouteProfile,
  type SegmentKind,
} from '@pixel-ride/shared';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ApiError, errorText } from '../lib/api';
import { gradeColor } from '../lib/palette';
import { cachedClimbs, climbsKey, progressText, searchClimbs, type ClimbProgress } from './climbs';
import { adminApi, Field } from './ui';

/** Côtes enregistrées pour ce parcours (visibles seulement dans l'éditeur). */
interface SavedInfo {
  savedAt: number;
  streets: boolean;
  /** Tracé modifié depuis l'enregistrement. */
  stale: boolean;
}

const fmtSavedAt = (t: number) =>
  new Date(t).toLocaleString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });

const KINDS: SegmentKind[] = ['montee', 'grosse_montee', 'raidard'];
const MIN_GAINS = [20, 40, 80, 150, 300];
type SortKey = 'difficulte' | 'gain' | 'pente' | 'longueur' | 'distance' | 'parcours';
const SORTS: { key: SortKey; label: string; cmp: (a: FoundClimb, b: FoundClimb) => number }[] = [
  { key: 'difficulte', label: 'Difficulté', cmp: (a, b) => b.lengthM * b.avgGrade - a.lengthM * a.avgGrade },
  { key: 'gain', label: 'D+', cmp: (a, b) => b.gainM - a.gainM },
  { key: 'pente', label: 'Pente moyenne', cmp: (a, b) => b.avgGrade - a.avgGrade },
  { key: 'longueur', label: 'Longueur', cmp: (a, b) => b.lengthM - a.lengthM },
  { key: 'distance', label: 'Distance au parcours', cmp: (a, b) => a.distM - b.distM },
  { key: 'parcours', label: 'Le long du parcours', cmp: (a, b) => a.routeAtM - b.routeAtM },
];

export const climbColor = (c: FoundClimb) => SEGMENT_KIND_COLORS[c.kind];

const kmPos = (m: number) => (m / 1000).toFixed(1).replace('.', ',');

/** Où est la côte par rapport au parcours. */
export function routeRelation(c: FoundClimb): string {
  if (c.onRoute) {
    const { footM, topM } = c.onRoute;
    return footM <= topM ? `montée par le parcours, du km ${kmPos(footM)} au km ${kmPos(topM)}` : `descendue par le parcours (km ${kmPos(topM)} → ${kmPos(footM)})`;
  }
  return c.distM < 50 ? `croise le parcours au km ${kmPos(c.routeAtM)}` : `à ${fmtDistance(c.distM)} du parcours (km ${kmPos(c.routeAtM)})`;
}

export function climbSummary(c: FoundClimb): string {
  return `${fmtDistance(c.lengthM)} · D+ ${fmtMeters(c.gainM)} · moy. ${fmtGrade(c.avgGrade)}`;
}

/** Profil de la côte, coloré selon la pente (par tranches de ~100 m). */
function ClimbProfile({ c }: { c: FoundClimb }) {
  const { d, e } = c.profile;
  const W = 300;
  const H = 80;
  const len = d[d.length - 1] || 1;
  const lo = Math.min(...e);
  const hi = Math.max(...e);
  const span = Math.max(20, hi - lo);
  const x = (v: number) => (v / len) * W;
  const y = (v: number) => H - 4 - ((v - lo) / span) * (H - 8);
  const parts: { pts: string; color: string }[] = [];
  let a = 0;
  while (a < d.length - 1) {
    let b = a + 1;
    while (b < d.length - 1 && d[b] - d[a] < 100) b++;
    const grade = ((e[b] - e[a]) / Math.max(1, d[b] - d[a])) * 100;
    const pts = [`${x(d[a])},${H}`];
    for (let i = a; i <= b; i++) pts.push(`${x(d[i]).toFixed(1)},${y(e[i]).toFixed(1)}`);
    pts.push(`${x(d[b])},${H}`);
    parts.push({ pts: pts.join(' '), color: gradeColor(grade) });
    a = b;
  }
  return (
    <svg class="climb-profile" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Profil : de ${fmtMeters(c.footEle)} à ${fmtMeters(c.topEle)}`}>
      {parts.map((p, i) => (
        <polygon key={i} points={p.pts} fill={p.color} />
      ))}
    </svg>
  );
}

const categoryText = (c: FoundClimb['category']) => (c ? CLIMB_CATEGORY_LABELS[c] : 'non classée');

/**
 * Fiche de la côte choisie. Côte empruntée par le parcours : chaque statistique est aussi donnée selon
 * les altitudes du tracé (GPX), pour comparer.
 */
export function ClimbCard({ c, profile, onZoom, onClose }: { c: FoundClimb; profile: RouteProfile; onZoom: () => void; onClose: () => void }) {
  const r = useMemo(() => (c.onRoute ? routeClimbStats(profile, c.onRoute.footM, c.onRoute.topM, c.maxGradeWindowM) : null), [c, profile]);
  // [libellé, valeur (relief), valeur selon le tracé]
  const rows: [string, string, string?][] = [
    ['Longueur', fmtDistance(c.lengthM), r ? fmtDistance(r.lengthM) : undefined],
    ['D+', fmtMeters(c.gainM), r ? fmtMeters(r.gainM) : undefined],
    ['Pente moyenne', fmtGrade(c.avgGrade), r ? fmtGrade(r.avgGrade) : undefined],
    [`Pente max (sur ${c.maxGradeWindowM} m)`, fmtGrade(c.maxGrade), r ? fmtGrade(r.maxGrade) : undefined],
    ['Altitude', `${fmtMeters(c.footEle)} → ${fmtMeters(c.topEle)}`, r ? `${fmtMeters(r.footEle)} → ${fmtMeters(r.topEle)}` : undefined],
    ['Cotation', categoryText(c.category), r ? categoryText(r.category) : undefined],
    ['Versant', c.face],
    ['Route', c.road || 'sans nom ni numéro'],
    ['Parcours', routeRelation(c)],
  ];
  if (c.footPlace) rows.push(['Pied', `près de ${c.footPlace}`]);
  if (c.topPlace) rows.push(['Sommet', `près de ${c.topPlace}`]);
  rows.push(['Relief', c.preciseRelief ? 'IGN (terrain, précis)' : 'Terrarium (approché)']);
  return (
    <div class="panel climb-card stack" data-climb={c.id} aria-live="polite">
      <div class="row">
        <span class="swatch" style={{ background: climbColor(c) }} />
        <h3 class="grow">{c.name}</h3>
        <button type="button" class="btn small secondary" onClick={onZoom}>
          ZOOMER
        </button>
        <button type="button" class="btn small secondary" onClick={onClose} aria-label="Fermer la fiche de la côte">
          ✕
        </button>
      </div>
      <p class="muted">{SEGMENT_KIND_LABELS[c.kind]}</p>
      {r && <p class="muted">Sur le parcours : en petit sous chaque valeur, la même mesure selon les altitudes du tracé (GPX).</p>}
      <dl class="climb-stats">
        {rows.map(([k, v, onTrack]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
            {onTrack != null && <dd class="climb-track">tracé : {onTrack}</dd>}
          </div>
        ))}
      </dl>
      <ClimbProfile c={c} />
    </div>
  );
}

export function ClimbsPanel(props: {
  routeId: string;
  profile: RouteProfile;
  selectedId: string | null;
  onSelect: (c: FoundClimb | null, fromList: boolean) => void;
  /** Côtes affichées sur la carte (null : aucune). */
  onShown: (climbs: FoundClimb[] | null) => void;
  onClose: () => void;
}) {
  const [streets, setStreets] = useState(false);
  const key = climbsKey(props.routeId, props.profile, streets);
  /** null : lecture des côtes enregistrées ; 'saved' : elles sont affichées ; 'search' : recherche (ou mémoire). */
  const [mode, setMode] = useState<'saved' | 'search' | null>(null);
  const [saved, setSaved] = useState<SavedInfo | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [all, setAll] = useState<FoundClimb[] | null>(null);
  /** Tuiles IGN illisibles pendant la recherche (relief Terrarium à la place). */
  const [ignFailed, setIgnFailed] = useState(0);
  const [progress, setProgress] = useState<ClimbProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Réponse de chaque serveur OpenStreetMap quand aucun n'a répondu. */
  const [details, setDetails] = useState<string[]>([]);
  const [run, setRun] = useState(0);
  const [off, setOff] = useState<SegmentKind[]>([]);
  const [minGain, setMinGain] = useState(40);
  const [sort, setSort] = useState<SortKey>('difficulte');
  const abort = useRef<AbortController | null>(null);
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, []);

  // À l'ouverture : les côtes enregistrées pour ce parcours, sinon une recherche.
  useEffect(() => {
    const ctl = new AbortController();
    adminApi<SavedInfo & { climbs: FoundClimb[] }>(`/routes/${encodeURIComponent(props.routeId)}/climbs`, { signal: ctl.signal })
      .then((r) => {
        if (ctl.signal.aborted) return;
        setSaved({ savedAt: r.savedAt, streets: r.streets, stale: r.stale });
        setStreets(r.streets);
        setAll(r.climbs);
        setIgnFailed(0);
        setMode('saved');
      })
      .catch(() => !ctl.signal.aborted && setMode('search'));
    return () => ctl.abort();
  }, [props.routeId]);

  const save = async () => {
    if (!all) return;
    setSaving(true);
    setSaveError(null);
    try {
      const r = await adminApi<SavedInfo>(`/routes/${encodeURIComponent(props.routeId)}/climbs`, { method: 'PUT', body: { streets, climbs: all } });
      setSaved({ savedAt: r.savedAt, streets: r.streets, stale: false });
      setMode('saved');
    } catch (e) {
      setSaveError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  const forget = async () => {
    setSaving(true);
    setSaveError(null);
    try {
      await adminApi(`/routes/${encodeURIComponent(props.routeId)}/climbs`, { method: 'DELETE' });
      setSaved(null);
      setMode('search');
    } catch (e) {
      setSaveError(errorText(e));
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (mode !== 'search') return;
    const cached = cachedClimbs(key);
    if (cached) {
      setAll(cached.climbs);
      setIgnFailed(cached.ignFailed);
      return;
    }
    const ctl = new AbortController();
    abort.current = ctl;
    setAll(null);
    setError(null);
    setProgress({ step: 'routes', done: 0, total: 1 });
    searchClimbs(key, props.profile, streets, setProgress, ctl.signal)
      .then((r) => {
        if (ctl.signal.aborted) return;
        setAll(r.climbs);
        setIgnFailed(r.ignFailed);
      })
      .catch((e) => {
        if (ctl.signal.aborted || (e as Error).name === 'AbortError') return;
        setError(errorText(e));
        const d = e instanceof ApiError ? e.data.details : null;
        setDetails(Array.isArray(d) ? d.filter((x): x is string => typeof x === 'string') : []);
      })
      .finally(() => {
        if (!ctl.signal.aborted) setProgress(null);
      });
    return () => ctl.abort();
  }, [key, run, mode]);

  const kept = useMemo(() => (all ?? []).filter((c) => !off.includes(c.kind) && c.gainM >= minGain), [all, off, minGain]);
  const shown = useMemo(() => [...kept].sort(SORTS.find((s) => s.key === sort)!.cmp), [kept, sort]);
  const counts = useMemo(() => {
    const n: Partial<Record<SegmentKind, number>> = {};
    for (const c of all ?? []) if (c.gainM >= minGain) n[c.kind] = (n[c.kind] ?? 0) + 1;
    return n;
  }, [all, minGain]);

  useEffect(() => {
    props.onShown(all ? kept : null);
    if (props.selectedId && !kept.some((c) => c.id === props.selectedId)) props.onSelect(null, false);
  }, [kept, all]);
  useEffect(() => () => props.onShown(null), []);

  const loading = !all && !error;
  return (
    <section ref={panel} class="panel accent stack climbs-panel" data-count={all ? kept.length : undefined} aria-busy={loading}>
      <h3>CÔTES AUTOUR DU PARCOURS{all ? ` · ${kept.length}` : ''}</h3>
      <p class="muted">
        Montées des routes revêtues ouvertes aux vélos, à moins de {CLIMB_SEARCH_RADIUS_M / 1000} km du tracé. Cliquez une côte sur la carte ou dans la
        liste pour voir ses statistiques.
      </p>
      <label class="check">
        <input
          type="checkbox"
          checked={streets}
          disabled={mode === null}
          onChange={(e) => {
            setStreets((e.target as HTMLInputElement).checked);
            setMode('search');
          }}
        />
        <span>Aussi les rues des villes et villages (recherche bien plus longue près des villes)</span>
      </label>
      {loading && (
        <div class="row">
          <span class="blink grow" role="status">
            {mode === null ? 'Lecture des côtes enregistrées…' : progress ? progressText(progress) : 'Recherche…'}
          </span>
          <button type="button" class="btn small secondary" onClick={() => {
              abort.current?.abort();
              props.onClose();
            }}>
            ANNULER
          </button>
        </div>
      )}
      {error && (
        <div class="stack">
          <div class="error-box">{error}</div>
          {details.length > 0 && <p class="muted">Les morceaux déjà reçus sont gardés : relancez dans quelques minutes, la recherche reprendra où elle s’est arrêtée.</p>}
          {details.length > 0 && (
            <ul class="muted small-print climb-errors">
              {details.map((d) => (
                <li key={d}>{d}</li>
              ))}
            </ul>
          )}
          <div class="row">
            <button type="button" class="btn small" onClick={() => setRun((n) => n + 1)}>
              RÉESSAYER
            </button>
          </div>
        </div>
      )}
      {all && (
        <>
          <div class="climbs-saved stack">
            {mode === 'saved' && saved ? (
              <>
                <p class="ok-box">
                  Côtes enregistrées le {fmtSavedAt(saved.savedAt)} : visibles seulement ici, dans l’éditeur (jamais par les visiteurs).
                </p>
                {saved.stale && <p class="warn-box">Le tracé a été modifié depuis : les positions sur le parcours ont pu changer. Relancez une recherche.</p>}
                <div class="row">
                  <button type="button" class="btn small secondary" disabled={saving} onClick={() => setMode('search')}>
                    NOUVELLE RECHERCHE
                  </button>
                  <button type="button" class="btn small danger" disabled={saving} onClick={forget}>
                    SUPPRIMER L’ENREGISTREMENT
                  </button>
                </div>
              </>
            ) : (
              <div class="row">
                <button type="button" class="btn small" disabled={saving} onClick={save}>
                  {saving ? 'ENREGISTREMENT…' : 'ENREGISTRER CES CÔTES'}
                </button>
                <span class="muted grow">
                  {saved ? `Remplace l’enregistrement du ${fmtSavedAt(saved.savedAt)}.` : 'Pour les retrouver sans relancer la recherche. Visibles seulement dans l’éditeur.'}
                </span>
              </div>
            )}
            {saveError && <div class="error-box">{saveError}</div>}
          </div>
          <div class="auto-kinds" role="group" aria-label="Types de côtes affichés">
            {KINDS.map((k) => {
              const on = !off.includes(k);
              return (
                <button
                  key={k}
                  type="button"
                  class={`auto-kind${on ? ' on' : ''}`}
                  aria-pressed={on}
                  title={on ? `Masquer les « ${SEGMENT_KIND_LABELS[k]} »` : `Afficher les « ${SEGMENT_KIND_LABELS[k]} »`}
                  onClick={() => setOff((o) => (on ? [...o, k] : o.filter((x) => x !== k)))}
                >
                  <span class="swatch" style={{ background: SEGMENT_KIND_COLORS[k] }} />
                  {SEGMENT_KIND_LABELS[k]} · {counts[k] ?? 0}
                </button>
              );
            })}
          </div>
          <div class="form-grid">
            <Field label="D+ minimum">
              <select value={minGain} onChange={(e) => setMinGain(Number((e.target as HTMLSelectElement).value))}>
                {MIN_GAINS.map((g) => (
                  <option key={g} value={g}>
                    {g} m
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Trier par">
              <select value={sort} onChange={(e) => setSort((e.target as HTMLSelectElement).value as SortKey)}>
                {SORTS.map((s) => (
                  <option key={s.key} value={s.key}>
                    {s.label}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <div class="list auto-list climbs-list">
            {shown.map((c) => {
              const on = c.id === props.selectedId;
              return (
                <button type="button" key={c.id} class={`list-item climb-item${on ? ' focused' : ''}`} aria-pressed={on} data-climb={c.id} onClick={() => props.onSelect(on ? null : c, true)}>
                  <span class="swatch" style={{ background: climbColor(c) }} />
                  <span class="grow">
                    <strong>{c.name}</strong>
                    <br />
                    <span class="muted">
                      {climbSummary(c)} · {c.onRoute ? 'sur le parcours' : c.distM < 50 ? 'croise le parcours' : `à ${fmtDistance(c.distM)}`}
                    </span>
                  </span>
                </button>
              );
            })}
            {kept.length === 0 && <div class="muted">Aucune côte avec ces filtres.</div>}
          </div>
          {ignFailed > 0 && (
            <div class="row">
              <p class="muted grow">
                Service de l’IGN indisponible pour {ignFailed} tuile{ignFailed > 1 ? 's' : ''} : relief approché à cet endroit.
              </p>
              <button type="button" class="btn small secondary" onClick={() => setRun((n) => n + 1)}>
                RELANCER
              </button>
            </div>
          )}
        </>
      )}
      <p class="muted small-print">
        © contributeurs OpenStreetMap (ODbL) · relief : IGN, RGE ALTI® (Licence Ouverte), modèle du terrain sans les arbres ni les bâtiments, en France ; ailleurs
        tuiles Terrarium (Mapzen, AWS Open Data), approchées et parfois exagérées en forêt
      </p>
      <div class="row">
        <button type="button" class="btn secondary" onClick={props.onClose}>
          FERMER
        </button>
      </div>
    </section>
  );
}
