// Barre de temps : rembobiner, lecture, vitesses, glisser, retour au direct.
import { fmtChrono, fmtClock } from '@pixel-ride/shared';
import { SPEEDS, type Player } from './player';

export function Timeline({ player, t }: { player: Player; t: number }) {
  const start = player.startT;
  const end = player.endT;
  const span = Math.max(1, end - start);
  const live = player.mode === 'live';
  const canLive = player.stillLive;
  return (
    <div class="timeline">
      <label class="sr-only" for="timeline-range">
        Instant affiché
      </label>
      <input
        id="timeline-range"
        type="range"
        min={0}
        max={1000}
        step={1}
        value={Math.round(((t - start) / span) * 1000)}
        onInput={(e) => {
          player.pause();
          player.seek(start + (Number((e.target as HTMLInputElement).value) / 1000) * span);
        }}
        aria-valuetext={`${fmtClock(t)}, ${fmtChrono((t - start) / 1000)} depuis le départ`}
      />
      <div class="times">
        <span>{fmtClock(start)}</span>
        <span class="nowrap">{fmtChrono((t - start) / 1000)}</span>
        <span>{fmtClock(end)}</span>
      </div>
      <div class="row">
        <button
          class={`btn small secondary${player.playing && player.dir === -1 ? ' pressed' : ''}`}
          onClick={() => (player.playing && player.dir === -1 ? player.pause() : player.play(-1))}
          title="Rembobiner (←)"
        >
          ◀◀ REMBOBINER
        </button>
        <button
          class="btn small secondary icon"
          onClick={() => (player.playing && player.dir === 1 ? player.pause() : player.play(1))}
          title="Lecture / pause (espace)"
          aria-label={player.playing ? 'Pause' : 'Lecture'}
          disabled={live && !player.playing}
        >
          {player.playing && player.dir === 1 ? '❚❚' : '▶'}
        </button>
        <div class="row" role="group" aria-label="Vitesse de lecture">
          {SPEEDS.map((s) => (
            <button
              key={s}
              class={`btn small ${player.speed === s ? 'on' : 'secondary'}`}
              onClick={() => player.setSpeed(s)}
              aria-pressed={player.speed === s}
            >
              ×{s}
            </button>
          ))}
        </div>
        <span class="spacer" />
        {canLive && (
          <button class={`btn small ${live ? 'live' : 'secondary'}`} onClick={() => player.goLive()} title="Revenir au direct (L)" aria-pressed={live}>
            ● LIVE
          </button>
        )}
      </div>
    </div>
  );
}
