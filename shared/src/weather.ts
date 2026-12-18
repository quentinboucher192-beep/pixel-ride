import type { Weather } from './types';

/** Libellé français d'un code météo WMO (Open-Meteo). */
export function weatherLabel(code: number): string {
  if (code === 0) return 'Ciel clair';
  if (code <= 2) return 'Peu nuageux';
  if (code === 3) return 'Couvert';
  if (code === 45 || code === 48) return 'Brouillard';
  if (code >= 51 && code <= 57) return 'Bruine';
  if (code >= 61 && code <= 67) return 'Pluie';
  if (code >= 71 && code <= 77) return 'Neige';
  if (code >= 80 && code <= 82) return 'Averses';
  if (code === 85 || code === 86) return 'Averses de neige';
  if (code >= 95) return 'Orage';
  return 'Variable';
}

/** Icône pixel (clé) correspondant au code météo. */
export function weatherIcon(code: number): 'sun' | 'cloud' | 'fog' | 'rain' | 'snow' | 'storm' {
  if (code <= 1) return 'sun';
  if (code <= 3) return 'cloud';
  if (code === 45 || code === 48) return 'fog';
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return 'snow';
  if (code >= 95) return 'storm';
  if (code >= 51) return 'rain';
  return 'cloud';
}

export const OPEN_METEO_CURRENT =
  'temperature_2m,apparent_temperature,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code,precipitation';

export function openMeteoUrl(lat: number, lon: number): string {
  return (
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=${OPEN_METEO_CURRENT}&wind_speed_unit=kmh&timezone=UTC`
  );
}

/** Convertit la réponse « current » d'Open-Meteo. Renvoie null si incomplète. */
export function parseOpenMeteo(json: unknown, t: number): Weather | null {
  const cur = (json as { current?: Record<string, unknown> } | null)?.current;
  if (!cur) return null;
  const num = (k: string) => (typeof cur[k] === 'number' && Number.isFinite(cur[k]) ? (cur[k] as number) : null);
  const temp = num('temperature_2m');
  const wind = num('wind_speed_10m');
  const dir = num('wind_direction_10m');
  if (temp === null || wind === null || dir === null) return null;
  return {
    t,
    tempC: temp,
    feelsC: num('apparent_temperature') ?? temp,
    windKmh: wind,
    windDirDeg: dir,
    gustKmh: num('wind_gusts_10m') ?? wind,
    code: num('weather_code') ?? 0,
    precipMm: num('precipitation') ?? 0,
  };
}
