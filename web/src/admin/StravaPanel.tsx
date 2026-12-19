// PERSONNES → STRAVA : clés de l'application Strava de la personne, liaison de son compte, envoi
// automatique de ses sorties (chacun relie son propre compte, aussi depuis l'appli).
// Garmin Connect n'a pas d'API d'envoi pour les particuliers : les sorties s'y importent en GPX.
import { fmtDate } from '@pixel-ride/shared';
import { useEffect, useState } from 'preact/hooks';
import { adminApi, athleteQuery, Field, useAction, useLoad, val } from './ui';

export interface StravaStatus {
  configured: boolean;
  clientId: string | null;
  linked: boolean;
  athleteName: string | null;
  linkedAt: number | null;
  canUpload: boolean;
  prefs: { rides: boolean; sims: boolean };
  callbackDomain: string;
}

export function StravaPanel({ athleteId = 'main' }: { athleteId?: string }) {
  const q = athleteQuery(athleteId);
  const { data, error, setData } = useLoad<StravaStatus>(`/strava${q}`);
  const act = useAction();
  const [clientId, setClientId] = useState('');
  const [secret, setSecret] = useState('');
  const [editKeys, setEditKeys] = useState(false);

  useEffect(() => {
    if (data) setClientId(data.clientId ?? '');
  }, [data?.clientId]);

  if (error) return <div class="error-box">{error}</div>;
  if (!data) return <div class="blink">CHARGEMENT…</div>;
  const st = data;
  const showKeys = !st.configured || editKeys;

  const saveKeys = async () => {
    await act.run(async () => {
      setData(
        await adminApi<StravaStatus>(`/strava/app${q}`, {
          method: 'PUT',
          body: { clientId: clientId.trim(), clientSecret: secret.trim() },
        }),
      );
      setSecret('');
      setEditKeys(false);
    }, 'Clés Strava enregistrées : reliez maintenant votre compte.');
  };

  const link = async () => {
    await act.run(async () => {
      const { url } = await adminApi<{ url: string }>(`/strava/link${q}`, {
        method: 'POST',
      });
      window.location.assign(url);
    });
  };

  const unlink = async () => {
    if (!confirm('Délier le compte Strava ? Les prochaines sorties ne seront plus envoyées.')) return;
    await act.run(async () => setData(await adminApi<StravaStatus>(`/strava${q}`, { method: 'DELETE' })), 'Compte Strava délié.');
  };

  const setPref = async (key: 'rides' | 'sims', value: boolean) => {
    // Case cochée tout de suite ; l'état du serveur fait foi ensuite.
    setData({ ...st, prefs: { ...st.prefs, [key]: value } });
    const ok = await act.run(async () => setData(await adminApi<StravaStatus>(`/strava/prefs${q}`, { method: 'PUT', body: { [key]: value } })), 'Préférence Strava enregistrée.');
    if (!ok) setData(st);
  };

  return (
    <section class="panel stack" aria-label="Strava et Garmin">
      <h3>STRAVA</h3>
      <p class="muted wrap">
        À la fin de chaque sortie, l'activité est créée toute seule sur votre compte Strava, avec la trace et une description (parcours, temps, vitesses, montées, kcal, messages
        des amis, lien du replay).
      </p>
      {showKeys && (
        <div class="stack">
          <ol class="steps wrap">
            <li>
              Sur{' '}
              <a href="https://www.strava.com/settings/api" target="_blank" rel="noopener">
                strava.com/settings/api
              </a>
              , créez une application (nom et site au choix).
            </li>
            <li>
              Dans « Domaine du rappel pour l'autorisation » (Authorization Callback Domain), écrivez exactement <strong class="nowrap">{st.callbackDomain}</strong>, sans https://
              ni www. <CopyDomain domain={st.callbackDomain} />
            </li>
            <li>Copiez ici le Client ID et le Client Secret, puis enregistrez.</li>
          </ol>
          <div class="form-grid">
            <Field label="Client ID">
              <input inputMode="numeric" autoComplete="off" value={clientId} maxLength={12} onInput={(e) => setClientId(val(e))} />
            </Field>
            <Field label="Client Secret">
              <input type="password" autoComplete="off" value={secret} maxLength={100} placeholder={st.configured ? 'inchangé si vide' : ''} onInput={(e) => setSecret(val(e))} />
            </Field>
          </div>
          <div class="row">
            <button type="button" class="btn small go" disabled={act.busy || !clientId.trim() || (!st.configured && !secret.trim())} onClick={() => void saveKeys()}>
              ENREGISTRER LES CLÉS
            </button>
            {st.configured && (
              <button type="button" class="btn small secondary" onClick={() => setEditKeys(false)}>
                ANNULER
              </button>
            )}
          </div>
        </div>
      )}
      {st.configured && (
        <div class="stack">
          {st.linked ? (
            <p class="wrap">
              <span class="chip green">RELIÉ</span> <strong>{st.athleteName}</strong>
              {st.linkedAt && <span class="muted"> · depuis le {fmtDate(st.linkedAt)}</span>}
            </p>
          ) : (
            <p class="wrap">
              <span class="chip">NON RELIÉ</span> <span class="muted">Application Strava n° {st.clientId}</span>
            </p>
          )}
          {!st.linked && (
            <div class="warn-box wrap">
              Strava répond « redirect_uri invalid » ? Sur strava.com/settings/api → Modifier, le champ « Domaine du rappel pour l'autorisation » doit contenir exactement{' '}
              <strong class="nowrap">{st.callbackDomain}</strong> (sans https://, sans www., sans / à la fin), et le Client ID de cette page doit être le n° {st.clientId}.
              Enregistrez, puis reliez de nouveau. <CopyDomain domain={st.callbackDomain} />
            </div>
          )}
          {st.linked && !st.canUpload && <div class="warn-box wrap">Le droit « Importer vos activités » n'a pas été accordé : reliez de nouveau le compte.</div>}
          <div class="row">
            <button type="button" class="btn small strava" disabled={act.busy} onClick={() => void link()}>
              {st.linked ? 'RELIER DE NOUVEAU' : 'RELIER MON COMPTE STRAVA'}
            </button>
            {st.linked && (
              <button type="button" class="btn small danger" disabled={act.busy} onClick={() => void unlink()}>
                DÉLIER
              </button>
            )}
            {!showKeys && (
              <button type="button" class="btn small secondary" onClick={() => setEditKeys(true)}>
                CHANGER LES CLÉS
              </button>
            )}
          </div>
          <label class="check">
            <input type="checkbox" checked={st.prefs.rides} disabled={act.busy} onChange={(e) => void setPref('rides', (e.target as HTMLInputElement).checked)} />
            <span>Envoyer automatiquement mes vraies sorties</span>
          </label>
          <label class="check">
            <input type="checkbox" checked={st.prefs.sims} disabled={act.busy} onChange={(e) => void setPref('sims', (e.target as HTMLInputElement).checked)} />
            <span>Envoyer aussi les simulations arrivées au bout (« sortie virtuelle », hors du fil des abonnés)</span>
          </label>
        </div>
      )}
      <act.Feedback />
      <h3>GARMIN CONNECT</h3>
      <p class="muted wrap">
        Garmin ne permet pas aux particuliers d'envoyer des activités par programme. Téléchargez le GPX d'une sortie (onglet SORTIES, ou l'application) puis importez-le sur{' '}
        <a href="https://connect.garmin.com/modern/import-data" target="_blank" rel="noopener">
          connect.garmin.com → Importer des données
        </a>
        . Si votre compte Garmin envoie déjà ses activités sur Strava, n'importez pas deux fois la même sortie.
      </p>
    </section>
  );
}

/** Copie le domaine à coller dans l'application Strava. */
function CopyDomain({ domain }: { domain: string }) {
  const [done, setDone] = useState(false);
  if (!domain || !navigator.clipboard) return null;
  const copy = () => {
    navigator.clipboard.writeText(domain).then(
      () => setDone(true),
      () => setDone(false),
    );
  };
  return (
    <button type="button" class="btn small secondary" onClick={copy}>
      {done ? 'COPIÉ ✓' : 'COPIER'}
    </button>
  );
}
