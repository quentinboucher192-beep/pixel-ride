import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

const e = env as unknown as { DB: D1Database; TEST_MIGRATIONS: Parameters<typeof applyD1Migrations>[1] };
await applyD1Migrations(e.DB, e.TEST_MIGRATIONS);

// Open-Meteo simulé : seules les requêtes vers http://meteo.test sont interceptées.
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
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
  return realFetch(input, init);
}) as typeof fetch;
