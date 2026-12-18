// Tri des listes de segments (éditeur, aperçu du découpage, page d'un parcours) : critère + sens, choix retenu.
import { SEGMENT_KINDS, type SegmentKind } from '@pixel-ride/shared';
import { useState } from 'preact/hooks';

export type SegmentSortKey = 'km' | 'type' | 'length' | 'gain' | 'avg' | 'max' | 'name';

/** Critères proposés et sens naturel (les plus longs, plus raides… d'abord). */
export const SEGMENT_SORTS: { key: SegmentSortKey; label: string; desc: boolean }[] = [
  { key: 'km', label: 'Ordre du parcours (km)', desc: false },
  { key: 'type', label: 'Type', desc: false },
  { key: 'length', label: 'Longueur', desc: true },
  { key: 'gain', label: 'D+', desc: true },
  { key: 'avg', label: 'Pente moyenne', desc: true },
  { key: 'max', label: 'Pente max', desc: true },
  { key: 'name', label: 'Nom', desc: false },
];

export interface SegmentSort {
  key: SegmentSortKey;
  desc: boolean;
}

interface Sortable {
  name: string;
  kind: SegmentKind;
  startM: number;
  endM: number;
  gainM: number;
  avgGrade: number;
  maxGrade: number;
}

const collator = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' });

/** Copie triée ; à égalité, l'ordre du parcours. */
export function sortSegments<T extends Sortable>(list: readonly T[], sort: SegmentSort): T[] {
  const value = (s: T): number | string => {
    switch (sort.key) {
      case 'type':
        return SEGMENT_KINDS.indexOf(s.kind);
      case 'length':
        return s.endM - s.startM;
      case 'gain':
        return s.gainM;
      case 'avg':
        return s.avgGrade;
      case 'max':
        return s.maxGrade;
      case 'name':
        return s.name;
      default:
        return s.startM;
    }
  };
  const dir = sort.desc ? -1 : 1;
  return [...list].sort((a, b) => {
    const va = value(a);
    const vb = value(b);
    const c = typeof va === 'string' ? collator.compare(va, vb as string) : va - (vb as number);
    return c !== 0 ? c * dir : a.startM - b.startM;
  });
}

/** Tri retenu d'une visite à l'autre (une clé par liste). */
export function useSegmentSort(storeKey: string): [SegmentSort, (s: SegmentSort) => void] {
  const key = `pixelride.segSort.${storeKey}`;
  const [sort, setSort] = useState<SegmentSort>(() => {
    try {
      const s = JSON.parse(localStorage.getItem(key) ?? 'null') as SegmentSort | null;
      if (s && SEGMENT_SORTS.some((x) => x.key === s.key)) return { key: s.key, desc: !!s.desc };
    } catch {
      /* ignoré */
    }
    return { key: 'km', desc: false };
  });
  const set = (s: SegmentSort) => {
    setSort(s);
    try {
      localStorage.setItem(key, JSON.stringify(s));
    } catch {
      /* ignoré */
    }
  };
  return [sort, set];
}

/** « Trier par [critère] [↑/↓] » : changer de critère reprend son sens naturel. */
export function SegmentSortBar({ sort, onChange }: { sort: SegmentSort; onChange: (s: SegmentSort) => void }) {
  return (
    <div class="seg-sort">
      <label class="seg-sort-label">
        <span>Trier par</span>
        <select
          value={sort.key}
          aria-label="Trier les segments par"
          onChange={(e) => {
            const key = (e.target as HTMLSelectElement).value as SegmentSortKey;
            onChange({ key, desc: SEGMENT_SORTS.find((x) => x.key === key)!.desc });
          }}
        >
          {SEGMENT_SORTS.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        class="btn small secondary icon"
        onClick={() => onChange({ ...sort, desc: !sort.desc })}
        aria-label={sort.desc ? 'Ordre décroissant (inverser)' : 'Ordre croissant (inverser)'}
        title={sort.desc ? 'Décroissant : cliquer pour inverser' : 'Croissant : cliquer pour inverser'}
      >
        {sort.desc ? '↓' : '↑'}
      </button>
    </div>
  );
}
