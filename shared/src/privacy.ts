import { haversine } from './geo';
import type { PrivacyZone } from './types';

/** Vrai si la position tombe dans une zone de confidentialité. */
export function inPrivacyZone(lat: number, lon: number, zones: PrivacyZone[]): boolean {
  for (const z of zones) {
    if (haversine(lat, lon, z.lat, z.lon) <= z.radiusM) return true;
  }
  return false;
}
