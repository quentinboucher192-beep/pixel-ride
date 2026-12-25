# API Que des watts

Toutes les réponses sont en JSON (UTF-8). Les erreurs ont la forme `{ "error": "message en français" }`
avec un code HTTP explicite : 400 (données invalides), 401 (non authentifié), 403 (accès refusé),
404 (introuvable), 409 (conflit), 413 (trop gros), 429 (trop de requêtes), 503 (fonction non configurée).

Les heures sont en **millisecondes depuis l'époque Unix (UTC)**, les distances en mètres, les vitesses
en km/h dans les statistiques (m/s dans les points GPS bruts).

Les types cités (`LiveStats`, `ChatMessage`, `Checkpoint`, `Segment`, `CompactProfile`, `CompactTrack`,
`SessionInfo`, `SessionSummary`, `Weather`…) sont définis dans `shared/src/types.ts` et
`shared/src/profile.ts`.

## Objets communs

### RouteSummary

```json
{
  "id": "r_8f3a…", "slug": "col-de-la-croix", "name": "Col de la Croix",
  "description": "", "color": "#ffcc00",
  "distanceM": 84210, "gainM": 1420, "lossM": 1415, "stars": 4,
  "bbox": [45.1, 5.6, 45.4, 5.9], "updatedAt": 1781000000000,
  "mini": [412, 418, 431, 460, "… 64 altitudes en m, à distances régulières"]
}
```

`mini` sert à dessiner le petit profil des cartes « niveau » sans télécharger le profil complet.

### CompactProfile (parcours rééchantillonné tous les ~10 m)

Colonnes encodées en **deltas entiers** : on additionne les valeurs successives puis on divise par l'échelle.

| clé | contenu | échelle |
|-----|---------|---------|
| `d` | distance cumulée | ÷ 10 → m |
| `la`, `lo` | latitude, longitude | ÷ 100 000 → degrés |
| `e` | altitude lissée | ÷ 10 → m |
| `s` | indices du tracé simplifié (valeurs absolues, pas des deltas) | — |

### CompactTrack (points enregistrés)

`t0` + colonnes de même longueur : `dt` (delta de temps en ms, le premier est 0), `la`/`lo` (deltas ×1e5),
`e` (altitude en dm, absolue, `null` possible), `s` (vitesse en 0,1 km/h, `null` possible),
`b` (batterie %, `null` possible).

### Personnes suivies

Plusieurs personnes peuvent être suivies, chacune avec sa page (`/p/<slug>`), sa couleur, son poids,
son téléphone (relié par son QR code), son compte Strava et ses réglages d'alertes. La personne
principale (`id: "main"`) existe toujours ; c'est elle que vise le secret `DEVICE_TOKEN`.
Chaque personne a au plus une sortie en cours, et plusieurs personnes peuvent être en direct à la fois.

```json
{ "id": "a_Xq3…", "slug": "zoe", "name": "Zoé", "color": "#37e8a0", "main": false }
```

`SessionInfo` porte la personne de la sortie : `athleteId`, `athleteSlug`, `athleteName`, `athleteColor`.

### Announcement (sortie annoncée)

