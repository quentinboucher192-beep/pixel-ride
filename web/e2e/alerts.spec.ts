import { expect, test } from '@playwright/test';
import { ADMIN_PASSWORD } from './helpers';

// 🔔 ALERTES : abonnement du navigateur (service de notifications simulé dans la page), puis
// Réglages → ALERTES de l'admin : nombre d'abonnés, préférences, message à tous.
test('Alertes : abonnement depuis le site et envoi depuis l’admin', async ({ page }) => {
  await page.addInitScript(() => {
    // Le Chromium des tests n'a pas de service de notifications : abonnement factice (gardé d'une
    // page à l'autre comme dans un vrai navigateur), mais envoyé au vrai serveur.
    const STORE = 'e2e-fake-push';
    const saved = () => localStorage.getItem(STORE);
    // Chromium sans écran répond « denied » quoi qu'on accorde : autorisation simulée aussi.
    let permission: NotificationPermission = saved() ? 'granted' : 'default';
    Object.defineProperty(Notification, 'permission', { get: () => permission });
    Notification.requestPermission = async () => (permission = 'granted');
    const fake = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/e2e-navigateur',
      expirationTime: null,
      get options() {
        const k = saved();
        return { userVisibleOnly: true, applicationServerKey: k ? Uint8Array.from(atob(k), (c) => c.charCodeAt(0)).buffer : null };
      },
      toJSON() {
        return { endpoint: this.endpoint, expirationTime: null, keys: { p256dh: 'B' + 'A'.repeat(86), auth: 'A'.repeat(22) } };
      },
      async unsubscribe() {
        localStorage.removeItem(STORE);
        return true;
      },
    };
    PushManager.prototype.subscribe = async function (opts?: PushSubscriptionOptionsInit) {
      const k = opts?.applicationServerKey as Uint8Array;
      localStorage.setItem(STORE, btoa(String.fromCharCode(...k)));
      return fake as unknown as PushSubscription;
    };
    PushManager.prototype.getSubscription = async function () {
      return (saved() ? fake : null) as unknown as PushSubscription;
    };
  });

  await page.goto('/niveaux');
  await page.getByRole('button', { name: '🔔 ALERTES' }).click();
  const dialog = page.getByRole('dialog', { name: '🔔 ALERTES' });
  await dialog.getByRole('button', { name: 'ACTIVER LES ALERTES' }).click();
  await expect(dialog.getByText('C’est fait : vous serez prévenu.')).toBeVisible();
  await expect(dialog.getByText('Alertes activées sur cet appareil.')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'ENVOYER UN ESSAI' })).toBeVisible();
  await dialog.getByRole('button', { name: 'FERMER' }).click();
  await expect(page.getByRole('button', { name: '🔔 ALERTES ON' })).toBeVisible();

  // Admin : un abonné, préférences, message à tous (limité à un toutes les 15 s).
  await page.goto('/admin/');
  await page.locator('input[type=password]').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'CONNEXION' }).click();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  // Onglet ALERTES : l'appareil abonné et ses réglages (alertes reçues, message répété pendant une sortie).
  await page.goto('/admin/#/alerts');
  const subs = page.getByRole('region', { name: 'Appareils abonnés' });
  await expect(subs.getByRole('heading', { name: 'APPAREILS ABONNÉS (1)' })).toBeVisible();
  const dev = subs.getByRole('list', { name: 'Liste des appareils abonnés' }).getByRole('listitem');
  await expect(dev).toHaveCount(1);
  // Libellé tiré du navigateur (Chrome de bureau) ; l'essai réel n'est pas envoyé ici (service simulé).
  await expect(dev).toContainText('Chrome · suit tout le monde');
  await expect(dev).toContainText('Reçoit : départ, arrivée');
  await dev.getByRole('button', { name: /^Réglages de / }).click();
  const form = dev.getByRole('form', { name: /^Réglages de / });
  await form.getByLabel('Chaque message du chat').check();
  await form.getByLabel('Départ (« C’est parti ! »)').uncheck();
  await form.getByLabel('Toutes les').fill('2');
  await expect(form.getByText('Entre 5 minutes et 24 heures.')).toBeVisible();
  await expect(form.getByRole('button', { name: 'ENREGISTRER' })).toBeDisabled();
  await form.getByLabel('Toutes les').fill('10');
  await expect(form.getByRole('button', { name: 'ENREGISTRER' })).toBeDisabled(); // message manquant
  await form.getByLabel(/^Message \(/).fill('Allez, encore un effort !');
  await form.getByRole('button', { name: 'ENREGISTRER' }).click();
  await expect(form.getByText('Réglages enregistrés.')).toBeVisible();
  await expect(dev).toContainText('Reçoit : arrivée, chat, photos et vidéos · message toutes les 10 min pendant une sortie : « Allez, encore un effort ! »');
  // Gardé après rechargement ; puis remis comme avant (durée vidée).
  await page.reload();
  await expect(dev).toContainText('message toutes les 10 min');
  await dev.getByRole('button', { name: /^Réglages de / }).click();
  await expect(form.getByLabel('Toutes les')).toHaveValue('10');
  await form.getByLabel('Toutes les').fill('');
  await form.getByLabel('Départ (« C’est parti ! »)').check();
  await form.getByLabel('Chaque message du chat').uncheck();
  await form.getByRole('button', { name: 'ENREGISTRER' }).click();
  await expect(dev).toContainText(/Reçoit : départ, arrivée, photos et vidéosRÉGLAGES/);

  await page.goto('/admin/#/people');
  const card = page.locator('.person-card').first();
  await card.getByRole('button', { name: 'ALERTES', exact: true }).click();
  const panel = card.getByRole('region', { name: 'Alertes des amis' });
  await expect(panel.getByText(/1\s+appareil abonné/)).toBeVisible();
  const sims = panel.getByLabel('Aussi pour les simulations');
  await expect(sims).toBeChecked(); // les simulations préviennent par défaut
  await sims.uncheck();
  await expect(panel.getByText('Préférence enregistrée.')).toBeVisible();
  await sims.check();
  await panel.getByLabel('Message à ses abonnés').fill('Je passe au col dans 10 min !');
  await panel.getByRole('button', { name: 'ENVOYER LA NOTIFICATION' }).click();
  await expect(panel.getByText('Notification envoyée.')).toBeVisible();
  await panel.getByLabel('Message à ses abonnés').fill('Encore un ?');
  await panel.getByRole('button', { name: 'ENVOYER LA NOTIFICATION' }).click();
  await expect(panel.getByText(/Patientez \d+ s/)).toBeVisible();

  // Désabonnement depuis le site.
  await page.goto('/niveaux');
  await page.getByRole('button', { name: '🔔 ALERTES ON' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'DÉSACTIVER' }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'ACTIVER LES ALERTES' })).toBeVisible();
});

