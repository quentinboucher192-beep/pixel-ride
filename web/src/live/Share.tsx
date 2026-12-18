// Partage du direct : feuille de partage du téléphone, copie du lien, QR code.
import qrcode from 'qrcode-generator';
import { useEffect, useRef, useState } from 'preact/hooks';

export function ShareModal({ url, title, onClose }: { url: string; title: string; onClose: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const n = qr.getModuleCount();
    const margin = 2;
    const c = canvas.current!;
    c.width = n + margin * 2;
    c.height = n + margin * 2;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = '#000000';
    for (let r = 0; r < n; r++) for (let col = 0; col < n; col++) if (qr.isDark(r, col)) ctx.fillRect(col + margin, r + margin, 1, 1);
    closeBtn.current?.focus();
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, [url]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied('Lien copié !');
    } catch {
      setCopied('Copie impossible : sélectionnez le lien à la main.');
    }
  };

  const share = async () => {
    try {
      await navigator.share({ title, text: 'Suivez ma sortie vélo en direct !', url });
    } catch {
      /* partage annulé */
    }
  };

  return (
    <div class="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal panel accent stack" role="dialog" aria-modal="true" aria-labelledby="share-title">
        <h2 id="share-title">PARTAGER</h2>
        <p>Envoyez ce lien à vos amis : ils verront le direct sans créer de compte.</p>
        <canvas ref={canvas} class="qr" aria-label="QR code du lien du direct" />
        <div class="share-url">{url}</div>
        <div class="row">
          {typeof navigator.share === 'function' && (
            <button class="btn go" onClick={() => void share()}>
              PARTAGER…
            </button>
          )}
          <button class="btn blue" onClick={() => void copy()}>
            COPIER LE LIEN
          </button>
          <span class="spacer" />
          <button class="btn secondary" ref={closeBtn} onClick={onClose}>
            FERMER
          </button>
        </div>
        {copied && <div class="ok-box">{copied}</div>}
      </div>
    </div>
  );
}
