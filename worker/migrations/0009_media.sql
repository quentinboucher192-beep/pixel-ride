-- Photos et vidéos de la personne pendant une sortie : un message de la personne avec un fichier
-- (R2 sessions/<sortie>/media/<message>.jpg|.mp4, image d'attente <message>.poster.jpg).
-- visible_at : heure à partir de laquelle les spectateurs la voient (différé de diffusion).
ALTER TABLE messages ADD COLUMN media TEXT;
ALTER TABLE messages ADD COLUMN visible_at INTEGER;
CREATE INDEX idx_messages_media ON messages(session_id, created_at) WHERE media IS NOT NULL;
