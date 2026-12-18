// Côtes praticables à vélo autour du parcours : recherche, filtres, liste triable et fiche de la côte choisie
// (sur la carte, chaque côte se clique ; la fiche s'affiche sous la carte).
import {
  CLIMB_CATEGORY_LABELS,
  CLIMB_SEARCH_RADIUS_M,
  fmtDistance,
  fmtGrade,
  fmtMeters,
  matchingClimb,
  routeClimbs,
  routeClimbStats,
  SEGMENT_KIND_COLORS,
  SEGMENT_KIND_LABELS,
  type FoundClimb,
  type RouteProfile,
  type SegmentKind,
} from '@pixel-ride/shared';
import type { ComponentChildren } from 'preact';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { ApiError, errorText } from '../lib/api';
import { C, gradeColor } from '../lib/palette';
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

/** Tranches de ~100 m du profil d'une côte, avec leur pente. */
function profileSlices(c: FoundClimb) {
  const { d, e } = c.profile;
  const out: { a: number; b: number; grade: number }[] = [];
  let a = 0;
  while (a < d.length - 1) {
    let b = a + 1;
    while (b < d.length - 1 && d[b] - d[a] < 100) b++;
    out.push({ a, b, grade: ((e[b] - e[a]) / Math.max(1, d[b] - d[a])) * 100 });
    a = b;
  }
  return out;
}

/** Altitude du profil à une distance du pied (interpolée). */
function eleAt(c: FoundClimb, m: number): number {
  const { d, e } = c.profile;
  let i = 1;
  while (i < d.length - 1 && d[i] < m) i++;
  const f = d[i] > d[i - 1] ? Math.max(0, Math.min(1, (m - d[i - 1]) / (d[i] - d[i - 1]))) : 0;
  return e[i - 1] + (e[i] - e[i - 1]) * f;
}

/**
 * Profil de la côte, coloré selon la pente (par tranches de ~100 m). Au survol (souris, doigt ou
 * flèches du clavier) : distance depuis le pied, altitude et pente exacte de la tranche pointée.
 */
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
  const slices = useMemo(() => profileSlices(c), [c]);
  const [at, setAt] = useState<number | null>(null);
  useEffect(() => setAt(null), [c.id]);
  const box = useRef<HTMLDivElement>(null);
  const fromPointer = (ev: PointerEvent) => {
    const r = box.current?.getBoundingClientRect();
    if (!r || r.width <= 0) return;
    setAt(Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width)) * len);
  };
  const onKey = (ev: KeyboardEvent) => {
    const step = ev.shiftKey ? 250 : 50;
    const cur = at ?? 0;
    let next: number | null = cur;
    if (ev.key === 'ArrowRight') next = Math.min(len, at == null ? 0 : cur + step);
    else if (ev.key === 'ArrowLeft') next = Math.max(0, cur - step);
    else if (ev.key === 'Home') next = 0;
    else if (ev.key === 'End') next = len;
    else if (ev.key === 'Escape') next = null;
    else return;
    ev.preventDefault();
    setAt(next);
  };
  const slice = at == null ? null : slices.find((p) => at <= d[p.b]) ?? slices[slices.length - 1];
  const frac = at == null ? 0 : at / len;
  return (
    <div
      ref={box}
      class="climb-profile-box"
      tabIndex={0}
      aria-label={`Profil : de ${fmtMeters(c.footEle)} à ${fmtMeters(c.topEle)}. Flèches gauche et droite : pente le long de la côte.`}
      onPointerMove={fromPointer}
      onPointerDown={fromPointer}
      onPointerLeave={(ev) => ev.pointerType === 'mouse' && setAt(null)}
      onKeyDown={onKey}
      onBlur={() => setAt(null)}
    >
      <svg class="climb-profile" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        {slices.map((p, i) => {
          const pts = [`${x(d[p.a])},${H}`];
          for (let k = p.a; k <= p.b; k++) pts.push(`${x(d[k]).toFixed(1)},${y(e[k]).toFixed(1)}`);
          pts.push(`${x(d[p.b])},${H}`);
          return <polygon key={i} points={pts.join(' ')} fill={gradeColor(p.grade)} opacity={slice && slice !== p ? 0.55 : 1} />;
        })}
        {at != null && <line x1={x(at)} x2={x(at)} y1={0} y2={H} stroke={C.snow} stroke-width={2} vector-effect="non-scaling-stroke" />}
      </svg>
      {at == null && <div class="climb-profile-tip idle">Survolez le profil : pente exacte, distance et altitude</div>}
      {at != null && slice && (
        // Décalée selon la position : jamais hors du cadre, même au pied ou au sommet.
        <div class="climb-profile-tip" role="status" style={{ left: `${frac * 100}%`, transform: `translateX(-${frac * 100}%)` }}>
          <strong>{fmtGrade(slice.grade)}</strong> · {fmtDistance(at)} du pied · {fmtMeters(eleAt(c, at))}
        </div>
      )}
    </div>
  );
}

const categoryText = (c: FoundClimb['category']) => (c ? CLIMB_CATEGORY_LABELS[c] : 'non classée');

/** Côte de la liste : une montée du tracé porte la côte trouvée qu'elle emprunte (pour comparer). */
export type ListedClimb = FoundClimb & { match?: FoundClimb };

const reliefLabel = (c: FoundClimb) => (c.source === 'route' ? 'altitudes du tracé (GPX)' : c.preciseRelief ? 'IGN (terrain, précis)' : 'Terrarium (approché)');

