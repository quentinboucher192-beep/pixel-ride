// Simulation diffusée : des sportifs virtuels parcourent le tracé sur le serveur ; tout le site affiche
// ces directs. Une seule personne, ou plusieurs ensemble (chacune sa vitesse, départ commun).
import { simSpeedLabel, SPORT_INFO, type SessionInfo, type Sport } from '@pixel-ride/shared';
import { virtualName } from '../live/player';
import { useEffect, useState } from 'preact/hooks';
import type { StravaStatus } from './StravaPanel';
import { adminApi, Field, useAction, useLoad } from './ui';

const FACTORS = [1, 10, 30, 60, 120, 300];

interface LiveState {
  sessions: { session: SessionInfo; shareUrl: string }[];
}

interface Person {
  id: string;
  name: string;
  color: string;
}

/** Durée réelle approximative d'une sortie simulée (minutes), pour aider à choisir l'accélération. */
function realMinutes(distanceM: number, flatKmh: number, factor: number): number {
  const rideS = (distanceM / 1000 / (flatKmh * 0.85)) * 3600;
  return rideS / factor / 60;
}

function fmtMinutes(m: number): string {
  if (m < 1) return 'moins d’une minute';
  if (m < 90) return `${Math.round(m)} min`;
  return `${Math.floor(m / 60)} h ${String(Math.round(m % 60)).padStart(2, '0')}`;
}

