-- Mini-profil d'altitude (64 valeurs) pour les cartes de la sélection des niveaux.
ALTER TABLE routes ADD COLUMN mini TEXT NOT NULL DEFAULT '[]';
