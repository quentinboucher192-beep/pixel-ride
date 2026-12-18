// Sorties : en cours / terminées, arrêt forcé, lien de partage, export GPX, suppression.
import { fmtChrono, fmtDate, fmtKm, fmtSpeed, type SessionInfo, type SessionSummary } from '@pixel-ride/shared';
import { useState } from 'preact/hooks';
import { adminApi, useAction, useLoad } from './ui';

interface AdminSession extends SessionInfo {
  shareToken: string;
  shareUrl: string;
  summary: SessionSummary | null;
}

const STATUS: Record<string, { label: string; cls: string }> = {
  live: { label: 'EN DIRECT', cls: 'red' },
  paused: { label: 'EN PAUSE', cls: 'sun' },
  finished: { label: 'TERMINÉE', cls: 'green' },
  aborted: { label: 'INTERROMPUE', cls: '' },
};

export function SessionsPage() {
  const { data, error, reload } = useLoad<{ sessions: AdminSession[] }>('/sessions');
  const act = useAction();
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
              {s.simFactor != null && <span class="chip sun">SIMULATION ×{s.simFactor}</span>}
              <span class="grow">
                <strong>{s.routeName}</strong> · {fmtDate(s.startedAt)}
                {s.summary && (
                  <span class="muted">
                    <br />
                    {fmtKm(s.summary.distM)} · {fmtChrono(s.summary.elapsedS)} · {fmtSpeed(s.summary.avgMovingKmh)} km/h · {s.summary.messagesCount} message(s)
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
              <a class="btn small secondary" href={`/api/admin/sessions/${s.id}/gpx`} download>
                GPX
              </a>
              {live ? (
                <button
                  class="btn small danger"
                  disabled={act.busy}
                  onClick={async () => {
                    if (!confirm('Arrêter le direct maintenant ? La sortie sera archivée.')) return;
                    if (await act.run(() => adminApi(`/sessions/${s.id}/stop`, { method: 'POST' }), 'Direct arrêté.')) void reload();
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
