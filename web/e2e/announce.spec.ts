import { expect, test } from '@playwright/test';
import { ADMIN_PASSWORD, DEVICE, adminLogin, createRoute } from './helpers';

// Sortie annoncée : créée dans l'éditeur du parcours (jour, heure, mot), visible de tous sur l'accueil,
// la page de la personne et celle du parcours avec un compte à rebours ; puis supprimée. Le téléphone
// annonce aussi, pour sa personne seulement.
test('Annoncer une sortie : accueil, page perso et parcours, puis suppression', async ({ page, browser, request, baseURL }) => {
  const cookie = await adminLogin(request, baseURL!);
  const admin = { Cookie: cookie, Origin: baseURL! };
  // Accueil sans direct (les autres tests en laissent parfois un) : on les arrête.
  const live = (await (await request.get('/api/admin/live', { headers: admin })).json()) as { sessions: { session: { id: string } }[] };
  for (const s of live.sessions) await request.post(`/api/admin/sessions/${s.session.id}/stop`, { headers: admin });
  expect((await request.post('/api/admin/athletes', { headers: admin, data: { name: 'Léa Annonce' } })).status()).toBe(201);
  const routeId = await createRoute(request, baseURL!, cookie);

  page.on('dialog', (d) => void d.accept());
  await page.goto('/admin/');
  await page.locator('input[type=password]').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: 'CONNEXION' }).click();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await page.goto(`/admin/#/routes/${routeId}`);

  const panel = page.getByRole('region', { name: 'Annoncer une sortie' });
  await panel.scrollIntoViewIfNeeded();
  await expect(panel).toContainText('visible de tous');
  await panel.getByLabel('Qui part ?').selectOption({ label: 'Léa Annonce' });
  // Demain à 9 h (déjà proposé), avec un mot.
  await expect(panel.getByLabel('Heure de départ (heure française)')).toHaveValue('09:00');
  await panel.getByLabel(/Un mot/).fill('Café au sommet');
  await expect(panel.getByText(/Départ demain à 09\s?h\s?00 \(Léa Annonce\)/)).toBeVisible();
  await panel.getByRole('button', { name: '📅 ANNONCER' }).click();
  await expect(panel.locator('.ok-box')).toContainText('Sortie annoncée demain à 09');
  const row = panel.getByRole('list', { name: 'Sorties annoncées sur ce parcours' }).getByRole('listitem');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Léa Annonce');
  await expect(row).toContainText('« Café au sommet »');
  // Rien ne déborde du panneau sur téléphone.
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.setViewportSize({ width: 1280, height: 720 });

  // Un visiteur sans compte : l'annonce sur l'accueil, avec compte à rebours.
  const other = await browser.newContext();
  const viewer = await other.newPage();
  await viewer.goto('/');
  const upcoming = viewer.getByRole('region', { name: 'PROCHAINES SORTIES' });
  const item = upcoming.locator('.upcoming-item', { hasText: 'Léa Annonce' });
  await expect(item).toContainText(/demain à 09\s?h\s?00/);
  await expect(item.locator('.upcoming-countdown')).toHaveText(/^dans \d+\s?h\s?\d{2}$/);
  await expect(item).toContainText('« Café au sommet »');
  await viewer.setViewportSize({ width: 360, height: 740 });
  expect(await viewer.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await viewer.setViewportSize({ width: 1280, height: 720 });
  // Sa page perso, puis le parcours (lien de l'annonce).
  await viewer.goto('/p/lea-annonce');
  await expect(viewer.getByRole('region', { name: 'PROCHAINE SORTIE' })).toContainText('Café au sommet');
  await viewer
    .getByRole('region', { name: 'PROCHAINE SORTIE' })
    .getByRole('link', { name: /Boucle e2e/ })
    .click();
  await expect(viewer.getByRole('region', { name: 'SORTIE PRÉVUE SUR CE PARCOURS' })).toContainText(/demain à 09\s?h\s?00/);

  // Le téléphone (personne principale) annonce aussi, mais ne peut pas supprimer l'annonce de Léa.
  const people = (await (await request.get('/api/admin/athletes', { headers: admin })).json()).athletes as { id: string; name: string }[];
  const leaId = people.find((a) => a.name === 'Léa Annonce')!.id;
  const startsAt = Date.now() + 3 * 86_400_000;
  const mine = await request.post('/api/device/announcements', { headers: DEVICE, data: { routeId, startsAt, notify: false, athleteId: leaId } });
  expect(mine.status()).toBe(201);
  const mineBody = await mine.json();
  expect(mineBody.announcement.athleteId).toBe('main');
  const all = (await (await request.get('/api/admin/announcements', { headers: admin })).json()).announcements as { id: string; athleteName: string }[];
  const lea = all.find((a) => a.athleteName === 'Léa Annonce')!;
  expect((await request.delete(`/api/device/announcements/${lea.id}`, { headers: DEVICE })).status()).toBe(404);
  expect((await request.delete(`/api/device/announcements/${mineBody.announcement.id}`, { headers: DEVICE })).status()).toBe(200);

  // Suppression dans l'admin : l'annonce disparaît du site.
  await row.getByRole('button', { name: /Supprimer l'annonce \(demain/ }).click();
  await expect(panel.locator('.ok-box')).toContainText('Annonce supprimée.');
  await expect(row).toHaveCount(0);
  await viewer.goto('/p/lea-annonce');
  await expect(viewer.getByRole('heading', { name: 'SORTIES ET REPLAYS' })).toBeVisible();
  await expect(viewer.getByRole('region', { name: 'PROCHAINE SORTIE' })).toHaveCount(0);
  await other.close();

  // Ménage : le parcours et la personne de test (les autres tests comptent les parcours).
  expect((await request.delete(`/api/admin/routes/${routeId}`, { headers: admin })).status()).toBe(200);
  expect((await request.delete(`/api/admin/athletes/${leaId}`, { headers: admin })).status()).toBe(200);
});
