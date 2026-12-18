// Découpage automatique : tout le parcours en plats, montées, grosses montées, raidards et descentes.
// Aperçu sur le profil et la carte avant d'enregistrer ; seuils réglables ; types à garder au choix.
import {
  AUTO_SEGMENT_DEFAULTS,
  autoSegments,
  fmtDistance,
  fmtGrade,
  fmtMeters,
  SEGMENT_KIND_COLORS,
  SEGMENT_KIND_LABELS,
  type AutoSegment,
  type AutoSegmentOptions,
  type RouteProfile,
  type Segment,
  type SegmentKind,
} from '@pixel-ride/shared';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import { SegmentSortBar, sortSegments, useSegmentSort } from '../pages/SegmentSort';
import { Field } from './ui';

/** Portion à repérer sur le profil et la carte (survol ou « VOIR » d'une ligne). */
export interface AutoFocus {
  key: string;
  title: string;
  startM: number;
  endM: number;
  color: string;
}

const KINDS: SegmentKind[] = ['plat', 'montee', 'grosse_montee', 'raidard', 'descente'];

/** Réglages modifiables : bornes de chaque champ. */
const FIELDS: { key: keyof AutoSegmentOptions; label: string; min: number; max: number; step: number }[] = [
  { key: 'flatGrade', label: 'Plat jusqu’à (± %)', min: 0.5, max: 5, step: 0.5 },
  { key: 'bigClimbGain', label: 'Grosse montée dès (m de D+)', min: 20, max: 3000, step: 10 },
  { key: 'steepGrade', label: 'Raidard dès (%)', min: 3, max: 25, step: 0.5 },
  { key: 'steepMaxLength', label: 'Raidard : longueur max (m)', min: 100, max: 5000, step: 100 },
];

function km(m: number) {
  return (m / 1000).toFixed(2).replace('.', ',');
}

