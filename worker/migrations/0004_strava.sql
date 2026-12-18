-- Envoi des sorties terminées sur Strava : état, activité créée et dernière erreur.
-- strava_status : NULL (rien demandé), 'queued', 'uploading', 'done', 'duplicate', 'error'.
ALTER TABLE sessions ADD COLUMN strava_status TEXT;
ALTER TABLE sessions ADD COLUMN strava_activity_id TEXT;
ALTER TABLE sessions ADD COLUMN strava_error TEXT;
