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
| Notification programmée (admin → ALERTES) | titre choisi (sinon « Que des watts 📣 »), message, répété toutes les X minutes, heures, jours ou semaines | le site, ou la page de la personne |
| Essai depuis l'admin (ALERTES → ESSAI) | « 🔔 ESSAI », à ce seul appareil | le site |

Les simulations ne préviennent personne, sauf si l'option « Aussi pour les simulations » est cochée.

## Envoyer depuis le téléphone ou l'admin

- **Appli Android** : panneau **🔔 NOTIFIER LES AMIS** sur l'accueil et pendant la sortie (messages
  tout prêts « Je pars ! », « Sommet atteint ! »… ou texte libre) ; *Réglages* → même panneau avec les
  envois automatiques (départ, arrivée, simulations).
- **Admin du site** : *Personnes* → **ALERTES** (nombre d'abonnés, préférences, message à tous) ; onglet
  **ALERTES** (appareils abonnés, notifications programmées, ci-dessous).

Une notification écrite à la main au plus toutes les 15 secondes.

## Admin → ALERTES

- **Appareils abonnés** : chaque téléphone ou ordinateur abonné, avec son type (« iPhone »,
  « Android · Chrome », « Windows · Firefox »… tiré du navigateur à l'abonnement ; seul ce libellé est
  gardé), les personnes qu'il suit, sa date d'abonnement et la dernière alerte bien reçue. **ESSAI**
  envoie une notification à ce seul appareil, **RETIRER** le désabonne. Les abonnés sont anonymes :
  ni nom, ni compte, ni adresse.
- **Notifications programmées** : un message envoyé tout seul aux abonnés (tous, ou ceux d'une
  personne), toutes les X minutes (15 au moins), heures, jours ou semaines, à partir d'une date et
  d'une heure (heure française), éventuellement jusqu'à une date de fin. **PAUSE** / **REPRENDRE**
  (la reprise repart à l'échéance suivante, sans rattraper les envois manqués), **SUPPRIMER**.
  20 programmations au plus. Un envoi manqué de plus de 15 min (panne) est sauté, pas envoyé en retard.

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
