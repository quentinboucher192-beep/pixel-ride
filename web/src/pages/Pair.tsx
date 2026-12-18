// /appairer#<code> : page ouverte en scannant le QR code de l'admin (Réglages → TÉLÉPHONE).
// Le code reste dans le fragment de l'adresse : il n'est jamais envoyé au serveur par cette page,
// seulement transmis à l'appli, qui l'échange contre le jeton d'appareil.
import { Footer, TopBar } from './Layout';

const CODE = /^[A-Za-z0-9_-]{20,64}$/;

export function PairPage() {
  const code = location.hash.replace(/^#/, '');
  const ok = CODE.test(code);
  const link = `quedeswatts://setup?server=${encodeURIComponent(location.origin)}&code=${encodeURIComponent(code)}`;
  return (
    <>
      <TopBar />
      <main class="page">
        <h1>RELIER L'APPLI</h1>
        {ok ? (
          <section class="panel stack">
            <p class="wrap">Touchez le bouton : l'appli Que des watts s'ouvre et vous demande de confirmer l'adresse du serveur ({location.host}).</p>
            <a class="btn go" href={link}>
              OUVRIR L'APPLI
            </a>
            <p class="muted wrap">
              Rien ne se passe ? Installez d'abord l'appli Android, puis scannez de nouveau le QR code. Le code ne sert qu'une fois et expire au bout de 10 minutes.
            </p>
          </section>
        ) : (
          <div class="warn-box wrap">Lien incomplet : affichez un nouveau QR code dans l'administration (Réglages → TÉLÉPHONE).</div>
        )}
      </main>
      <Footer />
    </>
  );
}
