// Message affiché après l'enregistrement d'un nouveau tracé (fichier remplacé ou tracé modifié).

/** Réponse du serveur après un nouveau tracé (fichier remplacé ou tracé modifié). */
export interface TrackSaveResult {
  warning: string | null;
  /** Checkpoints et segments trop loin du nouveau tracé, gardés à la même distance du départ. */
  unmatched: string[];
}

export function trackSavedText(done: string, r: TrackSaveResult): string {
  const parts = [done];
  if (r.unmatched.length) {
    parts.push(`Loin du nouveau tracé, gardés à la même distance du départ : ${r.unmatched.map((n) => `« ${n} »`).join(', ')}.`);
  }
  if (r.warning) parts.push(r.warning);
  return parts.join(' ');
}
