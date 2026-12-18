// Bouton 🔔 ALERTES : notifications sur ce téléphone ou cet ordinateur au départ, à l'arrivée
// et quand le cycliste écrit. Sur iPhone, seulement depuis l'appli web de l'écran d'accueil.
import { useEffect, useRef, useState } from 'preact/hooks';
import { disableAlerts, enableAlerts, testAlert, useAlertState } from '../lib/alerts';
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
      <div class="modal panel accent stack" role="dialog" aria-modal="true" aria-labelledby="alerts-title">
        <h2 id="alerts-title">🔔 ALERTES</h2>
        <p class="wrap">Recevez une notification sur ce téléphone ou cet ordinateur quand la sortie commence, à l'arrivée, et quand le cycliste vous écrit.</p>
        {state === null && <div class="blink">…</div>}
        {state === 'on' && <div class="ok-box wrap">Alertes activées sur cet appareil.</div>}
        {state === 'denied' && (
          <div class="warn-box wrap">
            Les notifications sont bloquées pour ce site. Autorisez-les dans les réglages du navigateur (le cadenas à gauche de l'adresse, ou Réglages → Notifications sur le
            téléphone), puis rouvrez cette fenêtre.
          </div>
        )}
        {state === 'ios-install' && (
          <div class="warn-box wrap">
            Sur iPhone et iPad, les alertes passent par l'appli web :
            <ol class="steps">
              <li>touchez Partager (le carré avec une flèche) ;</li>
              <li>choisissez « Sur l'écran d'accueil » ;</li>
              <li>ouvrez Que des watts depuis la nouvelle icône, puis 🔔 ALERTES.</li>
            </ol>
          </div>
        )}
        {state === 'unsupported' && <div class="warn-box wrap">Ce navigateur ne gère pas les notifications. Essayez Chrome, Edge, Firefox ou Safari.</div>}
        {error && <div class="error-box wrap">{error}</div>}
        {ok && <div class="ok-box wrap">{ok}</div>}
        <div class="row">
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
          Sur ordinateur, les alertes arrivent tant que le navigateur tourne, même en arrière-plan. Aucun compte : l'abonnement reste sur cet appareil et se désactive ici.
        </p>
      </div>
    </div>
  );
}
