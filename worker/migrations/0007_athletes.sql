-- Plusieurs personnes suivies : chacune a son nom, sa page (/p/<slug>), sa couleur, son poids et
-- le téléphone qui lui est relié (seule l'empreinte SHA-256 de son jeton est rangée).
-- La personne « main » est celle d'avant : le secret DEVICE_TOKEN reste le sien.
CREATE TABLE athletes (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#ffcc33',
  mass_kg REAL NOT NULL DEFAULT 75,
  token_hash TEXT,
  paired_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_athletes_token ON athletes(token_hash) WHERE token_hash IS NOT NULL;

-- Reprend le nom et le poids réglés jusque-là (le poids est déjà celui de la personne, migration 0006).
INSERT INTO athletes (id, slug, name, color, mass_kg, created_at)
SELECT
  'main',
  COALESCE(NULLIF(lower(replace(replace(replace(replace(trim(n.name), ' ', '-'), '.', ''), '''', ''), '/', '')), ''), 'moi'),
  n.name,
  '#ffcc33',
  COALESCE((SELECT CAST(value AS REAL) FROM settings WHERE key = 'massKg'), 75),
  CAST(strftime('%s', 'now') AS INTEGER) * 1000
FROM (SELECT COALESCE(NULLIF(trim((SELECT json_extract(value, '$') FROM settings WHERE key = 'riderName')), ''), 'Le cycliste') AS name) AS n;

-- Chaque sortie appartient à une personne ; une seule sortie en cours par personne.
ALTER TABLE sessions ADD COLUMN athlete_id TEXT NOT NULL DEFAULT 'main';
CREATE INDEX idx_sessions_athlete ON sessions(athlete_id, status, started_at);

-- Alertes : personnes suivies par chaque navigateur (tableau JSON d'identifiants ; NULL : toutes).
ALTER TABLE push_subscriptions ADD COLUMN athletes TEXT;

-- L'ancien code d'appairage (une seule personne) ne sert plus.
DELETE FROM settings WHERE key = 'device.pairing';
