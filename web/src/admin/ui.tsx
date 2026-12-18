// Petits outils communs aux écrans d'administration.
import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useState } from 'preact/hooks';
import { api, errorText, type ApiOptions } from '../lib/api';

export function adminApi<T>(path: string, opts: ApiOptions = {}): Promise<T> {
  return api<T>(`/api/admin${path}`, { ...opts, noToken: true });
}

/** Charge une ressource et expose { data, error, reload }. */
export function useLoad<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      setData(await adminApi<T>(path));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, [path]);
  useEffect(() => {
    setData(null);
    void reload();
  }, [reload]);
  return { data, error, reload, setData };
}

/** Exécute une action en affichant l'erreur ou le succès. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await fn();
      if (success) setOk(success);
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  const Feedback = () => (
    <>
      {error && <div class="error-box">{error}</div>}
      {ok && <div class="ok-box">{ok}</div>}
    </>
  );
  return { busy, error, ok, run, Feedback, setOk, setError };
}

export function Field(props: { label: string; children: ComponentChildren; full?: boolean }) {
  return (
    <label class={props.full ? 'full' : undefined}>
      <span class="lbl">{props.label}</span>
      {props.children}
    </label>
  );
}

export function val(e: Event): string {
  return (e.target as HTMLInputElement).value;
}
