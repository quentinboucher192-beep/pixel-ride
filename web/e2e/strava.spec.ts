import { expect, test } from '@playwright/test';
import { ADMIN_PASSWORD } from './helpers';

// PERSONNES → STRAVA : clés de l'application, liaison du compte (faux Strava local), préférences, déliaison.
test('Strava : clés, liaison du compte et retour aux réglages', async ({ page }) => {
  await page.goto('/admin/');
  await page.locator('input[type=password]').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'CONNEXION' }).click();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await page.goto('/admin/#/people');
  const card = page.locator('.person-card').first();
  await card.getByRole('button', { name: 'STRAVA', exact: true }).click();
  const panel = card.getByRole('region', { name: 'Strava et Garmin' });
  await expect(panel.getByRole('heading', { name: 'STRAVA' })).toBeVisible();
  await expect(panel).toContainText('Authorization Callback Domain');
  await expect(panel.getByRole('link', { name: /connect\.garmin\.com/ })).toHaveAttribute('href', 'https://connect.garmin.com/modern/import-data');

  await panel.getByLabel('Client ID').fill('4242');
  await panel.getByLabel('Client Secret').fill('secrete2e123');
  await panel.getByRole('button', { name: 'ENREGISTRER LES CLÉS' }).click();
  await expect(panel.getByText('NON RELIÉ')).toBeVisible();
  await expect(panel.getByLabel('Client Secret')).toHaveCount(0);

  await panel.getByRole('button', { name: 'RELIER MON COMPTE STRAVA' }).click();
  await expect(page.getByRole('heading', { name: 'STRAVA RELIÉ' })).toBeVisible();
  await expect(page.getByText('Compte Strava relié : Cycliste E2E.')).toBeVisible();
  await page.getByRole('link', { name: 'RETOUR AUX PERSONNES' }).click();
  await card.getByRole('button', { name: 'STRAVA', exact: true }).click();
  await expect(panel.getByText('RELIÉ', { exact: true })).toBeVisible();
  await expect(panel.getByText('Cycliste E2E')).toBeVisible();

  const sims = panel.getByLabel(/Envoyer aussi les simulations/);
  await expect(sims).toBeChecked();
  await sims.uncheck();
  await expect(panel.getByText('Préférence Strava enregistrée.')).toBeVisible();
  await expect(sims).not.toBeChecked();
  await sims.check();

  page.once('dialog', (d) => void d.accept());
  await panel.getByRole('button', { name: 'DÉLIER' }).click();
  await expect(panel.getByText('NON RELIÉ')).toBeVisible();
});
