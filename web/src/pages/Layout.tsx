import { useIsAdmin, usePrefs } from '../lib/hooks';
import { setPrefs } from '../lib/prefs';
import { linkProps } from '../lib/router';
import { sfx } from '../lib/sound';

/** Bouton MUSIQUE ON / OFF (la musique est coupée par défaut, le choix est retenu). */
export function MusicButton() {
  const prefs = usePrefs();
  return (
    <button
      class={`btn small music-btn ${prefs.music ? 'on' : 'secondary'}`}
      onClick={() => setPrefs({ music: !prefs.music })}
      aria-pressed={prefs.music}
      title={prefs.music ? 'Couper la musique' : 'Mettre la musique'}
    >
      MUSIQUE {prefs.music ? 'ON' : 'OFF'}
    </button>
  );
}

export function TopBar() {
  const prefs = usePrefs();
  const admin = useIsAdmin();
  return (
    <header class="topbar">
      <a class="logo" {...linkProps('/')}>
        QUE DES WATTS
      </a>
      {admin && (
        <a class="admin-tag" href="/admin/" title="Connecté à l'administration (ouvrir l'admin)">
          (ADMIN)
        </a>
      )}
      <div class="topbar-tools">
        <a class="btn small secondary" {...linkProps('/niveaux')} style={{ textDecoration: 'none' }}>
          NIVEAUX
        </a>
        <button
          class={`btn small ${prefs.sound ? 'on' : 'secondary'}`}
          onClick={() => {
            setPrefs({ sound: !prefs.sound });
            sfx.unlock();
          }}
          aria-pressed={prefs.sound}
          title="Sons 8 bits"
        >
          SON {prefs.sound ? 'ON' : 'OFF'}
        </button>
        <MusicButton />
        <button class={`btn small ${prefs.crt ? 'on' : 'secondary'}`} onClick={() => setPrefs({ crt: !prefs.crt })} aria-pressed={prefs.crt} title="Effet écran cathodique">
          CRT
        </button>
      </div>
    </header>
  );
}

export function Footer() {
  return (
    <footer class="footer">
      QUE DES WATTS · suivi vélo en direct · <a href="/admin/">administration</a>
    </footer>
  );
}
