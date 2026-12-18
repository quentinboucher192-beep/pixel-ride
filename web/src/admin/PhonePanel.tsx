// Réglages → TÉLÉPHONE : QR code d'appairage de l'appli Android (code à usage unique, 10 minutes),
// pour la relier au serveur sans recopier le jeton d'appareil.
import { fmtClock } from '@pixel-ride/shared';
import { useEffect, useState } from 'preact/hooks';
import { QrCode } from '../lib/qr';
import { adminApi, useAction } from './ui';

interface Pairing {
  code: string;
  expiresAt: number;
  server: string;
  appLink: string;
  pageUrl: string;
}

export function PhonePanel() {
  const act = useAction();
  const [pairing, setPairing] = useState<Pairing | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    if (!pairing) return;
    const t = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(t);
  }, [pairing]);

  const expired = !!pairing && pairing.expiresAt <= now;

  const create = async () => {
    await act.run(async () => {
      setPairing(await adminApi<Pairing>('/device/pairing', { method: 'POST' }));
      setNow(Date.now());
    });
  };

  return (
    <section class="panel stack" aria-label="Téléphone">
      <h3>TÉLÉPHONE</h3>
      <p class="muted wrap">
        Pour relier l'appli Android sans recopier le jeton : affichez le QR code, scannez-le avec l'appareil photo du téléphone, puis touchez OUVRIR L'APPLI et confirmez. Le code
        ne sert qu'une fois et expire au bout de 10 minutes.
      </p>
      {pairing && !expired && (
        <div class="stack">
          <QrCode text={pairing.pageUrl} label="QR code d'appairage du téléphone" />
          <p class="muted wrap" style={{ textAlign: 'center' }}>
            Valable jusqu'à {fmtClock(pairing.expiresAt)}, une seule fois.
          </p>
          <div class="row">
            <a class="btn small go" href={pairing.appLink}>
              OUVRIR DANS L'APPLI
            </a>
            <span class="muted wrap">si cette page est ouverte sur le téléphone lui-même.</span>
          </div>
        </div>
      )}
      {expired && <div class="warn-box wrap">Ce QR code a expiré : affichez-en un nouveau.</div>}
      <div class="row">
        <button type="button" class="btn small" disabled={act.busy} onClick={() => void create()}>
          {pairing ? 'NOUVEAU QR CODE' : "AFFICHER LE QR CODE D'APPAIRAGE"}
        </button>
      </div>
      <act.Feedback />
    </section>
  );
}
