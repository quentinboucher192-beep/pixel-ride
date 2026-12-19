// Sport d'un parcours : vélo, trail ou rando. Il règle le moteur (seuil de pause, sauts GPS,
// énergie), le cycliste virtuel des simulations, l'affichage (km/h ou allure en min/km) et le
// type d'activité envoyé à Strava.

export type Sport = 'bike' | 'trail' | 'hike';
export const SPORTS: readonly Sport[] = ['bike', 'trail', 'hike'];
export const isSport = (v: unknown): v is Sport => v === 'bike' || v === 'trail' || v === 'hike';
/** Sport d'une valeur venue de la base ou du réseau : vélo si absente ou inconnue (anciennes données). */
export const asSport = (v: unknown): Sport => (isSport(v) ? v : 'bike');

export interface SportInfo {
  label: string;
  emoji: string;
  /** Nom générique de la personne suivie (« le cycliste »). */
  athlete: string;
  /** Verbe de l'annonce de départ (« roule », « court », « marche »). */
  verb: string;
  /** Sous cette vitesse moyenne (km/h), on est à l'arrêt. */
  pauseSpeedKmh: number;
  /** Au-delà (km/h), c'est un saut GPS, pas une vraie vitesse. */
  maxSpeedKmh: number;
  /** Vitesse sur le plat du cycliste virtuel (km/h) et bornes permises pour une simulation. */
  simFlatKmh: number;
  simRangeKmh: [number, number];
  /** Vitesses proposées pour une simulation (km/h). */
  simSpeeds: number[];
  /** Moyenne habituelle, pauses comprises (km/h) : estimation des durées (météo du départ). */
  typicalKmh: number;
  /** Afficher l'allure (min/km) plutôt que la vitesse. */
  pace: boolean;
  /** Masse ajoutée au poids de la personne (vélo, sac…), en kg. */
  gearKg: number;
  /** Type d'activité Strava d'une vraie sortie et d'une simulation (null : pas d'envoi). */
  strava: { real: string; sim: string | null };
}

export const SPORT_INFO: Record<Sport, SportInfo> = {
  bike: {
    label: 'Vélo',
    emoji: '🚴',
    athlete: 'Le cycliste',
    verb: 'roule',
    pauseSpeedKmh: 3,
    maxSpeedKmh: 120,
    simFlatKmh: 25,
    simRangeKmh: [10, 45],
    simSpeeds: [15, 20, 25, 30, 35, 40],
    typicalKmh: 22,
    pace: false,
    gearKg: 9,
    strava: { real: 'Ride', sim: 'VirtualRide' },
  },
  trail: {
    label: 'Trail',
    emoji: '🏃',
    athlete: 'Le traileur',
    verb: 'court',
    pauseSpeedKmh: 1.5,
    maxSpeedKmh: 35,
    simFlatKmh: 10,
    simRangeKmh: [5, 20],
    simSpeeds: [6, 8, 10, 12, 14, 16],
    typicalKmh: 7,
    pace: true,
    gearKg: 1,
    strava: { real: 'TrailRun', sim: 'VirtualRun' },
  },
  hike: {
    label: 'Rando',
    emoji: '🥾',
    athlete: 'Le randonneur',
    verb: 'marche',
    pauseSpeedKmh: 0.8,
    maxSpeedKmh: 20,
    simFlatKmh: 4.8,
    simRangeKmh: [2.5, 8],
    simSpeeds: [3, 4, 4.8, 5.5, 6.5],
    typicalKmh: 3.5,
    pace: true,
    gearKg: 5,
    // Strava n'a pas de randonnée virtuelle : les simulations de rando n'y partent pas.
    strava: { real: 'Hike', sim: null },
  },
};

/** Facteur de vitesse du cycliste virtuel selon la pente (%) et le sport. */
export function sportSpeedFactor(sport: Sport, grade: number): number {
  if (sport === 'hike') {
    // Fonction de Tobler, rapportée au plat : 6·e^(−3,5·|pente + 0,05|) km/h.
    const g = Math.max(-0.6, Math.min(0.6, grade / 100));
    return Math.exp(-3.5 * Math.abs(g + 0.05)) / Math.exp(-3.5 * 0.05);
  }
  if (sport === 'trail') {
    // Course en montée jusqu'à ~10 %, puis marche rapide ; descente rapide, freinée si raide.
    if (grade > 0) return Math.max(0.28, 1 - grade * 0.055);
    if (grade > -12) return Math.min(1.25, 1 - grade * 0.022);
    return Math.max(0.6, 1.25 + (grade + 12) * 0.03);
  }
  if (grade > 0) return Math.max(0.3, 1 - grade * 0.075);
  return Math.min(1.7, 1 - grade * 0.05);
}

/**
 * Énergie métabolique (J) d'un tronçon à pied : coût sur le plat (J/kg/m) + montée (rendement
 * ~25 %) ; les descentes ne coûtent rien de plus que le plat.
 */
export function footEnergyJ(sport: Sport, massKg: number, distM: number, climbM: number): number {
  const flatCost = sport === 'trail' ? 3.9 : 2.4;
  return massKg * (flatCost * distM + (9.81 * Math.max(0, climbM)) / 0.25);
}

/** « 25 km/h » ou, à pied, « 10 km/h · 6'00/km ». */
export function simSpeedLabel(sport: Sport, kmh: number): string {
  const v = String(kmh).replace('.', ',');
  if (!SPORT_INFO[sport].pace) return `${v} km/h`;
  const s = Math.round(3600 / kmh);
  return `${v} km/h · ${Math.floor(s / 60)}'${String(s % 60).padStart(2, '0')}/km`;
}
