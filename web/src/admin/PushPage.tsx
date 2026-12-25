// ALERTES : tous les appareils abonnés aux notifications du site (appareil, personnes suivies, dernière
// alerte reçue ; essai et retrait) et les notifications programmées qui se répètent toutes les X
// minutes, heures, jours ou semaines.
import { fmtClock, fmtCountdown, fmtDate, fmtWhen, parisParts, parisTime } from '@pixel-ride/shared';
import { useEffect, useState } from 'preact/hooks';
import { adminApi, Field, useAction, useLoad, val } from './ui';

interface Subscriber {
  id: number;
  device: string;
  follows: { id: string; name: string }[] | null;
  createdAt: number;
  lastOkAt: number | null;
  failures: number;
}

interface Schedule {
  id: string;
  athleteId: string | null;
  athleteName: string | null;
  title: string;
  body: string;
  everyMin: number;
  nextAt: number | null;
  untilAt: number | null;
  enabled: boolean;
  lastAt: number | null;
  sentCount: number;
}

interface Person {
  id: string;
  name: string;
}

const UNITS = [
  { id: 'min', label: 'minutes', min: 1 },
  { id: 'h', label: 'heures', min: 60 },
  { id: 'd', label: 'jours', min: 1440 },
  { id: 'w', label: 'semaines', min: 10080 },
] as const;
type Unit = (typeof UNITS)[number]['id'];
const MIN_EVERY = 15;
const BODY_MAX = 140;
const TITLE_MAX = 60;
const pad = (n: number) => String(n).padStart(2, '0');

/** « Toutes les 2 heures », « Tous les jours », « Toutes les 15 minutes ». */
export function fmtEvery(min: number): string {
  const [n, word, male] =
    min % 10080 === 0 ? [min / 10080, 'semaine', false] : min % 1440 === 0 ? [min / 1440, 'jour', true] : min % 60 === 0 ? [min / 60, 'heure', false] : [min, 'minute', false];
  const all = male ? 'Tous les' : 'Toutes les';
  return n === 1 ? `${all} ${word}s` : `${all} ${n} ${word}s`;
}

/** Champs date + heure (heure de Paris) → instant, ou null si incomplet. */
function parisAt(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})/.exec(time);
  if (!d || !t) return null;
  return parisTime(Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2]));
}

/** Prochaine heure pleine (heure de Paris) : date et heure proposées par défaut. */
function nextHour(): { date: string; time: string } {
  const p = parisParts(Date.now() + 3_600_000);
  return { date: `${p.y}-${pad(p.m)}-${pad(p.d)}`, time: `${pad(p.h)}:00` };
}

const plural = (n: number, word: string) => `${n} ${word}${n > 1 ? 's' : ''}`;

function useNow(ms: number) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

