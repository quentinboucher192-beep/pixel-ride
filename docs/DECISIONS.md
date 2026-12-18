# Décisions

Choix faits pendant la réalisation quand le cahier des charges laissait une marge, avec leur raison.
Les numéros de section renvoient au prompt d'origine.

## Configuration

- **Domaine, e-mail admin, modèle de montre et version d'Android non fournis.** Rien n'est écrit en dur :
  le domaine et l'adresse se règlent dans `worker/wrangler.jsonc` (ou les variables GitHub du
  déploiement), la montre n'intervient que par Garmin Connect (aucune dépendance au modèle), et
  l'application vise minSdk 26 comme demandé.
- **`ACCESS_AUD` est un secret**, pas une variable : il n'apparaît plus dans `vars` pour que
  `wrangler deploy` ne l'écrase pas (Cloudflare refuse une variable et un secret de même nom).
- **Identifiant D1** : ce n'est pas un secret ; il va dans `wrangler.jsonc` ou dans la variable GitHub
  `D1_DATABASE_ID`, que `tools/ci/prepare-wrangler.mjs` injecte avant le déploiement.
- **Déploiement automatique** depuis `main`, mais seulement si les secrets Cloudflare existent dans
  GitHub : un dépôt fraîchement créé n'échoue pas à chaque push.

## Architecture

