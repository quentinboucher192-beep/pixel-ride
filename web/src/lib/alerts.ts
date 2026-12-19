// Alertes (notifications Web Push) de ce navigateur : départ, arrivée, messages envoyés aux amis,
// pour tout le monde ou seulement certaines personnes (choix gardé sur cet appareil).
import { useEffect, useState } from 'preact/hooks';
import { api } from './api';

export type AlertState = 'unsupported' | 'ios-install' | 'denied' | 'off' | 'on';

const SYNC_KEY = 'qdw-alerts-sync';
const WHO_KEY = 'qdw-alerts-who';

/** Personnes suivies par ce navigateur : null = tout le monde. */
export function alertsWho(): string[] | null {
  try {
    const v = JSON.parse(localStorage.getItem(WHO_KEY) ?? 'null') as unknown;
    return Array.isArray(v) && v.length && v.every((x) => typeof x === 'string') ? (v as string[]) : null;
  } catch {
    return null;
  }
}

function setAlertsWho(who: string[] | null) {
  try {
    if (who?.length) localStorage.setItem(WHO_KEY, JSON.stringify(who));
    else localStorage.removeItem(WHO_KEY);
  } catch {
    /* stockage indisponible */
  }
}

export const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
/**
 * Autre navigateur que Safari (appli Google, Chrome, Firefox, Instagram, Facebook…) : sa feuille de
 * partage n'a pas « Sur l'écran d'accueil ». Les navigateurs intégrés à Safari (Gmail…) passent
 * inaperçus : le tuto dit toujours de commencer par Safari.
 */
export const isIosInApp = () =>
  isIos() && (!/Safari\//.test(navigator.userAgent) || /CriOS|FxiOS|EdgiOS|OPiOS|GSA\/|FBAN|FBAV|Instagram|LinkedInApp|Snapchat|Line\//.test(navigator.userAgent));
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function fromB64u(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function sameKey(key: ArrayBuffer | null, b64: string): boolean {
  if (!key) return false;
  const a = new Uint8Array(key);
  const b = fromB64u(b64);
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

export async function alertState(): Promise<AlertState> {
  if (!supported()) return isIos() && !isStandalone() ? 'ios-install' : 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  return (await currentSubscription()) && Notification.permission === 'granted' ? 'on' : 'off';
}

async function subscribe(publicKey: string): Promise<PushSubscription> {
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  // Clé du serveur changée : l'ancien abonnement ne recevrait plus rien.
  if (sub && !sameKey(sub.options.applicationServerKey, publicKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64u(publicKey) as BufferSource });
  await api('/api/push/subscribe', { body: { ...sub.toJSON(), athletes: alertsWho() }, noToken: true });
  localStorage.setItem(SYNC_KEY, String(Date.now()));
  return sub;
}

/** À appeler depuis un clic (demande d'autorisation du navigateur). `who` : personnes suivies (null = tout le monde). */
export async function enableAlerts(who: string[] | null = alertsWho()): Promise<void> {
  setAlertsWho(who);
  const perm = await Notification.requestPermission();
  if (perm === 'denied') throw new Error('Notifications refusées : autorisez-les pour ce site dans les réglages du navigateur.');
  if (perm !== 'granted') throw new Error('Notifications non autorisées.');
  const { publicKey } = await api<{ publicKey: string }>('/api/push', { noToken: true });
  try {
    await subscribe(publicKey);
  } catch (e) {
    if (e instanceof Error && e.name !== 'Error') throw new Error('Le navigateur n’a pas pu s’abonner aux notifications. Réessayez plus tard.');
    throw e;
  }
  notify();
}

/** Change les personnes suivies d'un navigateur déjà abonné. */
export async function changeAlertsWho(who: string[] | null): Promise<void> {
  setAlertsWho(who);
  if (!(await currentSubscription())) return;
  const { publicKey } = await api<{ publicKey: string }>('/api/push', { noToken: true });
  await subscribe(publicKey);
  notify();
}

export async function disableAlerts(): Promise<void> {
  const sub = await currentSubscription();
  if (sub) {
    await api('/api/push/unsubscribe', { body: { endpoint: sub.endpoint }, noToken: true }).catch(() => undefined);
    await sub.unsubscribe();
  }
  localStorage.removeItem(SYNC_KEY);
  notify();
}

/** Notification d'essai envoyée par le serveur à ce seul navigateur. */
export async function testAlert(): Promise<void> {
  const sub = await currentSubscription();
  if (!sub) throw new Error('Alertes désactivées sur cet appareil.');
  await api('/api/push/test', { body: { endpoint: sub.endpoint }, noToken: true });
}

/** Une fois par jour : redonne l'abonnement au serveur (au cas où il l'aurait oublié). */
export async function syncAlerts(): Promise<void> {
  try {
    if (!supported() || Notification.permission !== 'granted') return;
    if (Date.now() - Number(localStorage.getItem(SYNC_KEY) ?? 0) < 24 * 3600_000) return;
    if (!(await currentSubscription())) return;
    const { publicKey } = await api<{ publicKey: string }>('/api/push', { noToken: true });
    await subscribe(publicKey);
  } catch {
    /* hors ligne, refus… : on réessaiera */
  }
}

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

export function useAlertState(): [AlertState | null, () => void] {
  const [state, setState] = useState<AlertState | null>(null);
  const refresh = () => void alertState().then(setState, () => setState('unsupported'));
  useEffect(() => {
    refresh();
    listeners.add(refresh);
    return () => void listeners.delete(refresh);
  }, []);
  return [state, refresh];
}
