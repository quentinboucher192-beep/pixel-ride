// Écrans tactiles : un doigt fait défiler la page ; deux doigts déplacent et zooment les cartes et
// les vues (comme les cartes des grands sites). Sans ça, sur téléphone, la carte et le profil
// occupent presque tout l'écran et « avalent » le doigt : la page ne défile plus.

/** Appareil sans souris (téléphone, tablette) : les cartes passent en mode « deux doigts ». */
export function isTouchOnly(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
}

/**
 * Bulle de rappel : quand un seul doigt glisse sur la vue (la page défile), elle rappelle qu'il en
 * faut deux pour déplacer la carte. Discrète, au plus une fois toutes les 6 s. Renvoie le nettoyage.
 */
export function attachTwoFingerHint(host: HTMLElement, text: string): () => void {
  const tip = document.createElement('div');
  tip.className = 'two-finger-hint';
  tip.setAttribute('aria-hidden', 'true');
  tip.textContent = text;
  host.appendChild(tip);
  let start: { x: number; y: number } | null = null;
  let shownAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hide = () => tip.classList.remove('show');
  const onStart = (e: TouchEvent) => {
    if (e.touches.length === 1) start = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    else {
      start = null;
      hide();
    }
  };
  const onMove = (e: TouchEvent) => {
    if (!start || e.touches.length !== 1) return;
    const t = e.touches[0];
    if (Math.hypot(t.clientX - start.x, t.clientY - start.y) < 24) return;
    start = null;
    const now = performance.now();
    if (now - shownAt < 6000) return;
    shownAt = now;
    tip.classList.add('show');
    clearTimeout(timer);
    timer = setTimeout(hide, 1600);
  };
  host.addEventListener('touchstart', onStart, { passive: true });
  host.addEventListener('touchmove', onMove, { passive: true });
  return () => {
    host.removeEventListener('touchstart', onStart);
    host.removeEventListener('touchmove', onMove);
    clearTimeout(timer);
    tip.remove();
  };
}