- **Monorepo npm** (`shared`, `worker`, `web`, `tools/simulate`) : les calculs (profil, projection
  sur le parcours, D+ restant, pauses, segments, vent relatif, heure d'arrivée) vivent une seule fois
  dans `shared/` et servent au Worker, au rembobinage du site et au simulateur.
- **Un Durable Object par sortie** (`LiveSession`, stockage SQLite) : il reçoit les points, calcule les
  stats, diffuse en WebSocket (hibernation) et archive la trace dans R2 à la fin
  (`full.json` pour l'admin, `public.json` sans les points masqués). D1 garde les parcours, sorties,
  messages, bannissements et réglages.
- **Deux moteurs dans le DO** : un sur tous les points (stats de l'appli, export GPX), un sur les seuls
  points diffusables (zones privées et différé appliqués) qui alimente les spectateurs.
- **Messages stockés dans D1** (et non seulement dans le DO) : l'admin les modère sur toutes les sorties,
  et le replay les retrouve après la fin du direct.
- **Accusé de réception** : `POST /api/device/messages/:mid/ack` (identifiant de message global),
  utilisable par le WebSocket comme par la file d'attente de l'appli.
- **Pause** : automatique sous `pauseSpeedKmh` pendant `pauseDelayS` secondes, ou manuelle depuis
  l'appli. Les pauses manuelles sont enregistrées comme « contrôles » horodatés, rejoués à l'identique
  par le moteur de rembobinage.
- **Signal perdu** après 60 s sans point (hors pause manuelle) ; **arrêt automatique** d'une sortie
  oubliée après 12 h sans point.
- **Hors piste** : plus de 50 m du tracé pendant plus de 20 s.
- **Le résumé de fin** (STAGE CLEAR) inclut le nombre de messages reçus.

## Site

- **Jeton de partage par sortie** : chaque enregistrement crée un nouveau lien `…/live?k=…`
  (régénérable dans l'admin, ce qui coupe l'ancien). Visibilité « lien secret » par défaut, « public »
  en option dans les réglages.
- **État du site interrogé toutes les 30 s** (et au retour sur l'onglet) ; le WebSocket ne s'ouvre que
  dans la vue du direct.
- **Écran STAGE CLEAR** pendant `stageClearHours` (6 h par défaut) après la fin, refermable
  (mémorisé pour la session du navigateur) ; l'admin le voit aussi.
- **Rembobinage calculé dans le navigateur** à partir des points publics, avec le même moteur que le
  serveur : aucune requête par instant affiché. Pendant un passage en zone privée, il n'y a pas de point
  et la position affichée est interpolée entre la sortie et l'entrée de la zone (points déjà publics).
- **Points reçus dans le désordre** (rattrapage après coupure pendant que le WebSocket livre déjà les
  suivants) : le client reconstruit sa chronologie au lieu d'insérer approximativement.
- **Polices** : le prompt demandait Press Start 2P pour les titres, mais cette police dessine les
  majuscules accentuées (É, È, À) à la taille des minuscules (« ARRIVéE »). Les titres, étiquettes et
  boutons utilisent donc **Silkscreen** (pixel, accents corrects) ; Press Start 2P reste pour le logo,
  PRESS START et STAGE CLEAR, textes sans accents. VT323 sert au texte courant. Les trois polices
  (licence OFL) sont servies par le site lui-même : pas de Google Fonts, `font-src 'self'`.
  L'application Android suit la même règle.
- **Graphismes** : sprites et décors dessinés par le code (pixel art procédural), aucun élément repris
  d'un jeu existant.
- **Fond de carte** : CyclOSM par défaut, OpenStreetMap et OpenTopoMap au choix. Le site envoie
  `Referrer-Policy: no-referrer`, mais les tuiles sont demandées avec `strict-origin` comme l'exige la
  politique d'usage d'OpenStreetMap.
- **Profil miniature** : 64 altitudes calculées à l'import et gardées dans D1 (`routes.mini`) pour
  dessiner les cartes « niveau » sans charger chaque profil complet.
- **Nom du cycliste** réglable (`riderName`, « Le cycliste » par défaut) : il s'affiche dans le chat
  du direct et sur l'écran de fin.
- **Son** désactivé par défaut (activable), **effet CRT** désactivé si l'utilisateur préfère réduire
  les animations.

## Administration

- **Cloudflare Access** comme demandé, avec vérification du JWT par le Worker (signature, émetteur,
  audience, liste d'e-mails facultative). **Mot de passe de secours** (`ADMIN_PASSWORD`, cookie signé
  `HttpOnly; Secure; SameSite=Strict`) seulement tant qu'Access n'est pas configuré : Access exige un
  domaine personnalisé pour ne protéger que l'admin, et le site doit pouvoir s'essayer avant.
- **Admin servie par `/admin/`** (page séparée, navigation par `#…`) : un seul chemin à protéger dans
  Access, et le code de l'admin n'est jamais chargé par les spectateurs.
- **Segments proposés automatiquement** (montées détectées à l'import) : AJOUTER ou REJETER ; les
  suggestions rejetées sont mémorisées dans le navigateur de l'admin.
- **Checkpoints et segments recalés sur le tracé** : un clic sur la carte est projeté sur le parcours ;
  remplacer le GPX recale les checkpoints et segments existants par leur distance.
- **GPX sans altitude** : l'altitude est complétée à l'import par l'API d'élévation d'Open-Meteo
  (le tracé est de toute façon publié sur le site).

## Sécurité et vie privée

- **Zones de confidentialité côté serveur** : les points d'une zone ne sont jamais diffusés ni écrits
  dans la trace publique. Pendant ce temps, les stats diffusées sont marquées masquées, sans position
  ni vitesse, et tout ce qui trahirait la position (distance faite et restante, D+ restant, pente,
  prochain checkpoint, segment, hors piste) reste figé sur la dernière valeur visible. Seuls le chrono,
  les pauses et la batterie avancent. Les passages de checkpoints et les segments franchis dans la
  zone ne sont pas annoncés.
- **Limite connue** : le tracé du parcours importé, lui, est public. Pour ne pas révéler son domicile,
  faire commencer le GPX du parcours en dehors de la zone (le départ réel peut être chez soi : ces
  points-là restent masqués).
- **Météo** : la position envoyée à Open-Meteo est arrondie au centième de degré (~1 km) ; la météo
  diffusée ne contient pas de coordonnées.
- **Différé de diffusion** (0 à 15 min) : il retarde les points et les stats, pas les messages.
- **Même origine uniquement** sur toute l'API : aucune en-tête CORS, et toute requête portant un
  en-tête `Origin` d'un autre site (WebSocket compris) est refusée. L'appli Android n'envoie pas
  d'`Origin`.
- **Turnstile au premier message seulement**, puis un laissez-passer signé valable 24 h ; limitation à
  6 messages par minute et par IP hachée (binding Rate Limiting), 10 tentatives de connexion admin par
  minute.
- **Points GPS** : au plus 60 s dans le futur et 7 jours dans le passé, heures strictement croissantes
  (renvoi idempotent), vitesse > 120 km/h et précision > 100 m rejetées, lots de 1 000 points maximum,
  GPX de 15 Mo maximum.

## Application Android

- **Versions** : AGP 8.13 et Gradle 8.14 (compileSdk et targetSdk 36, minSdk 26) ; viser l'API 37
  demanderait AGP 9 et Gradle 9.
- **Logique dans un module Kotlin pur** (`:core` : client HTTP, tampon d'envoi, WebSocket, messages,
  formats français, profil) testable sans téléphone ; `:app` (Compose) ne contient que l'Android.
- **Effacement du tampon** jusqu'au plus grand de `ack` et de l'heure du dernier point du lot accepté :
  un point refusé en fin de lot n'est pas renvoyé indéfiniment. Un lot refusé (400) est coupé en deux
  jusqu'à isoler le point fautif ; un 413 divise la taille des lots.
- **Pause, reprise et arrêt** passent par la même file que les points, dans l'ordre chronologique :
  hors réseau, rien ne se perd ni ne se croise.
- **Trois actions par notification** (limite d'Android) : « 👍 », « Merci ! » et « Répondre », qui
  propose aussi « À fond ! » et la saisie libre.
- **Troisième canal « Alertes »** (réglages manquants, envoi refusé, réponse non envoyée, fin de
  sortie) en plus des canaux « Enregistrement » et
  « Messages des amis » : les messages restent seuls sur leur canal.
- **Localisation en arrière-plan** déclarée (facultative) pour que l'enregistrement reprenne si Android
  a tué l'appli.
- **Pas de minification** de la release (APK personnelle : robustesse de la sérialisation et de Room
  avant la taille).

## Tests

- **Tests de bout en bout** contre un vrai `wrangler dev` (D1, R2 et Durable Objects locaux, base
  effacée à chaque lancement), données créées par l'API comme le ferait l'appli. Ils ne dépendent ni
  des tuiles de carte ni de la météo (l'API météo pointe vers une adresse locale fermée).
