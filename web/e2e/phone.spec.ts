import { expect, test } from '@playwright/test';
import { ADMIN_PASSWORD } from './helpers';

// PERSONNES → TÉLÉPHONE : QR code d'appairage, page /appairer qui ouvre l'appli, code à usage unique.
test('Téléphone : QR code d’appairage et page qui ouvre l’appli', async ({ page }) => {
  await page.goto('/admin/');
  await page.locator('input[type=password]').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'CONNEXION' }).click();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await page.goto('/admin/#/people');
  const panel = page.locator('.person-card').first();
  await panel.getByRole('button', { name: 'TÉLÉPHONE', exact: true }).click();
  await panel.getByRole('button', { name: "AFFICHER LE QR CODE D'APPAIRAGE" }).click();
  const qr = panel.getByRole('img', { name: /QR code d'appairage du téléphone/ });
  await expect(qr).toBeVisible();
  const pageUrl = (await qr.getAttribute('data-qr'))!;
  const code = pageUrl.split('#')[1];
  expect(code).toMatch(/^[A-Za-z0-9_-]{30,}$/);
  await expect(panel.getByRole('link', { name: "OUVRIR DANS L'APPLI" })).toHaveAttribute('href', new RegExp(`^quedeswatts://setup\\?server=.+&code=${code}$`));
  await expect(panel.getByRole('button', { name: 'NOUVEAU QR CODE' })).toBeVisible();

  // Page ouverte par l'appareil photo du téléphone (sur le site local).
  await page.goto(`/appairer#${code}`);
  await expect(page.getByRole('heading', { name: "RELIER L'APPLI" })).toBeVisible();
  const origin = new URL(page.url()).origin;
  await expect(page.getByRole('link', { name: "OUVRIR L'APPLI" })).toHaveAttribute('href', `quedeswatts://setup?server=${encodeURIComponent(origin)}&code=${code}`);

  // L'appli échange le code contre le jeton, une seule fois.
  const first = await page.request.post('/api/pair', { data: { code } });
  expect(first.status()).toBe(200);
  const claimed = await first.json();
  expect(claimed.token).toBeTruthy();
  expect(claimed.athlete.main).toBe(true);
  expect((await page.request.post('/api/pair', { data: { code } })).status()).toBe(404);

  await page.goto('/appairer');
  await expect(page.getByText('Lien incomplet')).toBeVisible();
});