export function AutoSegmentsPanel(props: {
  profile: RouteProfile;
  /** Nombre de segments déjà enregistrés (remplacés à l'enregistrement). */
  existing: number;
  busy: boolean;
  focusKey: string | null;
  pinnedKey: string | null;
  focusHandlers: (f: AutoFocus) => Record<string, () => void>;
  onPin: (f: AutoFocus) => void;
  onPreview: (segments: Segment[] | null) => void;
  onSave: (segments: AutoSegment[]) => void;
  onClose: () => void;
}) {
  const [opts, setOpts] = useState<AutoSegmentOptions>(AUTO_SEGMENT_DEFAULTS);
  const [text, setText] = useState<Record<string, string>>(() =>
    Object.fromEntries(FIELDS.map((f) => [f.key, String(AUTO_SEGMENT_DEFAULTS[f.key]).replace('.', ',')])),
  );
  const [off, setOff] = useState<SegmentKind[]>([]);
  const panel = useRef<HTMLFormElement>(null);
  const [sort, setSort] = useSegmentSort('decoupage');
  const all = useMemo(() => autoSegments(props.profile, opts), [props.profile, opts]);
  const kept = useMemo(() => all.filter((s) => !off.includes(s.kind)), [all, off]);
  // Liste affichée triée ; l'enregistrement garde l'ordre du parcours.
  const shown = useMemo(() => sortSegments(kept, sort), [kept, sort]);
  const counts = useMemo(() => {
    const c: Partial<Record<SegmentKind, number>> = {};
    for (const s of all) c[s.kind] = (c[s.kind] ?? 0) + 1;
    return c;
  }, [all]);

  // Aperçu sur le profil et la carte, retiré à la fermeture.
  useEffect(() => {
    props.onPreview(
      kept.map((s, i) => ({
        id: `auto-${i}`,
        name: s.name,
        kind: s.kind,
        color: SEGMENT_KIND_COLORS[s.kind],
        startM: s.startM,
        endM: s.endM,
        gainM: s.gainM,
        avgGrade: s.avgGrade,
        maxGrade: s.maxGrade,
      })),
    );
  }, [kept]);
  useEffect(() => () => props.onPreview(null), []);
  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
  }, []);

  const setField = (key: keyof AutoSegmentOptions, raw: string) => {
    setText((t) => ({ ...t, [key]: raw }));
    const f = FIELDS.find((x) => x.key === key)!;
    const v = Number(raw.replace(',', '.'));
    // Valeur incomplète ou hors bornes : on attend la suite de la saisie.
    if (raw.trim() !== '' && Number.isFinite(v) && v >= f.min && v <= f.max) setOpts((o) => ({ ...o, [key]: v }));
  };

  return (
    <form
      ref={panel}
      class="panel accent stack auto-seg"
      data-count={kept.length}
      onSubmit={(e) => {
        e.preventDefault();
        if (kept.length) props.onSave(kept);
      }}
    >
      <h3>DÉCOUPAGE AUTOMATIQUE · {kept.length} SEGMENTS</h3>
      <p class="muted">
        Tout le parcours est découpé bout à bout ; l’aperçu est sur le profil et la carte. Un raidard est une montée courte et raide ; une grosse montée
        se juge à son D+.
      </p>
      <div class="form-grid">
        {FIELDS.map((f) => (
          <Field key={f.key} label={f.label}>
            <input
              type="text"
              inputMode="decimal"
              value={text[f.key]}
              aria-invalid={(() => {
                const v = Number(text[f.key].replace(',', '.'));
                return !(Number.isFinite(v) && v >= f.min && v <= f.max);
              })()}
              title={`Entre ${String(f.min).replace('.', ',')} et ${f.max}`}
              onInput={(e) => setField(f.key, (e.target as HTMLInputElement).value)}
            />
          </Field>
        ))}
      </div>
      <div class="auto-kinds" role="group" aria-label="Types de segments à garder">
        {KINDS.map((k) => {
          const on = !off.includes(k);
          return (
            <button
              key={k}
              type="button"
              class={`auto-kind${on ? ' on' : ''}`}
              aria-pressed={on}
              title={on ? `Ne pas garder les segments « ${SEGMENT_KIND_LABELS[k]} »` : `Garder les segments « ${SEGMENT_KIND_LABELS[k]} »`}
              onClick={() => setOff((o) => (on ? [...o, k] : o.filter((x) => x !== k)))}
            >
              <span class="swatch" style={{ background: SEGMENT_KIND_COLORS[k] }} />
              {SEGMENT_KIND_LABELS[k]} · {counts[k] ?? 0}
            </button>
          );
        })}
      </div>
      {kept.length > 1 && <SegmentSortBar sort={sort} onChange={setSort} />}
      <div class="list auto-list">
        {shown.map((s) => {
          const f: AutoFocus = { key: `auto-${s.startM}-${s.endM}`, title: s.name, startM: s.startM, endM: s.endM, color: SEGMENT_KIND_COLORS[s.kind] };
          const pinned = props.pinnedKey === f.key;
          return (
            <div class={`list-item${props.focusKey === f.key ? ' focused' : ''}`} key={f.key} {...props.focusHandlers(f)}>
              <span class="swatch" style={{ background: f.color }} />
              <span class="grow">
                <strong>{s.name}</strong>
                <br />
                <span class="muted">
                  km {km(s.startM)} → {km(s.endM)} · {fmtDistance(s.lengthM)} ·{' '}
                  {s.kind === 'descente' ? `D− ${fmtMeters(s.lossM)} · ${fmtGrade(s.avgGrade)}` : `D+ ${fmtMeters(s.gainM)} · ${fmtGrade(s.avgGrade)} · max ${fmtGrade(s.maxGrade)}`}
                </span>
              </span>
              <button type="button" class={`btn small ${pinned ? 'on' : 'secondary'}`} aria-pressed={pinned} onClick={() => props.onPin(f)}>
                VOIR
              </button>
            </div>
          );
        })}
        {kept.length === 0 && <div class="muted">Aucun segment gardé : réactivez au moins un type.</div>}
      </div>
      {props.existing > 0 && (
        <p class="muted">
          {props.existing === 1 ? 'Le segment actuel sera remplacé.' : `Les ${props.existing} segments actuels seront remplacés.`}
        </p>
      )}
      <div class="row">
        <button class="btn go" type="submit" disabled={props.busy || kept.length === 0}>
          ENREGISTRER LE DÉCOUPAGE
        </button>
        <button class="btn secondary" type="button" onClick={props.onClose}>
          ANNULER
        </button>
      </div>
    </form>
  );
}
