// PERSONNES → TÉLÉPHONE : QR code d'appairage de l'appli Android d'une personne (code à usage unique,
// 10 minutes), pour relier son téléphone sans recopier de jeton ; et dernière version de l'appli.
import { fmtClock, fmtDate } from '@pixel-ride/shared';
import { useEffect, useState } from 'preact/hooks';
import { QrCode } from '../lib/qr';
import { adminApi, useAction, useLoad } from './ui';

interface Pairing {
  code: string;
  expiresAt: number;
  server: string;
  appLink: string;
  pageUrl: string;
}

interface AppRelease {
  versionCode: number;
  versionName: string;
  size: number;
  publishedAt: number;
}

/** QR code d'appairage du téléphone de la personne `athleteId`. */
export function PairingPanel({ athleteId, name }: { athleteId: string; name: string }) {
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
      setPairing(await adminApi<Pairing>('/device/pairing', { method: 'POST', body: { athleteId } }));
      setNow(Date.now());
    });
  };

  return (
    <div class="stack" aria-label={`Téléphone de ${name}`}>
      <p class="muted wrap">
        Installez l'appli sur le téléphone de {name}, affichez le QR code, scannez-le avec l'appareil photo du téléphone, puis touchez OUVRIR L'APPLI et confirmez. Le code ne
        sert qu'une fois et expire au bout de 10 minutes ; un nouveau téléphone relié déconnecte l'ancien.
      </p>
      {pairing && !expired && (
        <div class="stack">
          <QrCode text={pairing.pageUrl} label={`QR code d'appairage du téléphone de ${name}`} />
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
    </div>
  );
}

/** Dernière version de l'appli Android publiée sur le serveur (à installer sur un nouveau téléphone). */
export function AppPanel() {
  const app = useLoad<{ latest: AppRelease | null }>('/app');
  const latest = app.data?.latest ?? null;
  return (
    <section class="panel stack" aria-label="Appli Android">
      <h3>APPLI ANDROID</h3>
      {app.error && <div class="error-box wrap">{app.error}</div>}
      {app.data && !latest && <p class="muted wrap">Aucune version publiée sur le serveur pour l'instant.</p>}
      {latest && (
        <div class="stack">
          <p class="wrap">
            Dernière version : <strong>{latest.versionName}</strong>
            {latest.publishedAt > 0 && <span class="muted"> · publiée le {fmtDate(latest.publishedAt)}</span>}
            <span class="muted"> · {(latest.size / 1048576).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} Mo</span>
          </p>
          <p class="muted wrap">
            Les téléphones déjà reliés s'en chargent seuls (vérification au démarrage de l'appli, jamais pendant un enregistrement). Pour un nouveau téléphone, installez ce
            fichier puis reliez-le avec le QR code de sa personne (bouton TÉLÉPHONE).
          </p>
          <div class="row">
            <a class="btn small" href={`/api/admin/app/${latest.versionCode}/apk`} download>
              TÉLÉCHARGER L'APK
            </a>
          </div>
        </div>
      )}
    </section>
  );
}
