// Lancement d'une simulation diffusée (admin) depuis le site public : page d'un parcours ou aperçu local.
import { SPORT_INFO, type Sport } from '@pixel-ride/shared';
import { virtualName } from '../live/player';
import { api } from './api';

/** Accélérations acceptées par le serveur. */
export const SIM_FACTORS = [1, 10, 30, 60, 120, 300] as const;

/** Accélération autorisée la plus proche d'une vitesse de lecture (×1 à ×1200). */
export function nearestSimFactor(speed: number): number {
  let best: number = SIM_FACTORS[0];
  for (const f of SIM_FACTORS) if (Math.abs(Math.log(f / speed)) < Math.abs(Math.log(best / speed))) best = f;
  return best;
}

/**
 * Demande confirmation puis lance le direct simulé sur le serveur et ouvre l'accueil, qui l'affiche
 * comme tous les visiteurs le verront. Renvoie false si l'admin a annulé ; lève une ApiError sinon.
 */
export async function broadcastSimulation(routeId: string, routeName: string, factor: number, flatKmh: number, sport: Sport): Promise<boolean> {
  if (
    !confirm(
      `Diffuser une simulation sur « ${routeName} » (${SPORT_INFO[sport].label.toLowerCase()}, temps ×${factor}, ${flatKmh.toLocaleString('fr-FR')} km/h sur le plat) ?\n\n` +
        "Tout le site (page d'accueil comprise) affichera ce direct simulé à tous les visiteurs, sur n'importe quel PC ou téléphone, " +
        `jusqu'à l'arrivée du ${virtualName(sport).toLowerCase()} ou jusqu'à son arrêt depuis l'administration. Une vraie sortie lancée depuis l'application l'arrête aussitôt.`,
    )
  )
    return false;
  await api(`/api/admin/routes/${encodeURIComponent(routeId)}/simulate`, { method: 'POST', body: { factor, flatKmh }, noToken: true });
  location.assign('/');
  return true;
}
