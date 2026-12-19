// Formats français. Les espaces fines insécables (U+202F) sont remplacées par des espaces
// insécables classiques (U+00A0), mieux couvertes par les polices pixel.

const NBSP = '\u00a0';
const fix = (s: string) => s.replace(/\u202f/g, NBSP);

const nf0 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function fmtInt(v: number): string {
  return fix(nf0.format(Math.round(v)));
}

export function fmtDec1(v: number): string {
  return fix(nf1.format(v));
}

/** « 12,4 » (km/h). */
export function fmtSpeed(kmh: number): string {
  return fmtDec1(Math.max(0, kmh));
}

/** Allure « 6'12 » (min/km) ; « –'– » à l'arrêt ou presque. */
export function fmtPace(kmh: number): string {
  if (!(kmh > 0.6)) return "–'–";
  const s = Math.round(3600 / kmh);
  const m = Math.floor(s / 60);
  return `${m}'${String(s % 60).padStart(2, '0')}`;
}

/** Vitesse ou allure selon le sport : { value: « 12,4 », unit: « km/h » } ou { value: « 6'12 », unit: « /km » }. */
export function fmtPaceOrSpeed(kmh: number, pace: boolean): { value: string; unit: string } {
  return pace ? { value: fmtPace(kmh), unit: '/km' } : { value: fmtSpeed(kmh), unit: 'km/h' };
}

/** « 12,4 km » ou « 850 m ». */
export function fmtDistance(m: number): string {
  if (Math.abs(m) < 1000) return `${fmtInt(m)}${NBSP}m`;
  return `${fmtDec1(m / 1000)}${NBSP}km`;
}

/** Distance toujours en km : « 0,8 km ». */
export function fmtKm(m: number): string {
  return `${fmtDec1(m / 1000)}${NBSP}km`;
}

/** « 1 234 m ». */
export function fmtMeters(m: number): string {
  return `${fmtInt(m)}${NBSP}m`;
}

/** « +6,8 % ». */
export function fmtGrade(pct: number): string {
  const v = Math.round(pct * 10) / 10;
  const sign = v > 0 ? '+' : v < 0 ? '−' : '';
  return `${sign}${fmtDec1(Math.abs(v))}${NBSP}%`;
}

/** « 12 °C ». */
export function fmtTemp(c: number): string {
  return `${fmtInt(c)}${NBSP}°C`;
}

/** Durée : « 45 s », « 12 min », « 1 h 05 ». */
export function fmtDuration(totalS: number): string {
  const s = Math.max(0, Math.round(totalS));
  if (s < 60) return `${s}${NBSP}s`;
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h === 0) return `${m}${NBSP}min`;
  return `${h}${NBSP}h${NBSP}${String(m).padStart(2, '0')}`;
}

/** Chrono : « 1:05:09 » ou « 05:09 ». */
export function fmtChrono(totalS: number): string {
  const s = Math.max(0, Math.floor(totalS));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(sec).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

const clockFmt = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Paris' });
const dateFmt = new Intl.DateTimeFormat('fr-FR', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Europe/Paris',
});

/** Heure : « 14 h 05 » (heure de Paris). */
export function fmtClock(ms: number): string {
  const parts = clockFmt.formatToParts(new Date(ms));
  const h = parts.find((p) => p.type === 'hour')?.value ?? '00';
  const m = parts.find((p) => p.type === 'minute')?.value ?? '00';
  return `${h}${NBSP}h${NBSP}${m}`;
}

export function fmtDate(ms: number): string {
  return fix(dateFmt.format(new Date(ms)));
}

/** « il y a 8 s », « il y a 3 min ». */
export function fmtAgo(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 5) return "à l'instant";
  if (s < 60) return `il y a ${s}${NBSP}s`;
  if (s < 3600) return `il y a ${Math.floor(s / 60)}${NBSP}min`;
  return `il y a ${fmtDuration(s)}`;
}
