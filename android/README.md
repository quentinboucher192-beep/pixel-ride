# Que des watts — application Android

Application personnelle (APK installée hors Play Store) qui :

- affiche les parcours du site (liste, carte, profil d'altitude, checkpoints, segments), consultables hors ligne ;
- enregistre la sortie avec **● ENREGISTRER** : GPS 1 point/s, envoi par lots au serveur, renvoi
  automatique après une coupure réseau, écran éteint ou appli en arrière-plan ;
- partage le lien du direct avec les amis (feuille de partage Android) ;
- reçoit les messages des amis (WebSocket + secours dans chaque réponse d'envoi) et publie **une
  notification par message** sur le canal « Messages des amis », relayée sur la montre par Garmin Connect ;
- permet de répondre (👍, « Merci ! », « À fond ! » ou réponse libre) depuis l'appli ou la notification.
- envoie des **photos et vidéos** pendant la sortie (panneau 📷 de l'écran EN DIRECT : PHOTO, VIDÉO
  ou GALERIE, légende facultative) : réduites sur le téléphone (photo 1600 px, vidéo 720p, 30 s au
  plus), envoyées en arrière-plan dès que le réseau est là, sans métadonnées cachées ; le site les
  place sur la carte là où elles ont été prises et dans le replay. Après l'arrivée, celles de la
  galerie s'ajoutent pendant 48 h ; **RETIRER** les supprime du site ;
- **annonce une sortie** depuis la page d'un parcours (📅 ANNONCER UNE SORTIE : jour, heure de départ
  en heure française, un mot, alertes des amis abonnés) : affichée sur le site avec un compte à rebours ;
- **simule** une sortie depuis la page d'un parcours (SIMULATION : accélération ×10 à ×300, vitesse
  sur le plat, envoi Strava à l'arrivée), suit sa progression et l'arrête ;
- relie le compte **Strava** (*Réglages* → STRAVA) : le serveur crée l'activité à la fin de chaque
  sortie et de chaque simulation arrivée, avec une description ; l'*Historique* montre l'état de
  l'envoi (renvoi possible) et télécharge le **GPX** de chaque sortie, à importer dans Garmin Connect
  (voir [`docs/STRAVA.md`](../docs/STRAVA.md)) ;
- **détecte la montre Garmin** (*Réglages* → MONTRE GARMIN) : Garmin Connect installé, accès aux
  notifications, batterie, Bluetooth, montre appairée et connectée.

Le serveur fait foi pour toutes les statistiques (vitesse moyenne, D+ restant, pente, pauses, arrivée
estimée…) : l'appli affiche celles renvoyées à chaque lot. Contrat d'API : `docs/API.md` (section appareil).

## Arborescence

```
android/
├── settings.gradle.kts        :core toujours ; :app seulement si un SDK Android est trouvé
├── build.gradle.kts           plugins (AGP chargé seulement si :app est inclus)
├── gradle/libs.versions.toml  versions
├── core/                      Kotlin/JVM pur, testable sans SDK Android
│   └── src/main/kotlin/fr/pixelride/core/
│       ├── api/        client HTTP de l'API appareil (OkHttp), adresse du serveur, cache des parcours
│       ├── model/      modèles JSON (miroir de shared/src/types.ts)
│       ├── profile/    décodage du profil compact (miroir de shared/src/profile.ts)
│       ├── format/     formats français (miroir de shared/src/format.ts)
│       ├── location/   filtre des positions (précision ≤ 30 m, ordre, sauts aberrants)
│       ├── upload/     tampon, envoi par lots, accusés, renvoi avec attente croissante
│       ├── messages/   réception, dédoublonnage, notification puis accusé de réception
│       ├── ws/         WebSocket des messages (reconnexion, ping applicatif)
│       └── recording/  état persistant de l'enregistrement en cours
└── app/                       application Android (Jetpack Compose)
    └── src/main/kotlin/fr/pixelride/app/
        ├── data/       DataStore (réglages), Keystore (jeton chiffré), Room (tampon, messages, historique)
        ├── recording/  service au premier plan (GPS + envoi + WebSocket), WorkManager de secours
        ├── notify/     canaux, notifications, réponses rapides, lecture vocale
        └── ui/         écrans Compose au style rétro (polices Silkscreen, Press Start 2P et VT323, licence OFL)
```

## Compiler

Prérequis : JDK 17 ou plus (21 recommandé) et, pour l'APK, le SDK Android (Android Studio, ou les
« command-line tools ») avec la plateforme 36. Le wrapper Gradle (8.14.3) est fourni.