test('Barre du haut à 360 px : boutons sans débordement ni chevauchement', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/niveaux');
  await expect(page.getByRole('button', { name: '🔔 ALERTES' })).toBeVisible();
  const boxes = await page.locator('.topbar a, .topbar button').evaluateAll((els) =>
    els.map((e) => {
      const r = e.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height, text: (e as HTMLElement).innerText, fits: e.scrollWidth <= e.clientWidth + 1 };
    }),
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  for (const b of boxes) {
    expect(b.x).toBeGreaterThanOrEqual(0);
    expect(b.x + b.w).toBeLessThanOrEqual(360);
    expect(b.fits, b.text).toBe(true);
  }
  for (let i = 0; i < boxes.length; i++)
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i];
      const b = boxes[j];
      const overlap = a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5;
      expect(overlap, `${a.text} / ${b.text}`).toBe(false);
    }
});

// iPhone dans un onglet Safari : Apple n'y donne pas les notifications (pas de PushManager).
// ACTIVER reste proposé et guide vers l'icône de l'écran d'accueil, étapes alignées à gauche.
test('Alertes sur iPhone (onglet Safari) : bouton ACTIVER et étapes lisibles', async ({ browser }) => {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1',
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    delete (window as { PushManager?: unknown }).PushManager;
  });
  await page.goto('/niveaux');
  await page.getByRole('button', { name: '🔔 ALERTES' }).click();
  const dialog = page.getByRole('dialog', { name: '🔔 ALERTES' });
  await expect(dialog.getByText('Alertes désactivées sur cet iPhone.')).toBeVisible();
  await expect(dialog.getByText('même quand l’appli web est fermée', { exact: false })).toBeVisible();
  await dialog.getByRole('button', { name: 'ACTIVER LES ALERTES' }).click();
  const steps = dialog.locator('ol.steps');
  await expect(steps.locator('li')).toHaveCount(4);
  await expect(dialog.getByText("n'est pas ouverte dans Safari", { exact: false })).toHaveCount(0);
  await expect(steps).toContainText("Sur l'écran d'accueil");
  await expect(dialog.getByRole('button', { name: 'ACTIVER LES ALERTES' })).toHaveCount(0);
  expect(await steps.evaluate((el) => getComputedStyle(el).textAlign)).toBe('left');
  // Rien ne déborde de la fenêtre.
  const fits = await dialog.evaluate((d) => {
    const box = d.getBoundingClientRect();
    return [...d.querySelectorAll('li, p, button, .warn-box')].every((e) => {
      const r = e.getBoundingClientRect();
      return r.left >= box.left - 0.5 && r.right <= box.right + 0.5 && e.scrollWidth <= e.clientWidth + 1;
    });
  });
  expect(fits).toBe(true);
  await context.close();

  // Depuis l'appli Google : rappel de passer d'abord par Safari.
  const gsa = await browser.newContext({
    viewport: { width: 390, height: 844 },
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) GSA/380.0.1 Mobile/15E148 Safari/604.1',
  });
  const other = await gsa.newPage();
  await other.addInitScript(() => {
    delete (window as { PushManager?: unknown }).PushManager;
  });
  await other.goto('/niveaux');
  await other.getByRole('button', { name: '🔔 ALERTES' }).click();
  await other.getByRole('button', { name: 'ACTIVER LES ALERTES' }).click();
  await expect(other.getByText("Cette page n'est pas ouverte dans Safari : commencez par l'étape 1.")).toBeVisible();
  await gsa.close();
});
