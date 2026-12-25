-- Les simulations préviennent les abonnés comme les vraies sorties (option « Aussi pour les simulations »
-- désormais cochée par défaut, et cochée pour tout le monde ici) ; raison du dernier refus d'un appareil
-- (code HTTP et motif du service de notifications) pour la voir dans l'admin.
UPDATE settings SET value = json_set(value, '$.sims', json('true')) WHERE key LIKE '%push.prefs' AND json_valid(value);
ALTER TABLE push_subscriptions ADD COLUMN last_error TEXT;
