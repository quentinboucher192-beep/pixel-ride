// Liste des parcours + import d'un GPX.
import { asSport, fmtKm, fmtMeters, SPORT_INFO, type Sport } from '@pixel-ride/shared';
import { useState } from 'preact/hooks';
import { MiniProfile, Stars, type RouteCard } from '../pages/Levels';
import { adminApi, Field, SportField, useAction, useLoad, val } from './ui';

export function RoutesPage() {
  const { data, error, reload } = useLoad<{ routes: RouteCard[] }>('/routes');
  const upload = useAction();
  const del = useAction();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState('#ffd23f');
  const [sport, setSport] = useState<Sport>('bike');
  const [file, setFile] = useState<File | null>(null);
  const [fileKey, setFileKey] = useState(0);

  const submit = async (e: Event) => {
    e.preventDefault();
    if (!file) {
      upload.setError('Choisissez un fichier GPX.');
      return;
    }
    const form = new FormData();
    form.set('name', name);
    form.set('description', description);
    form.set('color', color);
    form.set('sport', sport);
    form.set('file', file);
    let warning: string | null = null;
    const ok = await upload.run(async () => {
      const res = await adminApi<{ route: RouteCard; warning: string | null }>('/routes', { form, method: 'POST' });
      warning = res.warning;
    });
    if (ok) {
      upload.setOk(warning ? `Parcours importé. ${warning}` : 'Parcours importé.');
      setName('');
      setDescription('');
      setFile(null);
      setFileKey((k) => k + 1);
      void reload();
    }
  };

  return (
    <>
      <h1>PARCOURS</h1>
      <form class="panel stack" onSubmit={submit}>
        <h2>IMPORTER UN GPX</h2>
        <div class="form-grid">
          <Field label="Nom (obligatoire)">
            <input value={name} maxLength={80} required onInput={(e) => setName(val(e))} />
          </Field>
          <Field label="Couleur">
            <input type="color" value={color} onInput={(e) => setColor(val(e))} />
          </Field>
          <SportField value={sport} onChange={setSport} />
          <Field label="Fichier GPX (15 Mo max)">
            <input key={fileKey} type="file" accept=".gpx,application/gpx+xml,application/xml,text/xml" onChange={(e) => setFile((e.target as HTMLInputElement).files?.[0] ?? null)} />
          </Field>
          <Field label="Description" full>
            <textarea rows={2} maxLength={500} value={description} onInput={(e) => setDescription(val(e))} />
          </Field>
        </div>
        <upload.Feedback />
        <div class="row">
          <button class="btn go" type="submit" disabled={upload.busy}>
            {upload.busy ? 'IMPORT…' : 'IMPORTER'}
          </button>
        </div>
      </form>

      <section class="panel stack">
        <h2>NIVEAUX ({data?.routes.length ?? '…'})</h2>
        {error && <div class="error-box">{error}</div>}
        <del.Feedback />
        <div class="list">
          {data?.routes.map((r) => (
            <div class="list-item" key={r.id}>
              <span class="swatch" style={{ background: r.color }} />
              <span class="grow">
                <strong>{r.name}</strong>
                <br />
                <span class="muted">
                  {SPORT_INFO[asSport(r.sport)].emoji} {SPORT_INFO[asSport(r.sport)].label} · {fmtKm(r.distanceM)} · D+ {fmtMeters(r.gainM)} · <Stars n={r.stars} />
                </span>
              </span>
              <span style={{ width: '120px' }}>
                <MiniProfile mini={r.mini} color={r.color} />
              </span>
              <a class="btn small" href={`#/routes/${r.id}`}>
                ÉDITER
              </a>
              <a class="btn small secondary" href={`/routes/${r.slug}`} target="_blank" rel="noopener">
                VOIR
              </a>
              <a class="btn small secondary" href={`/api/admin/routes/${r.id}/export.gpx`} download={`${r.slug}.gpx`} title="Exporter le tracé et les checkpoints en GPX">
                GPX
              </a>
              <button
                class="btn small danger"
                disabled={del.busy}
                onClick={async () => {
                  if (!confirm(`Supprimer définitivement « ${r.name} », ses checkpoints, segments et sorties archivées ?`)) return;
                  if (await del.run(() => adminApi(`/routes/${r.id}`, { method: 'DELETE' }), 'Parcours supprimé.')) void reload();
                }}
              >
                SUPPRIMER
              </button>
            </div>
          ))}
          {data && data.routes.length === 0 && <div class="muted">Aucun parcours : importez un premier GPX ci-dessus.</div>}
        </div>
      </section>
    </>
  );
}
