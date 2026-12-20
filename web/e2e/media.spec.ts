import { expect, test } from '@playwright/test';
import { DEVICE, adminLogin, createRoute, ridePoints, sendPoints } from './helpers';

// Photos et vidéos pendant la sortie : envoyées par le téléphone, vues dans les messages, la
// visionneuse, sur la carte (repère 📷) et dans le replay ; direct privé (lien d'invitation).
test('Photos et vidéos : messages, visionneuse, carte et replay', async ({ page, request, baseURL }) => {
  const cookie = await adminLogin(request, baseURL!);
  const admin = { Cookie: cookie, Origin: baseURL! };
  const routeId = await createRoute(request, baseURL!, cookie);
  const created = await (await request.post('/api/device/sessions', { headers: DEVICE, data: { routeId } })).json();
  const sessionId = created.session.id as string;
  const pts = await ridePoints(request, routeId, 0, 3000);
  await sendPoints(request, sessionId, pts);

  // Une vraie photo JPEG (dessinée dans le navigateur), puis une « vidéo » MP4 minimale.
  await page.goto('/niveaux');
  const jpeg = Buffer.from(
    await page.evaluate(() => {
      const c = document.createElement('canvas');
      c.width = 320;
      c.height = 240;
      const ctx = c.getContext('2d')!;
      ctx.fillStyle = '#3a86ff';
      ctx.fillRect(0, 0, 320, 240);
      ctx.fillStyle = '#ffd23f';
      ctx.fillRect(100, 60, 120, 120);
      return c.toDataURL('image/jpeg', 0.8).split(',')[1];
    }),
    'base64',
  );
  const at = pts[Math.floor(pts.length * 0.6)];
  const photo = await request.post(`/api/device/sessions/${sessionId}/media`, {
    headers: DEVICE,
    multipart: { file: { name: 'col.jpg', mimeType: 'image/jpeg', buffer: jpeg }, t: String(at.t), caption: 'Vue du col' },
  });
  expect(photo.status()).toBe(201);
  const photoMsg = (await photo.json()).message;
  expect(photoMsg.media).toMatchObject({ kind: 'photo', w: 320, h: 240 });
  expect(photoMsg.media.lat).toBeCloseTo(at.lat, 3);

  // Spectateur avec le lien d'invitation : la photo est dans les messages.
  const url = new URL(created.shareUrl);
  await page.goto(url.pathname + url.search);
  await expect(page.locator('[data-hud=speed]')).toBeVisible();
  const thumb = page.locator(`.msg-media[data-media="${photoMsg.id}"]`);
  await expect(thumb).toBeVisible();
  await expect(thumb.locator('img')).toHaveJSProperty('naturalWidth', 320);
  await thumb.click();
  const viewer = page.getByRole('dialog');
  await expect(viewer.getByRole('heading', { name: /📷 PHOTO/ })).toBeVisible();
  await expect(viewer.getByRole('img', { name: /Photo de .+ : Vue du col/ })).toHaveJSProperty('naturalWidth', 320);
  await expect(viewer).toContainText('« Vue du col »');
  await expect(viewer.getByRole('button', { name: 'FERMER' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  // Une vidéo arrive pendant le direct (toast, galerie de 2), sans image d'attente.
  const mp4 = Buffer.concat([
    box('ftyp', Buffer.from('isom\0\0\0\0isomavc1', 'latin1')),
    box('moov', box('mvhd', Buffer.concat([Buffer.alloc(12), u32(1000), u32(6000), Buffer.alloc(80)])), box('trak', tkhd(640, 360))),
    box('mdat', Buffer.alloc(500, 7)),
  ]);
  const video = await request.post(`/api/device/sessions/${sessionId}/media`, {
    headers: DEVICE,
    multipart: { file: { name: 'clip.mp4', mimeType: 'video/mp4', buffer: mp4 }, t: String(pts[pts.length - 5].t) },
  });
  expect(video.status()).toBe(201);
  const gallery = page.getByRole('region', { name: 'Photos et vidéos' });
  await expect(gallery.locator('.media-thumb')).toHaveCount(2);
  await expect(gallery.locator('.media-thumb').last()).toContainText('▶ 0:06');
  // Rien ne déborde sur téléphone.
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.setViewportSize({ width: 1280, height: 720 });

  // Carte réelle : un repère 📷 par photo placée ; il ouvre la visionneuse (clavier compris).
  await page.keyboard.press('m');
  await expect(page.locator('.leaflet-container')).toBeVisible();
  const marker = page.locator(`[data-media-marker="${photoMsg.id}"]`);
  await expect(marker).toBeVisible();
  await marker.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog').getByRole('heading', { name: /📷 PHOTO/ })).toBeVisible();
  // Suivante : la vidéo, lisible dans la visionneuse.
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('dialog').getByRole('heading', { name: /🎬 VIDÉO/ })).toBeVisible();
  await expect(page.getByRole('dialog').locator('video')).toHaveAttribute('src', new RegExp(`/media/${(await video.json()).message.id}\\?k=`));
  await page.getByRole('dialog').getByRole('button', { name: 'FERMER' }).click();

  // Fin de la sortie : replay avec la galerie ; « VOIR CE MOMENT » rembobine à la prise de vue.
  await request.post(`/api/device/sessions/${sessionId}/stop`, { headers: DEVICE });
  await page.goto(`/replay/${sessionId}`);
  const replayGallery = page.getByRole('region', { name: 'Photos et vidéos' });
  await expect(replayGallery.locator('.media-thumb')).toHaveCount(2);
  await replayGallery.locator(`[data-media="${photoMsg.id}"]`).click();
  await page.getByRole('dialog').getByRole('button', { name: 'VOIR CE MOMENT' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Le repère n'apparaît qu'une fois l'instant de la photo atteint.
  await expect(page.locator(`[data-media-marker="${photoMsg.id}"]`)).toBeVisible();

  // L'admin voit la photo dans la modération, puis supprime le parcours (fichiers compris).
  const msgs = (await (await request.get(`/api/admin/messages?session=${sessionId}`, { headers: admin })).json()).messages as { id: string; media?: unknown }[];
  expect(msgs.filter((m) => m.media)).toHaveLength(2);
  expect((await request.delete(`/api/admin/routes/${routeId}`, { headers: admin })).status()).toBe(200);
  expect((await request.get(`/api/sessions/${sessionId}/media/${photoMsg.id}`, { headers: admin })).status()).toBe(404);
});

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0);
  return b;
}

function box(type: string, ...parts: Buffer[]): Buffer {
  const body = Buffer.concat(parts);
  return Buffer.concat([u32(8 + body.length), Buffer.from(type, 'latin1'), body]);
}

function tkhd(w: number, h: number): Buffer {
  const matrix = [0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000].map(u32);
  return box('tkhd', Buffer.concat([u32(3), u32(0), u32(0), u32(1), u32(0), u32(6000), Buffer.alloc(16), ...matrix, u32(w * 65536), u32(h * 65536)]));
}