/**
 * Fiche de la côte choisie. Côte empruntée par le parcours : chaque statistique est aussi donnée selon
 * les altitudes du tracé (GPX) ; montée du tracé : selon le relief de la côte trouvée qu'elle emprunte.
 */
export function ClimbCard({
  c,
  profile,
  onZoom,
  onClose,
  actions,
}: {
  c: ListedClimb;
  /** Parcours (pour comparer) ; absent dans l'éditeur de tracé, où le parcours est en train de changer. */
  profile?: RouteProfile;
  onZoom: () => void;
  onClose: () => void;
  /** Boutons propres à l'écran (éditeur de tracé : passer par la côte). */
  actions?: ComponentChildren;
}) {
  const cmp = useMemo(() => {
    if (c.source === 'route') return c.match ? { label: c.match.preciseRelief ? 'IGN' : 'Terrarium', stats: c.match } : null;
    return c.onRoute && profile ? { label: 'tracé', stats: routeClimbStats(profile, c.onRoute.footM, c.onRoute.topM, c.maxGradeWindowM) } : null;
  }, [c, profile]);
  const r = cmp?.stats;
  // [libellé, valeur, même mesure de l'autre source]
  const rows: [string, string, string?][] = [
    ['Longueur', fmtDistance(c.lengthM), r ? fmtDistance(r.lengthM) : undefined],
    ['D+', fmtMeters(c.gainM), r ? fmtMeters(r.gainM) : undefined],
    ['Pente moyenne', fmtGrade(c.avgGrade), r ? fmtGrade(r.avgGrade) : undefined],
    [`Pente max (sur ${c.maxGradeWindowM} m)`, fmtGrade(c.maxGrade), r ? fmtGrade(r.maxGrade) : undefined],
    ['Altitude', `${fmtMeters(c.footEle)} → ${fmtMeters(c.topEle)}`, r ? `${fmtMeters(r.footEle)} → ${fmtMeters(r.topEle)}` : undefined],
    ['Cotation', categoryText(c.category), r ? categoryText(r.category) : undefined],
    ['Versant', c.face],
  ];
  const road = c.source === 'route' ? c.match?.road : c.road;
  if (c.source !== 'route' || road) rows.push(['Route', road || 'sans nom ni numéro']);
  if (profile) rows.push(['Parcours', routeRelation(c)]);
  if (c.footPlace) rows.push(['Pied', `près de ${c.footPlace}`]);
  if (c.topPlace) rows.push(['Sommet', `près de ${c.topPlace}`]);
  rows.push(['Relief', reliefLabel(c)]);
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
      {c.source === 'route' && (
        <p class="muted">
          {c.match
            ? `Montée du parcours, mesurée avec les altitudes du tracé (GPX). En petit sous chaque valeur : « ${c.match.name} » selon le relief ${cmp!.label}.`
            : 'Montée du parcours, mesurée avec les altitudes du tracé (GPX). Aucune côte trouvée autour ne lui correspond (route absente d’OpenStreetMap ou portion trop courte).'}
        </p>
      )}
      {c.source !== 'route' && cmp && <p class="muted">Sur le parcours : en petit sous chaque valeur, la même mesure selon les altitudes du tracé (GPX).</p>}
      <dl class="climb-stats">
        {rows.map(([k, v, other]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
            {other != null && cmp && (
              <dd class="climb-track">
                {cmp.label} : {other}
              </dd>
            )}
          </div>
        ))}
      </dl>
      <ClimbProfile c={c} />
      {actions}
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

  /** Montées du tracé lui-même, nommées d'après la côte trouvée qu'elles empruntent. */
  const [withRoute, setWithRoute] = useState(true);
  const routeList = useMemo<ListedClimb[]>(
    () =>
      all
        ? routeClimbs(props.profile).map((rc) => {
            const match = matchingClimb(rc, all) ?? undefined;
            return match ? { ...rc, name: `Tracé · ${match.name}`, match } : rc;
          })
        : [],
    [props.profile, all],
  );
  const pool = useMemo<ListedClimb[]>(() => (all ? [...all, ...(withRoute ? routeList : [])] : []), [all, routeList, withRoute]);
  const kept = useMemo(() => pool.filter((c) => !off.includes(c.kind) && c.gainM >= minGain), [pool, off, minGain]);
  const shown = useMemo(() => [...kept].sort(SORTS.find((s) => s.key === sort)!.cmp), [kept, sort]);
  const counts = useMemo(() => {
    const n: Partial<Record<SegmentKind, number>> = {};
    for (const c of pool) if (c.gainM >= minGain) n[c.kind] = (n[c.kind] ?? 0) + 1;
    return n;
  }, [pool, minGain]);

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
          <label class="check">
            <input type="checkbox" checked={withRoute} onChange={(e) => setWithRoute((e.target as HTMLInputElement).checked)} />
            <span>
              Montées du tracé lui-même (altitudes du GPX, en pointillés), pour comparer · {routeList.length}
            </span>
          </label>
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
                      {climbSummary(c)} ·{' '}
                      {c.source === 'route'
                        ? `tracé (GPX), km ${kmPos(c.onRoute!.footM)} → ${kmPos(c.onRoute!.topM)}`
                        : c.onRoute
                          ? 'sur le parcours'
                          : c.distM < 50
                            ? 'croise le parcours'
                            : `à ${fmtDistance(c.distM)}`}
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
