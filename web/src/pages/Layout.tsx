import { usePrefs } from '../lib/hooks';
import { setPrefs } from '../lib/prefs';
import { linkProps } from '../lib/router';
import { sfx } from '../lib/sound';

export function TopBar() {
  const prefs = usePrefs();
  return (
    <header class="topbar">
      <a class="logo" {...linkProps('/')}>
        PIXEL RIDE
      </a>
      <span class="spacer" />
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
      <button class={`btn small ${prefs.crt ? 'on' : 'secondary'}`} onClick={() => setPrefs({ crt: !prefs.crt })} aria-pressed={prefs.crt} title="Effet écran cathodique">
        CRT
      </button>
    </header>
  );
}

export function Footer() {
  return (
    <footer class="footer">
      PIXEL RIDE · suivi vélo en direct · <a href="/admin/">administration</a>
    </footer>
  );
}
