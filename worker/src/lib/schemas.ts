import { CHECKPOINT_KINDS, SEGMENT_KINDS, SPORTS, type Sport } from '@pixel-ride/shared';
import type { Context } from 'hono';
import { z } from 'zod';
import { fail } from './util';

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const settingsSchema = z
  .object({
    visibility: z.enum(['secret', 'public']),
    privacyZones: z
      .array(
        z.object({
          name: z.string().trim().max(40),
          lat: z.number().min(-90).max(90),
          lon: z.number().min(-180).max(180),
          radiusM: z.number().min(50).max(5000),
        }),
      )
      .max(10),
    broadcastDelayMin: z.number().int().min(0).max(15),
    pauseSpeedKmh: z.number().min(1).max(6),
    pauseDelayS: z.number().int().min(5).max(120),
    messagesEnabled: z.boolean(),
    stageClearHours: z.number().min(0).max(48),
    riderName: z.string().trim().min(1).max(30),
    massKg: z.number().min(30).max(200),
  })
  .partial();

const sport = z.enum(SPORTS as unknown as [Sport, ...Sport[]], { message: 'Sport invalide (vélo, trail ou rando).' });

export const routeMetaSchema = z.object({
  name: z.string().trim().min(1, 'Le nom du parcours est obligatoire.').max(80),
  description: z.string().trim().max(500).optional().default(''),
  color: hex.optional(),
  sport: sport.optional().default('bike'),
});

export const routePatchSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(500).optional(),
  color: hex.optional(),
  sport: sport.optional(),
});

export const checkpointSchema = z.object({
  name: z.string().trim().min(1, 'Le nom du checkpoint est obligatoire.').max(60),
  kind: z.enum(CHECKPOINT_KINDS as [string, ...string[]]),
  note: z.string().trim().max(200).optional().default(''),
  lat: z.number().min(-90).max(90).optional(),
  lon: z.number().min(-180).max(180).optional(),
  distM: z.number().min(0).optional(),
});

export const checkpointPatchSchema = checkpointSchema.partial();

export const segmentSchema = z.object({
  name: z.string().trim().min(1, 'Le nom du segment est obligatoire.').max(60),
  kind: z.enum(SEGMENT_KINDS as [string, ...string[]]),
  color: hex.optional(),
  startM: z.number().min(0),
  endM: z.number().min(0),
});

export const segmentPatchSchema = segmentSchema.partial();

/** Découpage complet d'un parcours : au plus 500 segments. */
export const segmentsReplaceSchema = z.object({ segments: z.array(segmentSchema).max(500, 'Au plus 500 segments.') });

export const messageSchema = z.object({
  author: z.string().min(1, 'Choisissez un pseudo.').max(24, 'Pseudo trop long (24 caractères max).'),
  text: z.string().min(1, 'Message vide.').max(140, 'Message trop long (140 caractères max).'),
  turnstileToken: z.string().max(4096).optional(),
  pass: z.string().max(400).optional(),
});

export const riderMessageSchema = z.object({
  text: z.string().min(1, 'Message vide.').max(140, 'Message trop long (140 caractères max).'),
});

export const pointsSchema = z.object({
  points: z
    .array(z.record(z.string(), z.unknown()))
    .min(1, 'Aucun point.')
    .max(1000, 'Trop de points dans un lot (1 000 max).'),
});

export const controlSchema = z.object({ t: z.number().optional().nullable() }).optional();

export const createSessionSchema = z.object({ routeId: z.string().min(1).max(100) });

/** Simulation lancée depuis l'admin : accélération du temps et vitesse du cycliste virtuel. */
export const SIM_FACTORS = [1, 10, 30, 60, 120, 300] as const;
const simFactor = z
  .number()
  .refine((v) => (SIM_FACTORS as readonly number[]).includes(v), { message: 'Accélération invalide (×1, ×10, ×30, ×60, ×120 ou ×300).' });
/** Bornes selon le sport du parcours, vérifiées au lancement (vélo 10–45, trail 5–20, rando 2,5–8). */
const simFlatKmh = z.number().min(2.5, 'Vitesse trop faible.').max(45, 'Vitesse trop élevée (45 km/h maximum).');
export const simulationSchema = z.object({
  factor: simFactor,
  flatKmh: simFlatKmh,
  /** Envoyer l'activité sur Strava à l'arrivée (sinon : préférences Strava). */
  strava: z.boolean().optional(),
  /** Personne simulée (admin seulement ; l'appli simule toujours sa propre personne). */
  athleteId: z.string().max(40).optional(),
});

const athleteId = z.string().regex(/^(main|a_[A-Za-z0-9_-]{8,40})$/, 'Personne inconnue.');
const massKg = z.number().min(30, 'Poids : 30 kg au moins.').max(200, 'Poids : 200 kg au plus.');

export const athleteCreateSchema = z.object({
  name: z.string().trim().min(1, 'Le nom est obligatoire.').max(30, '30 caractères au plus.'),
  color: hex.optional(),
  massKg: massKg.optional(),
});

export const athletePatchSchema = z.object({
  name: z.string().trim().min(1, 'Le nom est obligatoire.').max(30, '30 caractères au plus.').optional(),
  slug: z.string().trim().min(1).max(40).optional(),
  color: hex.optional(),
  massKg: massKg.optional(),
});