const nameList = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} et ${names[names.length - 1]}`);

export function SimLive({ routeId, routeName, distanceM, sport }: { routeId: string; routeName: string; distanceM: number; sport: Sport }) {
  const live = useLoad<LiveState>('/live');
  const people = useLoad<{ athletes: Person[] }>('/athletes');
  const act = useAction();
  const info = SPORT_INFO[sport];
  const [factor, setFactor] = useState(60);
  /** Personnes cochées et leur vitesse sur le plat (km/h). */
  const [riders, setRiders] = useState<Record<string, number>>({ main: info.simFlatKmh });
  // Sport du parcours changé dans l'éditeur : vitesse par défaut du nouveau sport pour tous.
  useEffect(() => setRiders((r) => Object.fromEntries(Object.keys(r).map((id) => [id, info.simFlatKmh]))), [sport]);
  const who = virtualName(sport).toLowerCase();
  const list = people.data?.athletes ?? [];
  const several = list.length > 1;
  const nameOf = (id: string) => list.find((a) => a.id === id)?.name ?? '';

  const sessions = live.data?.sessions ?? [];
  const sims = sessions.filter((x) => x.session.simFactor != null);
  /** Personnes en vrai direct : on ne les simule pas. */
  const realLive = new Map(sessions.filter((x) => x.session.simFactor == null).map((x) => [x.session.athleteId || 'main', x.session]));
  const chosen = Object.keys(riders).filter((id) => !realLive.has(id) && (id === 'main' || list.some((a) => a.id === id)));
  const mainReal = realLive.get('main');

  // Strava à l'arrivée. Une personne : sa case, cochée selon ses préférences. Plusieurs : un choix
  // commun (« selon les réglages de chacun » par défaut).
  const strava = useLoad<StravaStatus>(several ? null : '/strava');
  const [toStrava, setToStrava] = useState<boolean | null>(null);
  const sportOnStrava = info.strava.sim != null;
  const canStrava = sportOnStrava && (several || !!strava.data?.canUpload);
  const sendStrava = toStrava ?? (several ? null : (strava.data?.prefs.sims ?? false));

  // Suit la fin des simulations (arrivée, arrêt, vraie sortie lancée depuis l'application).
  useEffect(() => {
    if (!sims.length) return;
    const id = setInterval(() => void live.reload(), 10_000);
    return () => clearInterval(id);
  }, [sims.map((x) => x.session.id).join()]);

  const toggle = (id: string, on: boolean) =>
    setRiders((r) => {
      const next = { ...r };
      if (on) next[id] = r[id] ?? info.simFlatKmh;
      else delete next[id];
      return next;
    });
  const setSpeed = (id: string, kmh: number) => setRiders((r) => ({ ...r, [id]: kmh }));

  const start = async () => {
    if (!chosen.length) return;
    const replaced = sims.filter((x) => chosen.includes(x.session.athleteId || 'main'));
    const names = chosen.map((id) => nameOf(id) || 'le cycliste');
    const msg = replaced.length ? `${replaced.length > 1 ? 'Les simulations en cours de ces personnes seront arrêtées' : 'La simulation en cours sera arrêtée'}.\n\n` : '';
    const what =
      chosen.length > 1 ? `Lancer ${chosen.length} directs simulés ensemble sur « ${routeName} » (${nameList(names)}) ?` : `Lancer un direct simulé sur « ${routeName} »${several ? ` (${names[0]})` : ''} ?`;
    if (
      !confirm(
        `${msg}${what}\n\nTout le site (page d'accueil comprise) affichera ${chosen.length > 1 ? 'ces directs' : 'ce direct'} à tous les visiteurs, avec la mention SIMULATION, jusqu'à l'arrivée ou jusqu'à l'arrêt. Une vraie sortie lancée depuis l'application arrête la simulation de sa personne.`,
      )
    )
      return;
    const body = { factor, riders: chosen.map((id) => ({ athleteId: id, flatKmh: riders[id] })), ...(canStrava && sendStrava != null ? { strava: sendStrava } : {}) };
    const done = chosen.length > 1 ? `${chosen.length} simulations lancées : ouvrez le site pour les voir sur la carte commune.` : 'Simulation lancée : ouvrez le site sur n’importe quel appareil pour la voir.';
    if (await act.run(() => adminApi(`/routes/${routeId}/simulate-group`, { method: 'POST', body }), done)) await live.reload();
  };

  const stop = async (ids: string[]) => {
    const q = ids.length > 1 ? `Arrêter les ${ids.length} simulations ?` : 'Arrêter la simulation ?';
    if (!ids.length || !confirm(`${q} Le site affichera l'écran de fin pendant un quart d’heure.`)) return;
    const ok = await act.run(async () => {
      for (const id of ids) await adminApi(`/sessions/${id}/stop`, { method: 'POST' });
    }, ids.length > 1 ? 'Simulations arrêtées.' : 'Simulation arrêtée.');
    if (ok) await live.reload();
  };

  const slowest = Math.min(...chosen.map((id) => riders[id]), Infinity);
  const blockedAlone = !several && !!mainReal;

  return (
    <section class="panel stack" aria-label="Simuler en direct">
      <h3>SIMULER EN DIRECT</h3>
      <p class="muted wrap">
        {several ? 'Une ou plusieurs personnes parcourent' : `Un ${who} parcourt`} ce tracé en temps accéléré (ralenti en montée, arrêts aux ravitos et aux sommets). C'est un vrai
        direct : n'importe quel PC ou téléphone qui ouvre le site voit le même écran que vos amis verront.
      </p>
      {live.error && <div class="error-box">{live.error}</div>}
      {sims.length > 0 && (
        <div class="stack">
          {sims.map(({ session: s, shareUrl }) => {
            const name = several ? nameOf(s.athleteId || 'main') || s.athleteName || '' : '';
            return (
              <div class="stack sim-running" key={s.id}>
                <p class="wrap">
                  <span class="chip red">EN DIRECT</span> <span class="chip sun">SIMULATION ×{s.simFactor}</span> {name && <strong>{name}</strong>}{' '}
                  {s.routeId === routeId ? 'sur ce parcours' : <>sur « {s.routeName} »</>}
                </p>
                {!several && shareUrl && (
                  <p class="muted wrap">
                    Visible à l'adresse : <a href={shareUrl} target="_blank" rel="noopener">{shareUrl}</a>
                  </p>
                )}
                <div class="row">
                  <a class="btn small blue" href={shareUrl || '/'} target="_blank" rel="noopener" aria-label={name ? `Ouvrir le direct de ${name}` : undefined}>
                    OUVRIR LE DIRECT
                  </a>
                  <button
                    class="btn small danger"
                    disabled={act.busy}
                    onClick={() => void stop([s.id])}
                    aria-label={sims.length > 1 && name ? `Arrêter la simulation de ${name}` : undefined}
                  >
                    {sims.length > 1 ? 'ARRÊTER' : 'ARRÊTER LA SIMULATION'}
                  </button>
                </div>
              </div>
            );
          })}
          {sims.length > 1 && (
            <div class="row">
              <button class="btn small danger" disabled={act.busy} onClick={() => void stop(sims.map((x) => x.session.id))}>
                TOUT ARRÊTER
              </button>
            </div>
          )}
        </div>
      )}
      {blockedAlone ? (
        <div class="warn-box wrap">Un vrai direct est en cours sur « {mainReal!.routeName} » : impossible de lancer une simulation.</div>
      ) : (
        <>
          {several && (
            <fieldset class="who-picker stack" aria-label="Qui roule ?">
              <legend class="lbl">Qui roule ? (chacun sa vitesse, départ commun)</legend>
              {list.map((a) => {
                const real = realLive.get(a.id);
                const on = a.id in riders && !real;
                return (
                  <div class="sim-rider" key={a.id}>
                    <label class="check">
                      <input type="checkbox" checked={on} disabled={!!real || act.busy} onChange={(e) => toggle(a.id, (e.target as HTMLInputElement).checked)} />
                      <span class="swatch" style={{ background: a.color }} aria-hidden="true" />
                      <span class="sim-rider-name">{a.name}</span>
                    </label>
                    {real ? (
                      <span class="muted wrap">en vrai direct sur « {real.routeName} »</span>
                    ) : (
                      on && (
                        <select aria-label={`Vitesse de ${a.name} sur le plat`} value={riders[a.id]} onChange={(e) => setSpeed(a.id, Number((e.target as HTMLSelectElement).value))}>
                          {info.simSpeeds.map((v) => (
                            <option key={v} value={v}>
                              {simSpeedLabel(sport, v)}
                            </option>
                          ))}
                        </select>
                      )
                    )}
                  </div>
                );
              })}
            </fieldset>
          )}
          <div class="form-grid">
            <Field label="Accélération du temps">
              <select value={factor} onChange={(e) => setFactor(Number((e.target as HTMLSelectElement).value))}>
                {FACTORS.map((f) => (
                  <option key={f} value={f}>
                    ×{f}
                    {f === 1 ? ' (temps réel)' : ''}
                  </option>
                ))}
              </select>
            </Field>
            {!several && (
              <Field label="Vitesse sur le plat">
                <select value={riders.main ?? info.simFlatKmh} onChange={(e) => setSpeed('main', Number((e.target as HTMLSelectElement).value))}>
                  {info.simSpeeds.map((v) => (
                    <option key={v} value={v}>
                      {simSpeedLabel(sport, v)}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {several && canStrava && (
              <Field label="Strava à l'arrivée (sorties virtuelles)">
                <select
                  value={sendStrava == null ? 'prefs' : sendStrava ? 'yes' : 'no'}
                  onChange={(e) => {
                    const v = (e.target as HTMLSelectElement).value;
                    setToStrava(v === 'prefs' ? null : v === 'yes');
                  }}
                >
                  <option value="prefs">Selon les réglages de chacun</option>
                  <option value="yes">Oui, pour les comptes reliés</option>
                  <option value="no">Non</option>
                </select>
              </Field>
            )}
          </div>
          {chosen.length > 0 ? (
            <p class="muted">
              Durée réelle : environ {fmtMinutes(realMinutes(distanceM, slowest, factor))}
              {chosen.length > 1 ? ' (pour le plus lent)' : ''}.
            </p>
          ) : (
            <p class="warn-box">Cochez au moins une personne.</p>
          )}
          {!several && canStrava && (
            <label class="check">
              <input type="checkbox" checked={!!sendStrava} onChange={(e) => setToStrava((e.target as HTMLInputElement).checked)} />
              <span>Créer l'activité sur Strava à l'arrivée (sortie virtuelle)</span>
            </label>
          )}
          <div class="row">
            <button class="btn small go" disabled={act.busy || !chosen.length} onClick={() => void start()}>
              {chosen.length > 1 ? `LANCER LES ${chosen.length} SIMULATIONS` : !several && sims.length ? 'RELANCER ICI' : 'LANCER LA SIMULATION'}
            </button>
          </div>
        </>
      )}
      <act.Feedback />
    </section>
  );
}
