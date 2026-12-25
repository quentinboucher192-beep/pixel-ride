# Alertes : notifications sur les téléphones et ordinateurs des amis

Les amis s'abonnent sur le site avec le bouton **🔔 ALERTES** (écran titre, pages, direct), sans
compte et sans installer d'appli. Ils reçoivent ensuite une notification du système :

| Quand | Notification | En touchant |
|---|---|---|
| Départ d'une vraie sortie | « 🚴 C'EST PARTI ! » : qui roule et sur quel parcours | le direct |
| Arrivée | « 🏁 ARRIVÉE ! » : distance, temps en mouvement, D+ | le replay |
| Sortie annoncée (case « Prévenir les abonnés ») | « 📅 SORTIE PRÉVUE » : qui, quel parcours, quel jour à quelle heure | la page de la personne |
| La veille à 19 h (heure de Paris) | « 🔔 C'EST DEMAIN » : rappel de la sortie annoncée | la page de la personne |
| Une heure avant le départ annoncé | « ⏰ DÉPART DANS 1 H » | la page de la personne |
| Message écrit à la main | titre = nom du cycliste, texte libre (140 caractères) | le site |
| Essai (bouton ENVOYER UN ESSAI) | « 🔔 ALERTES ACTIVÉES », à ce seul appareil | le site |
| Message dans le chat, d'un ami ou de la personne (appareils qui l'ont demandé dans l'admin) | « 💬 pseudo » : le message | le direct |
| Photo ou vidéo postée pendant la sortie (par défaut, à couper par appareil dans l'admin) | « 📷 Photo de Nom » / « 🎬 Vidéo de Nom » : la légende | le direct |
| Message répété (réglé par appareil dans l'admin) | « Nom 📣 » : le message choisi, toutes les X minutes pendant une sortie ou une simulation | le direct |
| Essai depuis l'admin (ALERTES → ESSAI) | « 🔔 ESSAI », à ce seul appareil | le site |

Les simulations préviennent comme les vraies sorties (option « Aussi pour les simulations », cochée par défaut).
Un refus passager du service de notifications (429, 5xx, réseau) est retenté une fois ; le dernier refus
(code et motif, ex. « 403 BadJwtToken ») s'affiche sous l'appareil dans l'admin → ALERTES. Les envois vers
Apple (iPhone, iPad, Mac) partent sans en-tête `Topic`, qu'Apple refuse (« 400 BadWebPushTopic »).

## Envoyer depuis le téléphone ou l'admin

- **Appli Android** : panneau **🔔 NOTIFIER LES AMIS** sur l'accueil et pendant la sortie (messages
  tout prêts « Je pars ! », « Sommet atteint ! »… ou texte libre) ; *Réglages* → même panneau avec les
  envois automatiques (départ, arrivée, simulations).
- **Admin du site** : *Personnes* → **ALERTES** (nombre d'abonnés, préférences, message à tous) ; onglet
  **ALERTES** (appareils abonnés et réglages de chacun, ci-dessous).

Une notification écrite à la main au plus toutes les 15 secondes.

## Admin → ALERTES

Chaque téléphone ou ordinateur abonné, avec son type (« iPhone », « Android · Chrome »,
« Windows · Firefox »… tiré du navigateur à l'abonnement ; seul ce libellé est gardé), les personnes
qu'il suit, sa date d'abonnement et la dernière alerte bien reçue. Les abonnés sont anonymes : ni nom,
ni compte, ni adresse. Pour chaque appareil :

- **RÉGLAGES** :
  - alertes reçues : départ, arrivée, photos et vidéos (cochées par défaut), chaque message du chat (à cocher) ;
  - message répété : une durée (5 min à 24 h) et un texte (140 caractères), envoyé à cet appareil
    seulement, toutes les X minutes **tant qu'une sortie ou une simulation** d'une personne qu'il suit
    est en cours (le premier X minutes après le départ ; rien entre deux sorties). Durée vide : aucun.
- **ESSAI** : une notification à ce seul appareil.
- **RETIRER** : le désabonne.

Les préférences de chaque personne (*Personnes* → ALERTES) s'appliquent d'abord : si les départs sont
coupés pour une personne, aucun appareil ne reçoit le sien.

## Où ça marche

| Appareil | Navigateur | Remarque |
|---|---|---|
| Android | Chrome, Edge, Firefox, Samsung Internet | arrive même navigateur fermé |
| Windows, Mac, Linux | Chrome, Edge, Firefox, Safari | arrive tant que le navigateur tourne (même réduit) |
| iPhone, iPad (iOS 16.4 ou plus) | Safari | seulement depuis l'**appli web** : Partager → « Sur l'écran d'accueil », ouvrir l'icône Que des watts, puis 🔔 ALERTES |

Si le navigateur a bloqué les notifications pour le site, la fenêtre 🔔 ALERTES explique où les
réautoriser (cadenas à gauche de l'adresse, ou Réglages → Notifications du téléphone).

## Fonctionnement

- Norme **Web Push** : le serveur chiffre chaque message pour chaque navigateur (RFC 8291, vérifié
  avec l'exemple de la RFC dans les tests) et s'identifie auprès du service de notifications du
  navigateur (Google, Mozilla, Microsoft, Apple) par **VAPID** (RFC 8292). Le contenu n'est lisible
  que par le navigateur abonné.
- Les clés VAPID sont créées par le serveur au premier besoin et rangées dans la base (clé privée
  chiffrée avec un secret du Worker) : **rien à configurer**. Si ce secret change, de nouvelles clés
  sont créées et les amis doivent réactiver 🔔 ALERTES.
- Abonnements dans la table `push_subscriptions` (adresse du service, clés publiques du navigateur,
  empreinte de l'adresse IP). Seuls les services des navigateurs sont acceptés comme adresse ; au plus
  20 abonnements par connexion et 2 000 en tout. Un abonnement retiré par le navigateur (404/410) est
  oublié aussitôt, un abonnement en échec 10 fois de suite aussi.
- Envoi par le Durable Object **PushHub** : 40 abonnés par alarme, l'alarme suivante 250 ms après,
  pour rester sous la limite de requêtes sortantes d'un appel. Un message trop vieux pour son TTL
  (1 h à 24 h selon le type) est abandonné.
- Le service worker (`/sw.js`) n'affiche que les notifications : il ne met rien en cache.
