import { expect, test } from '@playwright/test';
import { ADMIN_PASSWORD, DEVICE, adminLogin, createRoute, ridePoints, sendPoints } from './helpers';

// Plusieurs personnes : fiche dans l'admin, téléphone relié par son QR code, deux directs en même
// temps sur la carte commune, page perso, choix des alertes, puis replay sur la page de la personne.
test('Plusieurs personnes : fiche, téléphone, deux directs sur la même carte et page perso', async ({ page, request, baseURL }) => {
  // Chromium sans écran refuse les notifications : autorisation « pas encore demandée » simulée.
  await page.addInitScript(() => Object.defineProperty(Notification, 'permission', { get: () => 'default' }));
  await page.goto('/admin/');
  await page.locator('input[type=password]').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'CONNEXION' }).click();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await page.goto('/admin/#/people');
  const form = page.getByRole('form', { name: 'Ajouter une personne' });
  await form.getByLabel('Nom affiché').fill('Julie E2E');
  await form.getByRole('button', { name: 'AJOUTER' }).click();
  const card = page.getByRole('region', { name: 'Julie E2E' });
  await expect(card).toContainText('/p/julie-e2e');
  await expect(card).toContainText('aucun téléphone relié');
  await card.getByRole('button', { name: 'FICHE', exact: true }).click();
  await expect(card.getByLabel(/Nom affiché/)).toHaveValue('Julie E2E');

  // Son téléphone : le QR code de Julie donne un jeton qui n'agit que pour elle.
  const cookie = await adminLogin(request, baseURL!);
  const admin = { Cookie: cookie, Origin: baseURL! };
  const julie = (await (await request.get('/api/admin/athletes', { headers: admin })).json()).athletes.find((a: { slug: string }) => a.slug === 'julie-e2e');
  const pairing = await (await request.post('/api/admin/device/pairing', { headers: admin, data: { athleteId: julie.id } })).json();
  const claimed = await (await request.post('/api/pair', { data: { code: pairing.code } })).json();
  expect(claimed.athlete.slug).toBe('julie-e2e');
  const J = { Authorization: `Bearer ${claimed.token}` };

  // Deux directs en même temps sur le même parcours.
  const routeId = await createRoute(request, baseURL!, cookie);
  const mine = await (await request.post('/api/device/sessions', { headers: DEVICE, data: { routeId } })).json();
  const hers = await (await request.post('/api/device/sessions', { headers: J, data: { routeId } })).json();
  expect(hers.session.id).not.toBe(mine.session.id);
  await sendPoints(request, mine.session.id, await ridePoints(request, routeId, 0, 2000));
  const herPoints = await ridePoints(request, routeId, 0, 4000);
  expect((await request.post(`/api/device/sessions/${hers.session.id}/points`, { headers: J, data: { points: herPoints } })).ok()).toBe(true);

  // Accueil (admin connecté : directs visibles) : tout le monde sur la même carte.
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '2 DIRECTS EN COURS' })).toBeVisible();
  const cards = page.locator('.live-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: 'Julie E2E' })).toContainText(/\d,\d\s?km \/ \d+,\d\s?km/);
  await expect(page.locator('.multi-map path.leaflet-interactive').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  // Téléphone (360 px) : rien ne déborde.
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.setViewportSize({ width: 1280, height: 720 });

  // Alertes : tout le monde, ou seulement certaines personnes.
  await page.getByRole('button', { name: /🔔 ALERTES/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByText('Qui suivre ?')).toBeVisible();
  await dialog.getByLabel('Seulement :').check();
  await expect(dialog.getByText('Choisissez au moins une personne.')).toBeVisible();
  await dialog.getByLabel('Julie E2E').check();
  await expect(dialog.getByText('Choisissez au moins une personne.')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'FERMER' }).click();

  // SUIVRE : le direct de Julie, sur sa page.
  await cards.filter({ hasText: 'Julie E2E' }).getByRole('button', { name: 'SUIVRE ▶' }).click();
  await expect(page).toHaveURL(/\/p\/julie-e2e$/);
  await expect(page.locator('[data-hud=speed]')).toBeVisible();
  await page.getByRole('button', { name: '◀ TOUS LES DIRECTS' }).first().click();
  await expect(page.getByRole('heading', { name: '2 DIRECTS EN COURS' })).toBeVisible();

  // Fin des deux sorties : la page de Julie montre son écran de fin, puis son replay.
  expect((await request.post(`/api/device/sessions/${hers.session.id}/stop`, { headers: J })).ok()).toBe(true);
  expect((await request.post(`/api/device/sessions/${mine.session.id}/stop`, { headers: DEVICE })).ok()).toBe(true);
  await page.goto('/p/julie-e2e');
  await page.getByRole('button', { name: 'CONTINUER' }).click();
  await expect(page.getByRole('heading', { name: 'Julie E2E' })).toBeVisible();
  await expect(page.getByRole('link', { name: '▶ REPLAY' })).toHaveCount(1);
});

