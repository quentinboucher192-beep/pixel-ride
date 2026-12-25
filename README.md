# QUE DES WATTS

Suivi en direct d'une sortie vélo sur un parcours GPX, façon jeu vidéo rétro.

- **Le site** (Cloudflare Workers) : écran titre, « niveaux » (les parcours), et dès qu'un enregistrement
  démarre, le **direct prend tout le site**. On y voit :
  - un HUD : vitesse, moyennes, pente, D+ restant, distance, température, vent relatif, pauses, chrono,
    heure d'arrivée estimée, batterie ;
  - une vue rétro du parcours, et la vraie carte en un appui ;
  - le profil façon jeu de plateforme, le zoom, et le **rembobinage** du direct (×1 à ×300) ;
  - un chat pour encourager le cycliste.

  À la fin : écran **STAGE CLEAR** puis replay.
- **L'administration** (`/admin/`, protégée par Cloudflare Access) : import des GPX, nommage,
  checkpoints et segments posés sur la carte ou le profil, sorties, liens de partage, modération,
  zones de confidentialité.
- **L'application Android privée** (`android/`) : liste des parcours du site, bouton
  **● ENREGISTRER**, enregistrement robuste (écran éteint, hors réseau), partage du lien du direct,
  messages des amis en notifications, relayées sur la **montre Garmin** par Garmin Connect.

## Nouveautés de l'éditeur et du site

