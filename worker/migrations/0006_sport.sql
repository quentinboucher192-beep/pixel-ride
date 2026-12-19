-- Sport du parcours (vélo, trail, rando) ; chaque sortie garde celui de son départ.
ALTER TABLE routes ADD COLUMN sport TEXT NOT NULL DEFAULT 'bike';
ALTER TABLE sessions ADD COLUMN sport TEXT NOT NULL DEFAULT 'bike';

-- Le poids réglé dans l'admin était « cycliste + vélo » ; c'est désormais le poids de la personne,
-- le matériel étant ajouté selon le sport (vélo : 9 kg). On retire le vélo du réglage enregistré.
UPDATE settings SET value = printf('%g', MAX(30, CAST(value AS REAL) - 9)) WHERE key = 'massKg';
