# Installation et mise en ligne

Ce guide part d'un compte Cloudflare (l'offre gratuite suffit pour un usage entre amis, voir
[Coûts](#coûts)) et d'un ordinateur avec **Node.js 22** ou plus. Toutes les commandes se lancent
depuis la racine du dépôt, sauf mention contraire.

Dans les exemples, remplacez `velo.exemple.fr` par votre domaine et `vous@exemple.fr` par votre
adresse.

## 1. Préparer le dépôt

```bash
npm ci
```

```bash
cd worker && npx wrangler login
```

## 2. Créer la base D1 et le stockage R2

```bash
cd worker && npx wrangler d1 create pixel-ride
```

La commande affiche un `database_id`. Copiez-le dans `worker/wrangler.jsonc` à la place de
`00000000-0000-0000-0000-000000000000` (ce n'est pas un secret), ou renseignez-le dans la variable
GitHub `D1_DATABASE_ID` si vous déployez depuis la CI (§ 8).

```bash
cd worker && npx wrangler r2 bucket create pixel-ride
```

R2 stocke les GPX d'origine, les profils calculés et les traces de chaque sortie
(`full.json` pour l'admin, `public.json` sans les points des zones privées).

## 3. Poser les secrets du Worker

Aucun secret n'est dans le dépôt. Générez des valeurs longues et aléatoires, par exemple avec
`openssl rand -hex 24`, puis :

```bash
cd worker && npx wrangler secret put DEVICE_TOKEN
```

```bash
cd worker && npx wrangler secret put IP_SALT
```

| Secret | Rôle |
|---|---|
| `DEVICE_TOKEN` | Jeton de l'application Android (à saisir une fois dans ses réglages). |
| `IP_SALT` | Sel du hachage des adresses IP des spectateurs (les IP ne sont jamais stockées en clair). |
| `ADMIN_PASSWORD` | Mot de passe admin **seulement si vous n'utilisez pas Cloudflare Access** (§ 5). |
| `ACCESS_AUD` | Audience de l'application Cloudflare Access (§ 5). |
| `TURNSTILE_SECRET_KEY` | Clé secrète Turnstile (§ 6). |

Pour démarrer vite, `ADMIN_PASSWORD` suffit ; passez à Cloudflare Access ensuite (recommandé).

**Changer le jeton de l'appareil** (téléphone perdu, jeton divulgué) : relancez
`npx wrangler secret put DEVICE_TOKEN` avec une nouvelle valeur ; l'ancien jeton est refusé
immédiatement. Saisissez le nouveau dans les réglages de l'application. Le jeton est comparé en
temps constant et n'est jamais renvoyé par l'API.

## 4. Créer les tables et mettre en ligne

```bash
npm run db:migrate
```

```bash
npm run deploy
```

Le site répond alors sur `https://pixel-ride.<votre-sous-domaine>.workers.dev`. L'administration est
sur `/admin/`.

### Domaine personnalisé

Si le domaine est géré par Cloudflare, ajoutez dans `worker/wrangler.jsonc` :

```jsonc
"routes": [{ "pattern": "velo.exemple.fr", "custom_domain": true }],
```

et renseignez `"PUBLIC_URL": "https://velo.exemple.fr"` dans `vars` (sert aux liens de partage
envoyés à l'application), puis relancez `npm run deploy`. Cloudflare crée le certificat et
l'enregistrement DNS. Gardez `"workers_dev": true` si l'application utilise encore l'adresse
`workers.dev`.

Ce dépôt est configuré pour `quedeswatts.com` et `www.quedeswatts.com` (même site sur les deux).
Pour renvoyer `www.` vers l'adresse sans `www.`, ajoutez dans le tableau de bord Cloudflare du
domaine : **Rules → Redirect Rules → modèle « Redirect from WWW to root »**.

## 5. Protéger l'admin avec Cloudflare Access (recommandé)

1. Tableau de bord Cloudflare → **Zero Trust** → **Access** → **Applications** → **Add an
   application** → **Self-hosted**.
2. Domaine : `velo.exemple.fr`, avec **deux chemins** : `admin` et `api/admin`.
3. Politique : **Allow**, règle **Emails** = `vous@exemple.fr`. Méthode de connexion :
   **One-time PIN** (un code est envoyé à cette adresse à chaque connexion).
4. Copiez l'**Application Audience (AUD) Tag**.
5. Configurez le Worker :
   - dans `worker/wrangler.jsonc`, `vars` : `"ACCESS_TEAM_DOMAIN": "monequipe.cloudflareaccess.com"`
     et, en option, `"ADMIN_EMAILS": "vous@exemple.fr"` (double vérification côté Worker) ;
   - le secret `ACCESS_AUD` :

```bash
cd worker && npx wrangler secret put ACCESS_AUD
```

Le Worker vérifie lui-même la signature du jeton Access (clés publiques de votre équipe, émetteur,
audience). Dès qu'Access est configuré, la connexion par mot de passe est désactivée.

Protéger seulement les chemins de l'admin demande un domaine personnalisé : l'option Access de
`workers.dev` protégerait tout le site, spectateurs compris. En attendant, gardez `ADMIN_PASSWORD`.

## 6. Anti-spam des messages avec Turnstile (recommandé)

1. Tableau de bord → **Turnstile** → **Add widget**, nom de domaine `velo.exemple.fr`, mode
   **Managed**.
2. Clé de site (publique) : `"TURNSTILE_SITE_KEY": "0x4AAA…"` dans `vars` de `worker/wrangler.jsonc`.
3. Clé secrète :

```bash
cd worker && npx wrangler secret put TURNSTILE_SECRET_KEY
```

Le premier message d'un spectateur passe par Turnstile, les suivants pendant 24 h non. Sans
Turnstile, la limite de 6 messages par minute et par IP (hachée) reste active, et l'admin peut
masquer, supprimer et bloquer pseudos ou IP.

## 7. Installer l'application Android

Voir [`android/README.md`](../android/README.md) pour la compilation et la signature. En résumé :

1. Récupérez l'APK dans les artefacts du workflow GitHub **Android** (APK de release signée si les
   secrets de signature sont configurés, sinon APK de debug).
2. Sur le téléphone : autorisez l'installation depuis cette source, installez l'APK.
3. Dans les réglages de l'application : URL du site (`https://velo.exemple.fr`) et le
   `DEVICE_TOKEN` du § 3. Le bouton de test vérifie la connexion.
4. Autorisez la localisation **« Toujours »**, les notifications, et retirez l'application de
   l'optimisation de batterie (l'application vous y guide).

Pour recevoir les messages des amis sur la montre : [`docs/GARMIN.md`](GARMIN.md).

**Mise à jour automatique.** À chaque push sur `main`, le workflow **Android** signe l'APK avec la
clé fixe de l'appli (lue dans le compartiment R2 privé `pixel-ride-ci`, jamais dans le dépôt) et la
dépose sur le serveur (`tools/ci/publish-apk.mjs` ; il faut que le jeton `CLOUDFLARE_API_TOKEN` ait
les droits R2). L'appli la cherche à chaque ouverture (au plus toutes les 3 h), vérifie taille,
SHA-256, nom de paquet, version et signature, puis l'installe quand on la quitte, jamais pendant un
enregistrement. La première fois, Android demande d'autoriser l'appli à installer des applis puis
de confirmer ; ensuite (Android 12 et plus), les mises à jour se font sans rien toucher.
L'admin (PERSONNES, en bas de page) affiche la dernière version et permet de la télécharger.

## 8. Déployer depuis GitHub (facultatif)

Le workflow **Déploiement** (`.github/workflows/deploy.yml`) se lance à chaque push sur `main`
(ou à la main depuis l'onglet Actions) : il teste, construit, applique les migrations D1 et
déploie. Tant que les secrets ci-dessous n'existent pas, il s'arrête sans rien déployer.

- **Secrets** GitHub : `CLOUDFLARE_API_TOKEN` (jeton API avec le modèle « Edit Cloudflare Workers »
  et l'autorisation D1 en écriture), `CLOUDFLARE_ACCOUNT_ID`.
- **Variables** GitHub : `D1_DATABASE_ID` (obligatoire si l'identifiant n'est pas dans
  `wrangler.jsonc`), `CUSTOM_DOMAIN`, `PUBLIC_URL`, `ACCESS_TEAM_DOMAIN`, `ADMIN_EMAILS`,
  `TURNSTILE_SITE_KEY`.

Le jeton API se crée dans le tableau de bord Cloudflare : **My Profile → API Tokens → Create Token**,
modèle **Edit Cloudflare Workers**, en ajoutant la permission **Account → D1 → Edit** (pour les
migrations), limité à votre compte. L'identifiant du compte est affiché dans la page d'accueil du
tableau de bord (colonne de droite, « Account ID »).

Les secrets du Worker (§ 3) restent posés avec `wrangler secret put` : le workflow ne les modifie
pas.

## 9. Vérifier sans pédaler : le simulateur

Créez un parcours dans l'admin (import GPX), puis :

```bash
npm run simulate -- --url https://velo.exemple.fr --token "$DEVICE_TOKEN" --route mon-parcours --factor 20 --pause 5:120 --outage 12:90 --reply
```

Le simulateur se comporte comme l'application : il démarre une sortie, envoie les points par lots
(temps accéléré), simule pauses, coupure réseau et sortie de piste, acquitte les messages et
termine la sortie. Ouvrez le lien de partage affiché pour suivre le direct.

## 10. Développement local

```bash
cp worker/.dev.vars.example worker/.dev.vars
```

```bash
npm run db:migrate:local
```

```bash
npm run dev
```

Le site et l'API sont sur `http://127.0.0.1:8787` (D1, R2 et Durable Objects simulés en local).
Pour travailler sur l'interface avec rechargement à chaud : `npm run dev:web` dans un second
terminal (Vite sur le port 5173, l'API est relayée vers 8787).

Tests :

```bash
npm run typecheck && npm test
```

```bash
npm run test:e2e
```

Les tests de bout en bout construisent le site, lancent leur propre `wrangler dev` (port 8788, base
effacée à chaque fois) et pilotent Chromium : prise de focus au début et à la fin d'un direct, HUD,
carte et zoom, rembobinage, message et accusé de réception, affichage à 360 px.

## 11. Sauvegarde

```bash
cd worker && npx wrangler d1 export pixel-ride --remote --output sauvegarde.sql
```

Les traces et GPX sont dans le bucket R2 `pixel-ride` (copie possible avec `rclone` ou depuis le
tableau de bord). Chaque trace s'exporte aussi en GPX depuis l'admin (onglet SORTIES).

## Coûts

Ordre de grandeur pour une sortie de 4 h suivie par 10 amis (tarifs Cloudflare de fin 2026, à
vérifier sur les pages officielles) :

| Poste | Consommation estimée | Offre gratuite |
|---|---|---|
| Requêtes Worker (lots de points toutes les ~10 s, `/api/state` toutes les 30 s par spectateur, pages) | ~10 000 | 100 000 / jour |
| Durable Object (1 par sortie, WebSockets en hibernation) | quelques milliers de requêtes, quelques minutes d'activité | inclus dans l'offre gratuite (stockage SQLite) |
| D1 (parcours, sorties, messages) | quelques milliers de lignes lues/écrites | 5 M lues, 100 000 écrites / jour |
| R2 (GPX, profils, traces ~1–3 Mo par sortie) | quelques Mo | 10 Go et 1 M opérations d'écriture / mois |
| Turnstile, Access (jusqu'à 50 utilisateurs) | — | gratuits |
| Météo Open-Meteo (toutes les 5 min ou tous les 3 km) | ~50 à 80 appels | gratuite pour un usage non commercial |

En pratique : **0 €** pour un usage personnel. Le forfait Workers Paid (5 $/mois) n'est utile que
si le site devient très fréquenté. Les tuiles de carte viennent d'OpenStreetMap, CyclOSM et
OpenTopoMap (services communautaires) : l'usage d'un petit groupe d'amis reste dans leurs
conditions d'utilisation.
