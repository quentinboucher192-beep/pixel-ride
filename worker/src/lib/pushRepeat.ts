// Message répété de chaque appareil abonné (admin → ALERTES) : envoyé toutes les `repeat_min` minutes,
// seulement pendant une sortie ou une simulation en cours d'une personne que l'appareil suit. Le premier
// part `repeat_min` minutes après le départ ; rien ne part entre deux sorties.
import type { Env } from '../env';
import { athletePath, type PushMessage } from './push';

interface DueRow {
  id: number;
  endpoint: string;
  repeat_min: number;
  repeat_text: string;
  repeat_last_at: number | null;
  live_start: number;
  athlete_id: string;
  athlete_slug: string | null;
  athlete_name: string | null;
}

// Pour chaque appareil avec un message répété : la sortie en cours (vraie ou simulée) la plus ancienne
// parmi les personnes qu'il suit.
const DUE_SQL = `
SELECT p.id, p.endpoint, p.repeat_min, p.repeat_text, p.repeat_last_at,
       s.started_at AS live_start, s.athlete_id, a.slug AS athlete_slug, a.name AS athlete_name
FROM push_subscriptions p
JOIN sessions s ON s.id = (
  SELECT s2.id FROM sessions s2
  WHERE s2.status IN ('live', 'paused')
    AND (p.athletes IS NULL OR EXISTS (SELECT 1 FROM json_each(p.athletes) WHERE json_each.value = COALESCE(s2.athlete_id, 'main')))
  ORDER BY s2.started_at LIMIT 1)
LEFT JOIN athletes a ON a.id = COALESCE(s.athlete_id, 'main')
WHERE p.repeat_min IS NOT NULL AND p.repeat_text IS NOT NULL`;

/** Échéance d'un appareil : `repeat_min` après son dernier envoi, ou après le départ de la sortie en cours. */
const dueAt = (r: DueRow) => Math.max(r.repeat_last_at ?? 0, r.live_start) + r.repeat_min * 60_000;

async function dueRows(env: Env): Promise<DueRow[]> {
  return (await env.DB.prepare(DUE_SQL).all<DueRow>()).results;
}

/** Prochain message répété à envoyer (null : aucune sortie en cours, ou aucun appareil réglé). */
export async function nextRepeatAt(env: Env): Promise<number | null> {
  const rows = await dueRows(env);
  return rows.length ? Math.min(...rows.map(dueAt)) : null;
}

/** Messages répétés arrivés à échéance (un par appareil) et prochaine échéance. */
export async function collectDueRepeats(env: Env, site: string, now = Date.now()): Promise<{ messages: { msg: PushMessage; endpoint: string }[]; next: number | null }> {
  const rows = await dueRows(env);
  const due = rows.filter((r) => dueAt(r) <= now);
  if (due.length) await env.DB.batch(due.map((r) => env.DB.prepare('UPDATE push_subscriptions SET repeat_last_at = ? WHERE id = ?').bind(now, r.id)));
  const messages = due.map((r) => ({
    endpoint: r.endpoint,
    msg: {
      kind: 'repeat',
      title: r.athlete_name ? `${r.athlete_name} 📣` : 'Que des watts 📣',
      body: r.repeat_text,
      url: athletePath(r.athlete_id, r.athlete_slug),
      createdAt: now,
      ttl: Math.min(r.repeat_min * 60, 3600),
      urgency: 'normal',
      site,
    } satisfies PushMessage,
  }));
  const rest = rows.filter((r) => dueAt(r) > now).map(dueAt);
  const again = due.map((r) => now + r.repeat_min * 60_000);
  const all = [...rest, ...again];
  return { messages, next: all.length ? Math.min(...all) : null };
}
