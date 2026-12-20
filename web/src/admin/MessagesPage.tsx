// Modération : masquer, supprimer, bloquer un pseudo ou une IP (hachée).
import { fmtDate, fmtClock, type ChatMessage } from '@pixel-ride/shared';
import { fmtVideoLength } from '../live/Media';
import { useState } from 'preact/hooks';
import { adminApi, useAction, useLoad } from './ui';

interface AdminMessage extends ChatMessage {
  sessionId: string;
  hidden: boolean;
  ipHash: string | null;
}

interface Ban {
  id: string;
  kind: 'pseudo' | 'ip';
  value: string;
  createdAt: number;
}

export function MessagesPage() {
  const [session, setSession] = useState('');
  const { data, error, reload } = useLoad<{ messages: AdminMessage[] }>(`/messages${session ? `?session=${encodeURIComponent(session)}` : ''}`);
  const sessions = useLoad<{ sessions: { id: string; routeName: string; startedAt: number }[] }>('/sessions');
  const bans = useLoad<{ bans: Ban[] }>('/bans');
  const act = useAction();

  const ban = async (kind: 'pseudo' | 'ip', value: string, label: string) => {
    if (!confirm(`Bloquer ${label} ? Il ne pourra plus envoyer de message.`)) return;
    if (await act.run(() => adminApi('/bans', { body: { kind, value } }), 'Blocage enregistré.')) void bans.reload();
  };

  return (
    <>
      <h1>MESSAGES</h1>
      <div class="row">
        <label class="row" style={{ gap: '8px' }}>
          <span>Sortie :</span>
          <select style={{ width: 'auto' }} value={session} onChange={(e) => setSession((e.target as HTMLSelectElement).value)}>
            <option value="">Toutes</option>
            {sessions.data?.sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.routeName} — {fmtDate(s.startedAt)}
              </option>
            ))}
          </select>
        </label>
        <button class="btn small secondary" onClick={() => void reload()}>
          ACTUALISER
        </button>
      </div>
      {error && <div class="error-box">{error}</div>}
      <act.Feedback />
      <div class="table-wrap panel">
        <table class="admin">
          <thead>
            <tr>
              <th>QUAND</th>
              <th>DE</th>
              <th>MESSAGE</th>
              <th>ÉTAT</th>
              <th>ACTIONS</th>
            </tr>
          </thead>
          <tbody>
            {data?.messages.map((m) => (
              <tr key={m.id} style={m.hidden ? { opacity: 0.55 } : undefined}>
                <td class="nowrap">
                  {fmtDate(m.createdAt)}
                  <br />
                  {fmtClock(m.createdAt)}
                </td>
                <td>{m.fromRider ? '★ sportif' : m.author}</td>
                <td>
                  {m.text}
                  {m.media && (
                    <a
                      class="admin-media"
                      href={`/api/sessions/${m.sessionId}/media/${m.id}`}
                      target="_blank"
                      rel="noopener"
                      aria-label={`Ouvrir la ${m.media.kind === 'video' ? 'vidéo' : 'photo'}`}
                    >
                      {(m.media.kind === 'photo' || m.media.poster) && (
                        <img src={`/api/sessions/${m.sessionId}/media/${m.id}${m.media.kind === 'photo' ? '' : '/poster'}`} alt="" loading="lazy" />
                      )}
                      <span>{m.media.kind === 'video' ? `🎬 VIDÉO ${fmtVideoLength(m.media.durS ?? 0)}` : '📷 PHOTO'}</span>
                    </a>
                  )}
                </td>
                <td class="nowrap">
                  {m.hidden ? 'masqué' : 'visible'}
                  <br />
                  {m.deliveredAt ? '✓ reçu' : m.fromRider ? '' : 'non reçu'}
                </td>
                <td>
                  <div class="row">
                    <button
                      class="btn small secondary"
                      disabled={act.busy}
                      onClick={async () => {
                        if (await act.run(() => adminApi(`/messages/${m.id}`, { method: 'PATCH', body: { hidden: !m.hidden } }))) void reload();
                      }}
                    >
                      {m.hidden ? 'AFFICHER' : 'MASQUER'}
                    </button>
                    <button
                      class="btn small danger"
                      disabled={act.busy}
                      onClick={async () => {
                        if (!confirm(m.media ? 'Supprimer définitivement ce message et son fichier (photo ou vidéo) ?' : 'Supprimer définitivement ce message ?')) return;
                        if (await act.run(() => adminApi(`/messages/${m.id}`, { method: 'DELETE' }))) void reload();
                      }}
                    >
                      SUPPRIMER
                    </button>
                    {!m.fromRider && (
                      <button class="btn small danger" disabled={act.busy} onClick={() => void ban('pseudo', m.author, `le pseudo « ${m.author} »`)}>
                        BLOQUER PSEUDO
                      </button>
                    )}
                    {!m.fromRider && m.ipHash && (
                      <button class="btn small danger" disabled={act.busy} onClick={() => void ban('ip', m.ipHash!, "l'adresse de cet expéditeur")}>
                        BLOQUER IP
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {data && data.messages.length === 0 && <div class="muted">Aucun message.</div>}
      </div>

      <section class="panel stack">
        <h2>BLOCAGES</h2>
        {bans.error && <div class="error-box">{bans.error}</div>}
        {bans.data?.bans.length === 0 && <div class="muted">Aucun blocage.</div>}
        <div class="list">
          {bans.data?.bans.map((b) => (
            <div class="list-item" key={b.id}>
              <span class="chip">{b.kind === 'ip' ? 'IP (hachée)' : 'PSEUDO'}</span>
              <span class="grow">{b.kind === 'ip' ? `${b.value.slice(0, 10)}…` : b.value}</span>
              <span class="muted">{fmtDate(b.createdAt)}</span>
              <button
                class="btn small secondary"
                disabled={act.busy}
                onClick={async () => {
                  if (await act.run(() => adminApi(`/bans/${b.id}`, { method: 'DELETE' }), 'Blocage levé.')) void bans.reload();
                }}
              >
                DÉBLOQUER
              </button>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
