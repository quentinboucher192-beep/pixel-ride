-- Réglages de chaque appareil abonné (admin → ALERTES) : alertes reçues (départ, arrivée, messages
-- du chat) et message répété pendant une sortie ou une simulation (toutes les `repeat_min` minutes).
-- Remplacent les notifications programmées par date.
ALTER TABLE push_subscriptions ADD COLUMN prefs TEXT;
ALTER TABLE push_subscriptions ADD COLUMN repeat_min INTEGER;
ALTER TABLE push_subscriptions ADD COLUMN repeat_text TEXT;
ALTER TABLE push_subscriptions ADD COLUMN repeat_last_at INTEGER;
DROP TABLE IF EXISTS push_schedules;