Annonce publique d'une sortie à venir (« samedi à 9 h, tel parcours »), affichée avec un compte à
rebours sur l'accueil, la page de la personne et celle du parcours. Elle est **visible de tous**,
même quand les vraies sorties sont secrètes (« visibilité » de la personne) : c'est une publication
volontaire. Elle disparaît une heure après l'heure prévue, ou dès qu'une vraie sortie de la personne
commence (dans les 3 h avant l'heure prévue et après).

```json
{ "id": "…", "athleteId": "main", "athleteSlug": "quentin", "athleteName": "Quentin", "athleteColor": "#ffcc33",
  "routeId": "…", "routeSlug": "col-de-la-croix", "routeName": "Col de la Croix", "sport": "bike",
  "distanceM": 42000, "gainM": 900, "startsAt": 1766217600000, "note": "Café au sommet", "notify": true }
```

Avec `notify`, les abonnés aux alertes de cette personne reçoivent une notification à l'annonce,
la veille à 19 h (heure de Paris) et une heure avant le départ ; un rappel trop proche de l'annonce
(moins de 30 min) est sauté, un rappel en retard de plus de 2 h n'est plus envoyé.
Au plus 10 annonces à venir par personne ; de 5 minutes à 60 jours à l'avance ; mot de 140 caractères au plus.

### ChatMessage

```json
{ "id": "m_…", "author": "Julie", "text": "ALLEZ !", "fromRider": false,
  "createdAt": 1781000000000, "deliveredAt": null }
```

### Photos et vidéos (`ChatMessage.media`)

Une photo ou une courte vidéo envoyée par la personne pendant sa sortie est un message de la
personne (`fromRider: true`, `text` = légende) qui porte `media` :

```json
{ "kind": "photo", "w": 1600, "h": 1200, "t": 1781000000000, "lat": 45.12345, "lon": 5.6789, "bytes": 412345 }
{ "kind": "video", "w": 1080, "h": 1920, "durS": 12.5, "t": 1781000000000, "poster": true, "bytes": 9876543 }
```

- **Fichiers nettoyés par le serveur** : JPEG (Exif avec la position GPS, XMP, IPTC, commentaires
  retirés ; dimensions lues dans l'image) ; MP4 (boîtes `udta`, `meta`, `uuid` — lieu `©xyz`,
  clés QuickTime, XMP — vidées sur place sans décaler la vidéo ; durée et rotation lues). Autres
  formats refusés (415). Photo ≤ 8 Mo, vidéo ≤ 50 Mo et 60 s, image d'attente ≤ 1 Mo, 60 fichiers
  par sortie.
- **Position tirée de la trace**, jamais du fichier : le point le plus proche de l'heure de prise
  de vue `t` (5 min au plus). Aucune position si ce point est dans une zone de confidentialité.
- **Différé de diffusion** : les spectateurs ne voient la photo qu'une fois le différé passé après
  `t` (comme les points) ; à la fin de la sortie tout devient visible.
- Fichiers servis avec les droits de la sortie (`?k=` d'un direct privé), masquables et
  supprimables par l'admin (onglet MESSAGES), supprimés avec la sortie, le parcours ou la personne.

---

## Public (sans compte)

Le jeton de partage d'un direct (`share_token`) s'envoie dans l'en-tête `X-Live-Token`
(ou le paramètre `k` pour les WebSockets). L'admin connecté n'en a pas besoin.

| Méthode | Chemin | Rôle |
|---|---|---|
| GET | `/api/state?athlete=<slug>` | État du site : `{ mode: "idle" \| "live" \| "stage_clear", session, summary?, needsToken, shareToken, lives: { session, needsToken, shareToken }[], athletes: (Athlete & { live })[], athlete, messagesEnabled, turnstileSiteKey, isAdmin, adminMode, delayMin, riderName, upcoming: Announcement[] }`. `upcoming` : sorties annoncées à venir (6 au plus). `lives` : tous les directs en cours (les vraies sorties d'abord) ; `session` est le direct mis en avant. Avec `athlete`, seulement cette personne (404 si inconnue). `shareToken` n'est renseigné que pour l'admin connecté (bouton PARTAGER). |
| GET | `/api/athletes` | `{ athletes: (Athlete & { live })[] }` : personnes suivies, la principale d'abord |
| GET | `/api/athletes/:slug` | `{ athlete, sessions, upcoming: Announcement[] }` : page d'une personne (sorties visibles, sorties annoncées) |
| GET | `/api/routes` | `{ routes: RouteSummary[] }` |
| GET | `/api/routes/:slug` | `{ route, profile: CompactProfile, checkpoints, segments, sessions: SessionInfo[], upcoming: Announcement[] }` (`upcoming` : sorties annoncées sur ce parcours) |
| GET | `/api/sessions/:id` | `{ session: SessionInfo, summary: SessionSummary \| null, route, profile, checkpoints, segments, settings: { pauseSpeedKmh, pauseDelayS, riderName, massKg } }` (nom et poids de la personne de la sortie) |
| GET | `/api/sessions/:id/track?from=<t>` | `TrackResponse` : `{ session, track: CompactTrack, controls, weather }` (points d'heure > `from`) |
| GET | `/api/sessions/:id/media` | `{ media: ChatMessage[] }` : photos et vidéos de la sortie (direct ou replay), dans l'ordre des prises de vue |
| GET | `/api/sessions/:id/media/:mid` | Fichier (JPEG ou MP4), plages d'octets (`Range` → 206) pour la lecture des vidéos ; 404 si masqué ou encore en différé |
| GET | `/api/sessions/:id/media/:mid/poster` | Image d'attente d'une vidéo (JPEG) |
| GET | `/api/sessions/:id/wind?t=<ms>` | `WindField` : `{ t, grids: WindGrid[] }`, le vent réel autour du parcours à l'heure ronde la plus proche de `t`. L'heure est bornée à la sortie (temps simulé compris), et à la fenêtre de −90 jours à +15 jours. `grids` est vide si la prévision manque. Même accès que la sortie. |
| GET | `/api/routes/:slug/wind?t=<ms>` | Même réponse, pour un parcours (aperçu local), de l'heure passée à J+3 |
| GET (WS) | `/api/live/:id/ws?k=<token>` | Flux du direct (voir ci-dessous) |
| GET | `/api/push` | `{ publicKey }` : clé publique VAPID du serveur (`applicationServerKey`), créée au premier appel |
| POST | `/api/push/subscribe` | `PushSubscription.toJSON()` : `{ endpoint, keys: { p256dh, auth }, athletes? }` → 201. `athletes` : identifiants des personnes suivies (absent ou `null` : tout le monde ; inconnus ignorés, 400 s'il n'en reste aucune). De nouveau sur le même navigateur : met à jour le choix. Adresse limitée aux services des navigateurs (HTTPS) ; 20 abonnements par connexion |
| POST | `/api/push/unsubscribe` | `{ endpoint }` → `{ ok }` |
| POST | `/api/push/test` | `{ endpoint }` : notification d'essai à ce seul abonnement (404 inconnu, 410 expiré) |
| POST | `/api/pair` | Appairage du téléphone : `{ code }` (QR code de l'admin, usage unique, 10 min) → `{ token, server, athlete }`. Le jeton (`qdw_…`) est propre au téléphone de cette personne : seule son empreinte est rangée, un nouvel appairage déconnecte l'ancien téléphone. Un mauvais code ne grille pas le bon ; 404 si expiré ou déjà utilisé ; limité par adresse IP |
| POST | `/api/live/:id/messages` | `{ author (1–24), text (1–140), turnstileToken?, pass? }` → `{ message, pass }` |
| GET | `/og/site.png?b=live\|sim\|replay` | Image d'aperçu des liens (PNG 1200 × 630, pixel-art) : logo, accroche, badge facultatif |
| GET | `/og/route/:slug.png?b=…&v=<updatedAt>` | Image d'aperçu d'un parcours : nom, distance, D+ et profil coloré selon la pente (mise en cache un jour ; `v` change quand le parcours change) |

### Aperçu des liens partagés (Open Graph)

Les pages du site (`/`, `/live`, `/p/:slug`, `/niveaux`, `/routes/:slug`, `/simulation/:slug`, `/replay/:id`) passent par
le worker, qui remplace le titre, la description et les balises `og:*` / `twitter:*` du HTML selon la page.
Pendant un direct secret, l'aperçu dit seulement « EN DIRECT » ; le nom du parcours n'apparaît qu'avec le
lien d'invitation (`?k=`), les mêmes règles que le direct lui-même. `robots.txt` laisse passer les robots
d'aperçu des messageries et refuse les moteurs de recherche.

### Flux WebSocket des spectateurs

À la connexion, le serveur envoie un `snapshot`, puis des événements :

| `type` | contenu |
|---|---|
| `snapshot` | `session, stats, weather, messages (50 derniers), lastT, signalLost, lastReceivedAt, viewers, delayMin` |
| `point` | `track: CompactTrack` (nouveaux points diffusables) |
| `stats` | `stats: LiveStats, viewers, receivedAt` |
| `weather` | `weather: Weather` |
| `checkpoint` | `pass: CheckpointPass` |
| `segment` | `event: "start" \| "end", segmentId, name, result?` |
| `pause` / `resume` | `t, manual` / `t, pauseS` |
| `control` | `t, action` (pause/reprise manuelle, pour le moteur de replay) |
| `off_route` | `on, distM` |
| `signal_lost` | `lost, since` |
| `message` | `message: ChatMessage` |
| `message_delivered` | `id, deliveredAt` |
| `message_hidden` | `id` |
| `finished` | `summary: SessionSummary, status` |

Le client peut envoyer le texte `ping` (réponse `pong`).

### Zones de confidentialité (appliquées par le serveur)

Les points situés dans une zone privée ne sont **jamais** envoyés aux spectateurs : ni dans le flux,
ni dans `/track`, ni dans le replay public. Pendant ce temps, les statistiques diffusées ont
`hidden: true`, `lat`/`lon` à `null`, une vitesse nulle, et toutes les valeurs qui trahiraient la
position (distance parcourue, restant, D+ restant, pente, prochain checkpoint, segment en cours,
hors piste) restent figées sur la dernière valeur visible (ou à zéro si la sortie commence dans la
zone). Seuls le chrono, les pauses et la batterie avancent. Les passages de checkpoints et les
débuts/fins de segments survenus dans la zone ne sont pas annoncés. L'admin voit la trace complète
dans l'export GPX.

Avec un **différé de diffusion** (`broadcastDelayMin` > 0), les spectateurs ne reçoivent que les
points plus vieux que ce délai ; les messages, eux, restent instantanés.

### Messages et anti-spam

- Texte brut uniquement, 140 caractères maximum, pseudo de 24 caractères maximum.
- Si Turnstile est configuré, le premier message exige `turnstileToken`. La réponse contient un `pass`
  (jeton signé valable 24 h) à renvoyer avec les messages suivants.
- Limitation de débit par adresse IP (hachée) : 6 messages par minute.

---

## Appareil (APK)

En-tête obligatoire : `Authorization: Bearer <jeton>` : le jeton reçu à l'appairage (QR code de la
personne dans l'admin), ou le secret `DEVICE_TOKEN` pour la personne principale. Le téléphone ne voit et
ne touche que les sorties de sa personne (404 pour celles des autres) ; Strava et les alertes sont les
siens.

| Méthode | Chemin | Rôle |
|---|---|---|
| GET | `/api/device/ping` | `{ ok: true, name: "Que des watts", time, athlete }` : test de connexion |
| GET | `/api/device/me` | `{ athlete, massKg, pageUrl }` : personne de ce téléphone |
| PUT | `/api/device/me` | `{ massKg }` (30–200) : poids réglé depuis l'appli (le direct en cours en tient compte aussitôt) → même réponse |
| GET | `/api/device/announcements` | `{ announcements: Announcement[] }` : sorties annoncées de la personne de ce téléphone |
| POST | `/api/device/announcements` | `{ routeId, startsAt, note?, notify? }` → 201 `{ announcement, announcements }` : annonce une sortie **pour la personne du téléphone** (`athleteId` ignoré) |
| DELETE | `/api/device/announcements/:id` | → `{ announcements }` ; 404 pour l'annonce d'une autre personne |
| GET | `/api/device/routes` | `{ routes: RouteSummary[] }` |
| GET | `/api/device/routes/:id` | `{ route, profile: CompactProfile, checkpoints, segments }` |
| GET | `/api/device/session` | Session en cours : `{ session: SessionInfo \| null, shareUrl? }` (reprise après redémarrage) |
| POST | `/api/device/sessions` | `{ routeId }` → `{ session, shareUrl, shareToken }` (201). Si une session est déjà en cours sur ce parcours, elle est renvoyée (200). Sur un autre parcours : 409 `{ error, session }`. |
| POST | `/api/device/sessions/:id/points` | `{ points: TrackPoint[] }` (1 à 1 000, heures croissantes) → `{ ack, accepted, rejected, stats, messages }` |
| POST | `/api/device/sessions/:id/pause` | `{ t? }` → `{ ok, status }` |
| POST | `/api/device/sessions/:id/resume` | `{ t? }` → `{ ok, status }` |
| POST | `/api/device/sessions/:id/stop` | → `{ ok, status: "finished", summary }` |
| POST | `/api/device/sessions/:id/messages` | `{ text }` (réponse du cycliste) → `{ message }` |
| POST | `/api/device/sessions/:id/media` | Multipart : `file` (JPEG ou MP4), `poster?` (JPEG d'une vidéo), `t?` (heure de la prise de vue, ms), `caption?` (140) → 201 `{ message }`. Pendant la sortie ou jusqu'à 48 h après (envoi différé hors réseau) ; `t` dans la sortie (±1 h) ; refusé pour une simulation (409) |
| DELETE | `/api/device/media/:mid` | Supprime une photo ou une vidéo de la personne du téléphone (fichiers compris) ; elle disparaît du direct |
| POST | `/api/device/messages/:mid/ack` | Accusé de réception → `{ ok, deliveredAt }` |
| GET (WS) | `/api/device/sessions/:id/ws` | Messages en temps réel (en-tête `Authorization` ou paramètre `token`) |
| GET | `/api/device/sessions` | 50 dernières sorties terminées ou interrompues (vraies et simulées) : `SessionInfo & { distM, movingS, gainM, arrived, strava: SessionStrava }` |
| POST | `/api/device/sessions/:id/strava` | (Re)envoie une sortie terminée sur Strava → 202 `{ strava }` ; 409 si le compte n'est pas relié ou si elle y est déjà |
| GET | `/api/device/sessions/:id/export.gpx` | GPX de la sortie (type selon le sport du parcours : cycling, running ou hiking ; simulation recalée pour finir à son heure de fin) : à importer dans Garmin Connect |
| GET | `/api/device/push` | Alertes : `{ subscribers, prefs: { start, finish, sims } }` |
| PUT | `/api/device/push/prefs` | `{ start?, finish?, sims? }` → même réponse |
| POST | `/api/device/push` | `{ text }` (1–140) : notification aux abonnés qui suivent cette personne (ou tout le monde) → 202 `{ subscribers }` ; 429 si moins de 15 s depuis la précédente de cette personne |
| POST | `/api/device/routes/:id/simulate` | `{ factor, flatKmh, strava? }` → lance une simulation de cette personne (201), comme l'admin ; `flatKmh` dans les bornes du sport du parcours (vélo 10–45, trail 5–20, rando 2,5–8) ; 409 pendant une vraie sortie de cette personne |
| GET | `/api/device/simulation` | Simulation en cours : `{ session \| null, shareUrl?, stats?: LiveStats }` |
| POST | `/api/device/simulation/stop` | Arrête la simulation en cours (elle devient un replay) |
| GET | `/api/device/app` | Mise à jour de l'appli : `{ latest: { versionCode, versionName, size, sha256, publishedAt } \| null }` |
| GET | `/api/device/app/:versionCode/apk` | APK de la dernière version publiée (404 pour toute autre version) |
| GET, PUT, POST, DELETE | `/api/device/strava…` | Mêmes réglages Strava que l'admin (ci-dessous), pour la personne du téléphone ; lien d'autorisation qui revient vers l'application |

### TrackPoint

```json
{ "t": 1781000000000, "lat": 45.12345, "lon": 5.67891, "ele": 412.3,
  "spd": 6.9, "acc": 4.0, "brg": 182.0, "bat": 76 }
```

`spd` en m/s, `acc` = précision horizontale (m), `brg` = cap (degrés), `bat` = batterie (%).
`ele`, `spd`, `acc`, `brg` et `bat` sont facultatifs (`null` accepté).

Règles côté serveur : latitude/longitude valides, heure au plus 60 s dans le futur et au plus 7 jours dans
le passé, heures strictement croissantes (les points déjà reçus sont ignorés : l'envoi est **idempotent**,
`ack` donne l'heure du dernier point accepté), vitesse > 120 km/h rejetée, précision > 100 m rejetée.

La réponse contient les messages non encore acquittés (`messages`), ce qui sert de secours au WebSocket.

### WebSocket de l'appareil

Serveur → appareil : `{ "type": "hello", "sessionId" }`, `{ "type": "message", "message": ChatMessage }`,
`{ "type": "stopped" }`. Appareil → serveur : `{ "type": "ack", "id": "m_…" }` ; le texte `ping` reçoit `pong`.

---

## Admin

Protégé par Cloudflare Access (JWT `Cf-Access-Jwt-Assertion` ou cookie `CF_Authorization`, vérifiés par
le Worker) ou, à défaut, par le mot de passe `ADMIN_PASSWORD` (cookie de session signé). Les requêtes
de modification doivent venir du même site (en-tête `Origin` vérifié).

| Méthode | Chemin | Rôle |
|---|---|---|
| GET | `/api/admin/me` | `{ ok, method: "access" \| "password", email? }` |
| POST | `/api/admin/login` | `{ password }` (mode mot de passe) |
| POST | `/api/admin/logout` | |
| GET | `/api/admin/routes` | `{ routes: RouteSummary[] }` |
| POST | `/api/admin/routes` | multipart : `file` (GPX ≤ 15 Mo), `name`, `description?`, `color?` → `{ route }` |
| GET | `/api/admin/routes/:id` | `{ route, profile, checkpoints, segments, climbs: ClimbSuggestion[] }` |
| PATCH | `/api/admin/routes/:id` | `{ name?, description?, color? }` |
| PUT | `/api/admin/routes/:id/gpx` | multipart `file` : remplace le tracé. Réponse `{ route, warning, unmatched }` (voir recalage ci-dessous) |
| GET | `/api/admin/routes/:id/track` | `{ track: { lat[], lon[], ele[] } }` : points du GPX enregistré, une altitude pour chacun (celle du profil si le GPX n'en a pas) |
| PUT | `/api/admin/routes/:id/track` | JSON `{ lat[], lon[], ele[] }` (2 à 200 000 points, `ele` à `null` pour un point ajouté ou déplacé, 12 Mo max) : nouveau tracé de l'éditeur. 409 pendant un direct sur ce parcours |
| GET | `/api/admin/routes/:id/export.gpx` | GPX 1.1 du parcours (trace sans heures + checkpoints en `<wpt>`, type = libellé du checkpoint), `Content-Disposition: attachment; filename="<slug>.gpx"` |
| DELETE | `/api/admin/routes/:id` | Supprime (refusé si un direct l'utilise) |
| GET | `/api/admin/routes/:id/climbs` | Côtes enregistrées depuis l'éditeur : `{ savedAt, streets, stale, climbs: FoundClimb[] }` (`stale` : tracé modifié depuis) ; 404 s'il n'y en a pas. Jamais servies aux visiteurs |
| PUT | `/api/admin/routes/:id/climbs` | `{ streets, climbs: FoundClimb[] }` (≤ 5000 côtes, 8 Mo) : remplace l'enregistrement (R2 `routes/<id>/climbs.json`, effacé avec le parcours) ; chaque champ est vérifié, les champs inconnus sont ignorés |
| DELETE | `/api/admin/routes/:id/climbs` | Supprime l'enregistrement |
| GET | `/api/admin/routes/:id/forecast` | Prévisions Open-Meteo heure par heure, de l'heure en cours à la fin de la sortie la plus tardive (7 jours de départs + la sortie à 15 km/h), en ≤ 40 points du parcours demandés par lots de 6 en parallèle : `RouteForecast` (`times`, `points`, et par point température, ressenti, pluie, risque, temps, vent, direction, rafales) ; gardées 30 min en cache ; 502 avec la raison si le service ne répond pas. Les notes de départ sont calculées dans la page (`departureForecast`) |
| POST | `/api/admin/routes/:id/simulate` | `{ factor: 1\|10\|30\|60\|120\|300, flatKmh: 10–45, athleteId? }` → 201 `{ session, shareUrl, shareToken }` : lance un **direct simulé** de la personne (la principale par défaut ; voir plus bas). Arrête sa simulation en cours ; 409 pendant un vrai direct de cette personne |
| POST | `/api/admin/routes/:id/simulate-group` | `{ factor, riders: { athleteId, flatKmh }[] (1 à 10, sans doublon), strava? }` → 201 `{ sessions: { session, shareUrl }[] }` : **plusieurs personnes simulées ensemble** sur ce parcours (même accélération, départ commun, chacune sa vitesse ; une graine tirée au hasard par simulation). Tout est vérifié avant le premier lancement : vitesses du sport (400), personnes (404), vrai direct en cours de l'une d'elles (409, rien n'est lancé). Les simulations en cours de ces personnes sont arrêtées. `strava` absent : préférences de chacun |
| GET | `/api/admin/announcements` | `{ announcements: Announcement[] }` : toutes les sorties annoncées à venir (100 au plus) |
| POST | `/api/admin/announcements` | `{ routeId, startsAt (ms), note?, notify? (vrai par défaut), athleteId? }` → 201 `{ announcement, announcements }`. 400 : heure passée ou à moins de 5 min, plus de 60 jours ; 409 : déjà 10 annonces à venir pour cette personne. Supprimer un parcours ou une personne supprime ses annonces |
| DELETE | `/api/admin/announcements/:id` | → `{ announcements }` (les rappels prévus ne partent pas) |
| GET | `/api/admin/live` | `{ sessions: { session, shareUrl }[], session, shareUrl? }` : directs en cours (vrais ou simulés, de toutes les personnes) ; `session` : le premier |
| POST | `/api/admin/routes/:id/checkpoints` | `{ name, kind, note?, lat, lon }` ou `{ …, distM }` → recalé sur le tracé |
| PATCH | `/api/admin/checkpoints/:id` | `{ name?, kind?, note?, lat?, lon?, distM? }` |
| DELETE | `/api/admin/checkpoints/:id` | |
| POST | `/api/admin/routes/:id/segments` | `{ name, kind, color?, startM, endM }` ; `kind` : `plat`, `montee`, `grosse_montee`, `raidard`, `descente` ou `boss` |
| PUT | `/api/admin/routes/:id/segments` | `{ segments: [{ name, kind, color?, startM, endM }] }` (≤ 500) : remplace tous les segments (découpage automatique) ; D+ et pentes recalculés par le serveur |
| PATCH | `/api/admin/segments/:id` | `{ name?, kind?, color?, startM?, endM? }` |
| DELETE | `/api/admin/segments/:id` | |
| POST | `/api/admin/terrain/roads` | `{ line: [lat, lon][], streets?: boolean }` (2 à 150 points, ≤ 60 km) : routes revêtues ouvertes aux vélos à moins de 10 km de la ligne (avec `streets`, aussi les rues résidentielles), plus les cols et lieux habités nommés (réponse JSON d'Overpass, telle quelle ; `X-Cache: HIT \| MISS`). La requête Overpass est écrite par le serveur ; réponses gardées 30 jours dans R2 (`terrain/roads/<sha256>.json`) ; serveurs Overpass essayés l'un après l'autre pendant ~75 s au plus (`OVERPASS_BASE`, liste séparée par des virgules) ; 502 si aucun ne répond, avec `details` : la réponse de chaque serveur |
| GET | `/api/admin/terrain/dem/:z/:x/:y` | Tuile d'altitude Terrarium (PNG, z de 8 à 14) relayée depuis `DEM_BASE` (par défaut les tuiles publiques d'AWS Open Data), 30 jours en cache ; 404 si la tuile n'existe pas |
| GET | `/api/admin/terrain/ign/:z/:x/:y` | Tuile d'altitude de l'IGN (RGE ALTI, couche `ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES`, grille WGS84G, z de 6 à 14) lue en BIL float32 depuis `IGN_BASE` (par défaut la Géoplateforme, `https://data.geopf.fr/wmts`) et renvoyée au format compact `QDWE` (décimètres, écart à la prédiction des voisins, zlib : voir `shared/src/elevtile.ts`), 30 jours en cache ; 404 (gardé en cache) hors de la couverture, 502 si l'IGN refuse ou ne répond pas |
| GET | `/api/admin/sessions` | `{ sessions: (SessionInfo & { shareToken, shareUrl, summary, strava: SessionStrava })[] }` |
| POST | `/api/admin/sessions/:id/stop` | Force l'arrêt |
| POST | `/api/admin/sessions/:id/link` | Régénère le lien de partage → `{ shareToken, shareUrl }` |
| GET | `/api/admin/sessions/:id/gpx` | Export GPX de la trace complète (sport « cycling » ; simulation recalée pour finir à son heure de fin) |
| POST | `/api/admin/sessions/:id/strava` | (Re)envoie une sortie terminée sur Strava → 202 `{ strava }` |
| GET, PUT, POST | `/api/admin/push?athlete=<id>`, `/api/admin/push/prefs?athlete=<id>` | Mêmes routes que `/api/device/push`, pour la personne choisie (la principale par défaut) |
| GET | `/api/admin/subscribers` | `{ subscribers: { id, device, follows: {id, name}[] \| null, createdAt, lastOkAt, failures }[], total }` : appareils abonnés aux alertes (jamais leur adresse ni leurs clés) |
| POST | `/api/admin/subscribers/:id/test` | Notification d'essai à ce seul appareil. 404 inconnu ; 410 abonnement expiré (retiré) ; 502 refusé par le service du navigateur |
| DELETE | `/api/admin/subscribers/:id` | Désabonne l'appareil |
| GET | `/api/admin/schedules` | `{ schedules: { id, athleteId, athleteName, title, body, everyMin, nextAt, untilAt, enabled, lastAt, sentCount }[] }` (`nextAt` null : terminée) |
| POST | `/api/admin/schedules` | `{ athleteId? (null : tous les abonnés), title? (60), body (140), everyMin (15 à 525 600), firstAt (ms), untilAt? }` → 201 `{ schedule, schedules }`. 400 : intervalle trop court, date passée ou à plus d'un an, fin avant le début ; 409 : 20 programmations au plus |
| PATCH | `/api/admin/schedules/:id` | `{ enabled }` : pause ou reprise (à l'échéance suivante) → `{ schedules }` |
| DELETE | `/api/admin/schedules/:id` | → `{ schedules }` |
| GET | `/api/admin/athletes` | `{ athletes: (Athlete & { massKg, pageUrl, pairedAt, sessions, realSessions, live: SessionInfo \| null })[], max }` (`pairedAt` : téléphone relié par QR code ; `realSessions` : sorties hors simulations) |
| POST | `/api/admin/athletes` | `{ name (1–30), color?, massKg? }` → 201 `{ athlete, athletes, max }` ; adresse de page tirée du nom (unique) ; 30 personnes au plus |
| PATCH | `/api/admin/athletes/:id` | `{ name?, slug?, color?, massKg? }` → `{ athletes, max }` ; 409 si l'adresse est prise. Les directs en cours prennent le nouveau nom et le nouveau poids |
| DELETE | `/api/admin/athletes/:id` | Supprime une personne avec ses réglages Strava et d'alertes et ses replays de simulation (personne de test). 409 pour la principale, si elle a de vraies sorties, ou pendant sa simulation |
| POST | `/api/admin/athletes/:id/unpair` | Déconnecte son téléphone (il faudra un nouveau QR code) |
| POST | `/api/admin/device/pairing` | `{ athleteId? }` : nouveau code d'appairage du téléphone de cette personne (la principale par défaut ; remplace son code précédent) → `{ code, expiresAt, server, appLink: "quedeswatts://setup?server=…&code=…", pageUrl: "<site>/appairer#<code>", athlete }`. Seule l'empreinte du code est rangée |
| GET | `/api/admin/strava?athlete=<id>` | Strava de la personne choisie (la principale par défaut ; même paramètre pour les routes suivantes) : `StravaStatus` : `{ configured, clientId, linked, athleteName, linkedAt, canUpload, prefs: { rides, sims }, callbackDomain }` (jamais de secret ni de jeton) |
| PUT | `/api/admin/strava/app` | `{ clientId, clientSecret }` (secret vide : inchangé) → `StravaStatus` |
| DELETE | `/api/admin/strava/app` | Oublie les clés et le compte |
| PUT | `/api/admin/strava/prefs` | `{ rides?, sims? }` : envoi automatique des vraies sorties, des simulations arrivées → `StravaStatus` |
| POST | `/api/admin/strava/link` | `{ url }` : page d'autorisation Strava (état signé, 15 min) |
| DELETE | `/api/admin/strava` | Délie le compte (et retire l'autorisation chez Strava) → `StravaStatus` |
| DELETE | `/api/admin/sessions/:id` | Supprime la sortie, sa trace et ses messages |
| GET | `/api/admin/messages?session=<id>` | `{ messages: (ChatMessage & { sessionId, hidden, ipHash })[] }` |
| PATCH | `/api/admin/messages/:id` | `{ hidden }` |
| DELETE | `/api/admin/messages/:id` | Supprime le message (et le fichier d'une photo ou d'une vidéo) |
| GET | `/api/admin/bans` | `{ bans: { id, kind: "pseudo" \| "ip", value, createdAt }[] }` |
| POST | `/api/admin/bans` | `{ kind, value }` (pour une IP : son empreinte `ipHash`) |
| DELETE | `/api/admin/bans/:id` | |
| GET | `/api/admin/settings` | `Settings` (`riderName` et `massKg` : ceux de la personne principale) |
| PUT | `/api/admin/settings` | `Settings` (partiel accepté) ; `riderName` et `massKg` modifient la personne principale |

**Strava.** `GET /api/strava/callback` (sans compte : ouvert depuis le navigateur du téléphone)
vérifie l'état signé, exige le droit `activity:write` (« Importer vos activités »), échange le code
contre les jetons et affiche une page autonome (retour aux réglages ou à l'application,
`quedeswatts://strava`). Chaque personne entre les clés de sa propre application Strava (une
application Strava neuve n'accepte qu'un compte) ; l'état signé porte la personne, et chaque sortie
part sur le compte de la personne qui l'a faite. Clés et jetons sont rangés chiffrés (AES-GCM, clé tirée de `IP_SALT`) dans la
table `settings`. À la fin d'une sortie (`finished`), le Durable Object programme l'envoi : GPX gzippé
(`POST /api/v3/uploads`, `external_id` = `qdw-<id>`), suivi du traitement, puis type de sport fixé
(`Ride`, ou `VirtualRide` masquée du fil pour une simulation). Pannes (réseau, 429, 5xx) : jusqu'à
5 nouveaux essais espacés ; doublon reconnu (`duplicate`). `SessionStrava` : `{ status: null | "queued"
| "uploading" | "done" | "duplicate" | "error", activityId, error, url }`. Envoi automatique : vraie
sortie d'au moins 200 m si `prefs.rides`, simulation arrivée au bout si `prefs.sims` (ou le choix
`strava` passé au lancement).

**Direct simulé (`POST …/simulate`).** Le Durable Object de la session génère lui-même les points
d'un cycliste virtuel (ralenti en montée, arrêts aux ravitos et aux sommets, même tirage après une
éviction) et les « reçoit » au fil d'une horloge accélérée (`startedAt + (maintenant − startedAt) ×
factor`), par lots toutes les 2 s (5 s à ×1), sans différé. C'est un direct comme un autre :
`/api/state` passe en `live`, le WebSocket, les messages et le récapitulatif fonctionnent, et
`SessionInfo.simFactor` vaut l'accélération (absent ou `null` pour une vraie sortie). Il ne contient
aucune vraie position : il est visible sans jeton même si le direct est privé, et `shareUrl` est
l'adresse du site. Les messages y sont marqués remis aussitôt. L'application ne le voit pas
(`GET /api/device/session` → `null`, points refusés en 409) et un `POST /api/device/sessions`
l'arrête (`aborted`) avant de démarrer la vraie sortie. Terminé, il rejoint les replays du parcours
(`GET /api/routes/:slug`, avec `isAdmin` pour afficher la suppression) ; son STAGE CLEAR n'est
affiché sur l'accueil qu'un quart d'heure.

**Nouveau tracé (`PUT …/gpx` et `PUT …/track`).** Les altitudes manquantes sont demandées à
l'API Elevation d'Open-Meteo (au plus 2 000 points, un tous les ~30 m des portions concernées),
puis interpolées ; si le service ne répond pas, elles sont interpolées entre les extrémités et
`warning` le dit. Chaque checkpoint et chaque bout de segment reprend sa position géographique
s'il en reste à moins de 300 m (sens inversé compris), sinon sa distance au départ (bornée) ;
`unmatched` liste les noms de ceux qui ont été gardés ainsi.

### Champ de vent

`WindGrid` : `{ lat0, lon0, lat1, lon1, nx, ny, u: number[], v: number[] }`. `u` est la composante
vers l'est et `v` vers le nord, en km/h. Les points sont rangés ligne par ligne, du sud au nord et
d'ouest en est. La première grille est la fine (parcours avec marge, 7 × 7 points), la seconde la
large (cinq fois plus grande, 5 × 5). Les valeurs viennent d'Open-Meteo (vent horaire à 10 m) en
une seule requête pour tous les points. Le Worker les met en cache : 30 minutes pour l'heure en
cours ou à venir, une semaine pour une heure passée.

