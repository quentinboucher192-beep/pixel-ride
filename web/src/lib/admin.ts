// Le visiteur est-il connecté à l'administration ? (renseigné par /api/state et la page d'un parcours)
let isAdmin = false;
const listeners = new Set<() => void>();

export function adminFlag(): boolean {
  return isAdmin;
}

export function setAdminFlag(v: boolean) {
  if (v === isAdmin) return;
  isAdmin = v;
  listeners.forEach((l) => l());
}

export function onAdminFlag(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
