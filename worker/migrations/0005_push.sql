-- Notifications Web Push : navigateurs abonnés (téléphone, ordinateur) aux alertes du site.
-- `endpoint` : adresse du service de notifications du navigateur (Google, Mozilla, Microsoft, Apple) ;
-- `p256dh` et `auth` : clés publiques du navigateur pour chiffrer le contenu (RFC 8291).
CREATE TABLE push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_ok_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  ip_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX push_subscriptions_ip ON push_subscriptions (ip_hash);
