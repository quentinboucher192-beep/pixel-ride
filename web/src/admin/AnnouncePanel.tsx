// Annoncer une sortie sur ce parcours (« samedi à 9 h ») : visible sur l'accueil, la page de la personne
// et celle du parcours, avec un compte à rebours ; alertes aux abonnés à l'annonce, la veille et 1 h avant.
import { fmtWhen, parisParts, parisTime, type Announcement } from '@pixel-ride/shared';
import { useState } from 'preact/hooks';
import { adminApi, Field, useAction, useLoad, val } from './ui';

interface Person {
  id: string;
  name: string;
  color: string;
}

const NOTE_MAX = 140;
const pad = (n: number) => String(n).padStart(2, '0');

/** Demain (heure de Paris), au format des champs date (AAAA-MM-JJ). */
function tomorrow(): string {
  const p = parisParts(Date.now() + 86_400_000);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

/** Champs date + heure (heure de Paris) → instant, ou null si incomplet. */
function startsAtOf(date: string, time: string): number | null {
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^(\d{2}):(\d{2})/.exec(time);
  if (!d || !t) return null;
  return parisTime(Number(d[1]), Number(d[2]), Number(d[3]), Number(t[1]), Number(t[2]));
}

export function AnnouncePanel({ routeId, routeName }: { routeId: string; routeName: string }) {
  const list = useLoad<{ announcements: Announcement[] }>('/announcements');
  const people = useLoad<{ athletes: Person[] }>('/athletes');
  const act = useAction();
  const athletes = people.data?.athletes ?? [];
  const several = athletes.length > 1;
  const [athleteId, setAthleteId] = useState('main');
  const [date, setDate] = useState(tomorrow);
  const [time, setTime] = useState('09:00');
  const [note, setNote] = useState('');
  const [notify, setNotify] = useState(true);
  const mine = (list.data?.announcements ?? []).filter((a) => a.routeId === routeId);
  const startsAt = startsAtOf(date, time);
  const who = several ? (athletes.find((a) => a.id === athleteId)?.name ?? '') : '';

  const submit = async (e: Event) => {
    e.preventDefault();
    if (startsAt == null) return;
    const body = { routeId, startsAt, note: note.trim() || undefined, notify, ...(several ? { athleteId } : {}) };
    const done = `Sortie annoncée ${fmtWhen(startsAt)}${notify ? ' : les abonnés aux alertes sont prévenus.' : '.'}`;
    const ok = await act.run(async () => {
      const r = await adminApi<{ announcements: Announcement[] }>('/announcements', { method: 'POST', body });
      list.setData({ announcements: r.announcements });
    }, done);
    if (ok) setNote('');
  };

  const remove = async (a: Announcement) => {
    if (!confirm(`Supprimer l'annonce (${fmtWhen(a.startsAt)}, « ${a.routeName} ») ? Elle disparaît du site et les rappels ne partiront pas.`)) return;
    await act.run(async () => {
      const r = await adminApi<{ announcements: Announcement[] }>(`/announcements/${a.id}`, { method: 'DELETE' });
      list.setData({ announcements: r.announcements });
    }, 'Annonce supprimée.');
  };

  return (
    <section class="panel stack" aria-label="Annoncer une sortie">
      <h3>ANNONCER UNE SORTIE</h3>
      <p class="muted wrap">
        Prévenez vos amis à l'avance : « {routeName} », tel jour à telle heure. L'annonce est visible de tous sur le site (parcours, jour et heure), avec un compte à rebours,
        jusqu'au départ.
      </p>
      {list.error && <div class="error-box">{list.error}</div>}
      {mine.length > 0 && (
        <ul class="list upcoming-list" aria-label="Sorties annoncées sur ce parcours">
          {mine.map((a) => {
            const when = fmtWhen(a.startsAt);
            return (
              <li class="list-item" key={a.id}>
                <span class="grow">
                  <strong>📅 {when}</strong>
                  {several && (
                    <>
                      {' '}
                      · <span class="swatch" style={{ background: a.athleteColor }} aria-hidden="true" /> {a.athleteName}
                    </>
                  )}
                  {a.note && <span class="block muted">« {a.note} »</span>}
                  <span class="block muted">{a.notify ? 'Alertes : à l’annonce, la veille à 19 h et 1 h avant.' : 'Sans alerte.'}</span>
                </span>
                <button class="btn small danger" disabled={act.busy} onClick={() => void remove(a)} aria-label={`Supprimer l'annonce (${when})`}>
                  SUPPRIMER
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <form class="stack" onSubmit={(e) => void submit(e)}>
        <div class="form-grid">
          {several && (
            <Field label="Qui part ?">
              <select value={athleteId} onChange={(e) => setAthleteId(val(e))}>
                {athletes.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          <Field label="Jour">
            <input type="date" required value={date} onInput={(e) => setDate(val(e))} />
          </Field>
          <Field label="Heure de départ (heure française)">
            <input type="time" required step={300} value={time} onInput={(e) => setTime(val(e))} />
          </Field>
          <Field label={`Un mot (facultatif, ${NOTE_MAX} caractères au plus)`} full>
            <input type="text" maxLength={NOTE_MAX} value={note} placeholder="Rendez-vous à la boulangerie, café au sommet…" onInput={(e) => setNote(val(e))} />
          </Field>
        </div>
        <label class="check">
          <input type="checkbox" checked={notify} onChange={(e) => setNotify((e.target as HTMLInputElement).checked)} />
          <span class="wrap">Prévenir les abonnés aux alertes (maintenant, la veille à 19 h et une heure avant)</span>
        </label>
        <div class="row">
          <button class="btn go" type="submit" disabled={act.busy || startsAt == null}>
            📅 ANNONCER
          </button>
          {startsAt != null && (
            <span class="muted wrap">
              Départ {fmtWhen(startsAt)}
              {who ? ` (${who})` : ''}
            </span>
          )}
        </div>
      </form>
      <act.Feedback />
    </section>
  );
}
