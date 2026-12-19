// Réglages : visibilité, zones de confidentialité, délai de diffusion, pauses, messages, STAGE CLEAR.
import type { PrivacyZone, Settings } from '@pixel-ride/shared';
import { useEffect, useState } from 'preact/hooks';
import { EditorMap } from './EditorMap';
import { adminApi, Field, useAction, useLoad, val } from './ui';

export function SettingsPage() {
  const { data, error } = useLoad<Settings>('/settings');
  const [s, setS] = useState<Settings | null>(null);
  const act = useAction();
  const [addingZone, setAddingZone] = useState(false);

  useEffect(() => {
    if (data) setS(data);
  }, [data]);

  if (error) return <div class="error-box">{error}</div>;
  if (!s) return <div class="blink">CHARGEMENT…</div>;

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setS({ ...s, [k]: v });
  const setZone = (i: number, patch: Partial<PrivacyZone>) => set('privacyZones', s.privacyZones.map((z, j) => (j === i ? { ...z, ...patch } : z)));
  const num = (e: Event) => Number(val(e));

  const save = async (e: Event) => {
    e.preventDefault();
    await act.run(async () => {
      const saved = await adminApi<Settings>('/settings', { method: 'PUT', body: s });
      setS(saved);
    }, 'Réglages enregistrés (appliqués aussi au direct en cours).');
  };

  return (
    <form class="stack" onSubmit={save}>
      <h1>RÉGLAGES</h1>
      <div class="admin-grid">
        <div class="stack">
          <section class="panel stack">
            <h3>DIRECT</h3>
            <div class="form-grid">
              <Field label="Nom affiché (titre du direct, réponses aux messages)">
                <input value={s.riderName} maxLength={30} required onInput={(e) => set('riderName', val(e))} />
              </Field>
              <Field label="Visibilité du direct">
                <select value={s.visibility} onChange={(e) => set('visibility', val(e) as Settings['visibility'])}>
                  <option value="secret">Lien secret (par défaut)</option>
                  <option value="public">Public (tout le monde)</option>
                </select>
              </Field>
              <Field label={`Délai de diffusion : ${s.broadcastDelayMin} min`}>
                <input type="range" min={0} max={15} step={1} value={s.broadcastDelayMin} onInput={(e) => set('broadcastDelayMin', num(e))} />
              </Field>
              <Field label={`Écran STAGE CLEAR : ${s.stageClearHours} h`}>
                <input type="range" min={0} max={48} step={1} value={s.stageClearHours} onInput={(e) => set('stageClearHours', num(e))} />
              </Field>
            </div>
            <label class="check">
              <input type="checkbox" checked={s.messagesEnabled} onChange={(e) => set('messagesEnabled', (e.target as HTMLInputElement).checked)} />
              <span>Messages des amis activés</span>
            </label>
          </section>

          <section class="panel stack">
            <h3>PAUSES AUTOMATIQUES</h3>
            <div class="form-grid">
              <Field label={`Seuil de vitesse : ${s.pauseSpeedKmh.toString().replace('.', ',')} km/h`}>
                <input type="range" min={1} max={6} step={0.5} value={s.pauseSpeedKmh} onInput={(e) => set('pauseSpeedKmh', num(e))} />
              </Field>
              <Field label={`Durée avant pause : ${s.pauseDelayS} s`}>
                <input type="range" min={5} max={120} step={5} value={s.pauseDelayS} onInput={(e) => set('pauseDelayS', num(e))} />
              </Field>
            </div>
          </section>

          <section class="panel stack">
            <h3>ÉNERGIE (KCAL)</h3>
            <p class="muted">
              Les kcal affichées sont une estimation (roulement, air, dénivelé), sans capteur de puissance ni cardio. Elles dépendent du poids de la personne et de son matériel ; le nouveau poids compte
              à partir de la prochaine sortie.
            </p>
            <Field label={`Poids de la personne : ${s.massKg} kg (+ vélo 9 kg, sac de trail 1 kg ou de rando 5 kg)`}>
              <input type="range" min={40} max={150} step={1} value={s.massKg} onInput={(e) => set('massKg', num(e))} />
            </Field>
          </section>
        </div>

        <section class="panel stack">
          <h3>ZONES DE CONFIDENTIALITÉ</h3>
          <p class="muted">La position n'est jamais diffusée dans ces cercles (ex. domicile). Les distances et le D+ restent figés tant que vous y êtes.</p>
          <div class="row">
            <button type="button" class={`btn small ${addingZone ? 'on' : 'secondary'}`} disabled={s.privacyZones.length >= 10} onClick={() => setAddingZone(!addingZone)} aria-pressed={addingZone}>
              + ZONE (clic sur la carte)
            </button>
          </div>
          <div class="admin-map" style={{ height: '320px' }}>
            <EditorMap
              profile={null}
              zones={s.privacyZones}
              onClick={(lat, lon) => {
                if (!addingZone) return;
                set('privacyZones', [...s.privacyZones, { name: `Zone ${s.privacyZones.length + 1}`, lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5, radiusM: 500 }]);
                setAddingZone(false);
              }}
            />
          </div>
          <div class="list">
            {s.privacyZones.map((z, i) => (
              <div class="list-item" key={i}>
                <input style={{ flex: '2 1 120px', width: 'auto' }} value={z.name} maxLength={40} aria-label="Nom de la zone" onInput={(e) => setZone(i, { name: val(e) })} />
                <label class="row" style={{ flex: '3 1 200px', gap: '6px' }}>
                  <span class="nowrap">{z.radiusM} m</span>
                  <input type="range" min={50} max={5000} step={50} value={z.radiusM} aria-label="Rayon" onInput={(e) => setZone(i, { radiusM: num(e) })} style={{ flex: 1 }} />
                </label>
                <button type="button" class="btn small danger" onClick={() => set('privacyZones', s.privacyZones.filter((_, j) => j !== i))}>
                  ✕
                </button>
              </div>
            ))}
            {s.privacyZones.length === 0 && <div class="muted">Aucune zone.</div>}
          </div>
        </section>
      </div>
      <act.Feedback />
      <div class="row">
        <button class="btn go" type="submit" disabled={act.busy}>
          ENREGISTRER LES RÉGLAGES
        </button>
      </div>
    </form>
  );
}
