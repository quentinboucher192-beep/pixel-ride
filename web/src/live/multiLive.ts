// Plusieurs directs à la fois : pour chacun, le parcours (profil) et les dernières statistiques reçues
// par son WebSocket de spectateur (mêmes règles que le direct : zones privées, différé).
import { decodeProfile, type CompactProfile, type LiveStats, type RouteProfile, type SessionInfo } from '@pixel-ride/shared';
import { useEffect, useState } from 'preact/hooks';
import { api } from '../lib/api';
import { getLiveToken } from '../lib/token';

export interface LiveFeed {
  profile: RouteProfile | null;
  stats: LiveStats | null;
  finished: boolean;
}

function wsUrl(id: string): string {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = getLiveToken();
  return `${proto}//${location.host}/api/live/${encodeURIComponent(id)}/ws${token ? `?k=${encodeURIComponent(token)}` : ''}`;
}

/** Suit les directs donnés ; `onFinished` est appelé quand l'un d'eux se termine. */
export function useLiveFeeds(sessions: SessionInfo[], onFinished: () => void): Record<string, LiveFeed> {
  const [feeds, setFeeds] = useState<Record<string, LiveFeed>>({});
  const ids = sessions.map((s) => s.id).join(',');

  useEffect(() => {
    let closed = false;
    const sockets: WebSocket[] = [];
    const timers: ReturnType<typeof setTimeout>[] = [];
    const patch = (id: string, p: Partial<LiveFeed>) => !closed && setFeeds((f) => ({ ...f, [id]: { ...(f[id] ?? { profile: null, stats: null, finished: false }), ...p } }));

    for (const s of sessions) {
      api<{ profile: CompactProfile }>(`/api/sessions/${encodeURIComponent(s.id)}`)
        .then((d) => patch(s.id, { profile: decodeProfile(d.profile) }))
        .catch(() => undefined);
      let retry = 0;
      const connect = () => {
        if (closed) return;
        const ws = new WebSocket(wsUrl(s.id));
        sockets.push(ws);
        const ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('ping'), 30_000);
        ws.onopen = () => (retry = 0);
        ws.onmessage = (e) => {
          if (typeof e.data !== 'string' || e.data === 'pong') return;
          try {
            const m = JSON.parse(e.data) as { type: string; stats?: LiveStats | null };
            if ((m.type === 'snapshot' || m.type === 'stats') && m.stats !== undefined) patch(s.id, { stats: m.stats });
            else if (m.type === 'finished') {
              patch(s.id, { finished: true });
              onFinished();
            }
          } catch {
            /* message illisible ignoré */
          }
        };
        ws.onclose = () => {
          clearInterval(ping);
          if (closed) return;
          retry++;
          timers.push(setTimeout(connect, Math.min(30_000, 1000 * 2 ** Math.min(retry, 5))));
        };
      };
      connect();
    }
    return () => {
      closed = true;
      timers.forEach(clearTimeout);
      sockets.forEach((ws) => ws.close());
    };
  }, [ids]);

  return feeds;
}
