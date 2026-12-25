import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

const e = env as unknown as { DB: D1Database; TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
await applyD1Migrations(e.DB, e.TEST_MIGRATIONS);

// Open-Meteo simulé : seules les requêtes vers http://meteo.test sont interceptées.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('http://meteo.test/v1/forecast') && url.includes('precipitation_probability')) {
    // Prévisions sur 5 jours le long d'un parcours : vent d'ouest, 12 °C, sec (une réponse par point).
    const g = globalThis as unknown as { __forecastCalls?: number; __forecastFail?: number };
    g.__forecastCalls = (g.__forecastCalls ?? 0) + 1;
    if (g.__forecastFail) return new Response('{"error":true,"reason":"test"}', { status: g.__forecastFail });
    const q = new URL(url).searchParams;
    const n = q.get('latitude')!.split(',').length;
    const t0 = Date.parse(`${q.get('start_hour')}:00Z`) / 1000;
    const t1 = Date.parse(`${q.get('end_hour')}:00Z`) / 1000;
    const time = Array.from({ length: (t1 - t0) / 3600 + 1 }, (_, h) => t0 + h * 3600);
    const hourly = {
      time,
      temperature_2m: time.map(() => 12),
      apparent_temperature: time.map(() => 10),
      precipitation: time.map(() => 0),
      precipitation_probability: time.map(() => null),
      weather_code: time.map(() => 1),
      wind_speed_10m: time.map(() => 15),
      wind_direction_10m: time.map(() => 270),
      wind_gusts_10m: time.map(() => 28),
      is_day: time.map((t) => (Math.floor(t / 3600) % 24 >= 7 && Math.floor(t / 3600) % 24 < 17 ? 1 : 0)),
    };
    return Response.json(n === 1 ? { hourly } : Array.from({ length: n }, () => ({ hourly })));
  }
  if (url.startsWith('http://meteo.test/v1/forecast') && url.includes('hourly=')) {
    // Grille de vent : vent d'ouest qui forcit vers le nord ; une réponse par point.
    const g = globalThis as unknown as { __windCalls?: number };
    g.__windCalls = (g.__windCalls ?? 0) + 1;
    const q = new URL(url).searchParams;
    const lats = q.get('latitude')!.split(',').map(Number);
    const hour = Date.parse(`${q.get('start_hour')}:00Z`) / 1000;
    return Response.json(
      lats.map((lat) => ({ hourly: { time: [hour], wind_speed_10m: [Math.max(0, 10 + (lat - 45) * 50)], wind_direction_10m: [270] } })),
    );
  }
  if (url.startsWith('http://meteo.test/v1/forecast')) {
    return Response.json({
      current: {
        temperature_2m: 17.5,
        apparent_temperature: 16.2,
        wind_speed_10m: 18,
        wind_direction_10m: 0,
        wind_gusts_10m: 32,
        weather_code: 2,
        precipitation: 0,
      },
    });
  }
  if (url.startsWith('http://meteo.test/v1/elevation')) {
    const n = new URL(url).searchParams.get('latitude')!.split(',').length;
    return Response.json({ elevation: Array.from({ length: n }, (_, i) => 200 + i) });
  }
  // Overpass simulé : le premier serveur est surchargé, le second répond (sauf « panne » dans la requête).
  if (url.startsWith('http://overpass1.test/')) return new Response('surcharge', { status: 504 });
  if (url.startsWith('http://overpass2.test/')) {
    const g = globalThis as unknown as { __overpassQueries?: string[] };
    const query = new URLSearchParams(String(init?.body ?? '')).get('data') ?? '';
    (g.__overpassQueries ??= []).push(query);
    // Coordonnées 0,0 : délai dépassé (réponse partielle avec « remark »).
    if (query.includes(',0,0,')) return new Response('{"elements":[],\n"remark": "runtime error: Query timed out"\n}');
    return new Response(JSON.stringify({ version: 0.6, elements: [{ type: 'way', id: 1, tags: { highway: 'tertiary' }, geometry: [] }] }));
  }
  // Tuiles d'altitude simulées : y = 0 n'existe pas.
  if (url.startsWith('http://dem.test/terrarium/')) {
    if (url.endsWith('/0.png')) return new Response('absente', { status: 403 });
    return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]));
  }
  // Altitudes IGN simulées (BIL float32 gros-boutiste), selon la colonne demandée.
  if (url.startsWith('http://ign.test/wmts?')) {
    const q = new URL(url).searchParams;
    ((globalThis as { __ignRequests?: string[] }).__ignRequests ??= []).push(url);
    const col = Number(q.get('TILECOL'));
    const tile = (v: (i: number) => number) => {
      const buf = new ArrayBuffer(256 * 256 * 4);
      const view = new DataView(buf);
      for (let i = 0; i < 256 * 256; i++) view.setFloat32(i * 4, v(i), false);
      return new Response(buf, { headers: { 'Content-Type': 'image/x-bil;bits=32' } });
    };
    if (col === 4001) return new Response('<ExceptionReport><Exception exceptionCode="TileOutOfRange"/></ExceptionReport>', { status: 400 });
    if (col === 4002) return new Response('<ExceptionReport><Exception exceptionCode="InvalidParameterValue" locator="STYLE"/></ExceptionReport>', { status: 400 });
    if (col === 4003) return tile(() => -99999);
    if (col === 4004) return new Response('indisponible', { status: 503 });
    return tile((i) => 150 + (i % 256) * 0.5 + Math.floor(i / 256) * 0.25);
  }
  // Strava simulé : jetons, envoi d'une trace (traitée au deuxième coup d'œil), mise à jour de l'activité.
  if (url.startsWith('http://strava.test/')) {
    const g = globalThis as unknown as {
      __strava?: { tokens: string[]; uploads: Record<string, unknown>[]; puts: unknown[]; polls: number; deauth: number; auth: string[] };
      __stravaFail?: number;
      __stravaDuplicate?: boolean;
    };
    const st = (g.__strava ??= { tokens: [], uploads: [], puts: [], polls: 0, deauth: 0, auth: [] });
    const path = new URL(url).pathname;
    const nowS = Math.floor(Date.now() / 1000);
    if (path === '/oauth/token') {
      const form = new URLSearchParams(String(init?.body ?? ''));
      st.tokens.push(form.get('grant_type') ?? '');
      if (form.get('client_secret') !== 'secretdetest42') return Response.json({ message: 'Bad Request', errors: [{ field: 'client_secret', code: 'invalid' }] }, { status: 400 });
      if (form.get('grant_type') === 'authorization_code') {
        if (form.get('code') !== 'bon-code') return Response.json({ message: 'Bad Request', errors: [{ field: 'code', code: 'invalid' }] }, { status: 400 });
        // Jeton presque expiré : le premier appel à l'API le rafraîchit.
        return Response.json({ access_token: 'acc-1', refresh_token: 'ref-1', expires_at: nowS + 60, athlete: { id: 42, firstname: 'Cycliste', lastname: 'Test' } });
      }
      if (form.get('refresh_token') !== 'ref-1' && form.get('refresh_token') !== 'ref-2') return Response.json({ message: 'Bad Request' }, { status: 400 });
      return Response.json({ access_token: 'acc-2', refresh_token: 'ref-2', expires_at: nowS + 6 * 3600 });
    }
    if (path === '/oauth/deauthorize') {
      st.deauth++;
      return Response.json({ access_token: 'acc-2' });
    }
    st.auth.push(new Headers(init?.headers).get('Authorization') ?? '');
    if (g.__stravaFail) return new Response('indisponible', { status: g.__stravaFail });
    if (path === '/api/v3/uploads' && init?.method === 'POST') {
      const form = init.body as FormData;
      const file = form.get('file') as File;
      const gpx = await new Response(file.stream().pipeThrough(new DecompressionStream('gzip'))).text();
      st.uploads.push({ ...Object.fromEntries([...form.entries()].filter(([k]) => k !== 'file')), fileName: file.name, gpx });
      if (g.__stravaDuplicate) {
        return Response.json({ id: 2002, id_str: '2002', status: 'There was an error processing your activity.', error: "sortie.gpx.gz duplicate of <a href='/activities/777' target='_blank'>Sortie</a>", activity_id: null }, { status: 201 });
      }
      st.polls = 0;
      return Response.json({ id: 1001, id_str: '1001', status: 'Your activity is still being processed.', error: null, activity_id: null }, { status: 201 });
    }
    if (path === '/api/v3/uploads/1001') {
      st.polls++;
      if (st.polls < 2) return Response.json({ id: 1001, id_str: '1001', status: 'Your activity is still being processed.', error: null, activity_id: null });
      return Response.json({ id: 1001, id_str: '1001', status: 'Your activity is ready.', error: null, activity_id: 5555 });
    }
    if (path === '/api/v3/activities/5555' && init?.method === 'PUT') {
      st.puts.push(JSON.parse(String(init.body)));
      return Response.json({ id: 5555 });
    }
    return Response.json({ message: 'Record Not Found' }, { status: 404 });
  }
  // Services de notifications des navigateurs simulés : chaque envoi est gardé (en-têtes et corps
  // chiffré) ; une adresse qui contient « parti » répond 410 (abonnement retiré), « panne » 500.
  if (url.startsWith('https://fcm.googleapis.com/') || url.startsWith('https://updates.push.services.mozilla.com/') || url.startsWith('https://web.push.apple.com/')) {
    const g = globalThis as unknown as { __push?: { url: string; headers: Record<string, string>; body: Uint8Array }[] };
    g.__push ??= [];
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((v, k) => (headers[k] = v));
    g.__push.push({ url, headers, body: new Uint8Array(init?.body as Uint8Array) });
    if (url.includes('parti')) return new Response('', { status: 410 });
    if (url.includes('panne')) return new Response('', { status: 500 });
    // Apple refuse l'en-tête Topic (« BadWebPushTopic »), comme en vrai.
    if (url.startsWith('https://web.push.apple.com/') && headers.topic) return Response.json({ reason: 'BadWebPushTopic' }, { status: 400 });
    return new Response('', { status: 201 });
  }
  return realFetch(input, init);
}) as typeof fetch;
