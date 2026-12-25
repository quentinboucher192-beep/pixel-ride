import '../styles.css';
import { loadFonts } from '../lib/fonts';

import { render } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { ApiError, errorText } from '../lib/api';
import { installUiSounds } from '../lib/sound';
import { SoundButton } from '../pages/Layout';
import { adminApi } from './ui';
import { MessagesPage } from './MessagesPage';
import { RouteEditor } from './RouteEditor';
import { RoutesPage } from './RoutesPage';
import { SessionsPage } from './SessionsPage';
import { PeoplePage } from './PeoplePage';
import { PushPage } from './PushPage';
import { SettingsPage } from './SettingsPage';

type Mode = 'access' | 'password' | 'none';

// Routage par ancre (#/…) : le serveur ne sert qu'un seul index.html pour /admin/.
function useHash(): string {
  const [hash, setHash] = useState(location.hash.slice(1) || '/');
  useEffect(() => {
    const fn = () => setHash(location.hash.slice(1) || '/');
    addEventListener('hashchange', fn);
    return () => removeEventListener('hashchange', fn);
  }, []);
  return hash;
}

function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <main class="title-screen">
      <h1 class="logo-big" style={{ fontSize: 'clamp(20px, 6vw, 40px)' }}>
        ADMIN
      </h1>
      <form
        class="panel stack"
        style={{ width: 'min(420px, 100%)' }}
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          try {
            await adminApi('/login', { body: { password } });
            onDone();
          } catch (err) {
            setError(errorText(err));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label>
          <span class="lbl">Mot de passe administrateur</span>
          <input type="password" autocomplete="current-password" value={password} onInput={(e) => setPassword((e.target as HTMLInputElement).value)} autofocus />
        </label>
        {error && <div class="error-box">{error}</div>}
        <button class="btn go" type="submit" disabled={busy || !password}>
          CONNEXION
        </button>
        <p class="muted small">Conseil : protégez plutôt /admin avec Cloudflare Access (voir docs/INSTALL.md).</p>
      </form>
    </main>
  );
}

function Nav({ hash, mode, onLogout }: { hash: string; mode: Mode; onLogout: () => void }) {
  const tab = (to: string, label: string) => {
    const active = to === '/' ? hash === '/' || hash.startsWith('/routes') : hash.startsWith(to);
    return (
      <a class={`btn small ${active ? 'on' : 'secondary'}`} href={`#${to}`} aria-current={active ? 'page' : undefined}>
        {label}
      </a>
    );
  };
  return (
    <nav class="admin-nav" aria-label="Administration">
      <a class="logo" href="/">
        QUE DES WATTS
      </a>
      {tab('/', 'PARCOURS')}
      {tab('/sessions', 'SORTIES')}
      {tab('/messages', 'MESSAGES')}
      {tab('/people', 'PERSONNES')}
      {tab('/alerts', 'ALERTES')}
      {tab('/settings', 'RÉGLAGES')}
      <span class="spacer" />
      <SoundButton />
      {mode === 'password' && (
        <button class="btn small secondary" onClick={onLogout}>
          DÉCONNEXION
        </button>
      )}
    </nav>
  );
}

type Me = 'ok' | 'login' | 'denied' | 'unconfigured';

function AdminApp() {
  const hash = useHash();
  const [mode, setMode] = useState<Mode | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const [error, setError] = useState<string | null>(null);

  const check = async () => {
    setError(null);
    try {
      const m = await adminApi<{ mode: Mode }>('/mode');
      setMode(m.mode);
      await adminApi('/me');
      setMe('ok');
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setMe('login');
      else if (e instanceof ApiError && e.status === 503) setMe('unconfigured');
      else if (e instanceof ApiError && e.status === 403) {
        setMe('denied');
        setError(e.message);
      } else setError(errorText(e));
    }
  };

  useEffect(() => {
    void check();
  }, []);

  if (error && me !== 'denied') {
    return (
      <main class="admin-page">
        <div class="error-box">{error}</div>
        <button class="btn" onClick={() => void check()}>
          RÉESSAYER
        </button>
      </main>
    );
  }
  if (!me || !mode) {
    return (
      <main class="title-screen">
        <div class="title blink">CHARGEMENT…</div>
      </main>
    );
  }
  if (me === 'unconfigured') {
    return (
      <main class="admin-page">
        <div class="panel stack">
          <h2>ADMINISTRATION NON CONFIGURÉE</h2>
          <p>
            Configurez Cloudflare Access (variables ACCESS_TEAM_DOMAIN et ACCESS_AUD) ou un mot de passe (secret ADMIN_PASSWORD). La marche à suivre est dans
            docs/INSTALL.md.
          </p>
        </div>
      </main>
    );
  }
  if (me === 'denied') {
    return (
      <main class="admin-page">
        <div class="error-box">{error ?? 'Accès refusé.'}</div>
      </main>
    );
  }
  if (me === 'login') {
    if (mode === 'access') {
      return (
        <main class="admin-page">
          <div class="panel stack">
            <h2>CONNEXION REQUISE</h2>
            <p>Cette page est protégée par Cloudflare Access. Rechargez la page pour vous identifier avec le code reçu par e-mail.</p>
            <button class="btn" onClick={() => location.reload()}>
              RECHARGER
            </button>
          </div>
        </main>
      );
    }
    return <Login onDone={() => void check()} />;
  }

  const editor = /^\/routes\/([A-Za-z0-9_-]+)$/.exec(hash);
  let page;
  if (editor) page = <RouteEditor key={editor[1]} id={editor[1]} />;
  else if (hash.startsWith('/sessions')) page = <SessionsPage />;
  else if (hash.startsWith('/messages')) page = <MessagesPage />;
  else if (hash.startsWith('/people')) page = <PeoplePage />;
  else if (hash.startsWith('/alerts')) page = <PushPage />;
  else if (hash.startsWith('/settings')) page = <SettingsPage />;
  else page = <RoutesPage />;

  return (
    <>
      <Nav
        hash={hash}
        mode={mode}
        onLogout={async () => {
          await adminApi('/logout', { method: 'POST' }).catch(() => undefined);
          setMe('login');
        }}
      />
      <main class="admin-page">{page}</main>
    </>
  );
}

loadFonts();
installUiSounds();
render(<AdminApp />, document.getElementById('app')!);
