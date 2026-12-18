import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
  const migrations = await readD1Migrations('./migrations');
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: './wrangler.jsonc' },
        miniflare: {
          bindings: {
            TEST_MIGRATIONS: migrations,
            DEVICE_TOKEN: 'jeton-appareil-de-test',
            ADMIN_PASSWORD: 'mot-de-passe-admin',
            OPEN_METEO_BASE: 'http://meteo.test',
            OVERPASS_BASE: 'http://overpass1.test/api/interpreter, http://overpass2.test/api/interpreter',
            DEM_BASE: 'http://dem.test/terrarium',
            IGN_BASE: 'http://ign.test/wmts',
            PUBLIC_URL: 'https://velo.test',
            STRAVA_BASE: 'http://strava.test',
          },
        },
      }),
    ],
    test: { setupFiles: ['./test/setup.ts'], testTimeout: 30_000 },
  };
});
