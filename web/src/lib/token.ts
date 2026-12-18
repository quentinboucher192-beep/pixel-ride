// Jeton de partage du direct : lu dans le lien /live?k=…, mémorisé, puis retiré de l'adresse.

const KEY = 'pixelride.liveToken';

export function getLiveToken(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function setLiveToken(token: string) {
  try {
    localStorage.setItem(KEY, token);
  } catch {
    /* stockage indisponible (navigation privée) */
  }
}

/** À appeler au démarrage : mémorise ?k= et nettoie l'adresse. */
export function captureLiveToken() {
  const url = new URL(location.href);
  const k = url.searchParams.get('k');
  if (k && /^[A-Za-z0-9_-]{8,200}$/.test(k)) setLiveToken(k);
  if (k || url.pathname === '/live' || url.pathname === '/live/') {
    url.searchParams.delete('k');
    const path = url.pathname.startsWith('/live') ? '/' : url.pathname;
    history.replaceState(null, '', path + (url.search === '?' ? '' : url.search) + url.hash);
  }
}

export function shareLink(token: string | null): string {
  return token ? `${location.origin}/live?k=${encodeURIComponent(token)}` : `${location.origin}/`;
}
