import { expect, test, type Cookie, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { ADMIN_PASSWORD, adminLogin, demoGpx } from './helpers';

// Éditeur de parcours : profil au survol, montée repérée, export GPX, modification du tracé ;
// puis mode simulation du site. Parcours dédié, supprimé à la fin.
test.describe.serial('éditeur de parcours et simulation', () => {
  let routeId = '';
  let cookie = '';

  test.beforeAll(async ({ request, baseURL }) => {
    cookie = await adminLogin(request, baseURL!);
    const res = await request.post('/api/admin/routes', {
      headers: { Origin: baseURL!, Cookie: cookie },
      multipart: { name: 'Éditeur e2e', description: '', color: '#2ec4b6', file: { name: 'boucle.gpx', mimeType: 'application/gpx+xml', buffer: Buffer.from(demoGpx()) } },
    });
    expect(res.status()).toBe(201);
    routeId = (await res.json()).route.id;
  });

  test.afterAll(async ({ request, baseURL }) => {
    if (routeId) await request.delete(`/api/admin/routes/${routeId}`, { headers: { Origin: baseURL!, Cookie: cookie } });
  });

  // Session du navigateur gardée d'un test à l'autre : la connexion est limitée à 10 par minute.
  let session: Cookie[] = [];
  const openEditor = async (page: Page) => {
    if (session.length) {
      await page.context().addCookies(session);
    } else {
      await page.goto('/admin/');
      await page.locator('input[type=password]').fill(ADMIN_PASSWORD);
      await page.getByRole('button', { name: 'CONNEXION' }).click();
      await expect(page.locator('input[type=password]')).toHaveCount(0);
      session = await page.context().cookies();
    }
    await page.goto(`/admin/#/routes/${routeId}`);
    await expect(page.getByRole('heading', { name: 'Éditeur e2e' })).toBeVisible();
  };

  test('profil : km, altitude et pente sous la souris ; montée repérée sur le profil', async ({ page }) => {
    await openEditor(page);
    const profile = page.locator('.admin-profile canvas');
    await profile.scrollIntoViewIfNeeded();
    const box = (await profile.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.37, box.y + box.height / 2);
    const tip = page.locator('.profile-tip');
    await expect(tip).toBeVisible();
    await expect(tip).toHaveText(/^km 4,\d\d · \d+\sm · \+\d+,\d\s%$/);
    // L'infobulle reste entière dans le cadre, même au bord droit.
    await page.mouse.move(box.x + box.width - 2, box.y + box.height / 2);
    const tb = (await tip.boundingBox())!;
    expect(tb.x + tb.width).toBeLessThanOrEqual(box.x + box.width + 1);
    await page.mouse.move(box.x + box.width / 2, box.y - 40);
    await expect(tip).toBeHidden();

    // Montée proposée : VOIR la repère (début / fin) sous le profil.
    const climbs = page.locator('section', { has: page.getByRole('heading', { name: 'MONTÉES PROPOSÉES' }) });
    await climbs.getByRole('button', { name: 'VOIR' }).first().click();
    const caption = page.locator('.focus-caption');
    await expect(caption).toContainText(/début km [23],\d\d · fin km [56],\d\d/);
    await caption.getByRole('button', { name: 'Ne plus mettre en évidence' }).click();
    await expect(caption).toBeHidden();
  });

  test('profil : zoom étiré (molette, boutons, mini-profil, VOIR une montée)', async ({ page }) => {
    await openEditor(page);
    const profile = page.locator('.admin-profile canvas');
    const overview = page.locator('.profile-overview');
    const range = page.locator('.profile-range');
    await profile.scrollIntoViewIfNeeded();
    await expect(range).toHaveText(/^tout le parcours · \d+,\d\d km$/);
    const total = Number(await overview.getAttribute('data-span'));
    expect(total).toBeGreaterThan(5000);
    const span = async () => Number(await overview.getAttribute('data-span'));
    const start = async () => Number(await overview.getAttribute('data-start'));
    const box = (await profile.boundingBox())!;
    const tip = page.locator('.profile-tip');
    const kmUnder = async () => Number((/km (\d+,\d\d)/.exec((await tip.textContent()) ?? '')?.[1] ?? 'NaN').replace(',', '.'));

    // Molette : zoom autour du curseur, le km sous la souris ne bouge pas.
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
    const before = await kmUnder();
    await page.mouse.wheel(0, -400);
    await expect.poll(span).toBeLessThan(total * 0.6);
    await page.mouse.move(box.x + box.width * 0.6 + 1, box.y + box.height / 2);
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2);
    expect(Math.abs((await kmUnder()) - before)).toBeLessThan(0.05);
    await expect(range).toHaveText(/^km \d+,\d\d → \d+,\d\d$/);

    // Mini-profil : glisser le cadre déplace la portion affichée.
    const s0 = await start();
    const ob = (await overview.boundingBox())!;
    const fx = ob.x + ob.width * ((s0 + (await span()) / 2) / total);
    await page.mouse.move(fx, ob.y + ob.height / 2);
    await page.mouse.down();
    await page.mouse.move(fx - ob.width * 0.2, ob.y + ob.height / 2, { steps: 4 });
    await page.mouse.up();
    await expect.poll(start).toBeLessThan(s0 - total * 0.1);

    // Boutons : + resserre, TOUT revient au parcours entier.
    const s1 = await span();
    await page.getByRole('button', { name: 'Zoomer le profil', exact: true }).click();
    await expect.poll(span).toBeLessThan(s1 * 0.6);
    await page.getByRole('button', { name: 'TOUT' }).click();
    await expect.poll(span).toBe(total);
    await expect(range).toHaveText(/^tout le parcours/);

    // Clavier sur le profil : + zoome, 0 revient au tout.
    await profile.focus();
    await page.keyboard.press('+');
    await expect.poll(span).toBeLessThan(total * 0.6);
    await page.keyboard.press('0');
    await expect.poll(span).toBe(total);

    // VOIR une montée : le profil s'étire dessus (avec une marge).
    const climbs = page.locator('section', { has: page.getByRole('heading', { name: 'MONTÉES PROPOSÉES' }) });
    await climbs.getByRole('button', { name: 'VOIR' }).first().click();
    const caption = (await page.locator('.focus-caption').textContent()) ?? '';
    const [, a, b] = /début km (\d+,\d\d) · fin km (\d+,\d\d)/.exec(caption)!;
    const startM = Number(a.replace(',', '.')) * 1000;
    const endM = Number(b.replace(',', '.')) * 1000;
    await expect.poll(span).toBeLessThan(total * 0.6);
    expect(await start()).toBeLessThanOrEqual(startM);
    expect((await start()) + (await span())).toBeGreaterThanOrEqual(endM);
  });

  test('DÉTECTER : découpage automatique en plats, grosse montée, descente ; réglages ; enregistrement', async ({ page, request, baseURL }) => {
    await openEditor(page);
    await page.getByRole('button', { name: 'DÉTECTER' }).first().click();
    const panel = page.locator('.auto-seg');
    await expect(panel).toBeVisible();
    // Boucle e2e : 3 km de plat, 3 km à 7 % (210 m), 3 km de descente, 3 km de plat.
    await expect(panel).toHaveAttribute('data-count', '4');
    await expect(panel.getByRole('heading')).toHaveText('DÉCOUPAGE AUTOMATIQUE · 4 SEGMENTS');
    const names = panel.locator('.auto-list strong');
    await expect(names).toHaveText([/^Plat 1 \(km 0,0\)$/, /^Grosse montée 1 \(km [23],\d\)$/, /^Descente 1 \(km [56],\d\)$/, /^Plat 2 \(km [89],\d\)$/]);
    // Types à garder : sans les plats, il reste 2 segments.
    const plats = panel.getByRole('button', { name: /^Plat · 2$/ });
    await plats.click();
    await expect(plats).toHaveAttribute('aria-pressed', 'false');
    await expect(panel).toHaveAttribute('data-count', '2');
    await plats.click();
    await expect(panel).toHaveAttribute('data-count', '4');
    // Réglage : avec un seuil de 300 m, la montée de 210 m n'est plus une grosse montée.
    const big = panel.getByLabel('Grosse montée dès (m de D+)');
    await big.fill('300');
    await expect(panel.getByRole('button', { name: /^Grosse montée · 0$/ })).toBeVisible();
    await expect(panel.getByRole('button', { name: /^Montée · 1$/ })).toBeVisible();
    await big.fill('100');
    await expect(panel.getByRole('button', { name: /^Grosse montée · 1$/ })).toBeVisible();
    // VOIR une ligne : le profil s'étire dessus.
    await panel.getByRole('button', { name: 'VOIR' }).nth(1).click();
    await expect.poll(async () => Number(await page.locator('.profile-overview').getAttribute('data-span'))).toBeLessThan(6000);
    // Tri de l'aperçu : par D+ (le plus grand d'abord), puis inversé.
    const previewSort = panel.getByLabel('Trier les segments par');
    await previewSort.selectOption('gain');
    await expect(names.first()).toHaveText(/^Grosse montée 1/);
    await panel.getByRole('button', { name: /^Ordre décroissant/ }).click();
    await expect(names.last()).toHaveText(/^Grosse montée 1/);
    await previewSort.selectOption('km');
    await expect(names.first()).toHaveText(/^Plat 1/);
    await panel.getByRole('button', { name: 'ENREGISTRER LE DÉCOUPAGE' }).click();
    await expect(page.locator('.ok-box')).toHaveText('Découpage enregistré : 4 segments.');
    await expect(panel).toBeHidden();
    await expect(page.getByRole('heading', { name: 'SEGMENTS (4)' })).toBeVisible();
    const pub = await (await request.get('/api/routes/editeur-e2e')).json();
    // Enregistré dans l'ordre du parcours, quel que soit le tri affiché.
    expect(pub.segments.map((x: { kind: string }) => x.kind)).toEqual(['plat', 'grosse_montee', 'descente', 'plat']);

    // Liste de l'éditeur : tri par pente moyenne (la plus raide d'abord), retenu après rechargement.
    const segNames = page.locator('.seg-list input[aria-label="Nom du segment"]');
    const editorSort = page.locator('section', { has: page.getByRole('heading', { name: 'SEGMENTS (4)' }) }).getByLabel('Trier les segments par');
    await editorSort.selectOption('avg');
    await expect(segNames.first()).toHaveValue(/^Grosse montée 1/);
    await expect(segNames.last()).toHaveValue(/^Descente 1/);
    await page.reload();
    await expect(editorSort).toHaveValue('avg');
    await expect(segNames.first()).toHaveValue(/^Grosse montée 1/);

    // Page publique du parcours : tri par pente max, avec les km de chaque segment.
    await page.goto('/routes/editeur-e2e');
    const pubSort = page.getByLabel('Trier les segments par');
    await pubSort.selectOption('max');
    const pubRows = page.locator('.seg-list .list-item');
    await expect(pubRows.first()).toContainText(/Grosse montée 1 .*· Grosse montée/);
    await expect(pubRows.first()).toContainText(/km [23],\d → [56],\d/);
    // Remise à zéro pour les tests suivants.
    const clear = await request.put(`/api/admin/routes/${routeId}/segments`, { data: { segments: [] }, headers: { Origin: baseURL!, Cookie: cookie } });
    expect(clear.status()).toBe(200);
  });

  test('connecté à l’admin : « (ADMIN) » à côté de QUE DES WATTS', async ({ page }) => {
    await openEditor(page);
    // L'admin a aussi son bouton SON (sons d'interface).
    await expect(page.locator('.admin-nav').getByRole('button', { name: /^SON (ON|OFF)$/ })).toBeVisible();
    await page.goto('/niveaux');
    await expect(page.locator('.topbar .admin-tag')).toHaveText('(ADMIN)');
  });

  test('côtes autour du parcours : surlignées sur la carte, cliquables, avec leurs statistiques', async ({ page, baseURL }) => {
    // Session admin déjà ouverte (la connexion est limitée à 10 essais par minute).
    const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
    await page.context().addCookies([{ name, value, url: baseURL! }]);
    await page.goto(`/admin/#/routes/${routeId}`);
    await expect(page.getByRole('heading', { name: 'Éditeur e2e' })).toBeVisible();
    await page.getByRole('button', { name: 'CÔTES' }).click();
    const panel = page.locator('.climbs-panel');
    // Faux terrain (e2e/server.mjs) : la D 99 franchit la colline de Mont-Test, une côte par versant.
    // Plus la montée du parcours lui-même (altitudes du GPX), qui n'emprunte aucune des deux.
    await expect(panel.getByRole('heading', { name: 'CÔTES AUTOUR DU PARCOURS · 3' })).toBeVisible({ timeout: 20_000 });
    const items = panel.locator('.climb-item');
    await expect(items).toHaveCount(3);
    const map = page.locator('.admin-map .map');
    const card = page.locator('.climb-card');
    await expect(map).toHaveAttribute('data-climbs', '3');
    // Petites flèches dans le sens de la montée, le long des côtes.
    await expect.poll(async () => Number(await map.getAttribute('data-climb-arrows'))).toBeGreaterThan(1);
    const routeItem = items.filter({ hasText: 'Montée du tracé (km' });
    await expect(routeItem).toContainText(/tracé \(GPX\), km \d+,\d → \d+,\d/);
    await routeItem.click();
    await expect(card.getByRole('heading', { name: /^Montée du tracé \(km/ })).toBeVisible();
    await expect(card).toContainText(/Relief\s*altitudes du tracé \(GPX\)/);
    await expect(card).toContainText('Aucune côte trouvée autour ne lui correspond');
    await expect(card).toContainText(/Parcours\s*montée par le parcours, du km/);
    await panel.getByLabel(/Montées du tracé lui-même/).uncheck();
    await expect(panel.getByRole('heading', { name: 'CÔTES AUTOUR DU PARCOURS · 2' })).toBeVisible();
    await expect(items).toHaveCount(2);
    await expect(card).toBeHidden();
    await expect(items.nth(0)).toContainText(/Côte de Mont-Test \(versant (est|ouest)\)/);
    await expect(items.nth(0)).toContainText(/D\+ 1\d\d\sm/);
    await expect(map).toHaveAttribute('data-climbs', '2');
    await expect(panel).toContainText('© contributeurs OpenStreetMap');

    // Clic dans la liste : la carte se cadre sur la côte et sa fiche s'affiche sous la carte.
    await items.filter({ hasText: 'versant ouest' }).click();
    await expect(card.getByRole('heading', { name: 'Côte de Mont-Test (versant ouest)' })).toBeVisible();
    await expect(card).toContainText('D 99 · Route du Mont');
    await expect(card).toContainText(/Pente moyenne\s*\+\d+,\d\s%/);
    // Altitudes du relief IGN (colline de 160 m ; les tuiles Terrarium n'en donnent que 60).
    await expect(card).toContainText(/Altitude\s*3\d\d\sm → 4[56]\d\sm/);
    await expect(card).toContainText(/Relief\s*IGN/);
    await expect(card).toContainText('Pente max (sur 100 m)');
    await expect(card).toContainText(/Cotation\s*(4e|3e) catégorie/);
    await expect(card).toContainText(/Versant\s*ouest/);
    await expect(card).toContainText(/Parcours\s*à \d/);
    await expect(card.locator('svg.climb-profile polygon').first()).toBeVisible();
    // Survol du profil : pente exacte de la tranche sous la souris, distance depuis le pied, altitude.
    const prof = card.locator('.climb-profile-box');
    await expect(prof).toContainText('Survolez le profil');
    const pb = (await prof.boundingBox())!;
    await prof.hover({ position: { x: pb.width * 0.6, y: pb.height - 20 } });
    const tip = card.locator('.climb-profile-tip');
    await expect(tip).toHaveText(/^\+\d+,\d\s% · [\d,]+\s(m|km) du pied · \d+\sm$/);
    await prof.focus();
    await page.keyboard.press('End');
    await expect(tip).toHaveText(/ · 1,9\skm du pied · 4[56]\d\sm$/);
    await page.keyboard.press('Escape');
    await expect(prof).toContainText('Survolez le profil');
    await expect(page.locator('.leaflet-tooltip', { hasText: /^PIED 3\d\d\sm$/ })).toBeVisible();
    await expect(page.locator('.leaflet-tooltip', { hasText: /^SOMMET 4\d\d\sm$/ })).toBeVisible();
    await card.getByRole('button', { name: 'Fermer la fiche de la côte' }).click();
    await expect(card).toBeHidden();

    // Clic sur la carte, sur l'autre côte : la D 99 file vers l'est depuis le sommet, à la hauteur des repères.
    // (La carte est cadrée sur le versant ouest : le versant est commence au repère SOMMET.)
    await items.filter({ hasText: 'versant ouest' }).click();
    await expect(card.getByRole('heading', { name: 'Côte de Mont-Test (versant ouest)' })).toBeVisible();
    await page.waitForTimeout(800); // fin du cadrage animé
    const ends = page.locator('.admin-map path.climb-end');
    await expect(ends).toHaveCount(2);
    const [foot, top] = await ends.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })));
    expect(Math.abs(foot.y - top.y)).toBeLessThan(3);
    expect(top.x).toBeGreaterThan(foot.x);
    await page.mouse.move(top.x + 50, top.y);
    await expect(page.locator('.leaflet-tooltip', { hasText: 'Côte de Mont-Test (versant est) · 1,9' })).toBeVisible();
    await page.mouse.click(top.x + 50, top.y);
    await expect(card.getByRole('heading', { name: 'Côte de Mont-Test (versant est)' })).toBeVisible();
    await expect(items.filter({ hasText: 'versant est' })).toHaveAttribute('aria-pressed', 'true');
    // Un clic à côté des côtes ne change rien.
    await page.mouse.click(top.x + 50, top.y + 60);
    await expect(card.getByRole('heading', { name: 'Côte de Mont-Test (versant est)' })).toBeVisible();

    // Filtres : D+ minimum trop haut, plus rien sur la carte ni dans la liste ; FERMER efface tout.
    await panel.getByLabel('D+ minimum').selectOption('300');
    await expect(panel).toContainText('Aucune côte avec ces filtres.');
    await expect(map).toHaveAttribute('data-climbs', '0');
    await expect(card).toBeHidden();
    await panel.getByLabel('D+ minimum').selectOption('40');
    await expect(map).toHaveAttribute('data-climbs', '2');
    await panel.getByRole('button', { name: 'FERMER' }).click();
    await expect(map).toHaveAttribute('data-climbs', '0');
    // Réouverture : résultat gardé en mémoire, sans nouvelle recherche (montées du tracé de nouveau affichées).
    await page.getByRole('button', { name: 'CÔTES' }).click();
    await expect(items).toHaveCount(3);

    // Enregistrement : retrouvé après rechargement de la page, sans recherche ; puis supprimé.
    await panel.getByRole('button', { name: 'ENREGISTRER CES CÔTES' }).click();
    await expect(panel.locator('.ok-box')).toContainText('Côtes enregistrées le');
    await expect(panel.locator('.ok-box')).toContainText('jamais par les visiteurs');
    await page.reload();
    await page.getByRole('button', { name: 'CÔTES' }).click();
    await expect(panel.locator('.ok-box')).toContainText('Côtes enregistrées le');
    await expect(items).toHaveCount(3);
    await expect(map).toHaveAttribute('data-climbs', '3');
    await items.filter({ hasText: 'versant ouest' }).click();
    await expect(card).toContainText(/Relief\s*IGN/);
    await panel.getByRole('button', { name: 'SUPPRIMER L’ENREGISTREMENT' }).click();
    await expect(panel.getByRole('button', { name: 'ENREGISTRER CES CÔTES' })).toBeVisible();
    await expect(items).toHaveCount(3);
  });

  test('modifier le tracé : les côtes restent sur la carte, fiche, prolonger l’arrivée par une côte', async ({ page, baseURL }) => {
    const [name, value] = [cookie.slice(0, cookie.indexOf('=')), cookie.slice(cookie.indexOf('=') + 1)];
    await page.context().addCookies([{ name, value, url: baseURL! }]);
    await page.goto(`/admin/#/routes/${routeId}`);
    await expect(page.getByRole('heading', { name: 'Éditeur e2e' })).toBeVisible();
    // Sans recherche ni enregistrement : recherche à la demande depuis l'éditeur de tracé.
    await page.getByRole('button', { name: 'MODIFIER LE TRACÉ' }).click();
    await expect(page.getByRole('heading', { name: 'TRACÉ · Éditeur e2e' })).toBeVisible();
    const map = page.locator('.admin-map .map');
    await page.getByRole('button', { name: 'CHERCHER LES CÔTES AUTOUR' }).click();
    await expect(page.getByText('Côtes autour du parcours sur la carte · 2')).toBeVisible({ timeout: 20_000 });
    await expect(map).toHaveAttribute('data-climbs', '2');
    await page.getByLabel(/Côtes autour du parcours sur la carte/).uncheck();
    await expect(map).toHaveAttribute('data-climbs', '0');
    await page.getByLabel(/Côtes autour du parcours sur la carte/).check();
    await expect(map).toHaveAttribute('data-climbs', '2');
    await page.getByRole('button', { name: '◀ QUITTER' }).click();

    // Côte choisie dans le panneau CÔTES : toujours visible et choisie dans l'éditeur de tracé.
    await page.getByRole('button', { name: 'CÔTES' }).click();
    const panel = page.locator('.climbs-panel');
    await panel.locator('.climb-item', { hasText: 'Côte de Mont-Test (versant ouest)' }).click();
    await page.getByRole('button', { name: 'MODIFIER LE TRACÉ' }).click();
    await expect(map).toHaveAttribute('data-climbs', '2');
    const card = page.locator('.climb-card');
    await expect(card.getByRole('heading', { name: 'Côte de Mont-Test (versant ouest)' })).toBeVisible();
    await expect(page.locator('.admin-map path.climb-end')).toHaveCount(2);
    await expect(card).toContainText('REDESSINER CETTE PORTION');
    // Prolonger l'arrivée par la côte : le tracé gagne la liaison jusqu'au pied puis la côte (1,9 km).
    const summary = page.locator('p.muted', { hasText: 'Avant :' });
    const before = await summary.textContent();
    await page.getByRole('button', { name: 'PROLONGER L\'ARRIVÉE', exact: true }).click();
    await card.getByRole('button', { name: 'PROLONGER L’ARRIVÉE PAR CETTE CÔTE' }).click();
    await expect(summary).not.toHaveText(before!);
    await expect(page.getByRole('button', { name: 'ENREGISTRER LE TRACÉ' })).toBeEnabled();
    await page.getByRole('button', { name: 'ANNULER', exact: true }).click();
    await expect(summary).toHaveText(before!);
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: '◀ QUITTER' }).click();
    await expect(page.getByRole('heading', { name: 'Éditeur e2e' })).toBeVisible();
  });

  test('météo du départ : notes des 7 prochains jours, meilleurs départs, détail le long du parcours', async ({ page }) => {
    await openEditor(page);
    await page.getByRole('button', { name: 'MÉTÉO', exact: true }).click();
    const panel = page.locator('.forecast-panel');
    await expect(panel.getByRole('heading', { name: 'MÉTÉO DU DÉPART · 7 PROCHAINS JOURS' })).toBeVisible();
    await expect(panel.locator('.fc-cell')).toHaveCount(168);
    // Le faux service : beau temps les 24 premières heures, pluie et fort vent ensuite.
    const best = panel.locator('.fc-best');
    await expect(best).toHaveCount(3);
    await expect(best.first()).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.locator('.fc-verdict')).toContainText(/Conditions (excellentes|bonnes)/);
    await expect(panel.locator('.fc-detail h4')).toContainText(/^DÉPART .+ · ARRIVÉE VERS /);
    await expect(panel.getByText('sec', { exact: true }).first()).toBeVisible();

    // Une heure bien au milieu de la journée pluvieuse (sortie entière sous la pluie).
    const bad = panel.locator('.fc-cell.fc-s1').nth(5);
    await expect(bad).toBeVisible();
    await bad.click();
    await expect(bad).toHaveAttribute('aria-pressed', 'true');
    await expect(panel.locator('.fc-verdict')).toContainText(/Conditions (difficiles|mauvaises) : \d+ \/ 100 en moyenne sur la sortie/);
    // Moyennes sur la sortie, puis extrêmes ; note de chaque passage.
    await expect(panel.locator('.fc-detail dl')).toContainText('60 km/h en moyenne');
    await expect(panel.locator('.fc-detail dl')).toContainText('9 °C en moyenne');
    await expect(panel.locator('.fc-table .fc-mini').first()).toBeVisible();
    await expect(panel.locator('.fc-detail')).toContainText('mm en route');
    await expect(panel.locator('.fc-detail')).toContainText('rafales 60');
    await expect(panel.locator('.fc-detail dl')).toContainText(/Nuit(tout de jour|tout de nuit|\d+ % du parcours de nuit)/);

    const duration = panel.locator('.fc-duration strong');
    const before = await duration.textContent();
    await panel.getByLabel('Vitesse moyenne (pauses comprises)').selectOption('15');
    await expect(duration).not.toHaveText(before!);
    await panel.getByRole('button', { name: 'FERMER' }).click();
    await expect(panel).toHaveCount(0);
  });

  test('modifier le tracé : sélection au carré (supprimer et relier), clic droit sur une poignée', async ({ page }) => {
    await openEditor(page);
    await page.getByRole('button', { name: 'MODIFIER LE TRACÉ' }).click();
    await expect(page.getByRole('heading', { name: 'TRACÉ · Éditeur e2e' })).toBeVisible();
    const stats = page.locator('p.muted', { hasText: 'maintenant' });
    await expect(stats).toContainText('480 points');
    const before = (await stats.textContent())!;
    await page.locator('.admin-map').scrollIntoViewIfNeeded();
    const hb = (await page.locator('.track-handle:not(.ghost)').nth(4).boundingBox())!;
    const cx = hb.x + hb.width / 2;
    const cy = hb.y + hb.height / 2;

    // Un carré autour d'une poignée : les points dedans, supprimés par Suppr, puis annulé.
    await page.getByRole('button', { name: 'SÉLECTION AU CARRÉ' }).click();
    await expect(page.locator('.track-handle')).toHaveCount(0);
    await page.mouse.move(cx - 30, cy - 30);
    await page.mouse.down();
    await page.mouse.move(cx + 30, cy + 30, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByRole('heading', { name: /^SÉLECTION AU CARRÉ · \d+ POINTS?$/ })).toBeVisible();
    await expect(page.locator('section', { hasText: 'portion' }).last()).toContainText(/1 portion du tracé dans le carré \(en rose\) : km \d+,\d\d → \d+,\d\d/);
    await page.keyboard.press('Delete');
    await expect(page.locator('.ok-box')).toContainText(/\d+ points supprimés, 1 trou relié en ligne droite/);
    await expect(stats).not.toHaveText(before);
    await expect(page.getByRole('heading', { name: 'SÉLECTION AU CARRÉ' })).toBeVisible();
    await page.getByRole('button', { name: 'ANNULER', exact: true }).click();
    await expect(stats).toHaveText(before);

    // Clic droit sur une poignée : supprimée, le tracé va droit entre ses voisines.
    await page.getByRole('button', { name: 'TERMINER' }).click();
    await page.locator('.track-handle:not(.ghost)').nth(5).click({ button: 'right' });
    await expect(page.locator('.ok-box')).toContainText('Point supprimé');
    await expect(stats).not.toHaveText(before);

    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: '◀ QUITTER' }).click();
    await expect(page.getByRole('heading', { name: 'Éditeur e2e' })).toBeVisible();
  });

  test('export GPX du parcours', async ({ page }) => {
    await openEditor(page);
    const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'EXPORTER EN GPX' }).click()]);
    expect(download.suggestedFilename()).toBe('editeur-e2e.gpx');
    const xml = readFileSync((await download.path())!, 'utf8');
    expect(xml).toContain('<trk><name>Éditeur e2e</name>');
    expect(xml.match(/<trkpt /g)?.length).toBe(480);
  });

  test('modifier le tracé : garder une portion, annuler / rétablir, déplacer un point, enregistrer', async ({ page }) => {
    await openEditor(page);
    await page.getByRole('button', { name: 'MODIFIER LE TRACÉ' }).click();
    await expect(page.getByRole('heading', { name: 'TRACÉ · Éditeur e2e' })).toBeVisible();
    const profile = page.locator('.admin-profile canvas');
    await profile.scrollIntoViewIfNeeded();
    const box = (await profile.boundingBox())!;
    await page.mouse.move(box.x + 3, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 5 });
    await page.mouse.up();
    await expect(page.getByRole('heading', { name: /^PORTION · km 0,\d\d → [56],\d\d$/ })).toBeVisible();
    await page.getByRole('button', { name: 'GARDER SEULEMENT CETTE PORTION' }).click();
    const stats = page.locator('p.muted', { hasText: 'maintenant' });
    await expect(stats).toContainText(/maintenant : [56],\d\skm/);
    await page.getByRole('button', { name: 'ANNULER', exact: true }).click();
    await expect(stats).toContainText(/maintenant : 12,0\skm/);
    await page.keyboard.press('Control+y');
    await expect(stats).toContainText(/maintenant : [56],\d\skm/);

    // Une poignée tirée de 60 px : le tracé s'allonge.
    const before = (await stats.textContent())!;
    await page.locator('.admin-map').scrollIntoViewIfNeeded();
    const handle = page.locator('.track-handle:not(.ghost)').nth(3);
    const hb = (await handle.boundingBox())!;
    await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
    await page.mouse.down();
    await page.mouse.move(hb.x + 60, hb.y + 60, { steps: 6 });
    await page.mouse.up();
    await expect(stats).not.toHaveText(before);

    // La distance affichée avant l'enregistrement est celle du parcours enregistré.
    const shown = /maintenant : (\d+,\d)/.exec((await stats.textContent())!)![1];
    page.once('dialog', (d) => void d.accept());
    await page.getByRole('button', { name: 'ENREGISTRER LE TRACÉ' }).click();
    // Retour à l'éditeur ; l'altitude des points déplacés n'a pas pu être demandée (pas d'Internet en test).
    await expect(page.locator('.ok-box')).toContainText('Tracé enregistré.');
    await expect(page.locator('.ok-box')).toContainText('interpolée');
    await expect(page.locator('p.muted').first()).toContainText(new RegExp(`^${shown}\\skm`));
  });

  test('mode simulation : direct simulé en temps accéléré jusqu’à l’arrivée', async ({ page }) => {
    await page.goto('/routes/editeur-e2e');
    // Visiteur sans compte : seulement l'aperçu local, sans bouton de diffusion.
    await expect(page.getByRole('button', { name: '▶ SIMULER EN DIRECT POUR TOUS' })).toHaveCount(0);
    await page.getByRole('link', { name: '▶ APERÇU LOCAL' }).click();
    await expect(page).toHaveURL(/\/simulation\/editeur-e2e$/);
    await expect(page.locator('.chip', { hasText: 'APERÇU LOCAL' })).toBeVisible();
    await expect(page.locator('[data-hud=speed]')).toBeVisible();
    await expect(page.getByRole('heading', { name: 'APERÇU LOCAL' })).toBeVisible();
    await expect(page.getByRole('button', { name: /DIFFUSER À TOUS/ })).toHaveCount(0);
    // Aperçu local : flux de vent réels autour du parcours.
    await expect.poll(async () => Number(await page.locator('.wind-layer').getAttribute('data-particles'))).toBeGreaterThan(100);
    await page.getByLabel('Vitesse de lecture').selectOption('300');
    await expect(page.getByRole('heading', { name: /^RÉCAP/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole('button', { name: 'REJOUER UNE SIMULATION' })).toBeVisible();
  });

  test('récap d’une simulation : tableau des segments triable (temps, vitesse, ordre)', async ({ page, request, baseURL }) => {
    // Trois segments sur le tracé actuel (raccourci par le test précédent de l'éditeur).
    const total = (await (await request.get('/api/routes/editeur-e2e')).json()).route.distanceM as number;
    const third = Math.floor(total / 3);
    const segments = [0, 1, 2].map((k) => ({ name: `Tiers ${k + 1}`, kind: 'plat', startM: k * third, endM: k === 2 ? total : (k + 1) * third }));
    const put = await request.put(`/api/admin/routes/${routeId}/segments`, { data: { segments }, headers: { Origin: baseURL!, Cookie: cookie } });
    expect(put.status()).toBe(200);
    await page.goto('/simulation/editeur-e2e');
    await page.getByLabel('Vitesse de lecture').selectOption('300');
    await expect(page.getByRole('heading', { name: /^RÉCAP/ })).toBeVisible({ timeout: 30_000 });
    const table = page.locator('table.scores', { has: page.getByRole('button', { name: /^TEMPS/ }) });
    const firstCol = table.locator('tbody tr td:first-child');
    await expect(firstCol).toHaveText(['Tiers 1', 'Tiers 2', 'Tiers 3']);
    const seconds = async () =>
      (await table.locator('tbody tr td:nth-child(2)').allTextContents()).map((t) => t.split(':').reduce((acc, v) => acc * 60 + Number(v), 0));
    await table.getByRole('button', { name: /^TEMPS/ }).click();
    await expect(table.locator('th', { hasText: 'TEMPS' })).toHaveAttribute('aria-sort', 'ascending');
    const asc = await seconds();
    expect(asc).toEqual([...asc].sort((a, b) => a - b));
    await table.getByRole('button', { name: /^TEMPS/ }).click();
    await expect(table.locator('th', { hasText: 'TEMPS' })).toHaveAttribute('aria-sort', 'descending');
    const desc = await seconds();
    expect(desc).toEqual([...desc].sort((a, b) => b - a));
    await table.getByRole('button', { name: /^SEGMENT/ }).click();
    await expect(firstCol).toHaveText(['Tiers 1', 'Tiers 2', 'Tiers 3']);
    await request.put(`/api/admin/routes/${routeId}/segments`, { data: { segments: [] }, headers: { Origin: baseURL!, Cookie: cookie } });
  });

  test('simulation : seules les montées sont annoncées, tuile « prochaine montée »', async ({ page, request, baseURL }) => {
    const total = (await (await request.get('/api/routes/editeur-e2e')).json()).route.distanceM as number;
    const third = Math.floor(total / 3);
    const segments = [
      { name: 'Le plat du départ', kind: 'plat', startM: 0, endM: third },
      { name: 'La grosse du milieu', kind: 'grosse_montee', startM: third, endM: 2 * third },
      { name: 'La descente finale', kind: 'descente', startM: 2 * third, endM: total },
    ];
    const headers = { Origin: baseURL!, Cookie: cookie };
    expect((await request.put(`/api/admin/routes/${routeId}/segments`, { data: { segments }, headers })).status()).toBe(200);
    // Toutes les annonces affichées, même celles qui disparaissent vite.
    await page.addInitScript(() => {
      const seen: string[] = ((window as any).__toasts = []);
      new MutationObserver((list) => {
        for (const m of list) for (const n of m.addedNodes) if (n instanceof HTMLElement && n.classList.contains('toast')) seen.push(n.className + '|' + n.textContent);
      }).observe(document, { childList: true, subtree: true });
    });
    await page.goto('/simulation/editeur-e2e');
    const tile = page.locator('[data-hud="next-climb"]');
    await expect(tile.locator('.lbl')).toHaveText('PROCHAINE MONTÉE');
    await expect(tile.locator('.val')).toHaveText('La grosse du milieu');
    await expect(tile.locator('.sub').first()).toContainText(/Grosse montée · (dans|au pied)/);
    await page.getByLabel('Vitesse de lecture').selectOption('300');
    await expect(page.getByRole('heading', { name: /^RÉCAP/ })).toBeVisible({ timeout: 30_000 });
    const toasts: string[] = await page.evaluate(() => (window as any).__toasts);
    expect(toasts.some((t) => t.startsWith('toast big|') && t.includes('GROSSE MONTÉE : La grosse du milieu'))).toBe(true);
    expect(toasts.some((t) => /La grosse du milieu bouclé en \d/.test(t))).toBe(true);
    // Plats et descentes passent sans bruit.
    expect(toasts.filter((t) => /Le plat du départ|La descente finale/.test(t))).toEqual([]);
    expect((await request.put(`/api/admin/routes/${routeId}/segments`, { data: { segments: [] }, headers })).status()).toBe(200);
  });

  test('simulation diffusée : lancée depuis l’admin, vue par un autre navigateur sans compte', async ({ page, browser, request, baseURL }) => {
    await openEditor(page);
    const panel = page.locator('section', { has: page.getByRole('heading', { name: 'SIMULER EN DIRECT' }) });
    await panel.scrollIntoViewIfNeeded();
    await panel.getByLabel('Accélération du temps').selectOption('60');
    page.once('dialog', (d) => void d.accept());
    await panel.getByRole('button', { name: 'LANCER LA SIMULATION' }).click();
    await expect(panel.locator('.chip', { hasText: 'SIMULATION ×60' })).toBeVisible();

    // Un autre « PC » : nouveau navigateur, ni cookie ni lien d'invitation.
    const other = await browser.newContext();
    const viewer = await other.newPage();
    await viewer.goto('/');
    await expect(viewer.locator('.live-head .chip', { hasText: 'SIMULATION ×60' })).toBeVisible();
    await expect(viewer.locator('[data-hud=age] .lbl')).toHaveText('HEURE SIMULÉE');
    const dist = viewer.locator('[data-hud=distance] .val');
    await expect(dist).not.toHaveText(/—/);
    const first = await dist.textContent();
    await expect(dist).not.toHaveText(first!, { timeout: 15_000 });
    // Les flux de vent réels tournent aussi pendant une simulation.
    await expect.poll(async () => Number(await viewer.locator('.wind-layer').getAttribute('data-particles'))).toBeGreaterThan(100);
    await expect(viewer.getByRole('button', { name: 'Flux de vent' })).toHaveAttribute('title', /prévisions Open-Meteo/);
    await other.close();

    // Arrêt depuis l'admin, puis suppression du replay pour laisser le site au repos.
    page.once('dialog', (d) => void d.accept());
    await panel.getByRole('button', { name: 'ARRÊTER LA SIMULATION' }).click();
    await expect(panel.getByRole('button', { name: 'LANCER LA SIMULATION' })).toBeVisible();
    const sessions = (await (await request.get('/api/admin/sessions', { headers: { Cookie: cookie } })).json()).sessions as { id: string; simFactor: number | null }[];
    for (const s of sessions.filter((x) => x.simFactor != null)) {
      expect((await request.delete(`/api/admin/sessions/${s.id}`, { headers: { Origin: baseURL!, Cookie: cookie } })).status()).toBe(200);
    }
    expect((await (await request.get('/api/state')).json()).mode).toBe('idle');
  });

  test('admin : diffuser depuis l’aperçu local ou la page du parcours', async ({ page, request, baseURL }) => {
    const cleanup = async () => {
      const live = (await (await request.get('/api/admin/live', { headers: { Cookie: cookie } })).json()).session;
      if (live) await request.post(`/api/admin/sessions/${live.id}/stop`, { headers: { Origin: baseURL!, Cookie: cookie } });
      const sessions = (await (await request.get('/api/admin/sessions', { headers: { Cookie: cookie } })).json()).sessions as { id: string; simFactor: number | null }[];
      for (const s of sessions.filter((x) => x.simFactor != null)) await request.delete(`/api/admin/sessions/${s.id}`, { headers: { Origin: baseURL!, Cookie: cookie } });
    };
    await openEditor(page); // connecte l'admin dans ce navigateur
    page.on('dialog', (d) => void d.accept());

    await page.goto('/simulation/editeur-e2e');
    await page.getByRole('button', { name: 'DIFFUSER À TOUS (×60)' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('.live-head .chip', { hasText: 'SIMULATION ×60' })).toBeVisible();
    await cleanup();

    await page.goto('/routes/editeur-e2e');
    await page.getByRole('button', { name: '▶ SIMULER EN DIRECT POUR TOUS' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('.live-head .chip', { hasText: 'SIMULATION ×60' })).toBeVisible();
    await cleanup();
    expect((await (await request.get('/api/state')).json()).mode).toBe('idle');
  });
});
