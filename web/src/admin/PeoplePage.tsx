// PERSONNES : les personnes suivies (nom, page, couleur, poids), le QR code qui relie le téléphone de
// chacune, son Strava et ses alertes. Chacune peut être en direct en même temps que les autres.
import { fmtDate, type SessionInfo } from '@pixel-ride/shared';
import { useState } from 'preact/hooks';
import { AlertsPanel } from './AlertsPanel';
import { AppPanel, PairingPanel } from './PhonePanel';
import { StravaPanel } from './StravaPanel';
import { adminApi, Field, useAction, useLoad, val } from './ui';

export interface AdminAthlete {
  id: string;
  slug: string;
  name: string;
  color: string;
  main: boolean;
  massKg: number;
  pageUrl: string;
  pairedAt: number | null;
  sessions: number;
  /** Vraies sorties (hors simulations). */
  realSessions: number;
  live: SessionInfo | null;
}

interface AthletesResponse {
  athletes: AdminAthlete[];
  max: number;
}

const COLORS = ['#ffcc33', '#37e8a0', '#4dc3ff', '#ff4d8d', '#b28dff', '#ff8a3d', '#9be15d', '#f4f0ff'];
type Panel = 'edit' | 'phone' | 'strava' | 'alerts';
const PANELS: { id: Panel; label: string }[] = [
  { id: 'edit', label: 'FICHE' },
  { id: 'phone', label: 'TÉLÉPHONE' },
  { id: 'strava', label: 'STRAVA' },
  { id: 'alerts', label: 'ALERTES' },
];

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

function EditForm({ a, onSaved }: { a: AdminAthlete; onSaved: (r: AthletesResponse) => void }) {
  const act = useAction();
  const [name, setName] = useState(a.name);
  const [slug, setSlug] = useState(a.slug);
  const [color, setColor] = useState(a.color);
  const [mass, setMass] = useState(a.massKg);
  const save = async (e: Event) => {
    e.preventDefault();
    await act.run(async () => {
      const body = { name: name.trim(), color, massKg: mass, ...(slug.trim() !== a.slug ? { slug: slug.trim() } : {}) };
      onSaved(await adminApi<AthletesResponse>(`/athletes/${encodeURIComponent(a.id)}`, { method: 'PATCH', body }));
    }, 'Fiche enregistrée (le direct en cours en tient compte).');
  };
  return (
    <form class="stack" onSubmit={save}>
      <div class="form-grid">
        <Field label="Nom affiché (titre du direct, réponses aux messages)">
          <input value={name} maxLength={30} required onInput={(e) => setName(val(e))} />
        </Field>
        <Field label="Adresse de sa page (/p/…)">
          <input value={slug} maxLength={40} required pattern="[A-Za-z0-9 _-]+" onInput={(e) => setSlug(val(e))} />
        </Field>
        <Field label="Couleur (carte et liste des directs)">
          <input type="color" value={color} onInput={(e) => setColor(val(e))} />
        </Field>
        <Field label={`Poids : ${mass} kg (+ vélo 9 kg, sac de trail 1 kg ou de rando 5 kg)`}>
          <input type="range" min={30} max={150} step={1} value={mass} onInput={(e) => setMass(Number(val(e)))} />
        </Field>
      </div>
      <p class="muted wrap">Le poids sert à estimer les kcal (sans capteur) ; la personne peut aussi le régler depuis son appli.</p>
      <act.Feedback />
      <div class="row">
        <button class="btn small go" type="submit" disabled={act.busy || !name.trim() || !slug.trim()}>
          ENREGISTRER
        </button>
      </div>
    </form>
  );
}

