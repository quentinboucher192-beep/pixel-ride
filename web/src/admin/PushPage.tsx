// ALERTES : tous les appareils abonnés aux notifications du site, et pour chacun ses réglages : alertes
// reçues (départ, arrivée, messages du chat) et un message répété toutes les X minutes, envoyé seulement
// pendant une sortie ou une simulation. Essai et retrait de chaque appareil.
import { fmtClock, fmtDate } from '@pixel-ride/shared';
import { useState } from 'preact/hooks';
import { adminApi, Field, useAction, useLoad, val } from './ui';

interface Prefs {
  start: boolean;
  finish: boolean;
  chat: boolean;
  media: boolean;
}

interface Subscriber {
  id: number;
  device: string;
  follows: { id: string; name: string }[] | null;
  createdAt: number;
  lastOkAt: number | null;
  failures: number;
  prefs: Prefs;
  repeatMin: number | null;
  repeatText: string | null;
  lastError: string | null;
}

const TEXT_MAX = 140;
const MIN_REPEAT = 5;
const MAX_REPEAT = 1440;
const PREF_LABELS: [keyof Prefs, string][] = [
  ['start', 'Départ (« C’est parti ! »)'],
  ['finish', 'Arrivée'],
  ['chat', 'Chaque message du chat'],
  ['media', 'Photos et vidéos de la sortie'],
];

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

/** « toutes les 10 min », « toutes les heures », « toutes les 2 h ». */
export function fmtRepeat(min: number): string {
  if (min % 60 !== 0) return `toutes les ${min} min`;
  return min === 60 ? 'toutes les heures' : `toutes les ${min / 60} h`;
}

function summary(s: Subscriber): string {
  const got = PREF_LABELS.filter(([k]) => s.prefs[k]).map(([k]) => ({ start: 'départ', finish: 'arrivée', chat: 'chat', media: 'photos et vidéos' })[k]);
  const alerts = got.length ? `Reçoit : ${got.join(', ')}` : 'Aucune alerte de sortie';
  return s.repeatMin && s.repeatText ? `${alerts} · message ${fmtRepeat(s.repeatMin)} pendant une sortie : « ${s.repeatText} »` : alerts;
}

/** Réglages d'un appareil : alertes reçues et message répété (durée + texte). */
function Settings({ s, onSaved, onClose }: { s: Subscriber; onSaved: (s: Subscriber) => void; onClose: () => void }) {
  const act = useAction();
  const [prefs, setPrefs] = useState<Prefs>(s.prefs);
  const hours = s.repeatMin != null && s.repeatMin % 60 === 0;
  const [count, setCount] = useState(s.repeatMin == null ? '' : String(hours ? s.repeatMin / 60 : s.repeatMin));
  const [unit, setUnit] = useState<'min' | 'h'>(hours ? 'h' : 'min');
  const [text, setText] = useState(s.repeatText ?? '');
  const n = count.trim() === '' ? null : Math.round(Number(count)) * (unit === 'h' ? 60 : 1);
  const bad = n != null && !(n >= MIN_REPEAT && n <= MAX_REPEAT);
  const missingText = n != null && !text.trim();
  const id = `dev-${s.id}`;

  const save = async (e: Event) => {
    e.preventDefault();
    if (bad || missingText) return;
    await act.run(async () => {
      const r = await adminApi<{ subscriber: Subscriber }>(`/subscribers/${s.id}`, {
        method: 'PATCH',
        body: { prefs, repeatMin: n, repeatText: n == null ? null : text.trim() },
      });
      onSaved(r.subscriber);
    }, 'Réglages enregistrés.');
  };

  return (
    <form class="stack push-settings" onSubmit={(e) => void save(e)} aria-label={`Réglages de ${s.device} (n° ${s.id})`}>
      <fieldset class="stack">
        <legend>Alertes reçues par cet appareil</legend>
        {PREF_LABELS.map(([k, label]) => (
          <label class="check" key={k}>
            <input type="checkbox" checked={prefs[k]} onChange={(e) => setPrefs({ ...prefs, [k]: (e.target as HTMLInputElement).checked })} />
            <span class="wrap">{label}</span>
          </label>
        ))}
      </fieldset>
      <fieldset class="stack">
        <legend>Message répété pendant une sortie ou une simulation</legend>
        <p class="muted wrap">
          Envoyé à cet appareil seulement, toutes les X minutes tant qu'une sortie (vraie ou simulée) d'une personne qu'il suit est en cours. Le premier part X minutes après le
          départ. Laissez la durée vide pour ne rien envoyer.
        </p>
        <div class="form-grid">
          <Field label="Toutes les">
            <input id={`${id}-n`} type="number" min={1} max={1440} step={1} value={count} placeholder="aucun" onInput={(e) => setCount(val(e))} />
          </Field>
          <Field label="Unité">
            <select value={unit} onChange={(e) => setUnit(val(e) as 'min' | 'h')}>
              <option value="min">minutes</option>
              <option value="h">heures</option>
            </select>
          </Field>
          <Field label={`Message (${text.length}/${TEXT_MAX})`} full>
            <input type="text" maxLength={TEXT_MAX} value={text} placeholder="Allez, encore un effort !" onInput={(e) => setText(val(e))} />
          </Field>
        </div>
        {bad && <p class="error-box">Entre {MIN_REPEAT} minutes et 24 heures.</p>}
        {missingText && <p class="muted wrap">Écrivez le message à répéter.</p>}
      </fieldset>
      <div class="row">
        <button class="btn go" type="submit" disabled={act.busy || bad || missingText}>
          ENREGISTRER
        </button>
        <button class="btn secondary" type="button" onClick={onClose}>
          FERMER
        </button>
      </div>
      <act.Feedback />
    </form>
  );
}

