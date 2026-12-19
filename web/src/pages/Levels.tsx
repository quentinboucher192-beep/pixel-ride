// SÉLECTION DU NIVEAU : les parcours en cartes rétro.
import { asSport, fmtKm, fmtMeters, SPORT_INFO } from '@pixel-ride/shared';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { RouteInfo } from '../live/player';
import { api, errorText } from '../lib/api';
import { C } from '../lib/palette';
import { linkProps } from '../lib/router';
import { Footer, TopBar } from './Layout';

export interface RouteCard extends RouteInfo {
  mini: number[];
  /** Replays visibles sur la page du parcours : vraies sorties et simulations (liste publique). */
  replays?: { rides: number; sims: number };
}

const plural = (n: number, word: string) => `${n.toLocaleString('fr-FR')} ${word}${n > 1 ? 's' : ''}`;

/** « ▶ 5 replays : 2 sorties · 3 simulations », ou « Aucun replay pour l'instant ». */
export function replaysText(r: { rides: number; sims: number }): string {
  if (r.rides + r.sims === 0) return 'Aucun replay pour l’instant';
  if (!r.sims) return `▶ ${plural(r.rides, 'sortie')} en replay`;
  if (!r.rides) return `▶ ${plural(r.sims, 'simulation')} en replay`;
  return `▶ ${plural(r.rides + r.sims, 'replay')} : ${plural(r.rides, 'sortie')} · ${plural(r.sims, 'simulation')}`;
}

export function Stars({ n }: { n: number }) {
  return (
    <span class="stars" aria-label={`Difficulté ${n} sur 5`}>
      {'★'.repeat(n)}
      <span style={{ color: '#3b3b6d' }}>{'★'.repeat(Math.max(0, 5 - n))}</span>
    </span>
  );
}

/** Mini-profil en pixels (64 altitudes). */
export function MiniProfile({ mini, color }: { mini: number[]; color: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const W = 96;
    const H = 20;
    c.width = W;
    c.height = H;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = C.night;
    ctx.fillRect(0, 0, W, H);
    if (mini.length < 2) return;
    let lo = Math.min(...mini);
    let hi = Math.max(...mini);
    if (hi - lo < 30) {
      lo -= 15;
      hi += 15;
    }
    for (let x = 0; x < W; x++) {
      const f = (x / (W - 1)) * (mini.length - 1);
      const i = Math.floor(f);
      const e = mini[i] + (mini[Math.min(mini.length - 1, i + 1)] - mini[i]) * (f - i);
      const y = Math.round(H - 2 - ((e - lo) / (hi - lo)) * (H - 5));
      ctx.fillStyle = color;
      ctx.fillRect(x, y, 1, 1);
      ctx.fillStyle = C.brown;
      ctx.fillRect(x, y + 1, 1, H - y - 1);
    }
  }, [mini, color]);
  return <canvas ref={ref} aria-hidden="true" />;
}

export function LevelsPage() {
  const [routes, setRoutes] = useState<RouteCard[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<{ routes: RouteCard[] }>('/api/routes')
      .then((r) => setRoutes(r.routes))
      .catch((e) => setError(errorText(e)));
  }, []);
  return (
    <>
      <TopBar />
      <main class="page">
        <h1>SÉLECTION DU NIVEAU</h1>
        {error && <div class="error-box">{error}</div>}
        {!routes && !error && <div class="blink">CHARGEMENT…</div>}
        {routes && routes.length === 0 && <div class="panel">Aucun parcours pour l'instant : l'administrateur doit en importer un.</div>}
        {routes && routes.length > 0 && (
          <div class="cards">
            {routes.map((r, i) => (
              <a key={r.id} class="card panel" {...linkProps(`/routes/${r.slug}`)}>
                <span class="row" style={{ gap: '6px' }}>
                  <span class="chip sun">NIVEAU {i + 1}</span>
                  <span class="chip" title={SPORT_INFO[asSport(r.sport)].label}>
                    {SPORT_INFO[asSport(r.sport)].emoji} {SPORT_INFO[asSport(r.sport)].label.toUpperCase()}
                  </span>
                </span>
                <span class="card-title">{r.name}</span>
                <MiniProfile mini={r.mini} color={r.color} />
                <span class="kv">
                  <span>{fmtKm(r.distanceM)}</span>
                  <span>D+ {fmtMeters(r.gainM)}</span>
                  <Stars n={r.stars} />
                </span>
                {r.replays && <span class={`card-replays ${r.replays.rides + r.replays.sims ? '' : 'muted'}`}>{replaysText(r.replays)}</span>}
              </a>
            ))}
          </div>
        )}
      </main>
      <Footer />
    </>
  );
}