/** Réglage fait depuis l'appli par la personne elle-même. */
export const deviceMeSchema = z.object({ massKg });

/** Personnes simulées ensemble au plus (chacune est un direct à part). */
export const MAX_SIM_GROUP = 10;

/** Plusieurs personnes simulées ensemble : même parcours, même accélération, chacune sa vitesse. */
export const simulationGroupSchema = z.object({
  factor: simFactor,
  riders: z
    .array(z.object({ athleteId, flatKmh: simFlatKmh }))
    .min(1, 'Choisissez au moins une personne.')
    .max(MAX_SIM_GROUP, `${MAX_SIM_GROUP} personnes au plus.`)
    .refine((r) => new Set(r.map((x) => x.athleteId)).size === r.length, { message: 'Une personne est en double.' }),
  /** Strava à l'arrivée : oui, non, ou (absent) selon les préférences de chacun. */
  strava: z.boolean().optional(),
});

/** Sortie annoncée : parcours, heure de départ, mot libre, alertes aux abonnés (oui par défaut). */
export const announcementSchema = z.object({
  routeId: z.string().min(1).max(100),
  startsAt: z.number().int('Heure de départ invalide.').positive('Heure de départ invalide.'),
  note: z.string().max(140, '140 caractères au plus.').optional(),
  notify: z.boolean().optional(),
  /** Personne qui partira (admin seulement ; l'appli annonce toujours pour sa propre personne). */
  athleteId: athleteId.optional(),
});

export const pairingCreateSchema = z.object({ athleteId: athleteId.optional() }).nullable().optional();

export const stravaAppSchema = z.object({
  clientId: z.string().trim().regex(/^\d{1,12}$/, 'Client ID invalide : un nombre (ex. 123456).'),
  /** Vide : garder le secret déjà enregistré. */
  clientSecret: z
    .string()
    .trim()
    .max(100, 'Client Secret trop long.')
    .regex(/^[A-Za-z0-9]*$/, 'Client Secret invalide : lettres et chiffres seulement.'),
});

/** Code d'appairage du téléphone (QR code de l'admin). */
export const pairClaimSchema = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{20,64}$/, "Code d'appairage invalide."),
});

export const stravaPrefsSchema = z.object({ rides: z.boolean().optional(), sims: z.boolean().optional() });

/** Abonnement Web Push du navigateur (`PushSubscription.toJSON()`). */
export const pushSubscribeSchema = z.object({
  endpoint: z.string().min(10).max(1024),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({
    // Clé publique P-256 (65 octets) et secret (16 octets), en base64url.
    p256dh: z.string().regex(/^[A-Za-z0-9_-]{87}={0,1}$/, 'Clé du navigateur invalide.'),
    auth: z.string().regex(/^[A-Za-z0-9_-]{22}={0,2}$/, 'Secret du navigateur invalide.'),
  }),
  /** Personnes suivies (absent ou null : toutes). */
  athletes: z.array(athleteId).max(30).nullable().optional(),
});

export const pushEndpointSchema = z.object({ endpoint: z.string().min(10).max(1024) });

export const pushSendSchema = z.object({ text: z.string().trim().min(1, 'Écrivez un message.').max(140, '140 caractères au plus.') });

/** Notification programmée (admin) : toutes les `everyMin` minutes à partir de `firstAt`. */
export const pushScheduleSchema = z.object({
  athleteId: athleteId.nullable().optional(),
  title: z.string().max(60, '60 caractères au plus pour le titre.').optional(),
  body: z.string().trim().min(1, 'Écrivez le message de la notification.').max(140, '140 caractères au plus.'),
  everyMin: z.number().int('Intervalle invalide.').min(15, 'Une notification toutes les 15 minutes au plus souvent.').max(365 * 1440, 'Intervalle trop long (un an au plus).'),
  firstAt: z.number().int('Date de premier envoi invalide.').positive('Date de premier envoi invalide.'),
  untilAt: z.number().int('Date de fin invalide.').positive('Date de fin invalide.').nullable().optional(),
});

export const pushScheduleToggleSchema = z.object({ enabled: z.boolean() });

export const pushPrefsSchema = z.object({ start: z.boolean().optional(), finish: z.boolean().optional(), sims: z.boolean().optional() });

export const banSchema = z.object({ kind: z.enum(['pseudo', 'ip']), value: z.string().trim().min(1).max(100) });

export const loginSchema = z.object({ password: z.string().min(1).max(200) });

export const hiddenSchema = z.object({ hidden: z.boolean() });

/** Lit et valide le corps JSON ; erreur 400 en français sinon. */
export async function readJson<T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> {
  let body: unknown;
  try {
    const text = await c.req.text();
    body = text ? JSON.parse(text) : undefined;
  } catch {
    fail(400, 'Corps JSON invalide.');
  }
  const r = schema.safeParse(body);
  if (!r.success) {
    const issue = r.error.issues[0];
    const field = issue?.path.join('.') || 'corps';
    // Les messages personnalisés (en français) finissent par un point ; ceux de zod non.
    const msg = issue?.message?.endsWith('.') ? issue.message : `Champ invalide : ${field}.`;
    fail(400, msg);
  }
  return r.data;
}