// Simulation de plusieurs personnes : cochées dans l'éditeur du parcours, chacune sa vitesse, lancées
// ensemble ; tout le monde les voit sur la carte commune ; puis arrêt et suppression d'une personne de test.
test('Simulation de plusieurs personnes ensemble, vue par tous', async ({ page, browser, request, baseURL }) => {
  const cookie = await adminLogin(request, baseURL!);
  const admin = { Cookie: cookie, Origin: baseURL! };
  for (const name of ['Ana Sim', 'Bob Sim']) expect((await request.post('/api/admin/athletes', { headers: admin, data: { name } })).status()).toBe(201);
  const routeId = await createRoute(request, baseURL!, cookie);
  page.on('dialog', (d) => void d.accept());
  await page.goto('/admin/');
  await page.locator('input[type=password]').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'CONNEXION' }).click();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await page.goto(`/admin/#/routes/${routeId}`);

  const panel = page.locator('section', { has: page.getByRole('heading', { name: 'SIMULER EN DIRECT' }) });
  await panel.scrollIntoViewIfNeeded();
  const who = panel.getByRole('group', { name: 'Qui roule ?' });
  // La personne principale est cochée d'abord : on la décoche, on prend Ana et Bob.
  await who.getByRole('checkbox').first().uncheck();
  await expect(panel.getByText('Cochez au moins une personne.')).toBeVisible();
  await who.getByLabel('Ana Sim').check();
  await who.getByLabel('Bob Sim').check();
  await panel.getByLabel('Vitesse de Bob Sim sur le plat').selectOption('35');
  await panel.getByLabel('Accélération du temps').selectOption('60');
  await expect(panel.getByText(/Durée réelle : environ .+ \(pour le plus lent\)\./)).toBeVisible();
  await panel.getByRole('button', { name: 'LANCER LES 2 SIMULATIONS' }).click();
  await expect(panel.locator('.sim-running')).toHaveCount(2);
  await expect(panel.locator('.sim-running', { hasText: 'Ana Sim' })).toContainText('SIMULATION ×60');
  await expect(panel.getByRole('button', { name: 'Arrêter la simulation de Bob Sim' })).toBeVisible();
  // Rien ne déborde du panneau sur téléphone.
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.setViewportSize({ width: 1280, height: 720 });

  // Un visiteur sans compte : les deux sur la même carte.
  const other = await browser.newContext();
  const viewer = await other.newPage();
  await viewer.goto('/');
  await expect(viewer.getByRole('heading', { name: '2 DIRECTS EN COURS' })).toBeVisible();
  await expect(viewer.locator('.live-card', { hasText: 'Ana Sim' })).toBeVisible();
  await expect(viewer.locator('.live-card', { hasText: 'Bob Sim' })).toBeVisible();
  await other.close();

  // Tout arrêter, puis supprimer Ana : ses replays de simulation partent avec elle.
  await panel.getByRole('button', { name: 'TOUT ARRÊTER' }).click();
  await expect(panel.locator('.sim-running')).toHaveCount(0);
  await page.goto('/admin/#/people');
  const ana = page.getByRole('region', { name: 'Ana Sim' });
  await ana.getByRole('button', { name: 'SUPPRIMER' }).click();
  await expect(ana).toHaveCount(0);
  const people = (await (await request.get('/api/admin/athletes', { headers: admin })).json()).athletes as { id: string; name: string }[];
  const bob = people.find((a) => a.name === 'Bob Sim')!;
  expect((await request.delete(`/api/admin/athletes/${bob.id}`, { headers: admin })).status()).toBe(200);
  expect((await (await request.get('/api/state')).json()).lives).toEqual([]);
});
