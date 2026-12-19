#!/usr/bin/env node
// Publie une APK pour la mise à jour automatique de l'appli Android.
//
// 1. Signe l'APK avec la clé fixe de l'appli, gardée dans le compartiment R2 privé « pixel-ride-ci »
//    (android/qdw-apk.jks et android/qdw-apk.json), jamais dans le dépôt ; le mot de passe passe par
//    l'environnement d'apksigner, pas par la ligne de commande.
// 2. Vérifie le certificat (empreinte attendue ci-dessous) : une APK signée autrement ne s'installerait
//    pas par-dessus l'appli des téléphones.
// 3. Dépose l'APK (app/que-des-watts-<versionCode>.apk) puis sa fiche (app/latest.json) dans le
//    compartiment du site ; l'appli les lit avec son jeton d'appareil (worker/src/lib/appRelease.ts).
//
// Usage : node tools/ci/publish-apk.mjs <fichier.apk> [--force] [--dry-run]
// Variables : CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, ANDROID_HOME (build-tools 36.0.0).
// Sans jeton Cloudflare, ne fait rien (avis seulement). --force republie une version déjà publiée ;
// --dry-run signe et vérifie sans rien déposer.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const CERT_SHA256 = 'd47ed537b9a6be13a5f73d6c82cbd2b1d0727af6cfead50a3ecc606132c0dbea';
const KEY_BUCKET = 'pixel-ride-ci';
const SITE_BUCKET = 'pixel-ride';
const BUILD_TOOLS = '36.0.0';

const args = process.argv.slice(2);
const force = args.includes('--force');
const dryRun = args.includes('--dry-run');
const apkIn = args.find((a) => !a.startsWith('--'));
if (!apkIn) {
  console.error('Usage : node tools/ci/publish-apk.mjs <fichier.apk> [--force] [--dry-run]');
  process.exit(2);
}

const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!token || !account) {
  console.log('::notice::Publication de l’APK ignorée : CLOUDFLARE_API_TOKEN et CLOUDFLARE_ACCOUNT_ID absents.');
  process.exit(0);
}
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
if (!sdk) throw new Error('ANDROID_HOME manquant (build-tools nécessaires).');
const tool = (name) => join(sdk, 'build-tools', BUILD_TOOLS, name);

const objectUrl = (bucket, key) => `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects/${key}`;

async function r2Get(bucket, key) {
  const r = await fetch(objectUrl(bucket, key), { headers: { Authorization: `Bearer ${token}` } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`Lecture R2 ${bucket}/${key} : HTTP ${r.status}`);
  return Buffer.from(await r.arrayBuffer());
}

async function r2Put(bucket, key, body, contentType) {
  const r = await fetch(objectUrl(bucket, key), { method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': contentType }, body });
  if (!r.ok) throw new Error(`Écriture R2 ${bucket}/${key} : HTTP ${r.status} ${(await r.text()).slice(0, 300)}`);
}

// Numéro et nom de version lus dans l'APK elle-même.
const badging = execFileSync(tool('aapt2'), ['dump', 'badging', apkIn], { encoding: 'utf8' });
const pkg = /package: name='([^']+)' versionCode='(\d+)' versionName='([^']*)'/.exec(badging);
if (!pkg) throw new Error('Version introuvable dans l’APK.');
const [, packageName, codeText, rawName] = pkg;
const versionCode = Number(codeText);
const versionName = rawName.replace(/-debug$/, '');

const previous = await r2Get(SITE_BUCKET, 'app/latest.json');
const prevCode = previous ? Number(JSON.parse(previous.toString('utf8')).versionCode) : 0;
if (prevCode >= versionCode && !force && !dryRun) {
  console.log(`::notice::Version ${versionCode} non publiée : le serveur propose déjà la ${prevCode}.`);
  process.exit(0);
}

const dir = mkdtempSync(join(tmpdir(), 'qdw-apk-'));
chmodSync(dir, 0o700);
try {
  const ks = await r2Get(KEY_BUCKET, 'android/qdw-apk.jks');
  const meta = await r2Get(KEY_BUCKET, 'android/qdw-apk.json');
  if (!ks || !meta) throw new Error('Clé de signature introuvable dans R2 (pixel-ride-ci/android/).');
  const { alias, password } = JSON.parse(meta.toString('utf8'));
  const ksFile = join(dir, 'key.jks');
  writeFileSync(ksFile, ks, { mode: 0o600 });

  const signed = join(dir, 'signed.apk');
  const env = { ...process.env, QDW_KS_PASS: password };
  execFileSync(tool('apksigner'), ['sign', '--ks', ksFile, '--ks-key-alias', alias, '--ks-pass', 'env:QDW_KS_PASS', '--key-pass', 'env:QDW_KS_PASS', '--out', signed, apkIn], {
    env,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const certs = execFileSync(tool('apksigner'), ['verify', '--print-certs', signed], { encoding: 'utf8' });
  const digest = /certificate SHA-256 digest: ([0-9a-f]{64})/.exec(certs)?.[1];
  if (digest !== CERT_SHA256) throw new Error(`Certificat inattendu (${digest ?? 'absent'}) : publication annulée.`);

  const bytes = readFileSync(signed);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const release = { versionCode, versionName, size: statSync(signed).size, sha256, publishedAt: Date.now(), packageName };
  if (process.env.QDW_SIGNED_OUT) writeFileSync(process.env.QDW_SIGNED_OUT, bytes);
  if (dryRun) {
    console.log(`Essai : APK ${versionName} (${versionCode}, ${packageName}) signée et vérifiée, rien n'est déposé (serveur : ${prevCode || 'aucune'}).`);
  } else {
    await r2Put(SITE_BUCKET, `app/que-des-watts-${versionCode}.apk`, bytes, 'application/vnd.android.package-archive');
    await r2Put(SITE_BUCKET, 'app/latest.json', JSON.stringify(release), 'application/json');
    console.log(`APK ${versionName} (${versionCode}) publiée : ${(release.size / 1048576).toFixed(1)} Mo, sha256 ${sha256.slice(0, 12)}…`);
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
