// Messages des amis : boîte de dialogue façon RPG, pseudo mémorisé, Turnstile au premier envoi.
import { fmtClock, type ChatMessage } from '@pixel-ride/shared';
import { useEffect, useRef, useState } from 'preact/hooks';
import { ApiError, api, errorText } from '../lib/api';
import { prefs, setPrefs } from '../lib/prefs';
import { MediaThumb } from './Media';
import type { Player } from './player';

const QUICK = ['ALLEZ !', 'COURAGE !', '🔥', 'BIEN JOUÉ'];
const PASS_KEY = 'pixelride.msgPass';

declare global {
  interface Window {
    turnstile?: {
      render(el: HTMLElement, opts: Record<string, unknown>): string;
      reset(id?: string): void;
      remove(id?: string): void;
    };
  }
}

let turnstileLoading: Promise<void> | null = null;
function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  turnstileLoading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      turnstileLoading = null;
      reject(new Error('Vérification anti-robot indisponible.'));
    };
    document.head.appendChild(s);
  });
  return turnstileLoading;
}

function getPass(): string | undefined {
  try {
    return localStorage.getItem(PASS_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}
function setPass(v: string | null) {
  try {
    if (v) localStorage.setItem(PASS_KEY, v);
    else localStorage.removeItem(PASS_KEY);
  } catch {
    /* ignoré */
  }
}

function Turnstile({ siteKey, onToken }: { siteKey: string; onToken: (t: string | null) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let id: string | undefined;
    let cancelled = false;
    loadTurnstile()
      .then(() => {
        if (cancelled || !el.current || !window.turnstile) return;
        id = window.turnstile.render(el.current, {
          sitekey: siteKey,
          language: 'fr',
          theme: 'dark',
          callback: (t: string) => onToken(t),
          'expired-callback': () => onToken(null),
          'error-callback': () => {
            onToken(null);
            setErr('La vérification a échoué, réessayez.');
          },
        });
      })
      .catch((e: Error) => setErr(e.message));
    return () => {
      cancelled = true;
      if (id && window.turnstile) window.turnstile.remove(id);
    };
  }, [siteKey]);
  return (
    <div>
      <div ref={el} />
      {err && <div class="error-box small">{err}</div>}
    </div>
  );
}

function Message({ m, riderName, sessionId, onOpenMedia }: { m: ChatMessage; riderName: string; sessionId: string; onOpenMedia?: (m: ChatMessage) => void }) {
  return (
    <div class={`msg${m.fromRider ? ' rider' : ''}`}>
      <span class="who">{m.fromRider ? `★ ${riderName}` : m.author}</span>
      {' : '}
      <span>{m.text || (m.media ? (m.media.kind === 'video' ? '🎬 vidéo' : '📷 photo') : '')}</span>{' '}
      <span class="meta">
        {fmtClock(m.createdAt)}
        {!m.fromRider && m.deliveredAt && <span class="ok"> ✓ reçu</span>}
      </span>
      {m.media && onOpenMedia && <MediaThumb class="msg-media" sessionId={sessionId} m={m} riderName={riderName} onOpen={onOpenMedia} />}
    </div>
  );
}

export interface ChatProps {
  player: Player;
  enabled: boolean;
  siteKey: string | null;
  /** Ouvre une photo ou une vidéo de la personne dans la visionneuse. */
  onOpenMedia?: (m: ChatMessage) => void;
}

export function Chat({ player, enabled, siteKey, onOpenMedia }: ChatProps) {
  const [pseudo, setPseudo] = useState(prefs().pseudo);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needCaptcha, setNeedCaptcha] = useState(() => !!siteKey && !getPass());
  const [captcha, setCaptcha] = useState<string | null>(null);
  const [captchaKey, setCaptchaKey] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);
  /** La liste est-elle en bas ? (sinon le spectateur relit d'anciens messages : on ne le dérange pas) */
  const atBottom = useRef(true);
  const seenCount = useRef(0);
  const [unseen, setUnseen] = useState(0);
  const open = enabled && player.stillLive;

  const toBottom = () => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    atBottom.current = true;
    setUnseen(0);
  };

  // La liste change de taille (fenêtre, HUD qui se remplit) : si on était en bas, on y reste.
  useEffect(() => {
    const el = listRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (atBottom.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    const count = player.messages.length;
    const added = count - seenCount.current;
    seenCount.current = count;
    if (added <= 0) return;
    if (atBottom.current) toBottom();
    else setUnseen((n) => n + added);
  }, [player.messages.length]);

  const send = async (body: string) => {
    const author = pseudo.trim();
    const msg = body.trim();
    setError(null);
    if (!author) {
      setError('Choisissez d’abord un pseudo.');
      return;
    }
    if (!msg) return;
    if (needCaptcha && !captcha) {
      setError('Cochez d’abord la vérification anti-robot.');
      return;
    }
    setSending(true);
    try {
      const res = await api<{ message: ChatMessage; pass: string | null }>(`/api/live/${encodeURIComponent(player.session.id)}/messages`, {
        body: { author, text: msg, pass: getPass(), turnstileToken: captcha ?? undefined },
      });
      if (res.pass) setPass(res.pass);
      setNeedCaptcha(false);
      setCaptcha(null);
      setPrefs({ pseudo: author });
      setText('');
      atBottom.current = true; // son propre message : on le montre
      player.addOwnMessage(res.message);
    } catch (e) {
      if (e instanceof ApiError && e.data.needTurnstile) {
        setPass(null);
        setNeedCaptcha(true);
        setCaptcha(null);
        setCaptchaKey((k) => k + 1);
      }
      setError(errorText(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <section class="dialog" aria-label="Messages">
      <h3>MESSAGES</h3>
      <div class="msg-wrap">
        <div
          class="msg-list"
          ref={listRef}
          tabIndex={0}
          aria-live="polite"
          aria-label="Messages reçus (faites défiler pour relire)"
          onScroll={(e) => {
            const el = e.currentTarget as HTMLDivElement;
            atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
            if (atBottom.current && unseen) setUnseen(0);
          }}
        >
          {player.messages.length === 0 && <div class="muted">Aucun message pour l'instant. Encouragez {player.riderName} !</div>}
          {player.messages.map((m) => (
            <Message key={m.id} m={m} riderName={player.riderName} sessionId={player.session.id} onOpenMedia={onOpenMedia} />
          ))}
        </div>
        {unseen > 0 && (
          <button type="button" class="btn small go msg-new" onClick={toBottom}>
            ▼ {unseen} NOUVEAU{unseen > 1 ? 'X' : ''}
          </button>
        )}
      </div>
      {!open ? (
        <div class="muted small">{enabled ? 'Les messages sont fermés : la sortie est terminée.' : 'Les messages sont désactivés pour ce direct.'}</div>
      ) : (
        <form
          class="chat-form"
          onSubmit={(e) => {
            e.preventDefault();
            void send(text);
          }}
        >
          <div class="chat-fields">
            <label>
              <span class="lbl">Pseudo</span>
              <input value={pseudo} maxLength={24} autocomplete="nickname" onInput={(e) => setPseudo((e.target as HTMLInputElement).value)} />
            </label>
            <label>
              <span class="lbl">
                Message <span class="sr-only">(140 caractères max)</span>
              </span>
              <textarea
                rows={2}
                maxLength={140}
                value={text}
                onInput={(e) => setText((e.target as HTMLTextAreaElement).value)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void send(text);
                  }
                }}
              />
            </label>
          </div>
          {needCaptcha && siteKey && <Turnstile key={captchaKey} siteKey={siteKey} onToken={setCaptcha} />}
          {error && <div class="error-box">{error}</div>}
          <div class="row chat-actions">
            {QUICK.map((q) => (
              <button type="button" key={q} class="btn small blue" disabled={sending} onClick={() => void send(q)}>
                {q}
              </button>
            ))}
            <span class="spacer" />
            <span class="counter">{text.length}/140</span>
            <button type="submit" class="btn small go" disabled={sending || !text.trim()}>
              {sending ? 'ENVOI…' : 'ENVOYER ▶'}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