```bash
cd android
./gradlew :core:test                 # tests de la logique (sans SDK Android)
./gradlew :app:assembleDebug         # APK : app/build/outputs/apk/debug/app-debug.apk
```

Sans SDK Android (ni `local.properties` → `sdk.dir`, ni `ANDROID_HOME`/`ANDROID_SDK_ROOT`), seul
`:core` est inclus : Gradle l'indique au démarrage.

### APK de release signée

La clé de signature reste hors du dépôt. Créer une clé une fois :

```bash
keytool -genkeypair -v -keystore pixelride-release.jks -alias pixelride \
  -keyalg RSA -keysize 4096 -validity 10000
```

Puis compiler avec les variables d'environnement :

```bash
export ANDROID_KEYSTORE_FILE=/chemin/vers/pixelride-release.jks   # ou ANDROID_KEYSTORE_BASE64
export ANDROID_KEYSTORE_PASSWORD=...
export ANDROID_KEY_ALIAS=pixelride
export ANDROID_KEY_PASSWORD=...
./gradlew :app:assembleRelease       # app/build/outputs/apk/release/app-release.apk
```

Sans ces variables, la variante release est désactivée (seule la debug existe). Gardez le keystore en
lieu sûr : une mise à jour de l'APK doit être signée avec la même clé.

### Intégration continue

