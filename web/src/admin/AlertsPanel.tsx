// PERSONNES → ALERTES : notifications d'une personne envoyées aux amis abonnés sur le site (bouton
// 🔔 ALERTES, tout le monde ou cette personne) : départ, arrivée, simulations, message écrit à la main.
import { useState } from 'preact/hooks';
import { adminApi, athleteQuery, Field, useAction, useLoad, val } from './ui';

interface PushPrefs {
  start: boolean;
  finish: boolean;
  sims: boolean;
}

interface PushStatus {
  subscribers: number;
  prefs: PushPrefs;
}

const PREFS: { key: keyof PushPrefs; label: string }[] = [
  { key: 'start', label: 'Au départ d’une sortie (« C’est parti ! »)' },
  { key: 'finish', label: 'À l’arrivée (distance, temps, D+ et lien du replay)' },
  { key: 'sims', label: 'Aussi pour les simulations' },
];

export function AlertsPanel({ athleteId = 'main' }: { athleteId?: string }) {
  const q = athleteQuery(athleteId);
  const { data, error, setData } = useLoad<PushStatus>(`/push${q}`);
  const act = useAction();
  const [text, setText] = useState('');

  if (error) return <div class="error-box">{error}</div>;
  if (!data) return <div class="blink">CHARGEMENT…</div>;
  const st = data;

  const setPref = async (key: keyof PushPrefs, value: boolean) => {
    setData({ ...st, prefs: { ...st.prefs, [key]: value } });
    const ok = await act.run(async () => setData(await adminApi<PushStatus>(`/push/prefs${q}`, { method: 'PUT', body: { [key]: value } })), 'Préférence enregistrée.');
    if (!ok) setData(st);
  };

  const send = async () => {
    await act.run(async () => {
      const res = await adminApi<{ subscribers: number }>(`/push${q}`, { method: 'POST', body: { text: text.trim() } });
      setData({ ...st, subscribers: res.subscribers });
      setText('');
    }, 'Notification envoyée.');
  };

  return (
    <section class="panel stack" aria-label="Alertes des amis">
      <h3>ALERTES</h3>
      <p class="muted wrap">
        Vos amis s'abonnent avec le bouton 🔔 ALERTES du site (téléphone ou ordinateur, sans compte ; sur iPhone, depuis l'icône ajoutée à l'écran d'accueil).
      </p>
      <p>
        <strong>{st.subscribers}</strong> appareil{st.subscribers > 1 ? 's' : ''} abonné{st.subscribers > 1 ? 's' : ''} (qui suivent tout le monde ou cette personne).
      </p>
      {PREFS.map((p) => (
        <label class="check" key={p.key}>
          <input type="checkbox" checked={st.prefs[p.key]} disabled={act.busy} onChange={(e) => void setPref(p.key, (e.target as HTMLInputElement).checked)} />
          <span>{p.label}</span>
        </label>
      ))}
      <Field label="Message à ses abonnés">
        <input value={text} maxLength={140} placeholder="Ex. : je passe au sommet dans 10 min !" onInput={(e) => setText(val(e))} />
      </Field>
      <div class="row">
        <button type="button" class="btn small go" disabled={act.busy || !text.trim() || st.subscribers === 0} onClick={() => void send()}>
          ENVOYER LA NOTIFICATION
        </button>
        <span class="muted">{text.length}/140</span>
      </div>
      <act.Feedback />
    </section>
  );
}
