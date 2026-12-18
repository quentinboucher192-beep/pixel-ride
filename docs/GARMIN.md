# Recevoir les messages des amis sur la montre Garmin

## Principe

Garmin ne propose pas d'API publique pour envoyer un texte sur une montre depuis un serveur, et
LiveTrack est un service fermé : Que des watts ne passe pas par eux.

La chaîne utilisée est celle des **notifications du téléphone** :

1. Un ami écrit sur le site → le Worker transmet le message à l'application Que des watts (WebSocket,
   avec un secours dans la réponse à chaque lot de points).
2. L'application affiche **une notification Android par message** (titre = pseudo, texte = message)
   sur le canal « Messages des amis » (importance haute, vibration).
3. **Garmin Connect** relaie cette notification à la montre, qui vibre et affiche « Pseudo : message »
   en quelques secondes.
4. L'application envoie l'accusé de réception : le site affiche « ✓ reçu » sous le message.

Aucune appli Connect IQ n'est nécessaire, et cela marche avec toute montre Garmin qui affiche les
notifications du téléphone.

## Réglages (une seule fois)

Les noms de menus varient selon les versions d'Android, de Garmin Connect et de la montre : cherchez
l'équivalent le plus proche.

### 1. Android

- **Paramètres → Applications → Accès spécial → Accès aux notifications** : autoriser
  **Garmin Connect**.
- **Paramètres → Applications → Garmin Connect → Batterie** : **Non restreinte** (pas d'optimisation).
- Même réglage pour **Que des watts** (l'application le propose au premier enregistrement).
- **Paramètres → Applications → Que des watts → Notifications** : autorisées, canal
  **« Messages des amis »** activé, avec son ou vibration.

### 2. Garmin Connect (sur le téléphone)

- **Appareils → [votre montre] → Notifications** (ou « Notifications intelligentes ») :
  - activées **pendant l'activité** (pas seulement « hors activité ») ;
  - dans la liste des applications, **Que des watts cochée**.

### 3. Montre

- **Paramètres → Téléphone → Notifications** (ou « Notifications intelligentes ») : **Pendant
  l'activité** = Afficher (ou « Tout »).
- Dans le profil d'activité **Vélo**, les alertes et notifications ne doivent pas être coupées.
- **Ne pas déranger** et le **mode sommeil** désactivés pendant la sortie.
- Montre connectée en Bluetooth au téléphone (icône téléphone sur la montre).

### 4. Détecter la montre

Dans l'application : **RÉGLAGES → MONTRE GARMIN**. Elle vérifie, avec un bouton **RÉGLER** pour
chaque point manquant :

- Garmin Connect installé ;
- Garmin Connect a l'**accès aux notifications** ;
- Garmin Connect n'est pas freiné par l'optimisation de la batterie ;
- Bluetooth activé (et, sur Android 12 et plus, l'autorisation « Appareils à proximité » donnée à
  Que des watts, seulement pour lire la liste des appareils appairés) ;
- une montre ou un compteur Garmin **appairé** (reconnu à son nom : Forerunner, fēnix, Edge, Venu,
  Instinct…) et **connecté** en ce moment.

**DÉTECTER LA MONTRE** relance la vérification. Les réglages internes de Garmin Connect (étape 2) et
de la montre (étape 3) ne sont pas lisibles depuis une autre application : le message test ci-dessous
les vérifie.

### 5. Tester toute la chaîne

Dans l'application : **RÉGLAGES → ENVOYER UN MESSAGE TEST**. Une notification « Message test »
arrive sur le téléphone ; la montre doit vibrer et l'afficher. Si le téléphone la reçoit mais pas la
montre, le problème est côté Garmin Connect ou montre (étapes 2 et 3). Si le téléphone ne la reçoit
pas, vérifiez les notifications de Que des watts (étape 1).

Pour tester depuis le site : pendant un enregistrement, ouvrez le lien de partage sur un autre
appareil et envoyez un message ; il doit passer à « ✓ reçu ».

## Contraintes à connaître

- **Messages courts** : 140 caractères maximum (le site l'impose). La montre peut tronquer selon
  son écran.
- **Emojis** : rendu partiel sur la plupart des montres (carré vide ou texte sans emoji). Parmi les
  boutons rapides du site, ALLEZ !, COURAGE ! et BIEN JOUÉ s'affichent partout ; 🔥 dépend de la
  montre.
- **Une notification par message** : jamais regroupées, pour que chaque texte s'affiche en entier sur
  la montre. Les messages ne sont jamais publiés sur la notification permanente de l'enregistrement
  (canal « Enregistrement », importance faible).
- **Délai** : quelques secondes avec du réseau. Sans réseau mobile, les messages arrivent quand le
  téléphone se reconnecte (le serveur les renvoie jusqu'à l'accusé de réception).

## Répondre depuis la montre ou le téléphone

La notification porte deux boutons de réponse rapide, « 👍 » et « Merci ! », et un bouton
**Répondre** qui propose aussi « À fond ! » et la saisie libre (Android n'affiche que trois actions
par notification). La réponse s'affiche sur le site comme venant du cycliste (★).

Depuis la montre, cela ne marche que si le modèle de montre **et** Android gèrent les actions de
réponse aux notifications : à tester sur votre modèle, ce n'est pas garanti. Les réponses depuis le
téléphone (volet des notifications) fonctionnent toujours.

## Option : lecture vocale

Désactivée par défaut. Dans les réglages de l'application, **Lecture vocale des messages**
utilise la synthèse vocale d'Android (dans les écouteurs s'ils sont branchés).

## Pistes écartées

- **Appli Connect IQ** (Monkey C) : ses tâches de fond sont trop espacées (environ toutes les
  5 minutes au mieux) pour du temps réel.
- **Garmin LiveTrack** : service fermé, sans moyen d'y injecter des messages.

## Activités sur Garmin Connect et Strava

Les sorties (et les simulations) peuvent devenir des activités Strava automatiquement, et s'importer
dans Garmin Connect en GPX : voir [STRAVA.md](STRAVA.md).
