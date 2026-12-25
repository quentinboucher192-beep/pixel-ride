import { DurableObject } from 'cloudflare:workers';
import type { Env } from '../env';
import { collectDueReminders, nextReminderAt } from '../lib/announcements';
import { collectDueRepeats, nextRepeatAt } from '../lib/pushRepeat';
import { PUSH_BATCH, sendBatch, type PushMessage } from '../lib/push';

/** Messages en attente au plus (les plus anciens sont abandonnés au-delà). */
const MAX_JOBS = 20;
/** Délai minimal entre deux notifications écrites à la main. */
export const MANUAL_GAP_MS = 15_000;

/**
 * File des notifications Web Push (une seule instance, « hub »). Chaque alarme envoie un lot
 * d'abonnés puis programme la suivante : un appel du Worker ne peut pas faire des centaines de
 * requêtes sortantes, une alarme repart avec un compteur neuf.
 */
export class PushHub extends DurableObject<Env> {
  private sql: SqlStorage;
  private running = false;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      'CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, message TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, sent INTEGER NOT NULL DEFAULT 0)',
    );
    this.sql.exec('CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  }

  async enqueue(msg: PushMessage): Promise<{ pending: number }> {
    this.addJob(msg);
    // Envoi tout de suite, même si l'alarme attendait un rappel plus tard.
    await this.armAt(Date.now());
    return { pending: this.pending() };
  }

  private addJob(msg: PushMessage) {
    this.sql.exec('INSERT INTO jobs (message) VALUES (?)', JSON.stringify(msg));
    this.sql.exec('DELETE FROM jobs WHERE id NOT IN (SELECT id FROM jobs ORDER BY id DESC LIMIT ?)', MAX_JOBS);
  }

  /** Avance l'alarme à t si elle sonne plus tard (ou pas du tout). */
  private async armAt(t: number) {
    const current = await this.ctx.storage.getAlarm();
    if (current == null || t < current) await this.ctx.storage.setAlarm(Math.max(t, Date.now()));
  }

  /** Heure gardée ici pour ne pas relire D1 à chaque lot (rappels des annonces, notifications programmées). */
  private timer(key: 'remindAt' | 'repeatAt'): number | null {
    const row = this.sql.exec<{ value: string }>('SELECT value FROM kv WHERE key = ?', key).toArray()[0];
    return row ? Number(row.value) : null;
  }

  private setTimer(key: 'remindAt' | 'repeatAt', t: number | null) {
    if (t == null) this.sql.exec('DELETE FROM kv WHERE key = ?', key);
    else this.sql.exec('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(t));
  }

  /** Prochaine échéance (rappel ou message répété), null s'il n'y en a pas. */
  private nextTimer(): number | null {
    const ts = [this.timer('remindAt'), this.timer('repeatAt')].filter((t): t is number => t != null);
    return ts.length ? Math.min(...ts) : null;
  }

  /** Après une annonce, un départ ou un réglage d'appareil : recalcule les échéances. */
  async planReminders(): Promise<{ remindAt: number | null; repeatAt: number | null }> {
    const [remindAt, repeatAt] = await Promise.all([nextReminderAt(this.env), nextRepeatAt(this.env)]);
    this.setTimer('remindAt', remindAt);
    this.setTimer('repeatAt', repeatAt);
    const next = this.nextTimer();
    if (next != null) await this.armAt(next);
    return { remindAt, repeatAt };
  }

  /** Notification manuelle permise ? (au plus une toutes les 15 s par personne) */
  async allowManual(now: number, athleteId = 'main'): Promise<{ ok: boolean; waitMs: number }> {
    const key = athleteId === 'main' ? 'manual' : `manual:${athleteId}`;
    const row = this.sql.exec<{ value: string }>('SELECT value FROM kv WHERE key = ?', key).toArray()[0];
    const last = row ? Number(row.value) : 0;
    if (now - last < MANUAL_GAP_MS) return { ok: false, waitMs: MANUAL_GAP_MS - (now - last) };
    this.sql.exec('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, String(now));
    return { ok: true, waitMs: 0 };
  }

  private pending(): number {
    return this.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM jobs').one().n;
  }

  override async alarm(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      // Rappels des sorties annoncées arrivés à échéance : mis en file comme les autres alertes.
      const remindAt = this.timer('remindAt');
      if (remindAt != null && remindAt <= Date.now()) {
        try {
          const due = await collectDueReminders(this.env);
          for (const m of due.messages) this.addJob(m);
          this.setTimer('remindAt', due.next);
        } catch (e) {
          console.error('Rappels des sorties annoncées impossibles', e);
          this.setTimer('remindAt', Date.now() + 5 * 60_000); // nouvel essai dans 5 min
        }
      }
      // Messages répétés pendant une sortie : chacun à son seul appareil, envoyés tout de suite.
      const repeatAt = this.timer('repeatAt');
      if (repeatAt != null && repeatAt <= Date.now()) {
        try {
          const due = await collectDueRepeats(this.env, this.env.PUBLIC_URL ?? '');
          await Promise.allSettled(due.messages.map((d) => sendBatch(this.env, d.msg, 0, 1, d.endpoint)));
          this.setTimer('repeatAt', due.next);
        } catch (e) {
          console.error('Messages répétés impossibles', e);
          this.setTimer('repeatAt', Date.now() + 60_000);
        }
      }
      await this.sendOneBatch();
      const next = this.pending() > 0 ? Date.now() + 250 : this.nextTimer();
      if (next != null) await this.ctx.storage.setAlarm(Math.max(next, Date.now()));
    } finally {
      this.running = false;
    }
  }

  private async sendOneBatch() {
    const job = this.sql.exec<{ id: number; message: string; cursor: number; sent: number }>('SELECT * FROM jobs ORDER BY id LIMIT 1').toArray()[0];
    if (!job) return;
    const msg = JSON.parse(job.message) as PushMessage;
    // Trop vieux pour être encore utile (ex. « C'est parti ! » le lendemain) : abandonné.
    if (Date.now() - msg.createdAt > msg.ttl * 1000) {
      this.sql.exec('DELETE FROM jobs WHERE id = ?', job.id);
      return;
    }
    try {
      const res = await sendBatch(this.env, msg, job.cursor, PUSH_BATCH);
      if (res.done) this.sql.exec('DELETE FROM jobs WHERE id = ?', job.id);
      else this.sql.exec('UPDATE jobs SET cursor = ?, sent = sent + ? WHERE id = ?', res.lastId, res.sent, job.id);
    } catch (e) {
      console.error('Envoi des notifications impossible', e);
      this.sql.exec('DELETE FROM jobs WHERE id = ?', job.id);
    }
  }
}