function Subscribers() {
  const { data, error, reload, setData } = useLoad<{ subscribers: Subscriber[]; total: number }>('/subscribers');
  const act = useAction();
  const list = data?.subscribers ?? [];

  const test = (s: Subscriber) => act.run(() => adminApi(`/subscribers/${s.id}/test`, { method: 'POST' }), `Notification d’essai envoyée (${s.device}).`);
  const remove = async (s: Subscriber) => {
    if (!confirm(`Retirer cet appareil (${s.device}, abonné le ${fmtDate(s.createdAt)}) ? Il ne recevra plus d'alertes ; la personne pourra se réabonner depuis le site.`)) return;
    const ok = await act.run(() => adminApi(`/subscribers/${s.id}`, { method: 'DELETE' }), 'Appareil retiré.');
    if (ok && data) setData({ subscribers: list.filter((x) => x.id !== s.id), total: data.total - 1 });
  };

  return (
    <section class="panel stack" aria-label="Appareils abonnés">
      <div class="row">
        <h3 class="grow">APPAREILS ABONNÉS{data ? ` (${data.total})` : ''}</h3>
        <button class="btn small secondary" disabled={act.busy} onClick={() => void reload()}>
          ACTUALISER
        </button>
      </div>
      <p class="muted wrap">
        Téléphones et ordinateurs abonnés avec le bouton 🔔 ALERTES du site, sans compte : on ne connaît que le type d'appareil (jamais le nom ni l'adresse de la personne). Un
        appareil qui refuse 10 alertes de suite, ou dont l'abonnement a expiré, est retiré tout seul.
      </p>
      {error && <div class="error-box">{error}</div>}
      <act.Feedback />
      {!data && !error && <div class="blink">CHARGEMENT…</div>}
      {data && list.length === 0 && <p class="muted">Aucun appareil abonné pour l'instant.</p>}
      {list.length > 0 && (
        <div class="table-wrap">
          <table class="admin">
            <thead>
              <tr>
                <th>APPAREIL</th>
                <th>SUIT</th>
                <th>ABONNÉ LE</th>
                <th>DERNIÈRE ALERTE REÇUE</th>
                <th>ACTIONS</th>
              </tr>
            </thead>
            <tbody>
              {list.map((s) => (
                <tr key={s.id}>
                  <td>
                    {s.device}
                    {s.failures > 0 && <span class="block muted">{plural(s.failures, 'échec')} de suite</span>}
                  </td>
                  <td>{s.follows ? s.follows.map((f) => f.name).join(', ') || '—' : 'tout le monde'}</td>
                  <td class="nowrap">{fmtDate(s.createdAt)}</td>
                  <td class="nowrap">{s.lastOkAt ? `${fmtDate(s.lastOkAt)} · ${fmtClock(s.lastOkAt)}` : 'pas encore'}</td>
                  <td>
                    <div class="row">
                      <button class="btn small secondary" disabled={act.busy} onClick={() => void test(s)} aria-label={`Envoyer un essai à ${s.device} (n° ${s.id})`}>
                        ESSAI
                      </button>
                      <button class="btn small danger" disabled={act.busy} onClick={() => void remove(s)} aria-label={`Retirer ${s.device} (n° ${s.id})`}>
                        RETIRER
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

function Schedules() {
  const list = useLoad<{ schedules: Schedule[] }>('/schedules');
  const people = useLoad<{ athletes: Person[] }>('/athletes');
  const act = useAction();
  const now = useNow(30_000);
  const start = nextHour();
  const [target, setTarget] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [count, setCount] = useState(1);
  const [unit, setUnit] = useState<Unit>('d');
  const [date, setDate] = useState(start.date);
  const [time, setTime] = useState(start.time);
  const [until, setUntil] = useState('');
  const everyMin = Math.round(count) * UNITS.find((u) => u.id === unit)!.min;
  const firstAt = parisAt(date, time);
  const untilAt = until ? parisAt(until, '23:59') : null;
  const tooOften = !(everyMin >= MIN_EVERY);
  const athletes = people.data?.athletes ?? [];
  const schedules = list.data?.schedules ?? [];

  const submit = async (e: Event) => {
    e.preventDefault();
    if (firstAt == null || tooOften) return;
    const payload = { athleteId: target || null, title: title.trim() || undefined, body: body.trim(), everyMin, firstAt, untilAt };
    const ok = await act.run(
      async () => {
        const r = await adminApi<{ schedules: Schedule[] }>('/schedules', { method: 'POST', body: payload });
        list.setData({ schedules: r.schedules });
      },
      `Programmée : ${fmtEvery(everyMin).toLowerCase()}, premier envoi ${fmtWhen(firstAt)}.`,
    );
    if (ok) {
      setBody('');
      setTitle('');
    }
  };

  const toggle = (s: Schedule) =>
    act.run(
      async () => {
        const r = await adminApi<{ schedules: Schedule[] }>(`/schedules/${s.id}`, { method: 'PATCH', body: { enabled: !s.enabled } });
        list.setData({ schedules: r.schedules });
      },
      s.enabled ? 'Notification en pause.' : 'Notification reprise.',
    );

  const remove = async (s: Schedule) => {
    if (!confirm(`Supprimer la notification programmée « ${s.body} » ?`)) return;
    await act.run(async () => {
      const r = await adminApi<{ schedules: Schedule[] }>(`/schedules/${s.id}`, { method: 'DELETE' });
      list.setData({ schedules: r.schedules });
    }, 'Notification programmée supprimée.');
  };

  return (
    <section class="panel stack" aria-label="Notifications programmées">
      <h3>NOTIFICATIONS PROGRAMMÉES</h3>
      <p class="muted wrap">Un message envoyé tout seul aux abonnés, de façon répétée (toutes les {MIN_EVERY} minutes au plus souvent). Heures en heure française.</p>
      {list.error && <div class="error-box">{list.error}</div>}
      {schedules.length > 0 && (
        <ul class="list" aria-label="Notifications programmées enregistrées">
          {schedules.map((s) => (
            <li class="list-item" key={s.id} style={s.enabled ? undefined : { opacity: 0.6 }}>
              <span class="grow wrap">
                <strong>{s.title || (s.athleteName ? `${s.athleteName} 📣` : 'Que des watts 📣')}</strong> : {s.body}
                <span class="block muted">
                  {fmtEvery(s.everyMin)} · pour {s.athleteName ? `les abonnés de ${s.athleteName}` : 'tous les abonnés'}
                  {s.untilAt ? ` · jusqu’au ${fmtDate(s.untilAt)}` : ''}
                </span>
                <span class="block muted">
                  {s.nextAt == null ? 'Terminée (date de fin passée).' : s.enabled ? `Prochain envoi ${fmtWhen(s.nextAt, now)} (${fmtCountdown(s.nextAt, now)})` : 'En pause.'}
                  {` · envoyée ${s.sentCount} fois`}
                  {s.lastAt ? `, la dernière ${fmtWhen(s.lastAt, now)}` : ''}
                </span>
              </span>
              <span class="row">
                {s.nextAt != null && (
                  <button class="btn small secondary" disabled={act.busy} onClick={() => void toggle(s)} aria-label={`${s.enabled ? 'Mettre en pause' : 'Reprendre'} : ${s.body}`}>
                    {s.enabled ? 'PAUSE' : 'REPRENDRE'}
                  </button>
                )}
                <button class="btn small danger" disabled={act.busy} onClick={() => void remove(s)} aria-label={`Supprimer : ${s.body}`}>
                  SUPPRIMER
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      <form class="stack" onSubmit={(e) => void submit(e)}>
        <div class="form-grid">
          <Field label="Pour">
            <select value={target} onChange={(e) => setTarget(val(e))}>
              <option value="">Tous les abonnés</option>
              {athletes.map((a) => (
                <option key={a.id} value={a.id}>
                  Abonnés de {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={`Titre (facultatif, ${TITLE_MAX} caractères au plus)`}>
            <input type="text" maxLength={TITLE_MAX} value={title} placeholder="Que des watts 📣" onInput={(e) => setTitle(val(e))} />
          </Field>
          <Field label={`Message (${body.length}/${BODY_MAX})`} full>
            <input type="text" required maxLength={BODY_MAX} value={body} placeholder="Sortie du samedi : rendez-vous 9 h à la boulangerie !" onInput={(e) => setBody(val(e))} />
          </Field>
          <Field label="Toutes les">
            <input type="number" min={1} max={999} step={1} required value={count} onInput={(e) => setCount(Number(val(e)))} />
          </Field>
          <Field label="Unité">
            <select value={unit} onChange={(e) => setUnit(val(e) as Unit)}>
              {UNITS.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.label}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Premier envoi le">
            <input type="date" required value={date} onInput={(e) => setDate(val(e))} />
          </Field>
          <Field label="À (heure française)">
            <input type="time" required step={300} value={time} onInput={(e) => setTime(val(e))} />
          </Field>
          <Field label="Jusqu’au (facultatif, inclus)">
            <input type="date" value={until} onInput={(e) => setUntil(val(e))} />
          </Field>
        </div>
        <div class="row">
          <button class="btn go" type="submit" disabled={act.busy || firstAt == null || tooOften || !body.trim()}>
            ⏰ PROGRAMMER
          </button>
          <span class="muted wrap">
            {tooOften ? `${MIN_EVERY} minutes au moins entre deux envois.` : `${fmtEvery(everyMin)}${firstAt != null ? ` · premier envoi ${fmtWhen(firstAt, now)}` : ''}.`}
          </span>
        </div>
      </form>
      <act.Feedback />
    </section>
  );
}

export function PushPage() {
  return (
    <div class="stack">
      <h2>ALERTES</h2>
      <Subscribers />
      <Schedules />
    </div>
  );
}