`.github/workflows/android.yml` (à chaque push touchant `android/`) : JDK 21, SDK Android,
`./gradlew :core:test :app:assembleDebug`, puis `:app:assembleRelease` si les secrets
`ANDROID_KEYSTORE_BASE64` (`base64 -w0 pixelride-release.jks`), `ANDROID_KEYSTORE_PASSWORD`,
`ANDROID_KEY_ALIAS` et `ANDROID_KEY_PASSWORD` sont définis. Les APK sont publiées en artefacts du
workflow (onglet *Actions* → l'exécution → *Artifacts*).

## Installer l'APK sur le téléphone

1. Récupérez l'APK (artefact de la CI ou compilation locale) et copiez-la sur le téléphone
   (câble USB, Google Drive, e-mail…).
2. Ouvrez-la depuis l'application *Fichiers* (ou le navigateur). Android demande d'autoriser
   l'installation d'applications inconnues **pour cette application source** : *Paramètres* →
   *Installer des applis inconnues* → autorisez *Fichiers* (ou Chrome), puis revenez et installez.
3. Avec un câble et le débogage USB : `adb install -r app-release.apk`.

La version debug s'installe à côté de la release (identifiant `fr.pixelride.app.debug`).

Android n'accepte une mise à jour que si elle est signée avec la même clé que l'appli installée.
Les APK de test livrés sont signés avec une clé fixe, gardée hors du dépôt (stockage privé) :
ils s'installent les uns par-dessus les autres. Si Android répond « le package est en conflit
avec un package déjà installé », désinstallez une fois l'ancienne appli, puis réappairez-la par
QR code (ci-dessous) : rien à retaper.

## Premier lancement

**Le plus simple : le QR code.** Dans l'admin du site, *PERSONNES*, sur la fiche de la personne
qui utilisera ce téléphone : **TÉLÉPHONE** → **AFFICHER LE QR CODE D'APPAIRAGE**. Scannez-le avec
l'appareil photo du téléphone, touchez **OUVRIR L'APPLI** puis **RELIER** : l'appli vérifie
l'adresse (HTTPS), échange le code (usage unique, 10 minutes) contre un jeton propre à ce téléphone
et enregistre tout. Le lien `quedeswatts://setup` ne fait rien sans cette confirmation. Sur le
téléphone lui-même, le bouton **OUVRIR DANS L'APPLI** de l'admin fait la même chose. Un nouvel
appairage de la même personne déconnecte son ancien téléphone.

Dans l'appli, *Réglages* → **CE TÉLÉPHONE** montre la personne suivie, ouvre sa page et règle son
poids (watts et kcal du direct). Chacun relie aussi son propre compte Strava (*Réglages* → STRAVA).

À la main :

1. **Adresse du serveur** : le domaine du site, par exemple `velo.mondomaine.fr` (HTTPS imposé ;
   HTTP n'est accepté que pour `localhost` et l'émulateur `10.0.2.2`, pour les essais).
2. **Jeton d'appareil** : la valeur du secret `DEVICE_TOKEN` du Worker (voir `docs/INSTALL.md`).
   Il est chiffré sur le téléphone par une clé AES-256/GCM de l'Android Keystore.
3. **TESTER LA CONNEXION** appelle `GET /api/device/ping` ; **ENREGISTRER** mémorise la configuration.

## Autorisations

| Autorisation | Pourquoi | Quand |
|---|---|---|
| Position précise | enregistrer la trace (1 point/s, précision ≤ 30 m) | au premier ● ENREGISTRER |
| Notifications (Android 13+) | messages des amis, notification d'enregistrement | au premier ● ENREGISTRER |
| Sans optimisation de batterie | éviter qu'Android coupe l'envoi écran éteint | proposé une fois au premier enregistrement, puis dans *Réglages* |
| Position « toujours » (facultatif) | relancer l'enregistrement si Android a tué l'appli | *Réglages* → *Autorisations* |
| Appareils à proximité (Android 12+, facultatif) | détecter la montre Garmin appairée | *Réglages* → MONTRE GARMIN → Bluetooth → RÉGLER |

Pas d'autorisation Appareil photo ni d'accès aux fichiers : PHOTO et VIDÉO ouvrent l'appli Appareil
photo du téléphone, GALERIE le sélecteur de photos d'Android (seul le fichier choisi est lu).

L'écran *Réglages* montre l'état de chaque autorisation avec un bouton **RÉGLER**.

## Notifier les amis

Panneau **🔔 NOTIFIER LES AMIS** sur l'accueil et pendant la sortie : messages tout prêts ou texte
libre, envoyés en notification aux amis abonnés sur le site (bouton 🔔 ALERTES). *Réglages* → même
panneau avec les envois automatiques (départ, arrivée, simulations). Voir `docs/NOTIFICATIONS.md`.

## Montre Garmin

Les messages des amis sont des notifications Android ordinaires du canal **« Messages des amis »**
(importance haute, vibration ; titre = pseudo, texte = message). Garmin Connect les relaie :

1. Garmin Connect doit avoir l'**accès aux notifications** Android (demandé à son installation).
2. Garmin Connect → *Appareils* → votre montre → *Notifications* (ou *Notifications intelligentes*) :
   autorisez **Que des watts** dans la liste des applications.
3. Sur la montre, réglez les notifications **pendant une activité** sur « Afficher » : sinon elles
   sont masquées pendant que la montre enregistre la sortie.
4. *Réglages* de Que des watts → **ENVOYER UN MESSAGE TEST** : vérifie la connexion au serveur puis
   publie une notification de test sur le canal des messages ; elle doit apparaître sur la montre.

*Réglages* → **MONTRE GARMIN** vérifie ce que le téléphone peut lire : Garmin Connect installé, son
accès aux notifications, son optimisation de batterie, le Bluetooth, et la montre Garmin appairée
(reconnue à son nom : Forerunner, fēnix, Edge, Venu…) et connectée en ce moment. Chaque point manquant
a un bouton **RÉGLER**. Les réglages internes de Garmin Connect et de la montre (étapes 2 et 3) ne
sont pas lisibles par une autre appli : le message test les vérifie.

Le canal « Enregistrement » (notification permanente du service) est silencieux et séparé ; aucun
message n'y est jamais publié. Chaque message porte trois actions (Android n'en affiche pas plus) :
« 👍 », « Merci ! » et « Répondre », qui propose aussi « À fond ! » et la saisie libre. Elles
apparaissent sur le téléphone, et sur la montre si le modèle relaie les actions des notifications.
Marche à suivre détaillée : [`docs/GARMIN.md`](../docs/GARMIN.md).

## Fonctionnement de l'enregistrement

- **Service au premier plan** (type `location`), verrou de veille partiel, redémarrage automatique
  (`START_STICKY`) ; l'état (session, pause, arrêt demandé) est conservé dans DataStore et les points
  dans Room : rien n'est perdu si Android tue l'appli. À la réouverture, l'appli reprend la sortie en
  cours ; si le téléphone ne la connaît pas (réinstallation), `GET /api/device/session` propose de la
  reprendre ou de l'arrêter.
