// Bouton 🔔 ALERTES : notifications sur ce téléphone ou cet ordinateur au départ, à l'arrivée
// et quand le cycliste écrit. Sur iPhone, Apple ne les permet que depuis l'icône de l'écran
// d'accueil (pas dans un onglet Safari) : ACTIVER y guide alors l'installation.
import { useEffect, useRef, useState } from 'preact/hooks';
import { disableAlerts, enableAlerts, isIos, isIosInApp, testAlert, useAlertState } from '../lib/alerts';
import { errorText } from '../lib/api';

export function AlertsButton() {
  const [state] = useAlertState();
  const [open, setOpen] = useState(false);
  const on = state === 'on';
  return (
    <>
      <button
        class={`btn small ${on ? 'on' : 'secondary'}`}
        onClick={() => setOpen(true)}
        aria-haspopup="dialog"
        title={on ? 'Alertes activées sur cet appareil' : 'Être prévenu au départ et à l’arrivée'}
      >
        🔔 {on ? 'ALERTES ON' : 'ALERTES'}
      </button>
      {open && <AlertsModal onClose={() => setOpen(false)} />}
    </>
  );
}

function AlertsModal({ onClose }: { onClose: () => void }) {
  const [state, refresh] = useAlertState();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [guide, setGuide] = useState(false);
  const ios = isIos();
  const device = ios ? (/iPad/.test(navigator.userAgent) || !/iPhone|iPod/.test(navigator.userAgent) ? 'cet iPad' : 'cet iPhone') : 'cet appareil';
  const closeBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeBtn.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    addEventListener('keydown', esc);
    return () => removeEventListener('keydown', esc);
  }, []);

  const run = async (fn: () => Promise<void>, success: string) => {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await fn();
      setOk(success);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
      refresh();
    }
  };

  return (
    <div class="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div class="modal panel accent stack alerts-modal" role="dialog" aria-modal="true" aria-labelledby="alerts-title">
        <h2 id="alerts-title">🔔 ALERTES</h2>
        <p class="wrap">Recevez une notification sur ce téléphone ou cet ordinateur quand la sortie commence, à l'arrivée, et quand la personne suivie vous écrit.</p>
        {state === null && <div class="blink">…</div>}
        {state === 'on' && <div class="ok-box wrap">Alertes activées sur {device}.</div>}
        {(state === 'off' || state === 'ios-install') && <p class="wrap">Alertes désactivées sur {device}.</p>}
        {state === 'denied' &&
          (ios ? (
            <div class="warn-box wrap">
              Les notifications de Que des watts sont bloquées : Réglages de l'iPhone → Notifications → Que des watts → Autoriser les notifications, puis rouvrez cette fenêtre.
            </div>
          ) : (
            <div class="warn-box wrap">
              Les notifications sont bloquées pour ce site. Autorisez-les dans les réglages du navigateur (le cadenas à gauche de l'adresse, ou Réglages → Notifications sur le
              téléphone), puis rouvrez cette fenêtre.
            </div>
          ))}
        {state === 'ios-install' && guide && (
          <div class="warn-box wrap" role="status">
            Sur iPhone et iPad, Apple n'autorise les notifications que pour un site ouvert depuis son icône sur l'écran d'accueil, pas dans un onglet. Pour les activer (une seule
            fois) :{isIosInApp() && <strong class="block">Cette page n'est pas ouverte dans Safari : commencez par l'étape 1.</strong>}
            <ol class="steps">
              <li>ouvrez la page dans Safari : depuis une autre appli (Google, Gmail, Instagram, Messenger…), touchez Partager ou ⋯ puis « Ouvrir dans Safari » ;</li>
              <li>dans Safari, touchez Partager (le carré avec une flèche vers le haut) ; sur iOS 26, touchez d'abord ⋯ à droite de l'adresse ;</li>
              <li>
                faites défiler la liste jusqu'à « Sur l'écran d'accueil » (seul Safari le propose), laissez « Ouvrir en tant qu'app web » activé s'il est proposé, puis Ajouter ;
              </li>
              <li>ouvrez Que des watts depuis la nouvelle icône, puis 🔔 ALERTES → ACTIVER LES ALERTES. DÉSACTIVER s'y trouve aussi.</li>
            </ol>
          </div>
        )}
        {state === 'unsupported' &&
          (ios ? (
            <div class="warn-box wrap">Les alertes demandent iOS 16.4 ou plus récent : Réglages → Général → Mise à jour logicielle.</div>
          ) : (
            <div class="warn-box wrap">Ce navigateur ne gère pas les notifications. Essayez Chrome, Edge, Firefox ou Safari.</div>
          ))}
        {error && <div class="error-box wrap">{error}</div>}
        {ok && <div class="ok-box wrap">{ok}</div>}
        <div class="row">
          {state === 'ios-install' && !guide && (
            <button class="btn go" onClick={() => setGuide(true)}>
              ACTIVER LES ALERTES
            </button>
          )}
          {state === 'off' && (
            <button class="btn go" disabled={busy} onClick={() => void run(enableAlerts, 'C’est fait : vous serez prévenu.')}>
              ACTIVER LES ALERTES
            </button>
          )}
          {state === 'on' && (
            <>
              <button class="btn small go" disabled={busy} onClick={() => void run(testAlert, 'Notification d’essai envoyée : elle arrive dans quelques secondes.')}>
                ENVOYER UN ESSAI
              </button>
              <button class="btn small danger" disabled={busy} onClick={() => void run(disableAlerts, 'Alertes désactivées sur cet appareil.')}>
                DÉSACTIVER
              </button>
            </>
          )}
          <button ref={closeBtn} class="btn small secondary" onClick={onClose}>
            FERMER
          </button>
        </div>
        <p class="muted wrap">
          {ios
            ? 'Sur iPhone et iPad, les alertes arrivent même quand l’appli web est fermée.'
            : 'Sur ordinateur, les alertes arrivent tant que le navigateur tourne, même en arrière-plan.'}{' '}
          Aucun compte : l'abonnement reste sur cet appareil et se désactive ici.
        </p>
      </div>
    </div>
  );
}
