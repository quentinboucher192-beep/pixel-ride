# Strava et Garmin Connect : créer les activités automatiquement

## Strava

À la fin de chaque sortie enregistrée avec l'application (et de chaque simulation arrivée au bout,
si vous le voulez), le serveur crée l'activité sur votre compte Strava :

- la trace GPS complète (avec heures et altitudes), en sport **Vélo** ;
- le nom du parcours (« SIMULATION · … » pour une simulation) ;
- une description : parcours prévu et réalisé, temps en mouvement et total, vitesse moyenne et max,
  pauses, énergie estimée, temps et vitesse de chaque montée, nombre de messages des amis, lien du
  replay quand il est visible de tous ;
- une simulation devient une **sortie virtuelle**, masquée du fil de vos abonnés, avec la mention
  « Sortie SIMULÉE » en tête de la description.

Rien ne part de l'application elle-même : c'est le serveur qui envoie, une fois la sortie terminée
(même si le téléphone n'a plus de réseau ensuite). Si Strava ne répond pas, il réessaie plusieurs
fois (jusqu'à environ 3 heures plus tard).

### Mise en place (une seule fois)

1. Sur un ordinateur, ouvrez <https://www.strava.com/settings/api> (connecté à votre compte Strava)
   et créez une application :
   - **Application Name** : par exemple « Que des watts » ;
   - **Category** : au choix (« Visualizer » convient) ;
   - **Website** : `https://quedeswatts.com` ;
   - **Authorization Callback Domain** : `quedeswatts.com` (le domaine du site, sans `https://`).
2. Strava affiche alors le **Client ID** (un nombre) et le **Client Secret** (cliquez sur « show »).
3. Dans l'admin du site, **RÉGLAGES → STRAVA** (ou dans l'application, **RÉGLAGES → STRAVA**),
   entrez le Client ID et le Client Secret, puis **ENREGISTRER LES CLÉS**.
4. **RELIER MON COMPTE STRAVA** : la page Strava s'ouvre ; laissez cochée la case
   **« Importer vos activités »** (sans elle, impossible de créer les activités) et acceptez.
   Vous revenez sur une page « STRAVA RELIÉ ».

Le Client Secret et les jetons du compte restent sur le serveur, chiffrés ; ils ne sont jamais
renvoyés au navigateur ni à l'application.

### Réglages

- **Envoyer automatiquement mes vraies sorties** (activé par défaut).
- **Envoyer aussi les simulations arrivées au bout** (activé par défaut). Au lancement d'une
  simulation (admin ou application), une case permet de choisir pour cette simulation-là.
  Une simulation arrêtée avant l'arrivée n'est pas envoyée automatiquement.
- Une sortie qui n'est pas partie (compte relié après coup, envoi désactivé, erreur) s'envoie avec le
  bouton **ENVOYER SUR STRAVA** (onglet SORTIES de l'admin, ou historique de l'application).
- **DÉLIER** retire l'autorisation chez Strava et efface les jetons.

### Doublons

Si votre montre ou votre compteur envoie déjà ses activités sur Strava (Garmin Connect relié à
Strava, par exemple), la même sortie y arriverait deux fois. Dans ce cas, décochez « Envoyer
automatiquement mes vraies sorties » et gardez seulement les simulations, ou supprimez l'un des
deux sur Strava. Un envoi déjà fait (même identifiant) est reconnu : la sortie est marquée
« DÉJÀ SUR STRAVA ».

### Si ça ne marche pas

- « Liaison impossible : lien expiré » : le lien d'autorisation dure 15 minutes ; recommencez.
- « Cochez Importer vos activités » : reliez de nouveau en laissant la case cochée.
- « redirect_uri invalid » sur la page Strava : l'« Authorization Callback Domain » de l'application
  Strava doit être exactement le domaine du site (`quedeswatts.com`).
- « Liaison Strava expirée ou retirée » : l'autorisation a été retirée sur strava.com
  (Paramètres → Mes applications) ; reliez de nouveau le compte.

## Garmin Connect

Garmin ne propose pas d'API permettant à un particulier d'envoyer des activités sur Garmin Connect
(son programme pour développeurs est réservé aux entreprises). Que des watts ne demande pas non plus
votre mot de passe Garmin. La sortie s'y ajoute donc en deux gestes :

1. Téléchargez son **GPX** : bouton **GPX** de l'historique de l'application (le fichier peut être
   enregistré ou partagé), ou bouton **GPX** de l'onglet SORTIES de l'admin. Les simulations ont aussi
   leur GPX, recalé pour se terminer à leur heure de fin.
2. Sur <https://connect.garmin.com/modern/import-data> (navigateur, ordinateur ou téléphone),
   **Importer des données** → choisissez le fichier.

Ne le faites pas si votre montre Garmin a déjà enregistré la même sortie.
