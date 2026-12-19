// Simulation diffusée : un cycliste virtuel roule le parcours sur le serveur ; tout le site affiche ce direct.
import { simSpeedLabel, SPORT_INFO, type SessionInfo, type Sport } from '@pixel-ride/shared';
import { virtualName } from '../live/player';
import { useEffect, useState } from 'preact/hooks';
import type { StravaStatus } from './StravaPanel';
import { adminApi, Field, useAction, useLoad } from './ui';

const FACTORS = [1, 10, 30, 60, 120, 300];

interface LiveState {
  session: SessionInfo | null;
  shareUrl?: string;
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

export function SimLive({ routeId, routeName, distanceM, sport }: { routeId: string; routeName: string; distanceM: number; sport: Sport }) {
  const live = useLoad<LiveState>('/live');
  const act = useAction();
  const [factor, setFactor] = useState(60);
  const [kmh, setKmh] = useState(SPORT_INFO[sport].simFlatKmh);
  // Sport du parcours changé dans l'éditeur : vitesse par défaut du nouveau sport.
  useEffect(() => setKmh(SPORT_INFO[sport].simFlatKmh), [sport]);
  const who = virtualName(sport).toLowerCase();
  // Envoi de l'activité sur Strava à l'arrivée (compte relié) : par défaut selon les préférences.
  const strava = useLoad<StravaStatus>('/strava');
  const [toStrava, setToStrava] = useState<boolean | null>(null);
  const canStrava = !!strava.data?.canUpload && SPORT_INFO[sport].strava.sim != null;
  const sendStrava = toStrava ?? strava.data?.prefs.sims ?? false;

  // Suit la fin de la simulation (arrivée, arrêt, vraie sortie lancée depuis l'application).
  const active = live.data?.session ?? null;
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => void live.reload(), 10_000);
    return () => clearInterval(id);
  }, [active?.id]);

  const isSim = active?.simFactor != null;
  const thisRoute = active?.routeId === routeId;

  const start = async () => {
    const msg = active
      ? `Une simulation est déjà en cours sur « ${active.routeName} » : elle sera arrêtée.\n\n`
      : '';
    if (
      !confirm(
        `${msg}Lancer un direct simulé sur « ${routeName} » ?\n\nTout le site (page d'accueil comprise) affichera ce direct à tous les visiteurs, avec la mention SIMULATION, jusqu'à l'arrivée du ${who} ou jusqu'à son arrêt. Une vraie sortie lancée depuis l'application l'arrête aussitôt.`,
      )
    )
      return;
    if (await act.run(() => adminApi(`/routes/${routeId}/simulate`, { method: 'POST', body: { factor, flatKmh: kmh, ...(canStrava ? { strava: sendStrava } : {}) } }), 'Simulation lancée : ouvrez le site sur n’importe quel appareil pour la voir.'))
      await live.reload();
  };

  const stop = async () => {
    if (!active || !confirm('Arrêter la simulation ? Le site affichera son écran de fin pendant un quart d’heure.')) return;
    if (await act.run(() => adminApi(`/sessions/${active.id}/stop`, { method: 'POST' }), 'Simulation arrêtée.')) await live.reload();
  };

  return (
    <section class="panel stack" aria-label="Simuler en direct">
      <h3>SIMULER EN DIRECT</h3>
      <p class="muted wrap">
        Un {who} parcourt ce tracé en temps accéléré (ralenti en montée, arrêts aux ravitos et aux sommets). C'est un vrai direct : n'importe quel PC ou téléphone qui
        ouvre le site voit le même écran que vos amis verront.
      </p>
      {live.error && <div class="error-box">{live.error}</div>}
      {active && isSim && (
        <div class="stack">
          <p class="wrap">
            <span class="chip red">EN DIRECT</span> <span class="chip sun">SIMULATION ×{active.simFactor}</span>{' '}
            {thisRoute ? 'sur ce parcours' : <>sur « {active.routeName} »</>}
          </p>
          {live.data?.shareUrl && (
            <p class="muted wrap">
              Visible à l'adresse : <a href={live.data.shareUrl} target="_blank" rel="noopener">{live.data.shareUrl}</a>
            </p>
          )}
          <div class="row">
            <a class="btn small blue" href="/" target="_blank" rel="noopener">
              OUVRIR LE DIRECT
            </a>
            <button class="btn small danger" disabled={act.busy} onClick={() => void stop()}>
              ARRÊTER LA SIMULATION
            </button>
          </div>
        </div>
      )}
      {active && !isSim ? (
        <div class="warn-box wrap">Un vrai direct est en cours sur « {active.routeName} » : impossible de lancer une simulation.</div>
      ) : (
        <>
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
            <Field label="Vitesse sur le plat">
              <select value={kmh} onChange={(e) => setKmh(Number((e.target as HTMLSelectElement).value))}>
                {SPORT_INFO[sport].simSpeeds.map((v) => (
                  <option key={v} value={v}>
                    {simSpeedLabel(sport, v)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          <p class="muted">Durée réelle : environ {fmtMinutes(realMinutes(distanceM, kmh, factor))}.</p>
          {canStrava && (
            <label class="check">
              <input type="checkbox" checked={sendStrava} onChange={(e) => setToStrava((e.target as HTMLInputElement).checked)} />
              <span>Créer l'activité sur Strava à l'arrivée (sortie virtuelle)</span>
            </label>
          )}
          <div class="row">
            <button class="btn small go" disabled={act.busy} onClick={() => void start()}>
              {active ? 'RELANCER ICI' : 'LANCER LA SIMULATION'}
            </button>
          </div>
        </>
      )}
      <act.Feedback />
    </section>
  );
}