function PersonCard({ a, onChange }: { a: AdminAthlete; onChange: (r: AthletesResponse) => void }) {
  const [panel, setPanel] = useState<Panel | null>(null);
  const act = useAction();
  const unpair = async () => {
    if (!confirm(`Déconnecter le téléphone de ${a.name} ? Il faudra le relier de nouveau avec un QR code.`)) return;
    await act.run(async () => onChange(await adminApi<AthletesResponse>(`/athletes/${encodeURIComponent(a.id)}/unpair`, { method: 'POST' })), 'Téléphone déconnecté.');
  };
  const remove = async () => {
    if (
      !confirm(
        `Supprimer ${a.name} (avec ses réglages Strava et d'alertes, et ses replays de simulation) ? Ses vraies sorties, s'il y en a, doivent d'abord être supprimées (onglet SORTIES).`,
      )
    )
      return;
    await act.run(async () => onChange(await adminApi<AthletesResponse>(`/athletes/${encodeURIComponent(a.id)}`, { method: 'DELETE' })));
  };
  return (
    <section class="panel stack person-card" aria-label={a.name} style={{ borderColor: a.color }}>
      <h3 class="person-title">
        <span class="swatch" style={{ background: a.color }} aria-hidden="true" />
        <span>{a.name}</span>
        {a.main && <span class="chip">PRINCIPALE</span>}
        {a.live && <span class="chip red">{a.live.simFactor ? 'SIMULATION' : 'EN DIRECT'}</span>}
      </h3>
      <p class="wrap">
        <a href={a.pageUrl} target="_blank" rel="noopener">
          {a.pageUrl}
        </a>
      </p>
      <p class="muted wrap">
        {a.massKg.toLocaleString('fr-FR')} kg · {plural(a.sessions, 'sortie')} · {a.pairedAt ? `téléphone relié le ${fmtDate(a.pairedAt)}` : 'aucun téléphone relié par QR code'}
        {a.main && " (le jeton d'appareil d'origine reste valable)"}
      </p>
      <div class="row" role="group" aria-label={`Réglages de ${a.name}`}>
        {PANELS.map((p) => (
          <button
            key={p.id}
            type="button"
            class={`btn small ${panel === p.id ? 'on' : 'secondary'}`}
            aria-pressed={panel === p.id}
            onClick={() => setPanel(panel === p.id ? null : p.id)}
          >
            {p.label}
          </button>
        ))}
        {a.pairedAt && (
          <button type="button" class="btn small danger" disabled={act.busy} onClick={() => void unpair()}>
            DÉCONNECTER LE TÉLÉPHONE
          </button>
        )}
        {!a.main && (
          <button
            type="button"
            class="btn small danger"
            disabled={act.busy || a.realSessions > 0 || !!a.live}
            title={a.live ? 'Arrêtez d’abord son direct' : a.realSessions > 0 ? 'Supprimez d’abord ses vraies sorties (onglet SORTIES)' : undefined}
            onClick={() => void remove()}
          >
            SUPPRIMER
          </button>
        )}
      </div>
      <act.Feedback />
      {panel === 'edit' && <EditForm a={a} onSaved={onChange} />}
      {panel === 'phone' && <PairingPanel athleteId={a.id} name={a.name} />}
      {panel === 'strava' && <StravaPanel athleteId={a.id} />}
      {panel === 'alerts' && <AlertsPanel athleteId={a.id} />}
    </section>
  );
}

export function PeoplePage() {
  const { data, error, setData } = useLoad<AthletesResponse>('/athletes');
  const act = useAction();
  const [name, setName] = useState('');
  const [color, setColor] = useState<string | null>(null);
  const [mass, setMass] = useState(75);

  if (error) return <div class="error-box">{error}</div>;
  if (!data) return <div class="blink">CHARGEMENT…</div>;
  const nextColor = color ?? COLORS.find((c) => !data.athletes.some((a) => a.color.toLowerCase() === c)) ?? COLORS[data.athletes.length % COLORS.length];
  const full = data.athletes.length >= data.max;

  const create = async (e: Event) => {
    e.preventDefault();
    const ok = await act.run(async () => {
      setData(await adminApi<AthletesResponse>('/athletes', { body: { name: name.trim(), color: nextColor, massKg: mass } }));
    }, `${name.trim()} ajouté : affichez son QR code (bouton TÉLÉPHONE) pour relier son téléphone.`);
    if (ok) {
      setName('');
      setColor(null);
      setMass(75);
    }
  };

  return (
    <div class="stack">
      <h1>PERSONNES</h1>
      <p class="muted wrap">
        Chaque personne a sa page sur le site, son téléphone relié par QR code, son compte Strava et ses alertes. Plusieurs personnes peuvent être en direct en même temps :
        l'accueil montre alors tout le monde sur la même carte.
      </p>
      {data.athletes.map((a) => (
        <PersonCard key={a.id} a={a} onChange={setData} />
      ))}
      <form class="panel stack" onSubmit={create} aria-label="Ajouter une personne">
        <h3>AJOUTER UNE PERSONNE</h3>
        <div class="form-grid">
          <Field label="Nom affiché">
            <input value={name} maxLength={30} required disabled={full} placeholder="Ex. : Julie" onInput={(e) => setName(val(e))} />
          </Field>
          <Field label="Couleur">
            <input type="color" value={nextColor} disabled={full} onInput={(e) => setColor(val(e))} />
          </Field>
          <Field label={`Poids : ${mass} kg`}>
            <input type="range" min={30} max={150} step={1} value={mass} disabled={full} onInput={(e) => setMass(Number(val(e)))} />
          </Field>
        </div>
        {full && <div class="warn-box wrap">{data.max} personnes au plus.</div>}
        <act.Feedback />
        <div class="row">
          <button class="btn small go" type="submit" disabled={act.busy || full || !name.trim()}>
            AJOUTER
          </button>
        </div>
      </form>
      <AppPanel />
    </div>
  );
}
