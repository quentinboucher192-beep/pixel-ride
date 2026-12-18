-- Direct simulé lancé depuis l'admin : facteur d'accélération du temps (NULL pour une vraie sortie).
ALTER TABLE sessions ADD COLUMN sim_factor REAL;
