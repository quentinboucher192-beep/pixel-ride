// Sorties : en cours / terminées, arrêt forcé, lien de partage, export GPX, envoi Strava, suppression.
import { asSport, fmtChrono, fmtDate, fmtKm, fmtPaceOrSpeed, SPORT_INFO, type SessionInfo, type SessionSummary } from '@pixel-ride/shared';

const speedText = (kmh: number, sport: unknown) => {
  const v = fmtPaceOrSpeed(kmh, SPORT_INFO[asSport(sport)].pace);
  return `${v.value} ${v.unit}`;
};
import { useEffect, useState } from 'preact/hooks';
import type { StravaStatus } from './StravaPanel';
import { adminApi, useAction, useLoad } from './ui';

interface SessionStrava {
  status: 'queued' | 'uploading' | 'done' | 'duplicate' | 'error' | null;
  activityId: string | null;
  error: string | null;
  url: string | null;
}

interface AdminSession extends SessionInfo {
  shareToken: string;
  shareUrl: string;
  summary: SessionSummary | null;
  strava: SessionStrava;
}

/** État Strava d'une sortie terminée : lien vers l'activité, envoi en cours, erreur ou bouton d'envoi. */
function StravaCell({ s, linked, busy, onSend }: { s: AdminSession; linked: boolean; busy: boolean; onSend: () => void }) {
  const st = s.strava;
  if (s.status !== 'finished') return null;
  if ((st.status === 'done' || st.status === 'duplicate') && st.url) {
    return (
      <a
        class="btn small strava"
        href={st.url}
        target="_blank"
        rel="noopener"
        title={st.status === 'duplicate' ? 'Cette sortie existait déjà sur Strava' : 'Voir l’activité sur Strava'}
      >
        {st.status === 'duplicate' ? 'DÉJÀ SUR STRAVA' : 'STRAVA ✓'}
      </a>
    );
  }
  if (st.status === 'queued' || st.status === 'uploading')
    return (
      <span class="chip strava" title={st.error ?? undefined}>
        STRAVA : ENVOI…
      </span>
    );
  if (!linked) return null;
  return (
    <button class="btn small strava" disabled={busy} title={st.error ?? 'Créer l’activité sur Strava'} onClick={onSend}>
      {st.status === 'error' ? 'RÉESSAYER STRAVA' : 'ENVOYER SUR STRAVA'}
    </button>
  );
}

const STATUS: Record<string, { label: string; cls: string }> = {
  live: { label: 'EN DIRECT', cls: 'red' },
  paused: { label: 'EN PAUSE', cls: 'sun' },
  finished: { label: 'TERMINÉE', cls: 'green' },
  aborted: { label: 'INTERROMPUE', cls: '' },
};

export function SessionsPage() {
  const { data, error, reload } = useLoad<{ sessions: AdminSession[] }>('/sessions');
  const strava = useLoad<StravaStatus>('/strava');
  const act = useAction();
  // Envoi Strava en cours : on suit son avancement.
  const sending = data?.sessions.some((s) => s.strava.status === 'queued' || s.strava.status === 'uploading') ?? false;
  useEffect(() => {
    if (!sending) return;
    const id = setInterval(() => void reload(), 5000);
    return () => clearInterval(id);
  }, [sending, reload]);
  const [copied, setCopied] = useState<string | null>(null);

  const copy = async (url: string, id: string) => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(id);
    } catch {
      prompt('Copiez le lien :', url);
    }
  };

  return (
    <>
      <h1>SORTIES</h1>
      {error && <div class="error-box">{error}</div>}
      <act.Feedback />
      <div class="list">
        {data?.sessions.map((s) => {
          const live = s.status === 'live' || s.status === 'paused';
          const st = STATUS[s.status] ?? { label: s.status, cls: '' };
          return (
            <div class="list-item" key={s.id}>
              <span class={`chip ${st.cls}`}>{st.label}</span>
              <span class="chip" title={SPORT_INFO[asSport(s.sport)].label}>
                {SPORT_INFO[asSport(s.sport)].emoji}
              </span>
              {s.simFactor != null && <span class="chip sun">SIMULATION ×{s.simFactor}</span>}
              <span class="grow">
                <strong>{s.routeName}</strong> · {fmtDate(s.startedAt)}
                {s.summary && (
                  <span class="muted">
                    <br />
                    {fmtKm(s.summary.distM)} · {fmtChrono(s.summary.elapsedS)} · {speedText(s.summary.avgMovingKmh, s.sport)} · {s.summary.messagesCount} message(s)
                  </span>
                )}
                {s.strava.status === 'error' && s.strava.error && (
                  <span class="error-text">
                    <br />
                    Strava : {s.strava.error}
                  </span>
                )}
              </span>
              <button class="btn small blue" onClick={() => void copy(s.shareUrl, s.id)}>
                {copied === s.id ? 'COPIÉ ✓' : 'COPIER LE LIEN'}
              </button>
              <button
                class="btn small secondary"
                disabled={act.busy}
                onClick={async () => {
                  if (!confirm("Générer un nouveau lien ? L'ancien lien ne fonctionnera plus.")) return;
                  if (await act.run(() => adminApi(`/sessions/${s.id}/link`, { method: 'POST' }), 'Nouveau lien créé : pensez à le renvoyer à vos amis.')) void reload();
                }}
              >
                NOUVEAU LIEN
              </button>
              <a class="btn small secondary" href={live ? '/' : `/replay/${s.id}`} target="_blank" rel="noopener">
                {live ? 'VOIR LE DIRECT' : 'REPLAY'}
              </a>
              <a class="btn small secondary" href={`/api/admin/sessions/${s.id}/gpx`} download title="Trace GPX (à importer dans Garmin Connect : Importer des données)">
                GPX
              </a>
              <StravaCell
                s={s}
                linked={!!strava.data?.canUpload}
                busy={act.busy}
                onSend={async () => {
                  if (
                    await act.run(
                      () =>
                        adminApi(`/sessions/${s.id}/strava`, {
                          method: 'POST',
                        }),
                      'Envoi sur Strava lancé.',
                    )
                  )
                    void reload();
                }}
              />
              {live ? (
                <button
                  class="btn small danger"
                  disabled={act.busy}
                  onClick={async () => {
                    if (!confirm('Arrêter le direct maintenant ? La sortie sera archivée.')) return;
                    if (
                      await act.run(
                        () =>
                          adminApi(`/sessions/${s.id}/stop`, {
                            method: 'POST',
                          }),
                        'Direct arrêté.',
                      )
                    )
                      void reload();
                  }}
                >
                  ARRÊTER
                </button>
              ) : (
                <button
                  class="btn small danger"
                  disabled={act.busy}
                  onClick={async () => {
                    if (!confirm('Supprimer cette sortie, sa trace archivée et ses messages ?')) return;
                    if (await act.run(() => adminApi(`/sessions/${s.id}`, { method: 'DELETE' }), 'Sortie supprimée.')) void reload();
                  }}
                >
                  SUPPRIMER
                </button>
              )}
            </div>
          );
        })}
        {data && data.sessions.length === 0 && <div class="muted">Aucune sortie : lancez un enregistrement depuis l'application, ou une simulation depuis un parcours.</div>}
      </div>
    </>
  );
}