export function PushPage() {
  const { data, error, reload, setData } = useLoad<{ subscribers: Subscriber[]; total: number }>('/subscribers');
  const act = useAction();
  const [open, setOpen] = useState<number | null>(null);
  const list = data?.subscribers ?? [];

  const test = (s: Subscriber) => act.run(() => adminApi(`/subscribers/${s.id}/test`, { method: 'POST' }), `Notification d’essai envoyée (${s.device}).`);
  const remove = async (s: Subscriber) => {
    if (!confirm(`Retirer cet appareil (${s.device}, abonné le ${fmtDate(s.createdAt)}) ? Il ne recevra plus d'alertes ; la personne pourra se réabonner depuis le site.`)) return;
    const ok = await act.run(() => adminApi(`/subscribers/${s.id}`, { method: 'DELETE' }), 'Appareil retiré.');
    if (ok && data) setData({ subscribers: list.filter((x) => x.id !== s.id), total: data.total - 1 });
  };
  const saved = (s: Subscriber) => data && setData({ ...data, subscribers: list.map((x) => (x.id === s.id ? s : x)) });

  return (
    <div class="stack">
      <h2>ALERTES</h2>
      <section class="panel stack" aria-label="Appareils abonnés">
        <div class="row">
          <h3 class="grow">APPAREILS ABONNÉS{data ? ` (${data.total})` : ''}</h3>
          <button class="btn small secondary" disabled={act.busy} onClick={() => void reload()}>
            ACTUALISER
          </button>
        </div>
        <p class="muted wrap">
          Téléphones et ordinateurs abonnés avec le bouton 🔔 ALERTES du site, sans compte : on ne connaît que le type d'appareil. Pour chacun, RÉGLAGES choisit ses alertes
          (départ, arrivée, messages du chat) et un message répété pendant vos sorties et simulations.
        </p>
        {error && <div class="error-box">{error}</div>}
        <act.Feedback />
        {!data && !error && <div class="blink">CHARGEMENT…</div>}
        {data && list.length === 0 && <p class="muted">Aucun appareil abonné pour l'instant.</p>}
        {list.length > 0 && (
          <ul class="list" aria-label="Liste des appareils abonnés">
            {list.map((s) => (
              <li class="list-item push-device" key={s.id}>
                <div class="row">
                  <span class="grow wrap">
                    <strong>{s.device}</strong> · suit {s.follows ? s.follows.map((f) => f.name).join(', ') || '—' : 'tout le monde'}
                    <span class="block muted">
                      Abonné le {fmtDate(s.createdAt)} · dernière alerte reçue {s.lastOkAt ? `${fmtDate(s.lastOkAt)} · ${fmtClock(s.lastOkAt)}` : 'pas encore'}
                      {s.failures > 0 ? ` · ${plural(s.failures, 'échec')} de suite` : ''}
                    </span>
                    {s.failures > 0 && s.lastError && <span class="block error-text">Dernier refus du service de notifications : {s.lastError}</span>}
                    <span class="block muted">{summary(s)}</span>
                  </span>
                  <span class="row">
                    <button
                      class="btn small"
                      aria-expanded={open === s.id}
                      onClick={() => setOpen(open === s.id ? null : s.id)}
                      aria-label={`Réglages de ${s.device} (n° ${s.id})`}
                    >
                      RÉGLAGES
                    </button>
                    <button class="btn small secondary" disabled={act.busy} onClick={() => void test(s)} aria-label={`Envoyer un essai à ${s.device} (n° ${s.id})`}>
                      ESSAI
                    </button>
                    <button class="btn small danger" disabled={act.busy} onClick={() => void remove(s)} aria-label={`Retirer ${s.device} (n° ${s.id})`}>
                      RETIRER
                    </button>
                  </span>
                </div>
                {open === s.id && <Settings key={s.id} s={s} onSaved={saved} onClose={() => setOpen(null)} />}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
