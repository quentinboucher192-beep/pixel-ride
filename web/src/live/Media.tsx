// Photos et vidéos de la personne pendant sa sortie : vignettes (messages, galerie), visionneuse.
// Les fichiers sont servis par le site avec les droits de la sortie (jeton « k » d'un direct privé).
import { fmtClock, type ChatMessage } from '@pixel-ride/shared';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { getLiveToken } from '../lib/token';

/** Adresse du fichier (ou de l'image d'attente d'une vidéo). */
export function mediaSrc(sessionId: string, m: ChatMessage, poster = false): string {
  const token = getLiveToken();
  const base = `/api/sessions/${encodeURIComponent(sessionId)}/media/${encodeURIComponent(m.id)}${poster ? '/poster' : ''}`;
  return token ? `${base}?k=${encodeURIComponent(token)}` : base;
}

/** « 0:08 », « 1:05 ». */
export function fmtVideoLength(s: number): string {
  const r = Math.round(s);
  return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`;
}

/** Description lisible (lecteurs d'écran, infobulles). */
export function mediaLabel(m: ChatMessage, riderName: string): string {
  const what = m.media?.kind === 'video' ? `Vidéo de ${riderName}` : `Photo de ${riderName}`;
  return `${what} à ${fmtClock(m.media?.t ?? m.createdAt)}${m.text ? ` : ${m.text}` : ''}`;
}

/** Vignette cliquable : la photo, ou l'image d'attente d'une vidéo avec sa durée. */
export function MediaThumb({
  sessionId,
  m,
  riderName,
  onOpen,
  class: cls = '',
}: {
  sessionId: string;
  m: ChatMessage;
  riderName: string;
  onOpen: (m: ChatMessage) => void;
  class?: string;
}) {
  const media = m.media!;
  const img = media.kind === 'photo' ? mediaSrc(sessionId, m) : media.poster ? mediaSrc(sessionId, m, true) : null;
  return (
    <button type="button" class={`media-thumb ${cls}`} onClick={() => onOpen(m)} aria-label={`${mediaLabel(m, riderName)} (agrandir)`} data-media={m.id}>
      {img ? <img src={img} alt="" loading="lazy" decoding="async" /> : <span class="media-thumb-empty" aria-hidden="true" />}
      {media.kind === 'video' && (
        <span class="media-play" aria-hidden="true">
          ▶ {fmtVideoLength(media.durS ?? 0)}
        </span>
      )}
    </button>
  );
}

interface ViewerProps {
  sessionId: string;
  items: ChatMessage[];
  current: ChatMessage;
  riderName: string;
  onChange: (m: ChatMessage) => void;
  onClose: () => void;
  /** Replay : aller à l'instant de la prise de vue. */
  onSeek?: (t: number) => void;
}

/** Visionneuse plein écran : photo ou vidéo, légende, précédente / suivante (flèches), Échap pour fermer. */
export function MediaViewer({ sessionId, items, current, riderName, onChange, onClose, onSeek }: ViewerProps) {
  const closeBtn = useRef<HTMLButtonElement>(null);
  const idx = Math.max(
    0,
    items.findIndex((x) => x.id === current.id),
  );
  const prev = idx > 0 ? items[idx - 1] : null;
  const next = idx < items.length - 1 ? items[idx + 1] : null;
  const media = current.media!;

  // Effets synchrones : le clavier répond dès que la visionneuse est affichée.
  useLayoutEffect(() => {
    closeBtn.current?.focus();
  }, []);
  useLayoutEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && prev) onChange(prev);
      else if (e.key === 'ArrowRight' && next) onChange(next);
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
    addEventListener('keydown', key, true);
    return () => removeEventListener('keydown', key, true);
  }, [prev?.id, next?.id]);

  return (
    <div class="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal media-modal panel accent stack" role="dialog" aria-modal="true" aria-labelledby="media-title">
        <h2 id="media-title" class="media-title">
          {media.kind === 'video' ? '🎬 VIDÉO' : '📷 PHOTO'} · {fmtClock(media.t)}
        </h2>
        <div class="media-frame">
          {media.kind === 'photo' ? (
            <img key={current.id} src={mediaSrc(sessionId, current)} alt={mediaLabel(current, riderName)} width={media.w} height={media.h} />
          ) : (
            <video
              key={current.id}
              src={mediaSrc(sessionId, current)}
              poster={media.poster ? mediaSrc(sessionId, current, true) : undefined}
              width={media.w}
              height={media.h}
              controls
              playsInline
              preload="metadata"
              aria-label={mediaLabel(current, riderName)}
            />
          )}
        </div>
        {current.text && <p class="wrap media-caption">« {current.text} »</p>}
        <p class="muted wrap">
          {media.kind === 'video' ? `Vidéo de ${fmtVideoLength(media.durS ?? 0)}` : 'Photo'} de {riderName}, prise à {fmtClock(media.t)}
          {media.lat != null ? ' · repère 📷 sur la carte' : ''}.
        </p>
        <div class="row">
          <button class="btn small secondary" disabled={!prev} onClick={() => prev && onChange(prev)} aria-label="Photo précédente">
            ◀ PRÉC.
          </button>
          <span class="muted">
            {idx + 1} / {items.length}
          </span>
          <button class="btn small secondary" disabled={!next} onClick={() => next && onChange(next)} aria-label="Photo suivante">
            SUIV. ▶
          </button>
          <span class="spacer" />
          {onSeek && (
            <button
              class="btn small blue"
              onClick={() => {
                onSeek(media.t);
                onClose();
              }}
            >
              VOIR CE MOMENT
            </button>
          )}
          <button class="btn small" ref={closeBtn} onClick={onClose}>
            FERMER
          </button>
        </div>
      </div>
    </div>
  );
}

/** Galerie de la sortie : toutes les photos et vidéos, dans l'ordre des prises de vue. */
export function MediaGallery({ sessionId, items, riderName, onOpen }: { sessionId: string; items: ChatMessage[]; riderName: string; onOpen: (m: ChatMessage) => void }) {
  if (!items.length) return null;
  return (
    <section class="panel stack media-gallery" aria-label="Photos et vidéos">
      <h3>PHOTOS ET VIDÉOS ({items.length})</h3>
      <div class="media-grid">
        {items.map((m) => (
          <MediaThumb key={m.id} sessionId={sessionId} m={m} riderName={riderName} onOpen={onOpen} />
        ))}
      </div>
    </section>
  );
}