- **Envoi** : un lot toutes les 5 s (réglable de 2 à 30 s), 1000 points au plus par lot ; en cas
  d'échec, nouvel essai avec une attente croissante (2 s → 60 s), et tout de suite au retour du réseau.
  Les points confirmés par le serveur (`ack`) sont effacés du tampon.
- **PAUSE** arrête le GPS et envoie `/pause` ; **REPRENDRE** envoie `/resume`. Les commandes sont
  mises en file avec les points et partent dans l'ordre chronologique.
- **STOP** (bouton à maintenir, puis confirmation) vide le tampon puis envoie `/stop`. Sans réseau,
  WorkManager termine l'envoi dès son retour.
- **Messages** : WebSocket (`/api/device/sessions/:id/ws`) avec reconnexion ; en secours, les messages
  non acquittés arrivent dans chaque réponse d'envoi. Chaque message n'est notifié qu'une fois
  (dédoublonnage par identifiant), puis acquitté (WebSocket ou `POST /api/device/messages/:mid/ack`).
  Lecture vocale facultative (désactivée par défaut).

## Tests

- Automatiques (`./gradlew :core:test`) : client HTTP (MockWebServer), formats français et décodage
  du profil comparés à des valeurs produites par le code TypeScript de `shared/`, envoi par lots
  (accusés, 413, 400, 401, 409, renvoi dans l'ordre, commandes), boucle d'envoi (attente croissante,
  Retry-After), WebSocket (reconnexion, accusés), messages (dédoublonnage, accusés), filtre GPS.
- Contrat avec le vrai serveur (`LiveServerContractTest`, ignoré par défaut) : le client de l'appli
  déroule une sortie complète contre `wrangler dev` (création, points, renvoi idempotent, message
  d'un ami reçu par WebSocket et en secours, accusé, réponse, pause, reprise, arrêt) :

  ```bash
  PIXELRIDE_IT_URL=http://127.0.0.1:8787 PIXELRIDE_IT_TOKEN=<DEVICE_TOKEN> ./gradlew :core:test --tests '*LiveServerContractTest' --rerun
  ```

  Il faut au moins un parcours sur le serveur et aucune sortie en cours.
- Manuels, sur le téléphone, avant une vraie sortie :
  1. **Écran éteint 30 min** en marchant ou à vélo : la trace sur le site n'a pas de trou.
  2. **Mode avion 2 min** pendant l'enregistrement : au retour du réseau, les points manquants
     arrivent dans l'ordre (le compteur « points en attente » redescend à 0).
  3. **Appli tuée** (balayée des applis récentes, ou *Forcer l'arrêt* puis réouverture) :
     l'enregistrement reprend, la notification « Enregistrement » revient.
  4. **Message reçu sur la montre** : envoyez un message depuis le site → notification sur le
     téléphone **et** sur la montre en quelques secondes ; une réponse rapide apparaît sur le site.
  5. **PAUSE / REPRENDRE** puis **STOP** : le site passe en pause, reprend, puis affiche STAGE CLEAR.
  6. **STOP sans réseau** : l'arrivée est envoyée automatiquement au retour du réseau.
  7. **Redémarrage du téléphone** pendant une sortie, puis réouverture de l'appli : reprise.
  8. **Photo et vidéo** (panneau 📷) : elles apparaissent sur la carte du direct (après le différé
     de diffusion s'il est réglé) ; en mode avion, elles partent au retour du réseau.

## Choix et limites

- Versions : Kotlin 2.3.21, KSP 2.3.16, AGP 8.13.0, Gradle 8.14.3, compileSdk/targetSdk 36,
  minSdk 26, Compose BOM 2025.08.00, Room 2.7.2, WorkManager 2.10.1, OkHttp 4.12.0, osmdroid 6.1.20
  (tuiles OpenStreetMap, sans clé d'API). API 37 demanderait AGP 9 et Gradle 9.
- L'heure de chaque point est dérivée de l'horloge monotone du téléphone (insensible aux sauts de
  l'heure GPS) ; l'altitude au-dessus du niveau de la mer est utilisée à partir d'Android 14.
- Points refusés par le serveur : un lot accepté efface le tampon jusqu'au dernier point envoyé
  (`max(ack, dernier point du lot)`), pour ne pas renvoyer sans fin des points rejetés ; un lot
  refusé en 400 est coupé en deux jusqu'à isoler et écarter le point fautif.
- Pas de minification de la release (APK personnelle ; on privilégie la robustesse).