- **Côtes autour du parcours (bouton CÔTES de l'éditeur)** : toutes les montées des routes revêtues
  ouvertes aux vélos à moins de 10 km du tracé sont surlignées sur la carte (couleur selon le type :
  montée, grosse montée, raidard). Un clic sur une côte, sur la carte ou dans la liste, la choisit et
  affiche sa fiche sous la carte : longueur, D+, pente moyenne et max, altitudes du pied et du sommet,
  cotation (barème longueur × pente, de la 4e catégorie au hors catégorie), versant, route, position par
  rapport au parcours (montée ou descendue par le parcours, ou distance au tracé) et profil coloré selon la
  pente. Filtres (types, D+ minimum) et tri. Les routes viennent d'OpenStreetMap (Overpass) ; le relief, en
  France, du RGE ALTI® de l'IGN (modèle du terrain sans les arbres ni les bâtiments : pentes fiables, pente
  max mesurée sur 100 m), ailleurs des tuiles Terrarium (approchées, pente max sur 200 m) ; la fiche indique
  le relief utilisé. Les côtes sont nommées d'après le col ou le lieu habité au sommet
  (« Côte de … », versant précisé si deux côtes ont le même nom). Les ponts et tunnels ne créent pas de
  fausse côte. Les rues des villes et villages sont en option (très nombreuses près des villes : recherche
  bien plus longue). Routes gardées 30 jours (R2) ; si les serveurs OpenStreetMap sont occupés, la page
  réessaie d'elle-même (compte à rebours affiché).
  Petites flèches le long de chaque côte dans le sens de la montée (plus grandes sur la côte choisie,
  même écart à l'écran à tous les zooms). Côte empruntée par le parcours : chaque statistique de la fiche
  est aussi donnée selon les altitudes du tracé (GPX), pour comparer. ENREGISTRER CES CÔTES garde le
  résultat pour ce parcours : il se rouvre aussitôt, sans nouvelle recherche, et n'est visible que dans
  l'éditeur (aucune page ni API publique ne le lit) ; signalé si le tracé a changé depuis, effacé avec le
  parcours.
  Les montées du tracé lui-même (découpage automatique, altitudes du GPX) s'ajoutent à la liste, en
  pointillés sur la carte (case à décocher) : chacune est rapprochée de la côte trouvée qu'elle emprunte et
  sa fiche donne, sous chaque valeur, la même mesure selon le relief IGN. Au survol du petit profil d'une
  côte (souris, doigt ou flèches du clavier) : pente exacte de la tranche pointée, distance depuis le pied
  et altitude.
  Dans MODIFIER LE TRACÉ, les côtes restent sur la carte (celles du panneau, sinon enregistrées, sinon
  recherche à la demande) : un clic ouvre la fiche, avec PASSER PAR CETTE CÔTE (portion redessinée) ou
  PROLONGER LE DÉPART / L'ARRIVÉE PAR CETTE CÔTE, qui reprennent son tracé exact du pied au sommet.
- **Météo du départ (bouton MÉTÉO de l'éditeur)** : prévisions heure par heure d'Open-Meteo sur les 7
  prochains jours, en quelques dizaines de points du parcours. Pour chaque heure de départ et la vitesse
  moyenne choisie, la page calcule ce que vous rencontrerez à l'heure où vous passerez à chaque endroit :
  vent de face ou de dos selon votre direction (le vent de dos ne compense qu'à moitié le vent de face),
  rafales, pluie reçue en route, températures et ressenti, part du trajet de nuit. Chaque départ reçoit une note de 0 à 100 :
  la moyenne, sur tout le temps passé en selle, de la note des conditions à chaque instant (grille
  jours × heures en couleurs), les 3 meilleurs départs sont proposés, et le détail d'un départ donne les
  conditions kilomètre par kilomètre. Prévisions gardées 30 min en cache ; réservé à l'éditeur.
- **Téléphone : la page défile enfin au doigt.** Un doigt fait défiler la page, même sur la carte, la vue
  rétro ou le profil ; deux doigts déplacent et zooment la carte ou la vue (un rappel « deux doigts »
  s'affiche au besoin). Le profil se parcourt en glissant à l'horizontale. Vue moins haute sur téléphone
  (le HUD apparaît sans défiler), et la liste des messages ne retient plus le doigt quand elle arrive au
  bout. Même règle pour les cartes et le profil de l'éditeur (les repères se glissent toujours d'un doigt).
- **Direct plus lisible avec un parcours découpé** : seules les montées sont annoncées. Un **raidard** ou une
  **grosse montée** a son annonce et son son à part, les plats et les descentes passent sans bruit, et la fin
  d'une montée donne son temps. Nouvelle tuile **PROCHAINE MONTÉE** dans le HUD (direct, replays,
  simulations) : nom, distance jusqu'au pied, heure estimée, longueur, pente moyenne et max, D+.
- **Aperçu des liens partagés** (WhatsApp, Messenger, Telegram…) : titre, description et image pixel-art du
  profil propres à chaque page, avec un badge **EN DIRECT** pendant une sortie (le parcours n'est nommé que
  si le direct est public ou avec le lien d'invitation), **SIMULATION** ou **REPLAY**.
- **Tri des segments** partout où ils sont listés (éditeur, aperçu du découpage, page d'un parcours) :
  ordre du parcours, type, longueur, D+, pente moyenne, pente max ou nom, sens inversable, choix retenu.
  Le tableau des segments du récap (fin de sortie, replays) se trie en cliquant sur ses colonnes
  (ordre, temps, vitesse moyenne). Un segment qui finit au bout du parcours est désormais chronométré
  à l'arrivée.
- **Découpage automatique (bouton DÉTECTER)** dans l'éditeur : tout le parcours est découpé bout à bout en
  **plats**, **montées**, **grosses montées** (D+ ≥ 100 m), **raidards** (montée de 1,2 km au plus à 6 % ou
  plus) et **descentes**. Aperçu coloré sur le profil et la carte, seuils réglables, types à garder au choix,
  « VOIR » pour étirer le profil sur un segment ; l'enregistrement remplace les segments du parcours. Les
  bornes tombent au pied et au sommet ; les replats et petites bosses sont absorbés.
- **Zoom étiré du profil** dans l'éditeur : molette (autour du curseur), double-clic, pincement à deux
  doigts, boutons − / + / TOUT, touches + − 0 ; le mini-profil du parcours entier encadre la portion
  affichée (la glisser pour se déplacer, ou Maj + glisser sur le profil). « VOIR » une montée étire
  aussi le profil sur elle.
- **Sons d'interface** 8 bits (WebAudio, aucun fichier) sur chaque clic du site et de l'admin, au
  clavier aussi : bip de menu, bascule qui monte ou descend, arpège de validation, retour, suppression,
  et sur les raccourcis du direct. Activés par défaut ; le bouton **SON** (écran titre, barre du haut,
  direct, admin) les coupe, et le choix est retenu.
- **Nouveau nom : QUE DES WATTS** partout où le nom s'affiche (logo, écran titre, onglet, partage,
  fichiers GPX exportés, application Android). Le dépôt et les identifiants techniques gardent
  « pixel-ride ». Sur téléphone, les boutons du haut passent sous le logo au lieu d'être tronqués.
- **Écran titre** : un grimpeur en maillot à pois enchaîne les cols sans jamais redescendre ni
  rouler à plat (4 % au minimum, un mur à 21 % dans chaque col, en danseuse au-dessus de 18 %). Des
  bornes « sommet à N km » et un panneau COL avec l'altitude jalonnent la route, inclinés comme
  elle. Le décor passe de l'herbe aux rochers puis à la neige ; D+ grimpe, D- reste à 0. Le
  mouvement est figé si le système demande moins d'animations.
- **Flux de vent réels** sur la vue rétro et la vraie carte. Des particules animées suivent le
  vent et laissent une traînée colorée selon sa force, du blanc (calme) au rouge (plus de 55 km/h).
  Le champ vient de vraies prévisions Open-Meteo : une grille de 7 × 7 points autour du parcours et
  une de 5 × 5 cinq fois plus large pour les vues dézoomées, interpolées entre les points. Il est
  donné à l'heure affichée : en direct, en simulation diffusée, en aperçu local et en replay, dans
  les 90 derniers jours. Le serveur garde les grilles en cache : 30 minutes pour l'heure en cours,
  une semaine pour une heure passée. Les flux suivent la carte, et leur nombre suit la taille de la
  vue. Si la grille manque, c'est le vent mesuré au cycliste qui est utilisé. Si le système demande
  moins d'animations, des lignes de courant fixes remplacent les particules.
- **Trace colorée selon le vent** (avec les flux) : en chaque point, le vent réel est projeté sur le
  sens de la marche, calculé sur environ 300 m. La trace est bleue de dos (foncé au-delà de
  12 km/h), grise de côté ou par vent calme, et rouge de face (foncé au-delà de 12 km/h). Une petite
  légende s'affiche sur la vue. Le bouton sous ⌖ (ou la touche V) affiche ou masque les flux et la
  trace colorée ; masqués, on retrouve le chemin et les couleurs des segments. Ce choix est retenu.
- **Profil de l'éditeur** : au survol (ou flèches du clavier), km, altitude et pente sous le curseur,
  avec le point correspondant sur la carte. « VOIR » sur une montée proposée ou un segment la repère
  sur le profil et la carte (début et fin) et zoome dessus.
- **Modifier le tracé** (admin) : déplacer des points (poignées), supprimer un point (clic droit sur sa
  poignée : le tracé va droit entre ses voisines), ajouter un virage, prolonger le départ ou l'arrivée,
  supprimer / garder / redessiner une portion choisie sur le profil, SÉLECTION AU CARRÉ (dessiner un
  rectangle sur la carte : tous les points du tracé dedans sont supprimés, chaque trou relié en ligne
  droite, Suppr au clavier), inverser le sens, annuler / rétablir (Ctrl+Z / Ctrl+Y). À l'enregistrement, l'altitude des portions modifiées
  est complétée et checkpoints et segments sont recalés.
- **Sélection du niveau** : chaque carte indique le nombre de replays du parcours (vraies sorties,
  comptées seulement si le direct est public, et simulations).
- **Strava** (admin → RÉGLAGES → STRAVA, ou l'application → RÉGLAGES) : une fois le compte relié, chaque
  sortie terminée devient une activité Strava toute seule, avec sa trace et une description (parcours,
  temps, vitesses, pauses, kcal, montées, messages des amis, lien du replay). Les simulations arrivées
  au bout sont envoyées en « sortie virtuelle », nommées « SIMULATION · … » et gardées hors du fil des
  abonnés (réglable, et choix à chaque lancement). En cas de panne de Strava, l'envoi est réessayé ;
  bouton ENVOYER SUR STRAVA pour une ancienne sortie (onglet SORTIES ou historique de l'application).
- **Alertes** (bouton 🔔 ALERTES du site) : les amis reçoivent une notification sur leur téléphone ou
  leur ordinateur au départ, à l'arrivée et quand le cycliste leur écrit depuis l'application
  (🔔 NOTIFIER LES AMIS) ou l'admin (PERSONNES → ALERTES). Chacun choisit qui suivre. Sans compte ni appli ; sur iPhone, depuis
  l'icône ajoutée à l'écran d'accueil. Voir [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md).
- **Admin → ALERTES** : tous les appareils abonnés aux alertes (type d'appareil, personnes suivies,
  dernière alerte reçue ; ESSAI, RETIRER) et, pour chacun, ses réglages : alertes de départ, d'arrivée,
  des messages du chat, et un message répété toutes les X minutes pendant les sorties et simulations.
- **Photos et vidéos pendant la sortie** (bouton 📷 de l'application) : une photo réduite ou une
  courte vidéo, sans métadonnées (le serveur retire la position GPS et l'appareil des fichiers).
  Elles s'affichent dans les messages du direct, en visionneuse, sur la carte (repère 📷 à l'endroit
  de la prise de vue, sauf dans une zone de confidentialité) et dans le replay (galerie, « VOIR CE
  MOMENT »).
- **Sorties annoncées** (admin : panneau « ANNONCER UNE SORTIE » de l'éditeur d'un parcours ; ou
  l'application) : « samedi à 9 h, tel parcours », avec un mot facultatif. L'annonce est visible de tous
  sur l'accueil, la page de la personne et celle du parcours, avec un compte à rebours, jusqu'au départ.
  Les abonnés aux alertes sont prévenus à l'annonce, la veille à 19 h et une heure avant.
- **Plusieurs personnes suivies** (admin → PERSONNES) : chacune a sa fiche, son QR code d'appairage,
  sa page `/p/<nom>`, son compte Strava et son poids (réglés depuis son téléphone). Plusieurs directs
  en même temps s'affichent sur une carte commune, chacun dans sa couleur.
- **Appairage du téléphone par QR code** (admin → PERSONNES → TÉLÉPHONE) : l'application se relie au
  serveur sans recopier le jeton ; un jeton propre à chaque téléphone.
- **Garmin Connect** : Garmin n'ouvre pas d'API d'envoi aux particuliers ; chaque sortie (simulations
  comprises) se télécharge en GPX (onglet SORTIES, ou bouton GPX de l'historique de l'application) puis
  s'importe sur connect.garmin.com → Importer des données. Voir [docs/STRAVA.md](docs/STRAVA.md).
- **Simulation depuis le téléphone** : la page d'un parcours de l'application a un bouton SIMULER
  (accélération, vitesse, envoi Strava) ; la progression s'affiche et la simulation s'arrête d'un appui.
- **Détection de la montre** (application → RÉGLAGES → MONTRE GARMIN) : Garmin Connect installé, accès
  aux notifications accordé, montre Garmin appairée et connectée en Bluetooth, notification test.
- **Exporter en GPX** : trace et checkpoints (bouton dans l'éditeur et la liste des parcours).
- **Aperçu local** : `/simulation/<slug>` (bouton « ▶ APERÇU LOCAL » sur la page d'un parcours) :
  un cycliste virtuel roule le parcours en temps accéléré dans le vrai lecteur du direct (HUD,
  checkpoints, segments, pauses, rembobinage). Il tourne seulement dans ce navigateur : un autre
  onglet ou un autre appareil ne le voit pas. Connecté en admin, « DIFFUSER À TOUS » le lance en
  vrai direct.
- **Simulation diffusée** (admin : panneau « SIMULER EN DIRECT » de l'éditeur, ou bouton
  « ▶ SIMULER EN DIRECT POUR TOUS » de la page du parcours quand on est connecté) : le serveur fait
  rouler un cycliste virtuel (×1 à ×300) ; tout le site, sur n'importe quel PC ou téléphone, affiche
  ce direct (mention SIMULATION ×N), exactement comme vos amis verront le vrai. Une vraie sortie
  lancée depuis l'application l'arrête aussitôt. Terminée, elle rejoint les replays du parcours.
  Avec plusieurs personnes (onglet PERSONNES), on en coche plusieurs, chacune avec sa vitesse : elles
  partent ensemble et s'affichent sur la carte commune. Une personne créée pour essayer se supprime
  avec ses replays de simulation.
- **Replays** : lecture ×1 à ×1200 ; l'admin connecté peut supprimer un replay depuis la page du
  parcours (ou la page Sorties de l'administration).
- **Altitude sur le profil du direct** : échelle d'altitude à gauche et altitude du cycliste au-dessus
  de lui.
- **Écran du direct** : sur ordinateur, il occupe exactement la fenêtre ; les deux colonnes ont la
  même hauteur en direct, en replay et en aperçu, carte ou vue rétro. Les messages défilent dans
  leur cadre (bouton « ▼ N NOUVEAUX » si on relit plus haut). ▶ en plein direct rejoue depuis le
  départ, ● LIVE ramène au direct.
- **Kcal** : estimation de l'énergie dépensée (roulement, air, dénivelé) au poids cycliste + vélo
  réglé dans l'admin (Réglages → Énergie), dans le HUD, le récap et le STAGE CLEAR.
- **Vitesse max** : moyenne sur au moins 3 s de trajet, juste même avec des points espacés.
- **(ADMIN)** à côté de QUE DES WATTS quand on est connecté à l'administration.
- **Musique** : morceau chiptune original joué par le navigateur (aucun fichier), bouton
  « MUSIQUE ON / OFF » sur l'accueil, en haut des pages et de l'écran du direct (séparé de « SON »).
  Coupée par défaut, le choix est retenu ; elle se met en pause quand l'onglet est caché.
- **Domaine** : https://quedeswatts.com (www. affiche le même site ; l'adresse workers.dev reste
  valable pour l'application Android).

## Démarrage rapide (local)

```bash
npm ci
```

```bash
cp worker/.dev.vars.example worker/.dev.vars
```

```bash
npm run db:migrate:local
```

```bash
npm run dev
```

Ouvrez `http://127.0.0.1:8787/admin/` (mot de passe : `ADMIN_PASSWORD` de `worker/.dev.vars`),
importez un GPX, puis faites rouler un faux cycliste :

```bash
npm run simulate -- --url http://127.0.0.1:8787 --token <DEVICE_TOKEN> --route <slug-du-parcours> --factor 20 --reply
```

## Commandes

| Commande | Rôle |
|---|---|
| `npm run dev` | Construit le site et lance `wrangler dev` (port 8787) |
| `npm run dev:web` | Vite avec rechargement à chaud (port 5173, API relayée vers 8787) |
| `npm run typecheck` | Vérification des types (shared, worker, web) |
| `npm test` | Tests unitaires : calculs partagés, Worker et Durable Object (dans workerd) |
| `npm run test:e2e` | Tests de bout en bout Playwright contre un vrai `wrangler dev` |
| `npm run simulate -- …` | Faux appareil qui rejoue un parcours (voir `tools/simulate/simulate.ts`) |
| `npm run db:migrate` | Migrations D1 sur la base distante |
| `npm run deploy` | Build du site et déploiement sur Cloudflare |

## Structure

```
shared/          calculs partagés (GPX, profil, projection, moteur du direct, chronologie)
worker/          Worker Hono : API publique, appareil et admin ; Durable Object LiveSession ; migrations D1
web/             site public et admin (Vite + Preact, Canvas, Leaflet) ; tests e2e Playwright
tools/simulate/  simulateur d'appareil
tools/ci/        préparation de wrangler.jsonc pour le déploiement depuis GitHub
android/         application Android (Kotlin, Jetpack Compose)
docs/            INSTALL, API, GARMIN, DECISIONS
```

## Documentation

- [Installation et mise en ligne](docs/INSTALL.md) : Cloudflare (D1, R2, secrets, Access, Turnstile,
  domaine), APK, coûts.
- [Montre Garmin](docs/GARMIN.md) : recevoir les messages pendant la sortie, détecter la montre.
- [Strava et Garmin Connect](docs/STRAVA.md) : créer les activités automatiquement.
- [Alertes](docs/NOTIFICATIONS.md) : notifications sur les téléphones et ordinateurs des amis.
- [API](docs/API.md) : routes, formats, WebSockets.
- [Décisions](docs/DECISIONS.md) : choix techniques et limites connues.
- [Application Android](android/README.md) : compilation, signature, tests manuels.

## Vie privée

Les spectateurs n'ont besoin d'aucun compte. Le lien du direct n'est pas devinable. Les zones de
confidentialité sont appliquées par le serveur : les points masqués ne sont jamais envoyés aux
spectateurs. Un différé de diffusion est possible. Les adresses IP ne sont stockées que hachées avec
un sel. Le site n'utilise ni traceur ni police ou script tiers (hors Turnstile pour l'anti-spam et
les tuiles de carte).
