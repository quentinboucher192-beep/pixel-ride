import { expect, test, type Page } from '@playwright/test';
import { DEVICE, adminLogin, createRoute, ridePoints, sendPoints } from './helpers';

// Scénario complet d'un direct, dans l'ordre : prise de focus, HUD, carte, zoom,
// rembobinage, message, affichage mobile, fin du direct.
test.describe.serial('direct', () => {
  let routeId = '';
  let sessionId = '';
  let shareUrl = '';

  test.beforeAll(async ({ request, baseURL }) => {
    const cookie = await adminLogin(request, baseURL!);
    routeId = await createRoute(request, baseURL!, cookie);
  });

  /** Balise d'aperçu (Open Graph ou Twitter) telle que la voit un robot de messagerie. */
  const ogTag = (html: string, prop: string) => new RegExp(`<meta (?:property|name)="${prop}" content="([^"]*)"`).exec(html)?.[1] ?? null;
  const preview = async (request: import('@playwright/test').APIRequestContext, path: string) => {
    const r = await request.get(path, { headers: { 'User-Agent': 'WhatsApp/2.23 A' } });
    expect(r.status()).toBe(200);
    return r.text();
  };

  const openLive = async (page: Page) => {
    const url = new URL(shareUrl);
    await page.goto(url.pathname + url.search);
    await expect(page.locator('[data-hud=speed]')).toBeVisible();
  };

  test('hors direct : écran titre puis sélection du niveau', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'PRESS START' })).toBeVisible();
    // Le grimpeur de l'écran titre ne fait que monter : D+ grandit, D- reste à zéro.
    const scene = page.locator('.title-canvas');
    await expect(scene).toHaveAttribute('data-dplus', /\d+/);
    const d1 = Number(await scene.getAttribute('data-dplus'));
    await expect.poll(async () => Number(await scene.getAttribute('data-dplus'))).toBeGreaterThan(d1 + 50);
    await expect(scene).toHaveAttribute('data-dminus', '0');
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/niveaux$/);
    await expect(page.locator('.card')).toContainText('Boucle e2e');
    // Nombre de replays de chaque parcours (sorties, simulations).
    await expect(page.locator('.card', { hasText: 'Boucle e2e' }).locator('.card-replays')).toHaveText(/^(Aucun replay pour l’instant|▶ .*(sortie|simulation|replay).*)$/);
    // Visiteur sans compte : pas de mention (ADMIN).
    await expect(page.locator('.topbar .admin-tag')).toHaveCount(0);
  });

  test('aperçu des liens hors direct : balises du site et d’un parcours, image pixel-art', async ({ request }) => {
    const home = await preview(request, '/');
    expect(ogTag(home, 'og:title')).toBe('Que des watts');
    // Adresse absolue (en local, wrangler présente la requête sous l'hôte du domaine).
    expect(ogTag(home, 'og:image')).toMatch(/^https?:\/\/[^/]+\/og\/site\.png\?v=\d+$/);
    expect(ogTag(home, 'twitter:card')).toBe('summary_large_image');
    const route = await preview(request, '/routes/boucle-e2e');
    expect(route).toContain('<title>Boucle e2e — Que des watts</title>');
    expect(ogTag(route, 'og:description')).toMatch(/^Parcours de \d+,\d\s?km · D\+ \d+\s?m\./);
    const img = await request.get(new URL(ogTag(route, 'og:image')!).pathname + new URL(ogTag(route, 'og:image')!).search);
    expect(img.status()).toBe(200);
    expect(img.headers()['content-type']).toBe('image/png');
    const robots = await (await request.get('/robots.txt')).text();
    expect(robots).toContain('User-agent: WhatsApp');
  });

  test('musique : se met et se coupe en un clic, choix retenu', async ({ page }) => {
    // Compte les notes jouées (oscillateurs créés) pour vérifier que la musique tourne vraiment.
    await page.addInitScript(() => {
      const w = window as unknown as { __notes: number };
      w.__notes = 0;
      const orig = AudioContext.prototype.createOscillator;
      AudioContext.prototype.createOscillator = function (this: AudioContext) {
        w.__notes++;
        return orig.call(this);
      };
    });
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    const btn = page.locator('.music-btn');
    await expect(btn).toHaveText('MUSIQUE OFF');
    await btn.click();
    await expect(btn).toHaveText('MUSIQUE ON');
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(() => page.evaluate(() => (window as unknown as { __notes: number }).__notes)).toBeGreaterThan(8);
    expect(errors).toEqual([]);
    // Le clic sur MUSIQUE ne lance pas la partie.
    await expect(page).toHaveURL(/\/$/);
    await page.goto('/niveaux');
    await expect(page.locator('.topbar .music-btn')).toHaveText('MUSIQUE ON');
    await page.locator('.topbar .music-btn').click();
    await expect(page.locator('.topbar .music-btn')).toHaveText('MUSIQUE OFF');
  });

  test('sons d’interface : clic, bascule, validation, coupés par SON OFF', async ({ page }) => {
    // Relève chaque note jouée (fréquence arrondie) pour reconnaître les sons.
    await page.addInitScript(() => {
      const w = window as unknown as { __played: number[] };
      w.__played = [];
      const start = OscillatorNode.prototype.start;
      OscillatorNode.prototype.start = function (this: OscillatorNode, ...args: [number?]) {
        w.__played.push(Math.round(this.frequency.value));
        return start.apply(this, args);
      };
    });
    const played = () => page.evaluate(() => (window as unknown as { __played: number[] }).__played.slice());
    const n = (s: number) => Math.round(440 * Math.pow(2, s / 12));
    const after = async (action: () => Promise<void>) => {
      const before = (await played()).length;
      await action();
      await page.waitForTimeout(120);
      return (await played()).slice(before);
    };
    await page.goto('/');
    // Activés par défaut, avec un bouton SON sur l'écran titre.
    await expect(page.locator('.title-sound').getByRole('button', { name: 'SON ON' })).toHaveAttribute('aria-pressed', 'true');
    // PRESS START : la fanfare de départ seulement (pas de bip en plus).
    expect(await after(() => page.getByRole('button', { name: 'PRESS START' }).click())).toEqual([n(3), n(7), n(10)]);
    await expect(page).toHaveURL(/\/niveaux$/);
    const crt = page.locator('.topbar').getByRole('button', { name: 'CRT' });
    const wasOn = (await crt.getAttribute('aria-pressed')) === 'true';
    // Bascule : deux notes qui descendent quand on coupe, qui montent quand on remet.
    expect(await after(() => crt.click())).toEqual(wasOn ? [n(17), n(10)] : [n(10), n(17)]);
    expect(await after(() => crt.click())).toEqual(wasOn ? [n(10), n(17)] : [n(17), n(10)]);
    // Lien de menu : un bip, aussi au clavier (Entrée).
    expect(await after(() => page.locator('.topbar').getByRole('link', { name: 'NIVEAUX' }).click())).toEqual([n(15)]);
    await page.locator('.topbar').getByRole('link', { name: 'NIVEAUX' }).focus();
    expect(await after(() => page.keyboard.press('Enter'))).toEqual([n(15)]);
    // SON OFF : plus aucun son, et le choix est retenu.
    const son = page.locator('.topbar').getByRole('button', { name: /^SON / });
    expect(await after(() => son.click())).toEqual([]);
    await expect(son).toHaveText('SON OFF');
    expect(await after(() => crt.click())).toEqual([]);
    await page.reload();
    await expect(son).toHaveText('SON OFF');
    expect(await after(() => crt.click())).toEqual([]);
    // SON ON : confirmé par la bascule montante.
    expect(await after(() => son.click())).toEqual([n(10), n(17)]);
    await crt.click();
    // Ancien visiteur (sons coupés par défaut à l'époque) : les sons passent à activé une fois.
    await page.evaluate(() => localStorage.setItem('pixelride.prefs', JSON.stringify({ sound: false, crt: false })));
    await page.reload();
    await expect(son).toHaveText('SON ON');
  });

  test('prise de focus au début du direct et HUD rempli', async ({ page, request, browser }) => {
    await page.goto('/niveaux');
    const res = await request.post('/api/device/sessions', { headers: DEVICE, data: { routeId } });
    expect(res.status()).toBe(201);
    const body = await res.json();
    sessionId = body.session.id;
    shareUrl = body.shareUrl;
    await sendPoints(request, sessionId, await ridePoints(request, routeId, 0, 4000, Date.now() - 20 * 60_000));

    // Aperçu des liens : « EN DIRECT » pour tous, mais le parcours seulement avec le lien d'invitation.
    const anonHtml = await preview(request, '/');
    expect(ogTag(anonHtml, 'og:title')).toBe('EN DIRECT — Que des watts');
    expect(ogTag(anonHtml, 'og:image')).toMatch(/\/og\/site\.png\?b=live&(amp;)?v=\d+$/);
    expect(anonHtml).not.toContain('Boucle e2e');
    const share = new URL(shareUrl);
    const invited = await preview(request, share.pathname + share.search);
    expect(ogTag(invited, 'og:title')).toBe('EN DIRECT : Boucle e2e — Que des watts');
    expect(ogTag(invited, 'og:description')).toMatch(/roule en ce moment : Boucle e2e/);
    expect(ogTag(invited, 'og:image')).toMatch(/\/og\/route\/boucle-e2e\.png\?b=live&(amp;)?v=\d+-\d+$/);

    // Un visiteur sans invitation voit l'écran d'invitation (le direct est secret par défaut).
    const anon = await browser.newPage();
    await anon.goto('/niveaux');
    await expect(anon.getByText('UN LIVE EST EN COURS')).toBeVisible();
    await anon.close();

    // Avec le lien : le jeton est mémorisé, retiré de l'adresse, et le direct prend toute la page.
    await openLive(page);
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('.live-head')).toContainText('Boucle e2e');
    await expect(page.locator('[data-hud=speed] .val')).not.toHaveText(/—/);
    await expect(page.locator('[data-hud=kcal] .val')).toHaveText(/^~\d+\s?kcal$/);
    await expect(page.locator('[data-hud=distance] .val')).toHaveText(/4,0\s?km|3,9\s?km/);
    await expect(page.locator('[data-hud=checkpoint]')).toBeVisible();
    // Une autre page du site affiche aussi le direct.
    await page.goto('/routes/boucle-e2e');
    await expect(page.locator('[data-hud=speed]')).toBeVisible();
  });

  test('bascule vers la vraie carte et zoom', async ({ page }) => {
    await openLive(page);
    await page.keyboard.press('m');
    await expect(page.locator('.leaflet-container')).toBeVisible();
    const map = page.locator('.map[data-zoom]');
    await expect(map).toBeVisible();
    await page.waitForTimeout(500);
    const before = Number(await map.getAttribute('data-zoom'));
    await page.getByRole('button', { name: 'Zoomer', exact: true }).click();
    await expect.poll(async () => Number(await map.getAttribute('data-zoom'))).toBeGreaterThan(before);
    await page.getByRole('button', { name: 'VUE RÉTRO' }).click();
    await expect(page.locator('.stage canvas[role=img]')).toBeVisible();
    await page.keyboard.press('+');
    await page.keyboard.press('-');
  });

  test('flux de vent réels : animés, suivent le zoom, masquables (choix retenu)', async ({ page }) => {
    await openLive(page);
    // Météo de test : vent d'ouest à 22 km/h.
    await expect(page.locator('[data-hud=wind] .val')).toContainText('22');
    const layer = page.locator('.wind-layer');
    const particles = async () => Number(await layer.getAttribute('data-particles'));
    const zoom = async () => Number(await layer.getAttribute('data-zoom'));
    await expect.poll(particles).toBeGreaterThan(100);
    await expect(layer).toHaveAttribute('data-center', /^\d+$/);
    // Le champ vient de la grille de prévisions (vent d'ouest qui forcit vers le nord).
    const btn = page.getByRole('button', { name: 'Flux de vent' });
    await expect(btn).toHaveAttribute('title', /prévisions Open-Meteo/);
    await expect(page.locator('.wind-credit')).toHaveAttribute('href', 'https://open-meteo.com/');
    // Trace colorée selon le vent : sur cette boucle, une partie de dos et une partie de face.
    await expect(page.locator('.wind-keys')).toContainText('DOS');
    const retro = page.locator('.stage canvas[role=img]');
    await expect(retro).toHaveAttribute('data-wind-trace', /dos:[1-9]\d*,côté:\d+,face:[1-9]/);
    // Les traînées sont bien dessinées (pixels non transparents).
    await expect
      .poll(() =>
        layer.evaluate((c: HTMLCanvasElement) => {
          const d = c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 3; i < d.length; i += 4) if (d[i] > 40) n++;
          return n;
        }),
      )
      .toBeGreaterThan(200);
    const z0 = await zoom();
    await page.keyboard.press('+');
    await page.keyboard.press('+');
    await expect.poll(zoom).toBeGreaterThan(z0 + 1.5);
    expect(await particles()).toBeGreaterThan(100);
    // Bouton : masque les flux, choix retenu après rechargement, touche V pour les remettre.
    await expect(btn).toHaveAttribute('aria-pressed', 'true');
    await btn.click();
    await expect(layer).toHaveCount(0);
    await expect(retro).not.toHaveAttribute('data-wind-trace', /.*/);
    await page.reload();
    await expect(page.locator('[data-hud=speed]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Flux de vent' })).toHaveAttribute('aria-pressed', 'false');
    await expect(layer).toHaveCount(0);
    await page.keyboard.press('v');
    await expect(layer).toHaveCount(1);
    // Sur la vraie carte aussi.
    await page.keyboard.press('m');
    await expect(page.locator('.leaflet-container')).toBeVisible();
    await expect.poll(particles).toBeGreaterThan(100);
    await expect.poll(async () => Number(await page.locator('.map').getAttribute('data-wind-runs'))).toBeGreaterThan(1);
  });

  test('rembobinage puis retour au direct', async ({ page }) => {
    await openLive(page);
    const liveDist = await page.locator('[data-hud=distance] .val').textContent();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowLeft');
    await expect(page.locator('.banner.replay')).toBeVisible();
    await expect(page.locator('[data-hud=distance] .val')).not.toHaveText(liveDist!);
    await page.getByRole('button', { name: '◀◀ REMBOBINER' }).click();
    await page.waitForTimeout(500);
    await page.keyboard.press('l');
    await expect(page.locator('.banner.replay')).toHaveCount(0);
    await expect(page.locator('[data-hud=distance] .val')).toHaveText(liveDist!);

    // ▶ en plein direct : rejoue depuis le départ ; ● LIVE ramène au direct.
    await page.getByLabel('Vitesse de lecture').selectOption('1');
    await page.getByRole('button', { name: 'Lecture' }).click();
    await expect(page.locator('.banner.replay')).toBeVisible();
    await expect(page.locator('[data-hud=distance] .val')).toHaveText(/^0,0\s?km$/);
    await page.getByRole('button', { name: '● LIVE' }).click();
    await expect(page.locator('[data-hud=distance] .val')).toHaveText(liveDist!);
  });

  test('envoi d’un message et accusé de réception', async ({ page, request }) => {
    await openLive(page);
    await page.getByLabel('Pseudo').fill('Copain');
    await page.getByLabel('Message (140 caractères max)').fill('Allez, la montée arrive !');
    await page.getByRole('button', { name: 'ENVOYER ▶' }).click();
    const msg = page.locator('.msg', { hasText: 'Allez, la montée arrive !' });
    await expect(msg).toBeVisible();
    // L'appli reçoit le message avec le prochain lot de points et en accuse réception.
    const res = await request.post(`/api/device/sessions/${sessionId}/points`, {
      headers: DEVICE,
      data: { points: (await ridePoints(request, routeId, 4000, 4100, Date.now() - 19 * 60_000)).slice(-3) },
    });
    const { messages } = await res.json();
    const mine = messages.find((m: { text: string }) => m.text === 'Allez, la montée arrive !');
    expect(mine).toBeTruthy();
    await request.post(`/api/device/messages/${mine.id}/ack`, { headers: DEVICE });
    await expect(msg).toContainText('✓ reçu');
    // Réponse rapide du cycliste.
    await request.post(`/api/device/sessions/${sessionId}/messages`, { headers: DEVICE, data: { text: 'Merci !' } });
    await expect(page.locator('.msg.rider')).toContainText('Merci !');
  });

  test('affichage à 360 px sans débordement', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 360, height: 780 }, locale: 'fr-FR' });
    const page = await ctx.newPage();
    await openLive(page);
    await page.waitForTimeout(500);
    const issues = await page.evaluate(() => {
      const out: string[] = [];
      if (document.documentElement.scrollWidth > innerWidth) out.push(`page ${document.documentElement.scrollWidth}px`);
      for (const el of document.querySelectorAll<HTMLElement>('body *')) {
        if (el.closest('.leaflet-container, .msg-list')) continue;
        const r = el.getBoundingClientRect();
        if (r.width > 0 && r.right > innerWidth + 1) out.push(`${el.tagName}.${el.className} déborde`);
      }
      return out;
    });
    expect(issues).toEqual([]);
    await ctx.close();
  });

  test('téléphone : un doigt fait défiler la page, deux doigts déplacent et zooment la carte', async ({ browser }) => {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true, isMobile: true, locale: 'fr-FR' });
    const page = await ctx.newPage();
    await openLive(page);
    expect(await page.evaluate(() => matchMedia('(hover: none) and (pointer: coarse)').matches)).toBe(true);
    const cdp = await ctx.newCDPSession(page);
    const center = async (sel: string) => {
      const b = (await page.locator(sel).first().boundingBox())!;
      return { x: Math.round(b.x + b.width / 2), y: Math.round(b.y + b.height / 2) };
    };
    // Ce qui décide sur un vrai téléphone : le touch-action de l'élément touché et de tous ses parents.
    // Un glissé vertical d'un doigt fait défiler la page si aucun ne l'interdit.
    const scrollsPage = async (sel: string) => {
      const c = await center(sel);
      return page.evaluate(({ x, y }) => {
        const blocking: string[] = [];
        for (let e = document.elementFromPoint(x, y); e; e = e.parentElement) {
          const t = getComputedStyle(e).touchAction;
          if (!(t === 'auto' || t === 'manipulation' || t.split(' ').includes('pan-y'))) blocking.push(`${e.tagName}.${e.className}: ${t}`);
        }
        return blocking;
      }, c);
    };
    const swipe = async (sel: string, dx: number, dy: number) => {
      const c = await center(sel);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: c.x, y: c.y }] });
      for (let k = 1; k <= 10; k++) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: c.x + (dx * k) / 10, y: c.y + (dy * k) / 10 }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };
    // Vue rétro et profil : un doigt fait défiler la page.
    await expect(page.locator('.stage canvas[role=img]')).toBeVisible();
    expect(await scrollsPage('.viewport .stage')).toEqual([]);
    expect(await scrollsPage('.viewport .profile')).toEqual([]);
    // Sur téléphone, la vue laisse voir le début du HUD sans défiler.
    await page.evaluate(() => scrollTo(0, 0));
    expect((await page.locator('.viewport .stage').boundingBox())!.height).toBeLessThanOrEqual(664 * 0.47);

    // Vraie carte : un doigt fait défiler la page (avec le rappel « deux doigts »)…
    await page.getByRole('button', { name: 'CARTE', exact: true }).tap();
    const map = page.locator('.map[data-zoom]');
    await expect(map).toBeVisible();
    await page.waitForTimeout(500);
    const zoom0 = Number(await map.getAttribute('data-zoom'));
    expect(await scrollsPage('.viewport .stage')).toEqual([]);
    await page.evaluate(() => scrollTo(0, 0));
    await swipe('.viewport .stage', 0, -150);
    await expect(page.locator('.stage .two-finger-hint')).toHaveClass(/show/);
    expect(Number(await map.getAttribute('data-zoom'))).toBe(zoom0);
    // … et deux doigts qui s'écartent zooment la carte.
    await page.evaluate(() => scrollTo(0, 0));
    const c = await center('.viewport .stage');
    const pts = (d: number) => [
      { x: c.x - d, y: c.y, id: 1 },
      { x: c.x + d, y: c.y, id: 2 },
    ];
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pts(20) });
    for (let d = 30; d <= 140; d += 10) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pts(d) });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => Number(await map.getAttribute('data-zoom'))).toBeGreaterThan(zoom0);
    // La liste des messages ne retient plus le doigt quand elle arrive au bout.
    expect(await page.locator('.msg-list').evaluate((el) => getComputedStyle(el).overscrollBehaviorY)).toBe('auto');
    await page.getByRole('button', { name: 'VUE RÉTRO' }).tap();
    await ctx.close();
  });

  test('fin du direct : STAGE CLEAR puis retour à l’écran titre', async ({ page, request }) => {
    await openLive(page);
    const detail = await (await request.get(`/api/device/routes/${routeId}`, { headers: DEVICE })).json();
    await sendPoints(request, sessionId, await ridePoints(request, routeId, 4100, detail.route.distanceM, Date.now()));
    await request.post(`/api/device/sessions/${sessionId}/stop`, { headers: DEVICE });
    await expect(page.getByRole('heading', { name: 'STAGE CLEAR !' })).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('table.scores').first()).toContainText('Distance');
    await page.getByRole('button', { name: 'CONTINUER' }).click();
    await expect(page.getByRole('button', { name: 'PRESS START' })).toBeVisible();
  });
});
