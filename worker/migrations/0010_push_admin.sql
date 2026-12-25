-- Admin → ALERTES : appareil de chaque abonné (libellé approximatif tiré du navigateur, jamais
-- l'en-tête complet) et notifications programmées qui se répètent (toutes les X minutes à semaines).
ALTER TABLE push_subscriptions ADD COLUMN device TEXT;

CREATE TABLE push_schedules (
  id TEXT PRIMARY KEY,
  -- Personne au nom de qui part la notification (ses abonnés seulement) ; NULL : tous les abonnés.
  athlete_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  every_min INTEGER NOT NULL,
  next_at INTEGER NOT NULL,
  until_at INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_at INTEGER,
  sent_count INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_push_schedules_next ON push_schedules (next_at) WHERE enabled = 1;
