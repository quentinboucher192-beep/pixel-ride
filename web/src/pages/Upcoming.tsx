// Sorties annoncées (« samedi à 9 h, tel parcours ») : jour, heure, compte à rebours, parcours et personne.
import { fmtCountdown, fmtKm, fmtMeters, fmtWhen, SPORT_INFO, type Announcement } from '@pixel-ride/shared';
import { personPath } from '../lib/athletes';
import { useNow } from '../lib/hooks';
import { linkProps } from '../lib/router';

interface Props {
  items: Announcement[];
  title?: string;
  /** Afficher le nom de la personne (plusieurs personnes suivies). */
  showPerson?: boolean;
  /** Afficher le parcours (inutile sur la page du parcours). */
  showRoute?: boolean;
  class?: string;
}

export function Upcoming({ items, title = 'PROCHAINES SORTIES', showPerson = false, showRoute = true, class: cls = '' }: Props) {
  // Le compte à rebours avance toutes les 30 s ; une annonce reste affichée jusqu'au départ réel.
  const now = useNow(30_000);
  if (items.length === 0) return null;
  return (
    <section class={`panel stack upcoming ${cls}`} aria-label={title}>
      <h2>{title}</h2>
      <ul class="list upcoming-list">
        {items.map((a) => {
          const sport = SPORT_INFO[a.sport];
          const when = fmtWhen(a.startsAt, now);
          return (
            <li class="list-item upcoming-item" key={a.id} data-announcement={a.id}>
              <span class="grow">
                <strong class="upcoming-when">📅 {when}</strong>
                <span class="chip sun upcoming-countdown">{a.startsAt > now ? fmtCountdown(a.startsAt, now) : 'départ imminent'}</span>
                {showPerson && (
                  <a class="block upcoming-person" {...linkProps(personPath(a.athleteSlug))}>
                    <span class="swatch" style={{ background: a.athleteColor }} aria-hidden="true" /> {a.athleteName}
                  </a>
                )}
                {showRoute ? (
                  <a class="block upcoming-route" {...linkProps(`/routes/${a.routeSlug}`)}>
                    {sport.emoji} {a.routeName} · {fmtKm(a.distanceM)} · D+ {fmtMeters(a.gainM)}
                  </a>
                ) : (
                  <span class="block muted">
                    {sport.emoji} {sport.label}
                  </span>
                )}
                {a.note && <span class="block wrap upcoming-note">« {a.note} »</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
