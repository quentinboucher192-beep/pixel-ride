-- Sorties annoncées à l'avance (jour, heure, parcours) : affichées sur le site avec un compte à
-- rebours ; alertes aux abonnés à l'annonce, la veille au soir et une heure avant.
CREATE TABLE announcements (
  id TEXT PRIMARY KEY,
  athlete_id TEXT NOT NULL DEFAULT 'main',
  route_id TEXT NOT NULL,
  starts_at INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  notify INTEGER NOT NULL DEFAULT 1,
  -- Rappels traités (envoyés ou sautés) : 1 = la veille, 2 = une heure avant.
  reminded INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX announcements_starts ON announcements (starts_at);
CREATE INDEX announcements_athlete ON announcements (athlete_id, starts_at);
