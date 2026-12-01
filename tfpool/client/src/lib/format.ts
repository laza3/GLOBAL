import { formatAr, formatAr as _f } from '@shared/money';
import { TZ_OFFSET_MIN } from '@shared/time';

export const fmtAr = (n: number | null | undefined, unit = true) => (n == null ? '—' : _f(n, unit));
export { formatAr };

// Madagascar = UTC+3 fixe (pas d'heure d'été) : on décale l'instant de +3 h puis on formate en « UTC ».
// Plus robuste que l'option timeZone: 'Africa/Antananarivo' (absente de certains navigateurs / ICU réduits).
const OFFSET = TZ_OFFSET_MIN * 60_000;
const u = { timeZone: 'UTC' } as const;
const dtf = new Intl.DateTimeFormat('fr-FR', { ...u, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' });
const tf = new Intl.DateTimeFormat('fr-FR', { ...u, hour: '2-digit', minute: '2-digit' });
const df = new Intl.DateTimeFormat('fr-FR', { ...u, day: '2-digit', month: 'short', year: 'numeric' });
const dfLong = new Intl.DateTimeFormat('fr-FR', { ...u, weekday: 'long', day: 'numeric', month: 'long' });
const dfShort = new Intl.DateTimeFormat('fr-FR', { ...u, day: '2-digit', month: '2-digit' });

export const fmtDateTime = (ms: number) => dtf.format(ms + OFFSET);
export const fmtTime = (ms: number) => tf.format(ms + OFFSET);
export const fmtDate = (ms: number) => df.format(ms + OFFSET);
export const fmtDateLong = (ms: number) => dfLong.format(ms + OFFSET);
export const fmtDayMonth = (ms: number) => dfShort.format(ms + OFFSET);

/** AAAA-MM-JJ → Date UTC à midi (évite les décalages de fuseau à l'affichage). */
export const ymdToMs = (ymd: string) => {
  const [y, m, d] = ymd.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d, 12);
};
export const fmtYmd = (ymd: string, opts: Intl.DateTimeFormatOptions = { day: '2-digit', month: 'short' }) =>
  new Intl.DateTimeFormat('fr-FR', { timeZone: 'UTC', ...opts }).format(ymdToMs(ymd));

export function relTime(ms: number, now = Date.now()): string {
  const s = Math.round((now - ms) / 1000);
  if (s < 10) return "à l'instant";
  if (s < 60) return `il y a ${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `il y a ${m} min`;
  const h = Math.round(m / 60);
  if (h < 24) return `il y a ${h} h`;
  const d = Math.round(h / 24);
  return d === 1 ? 'hier' : `il y a ${d} j`;
}

export const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => /\p{L}/u.exec(w)?.[0]?.toUpperCase() ?? '')
    .filter(Boolean)
    .slice(0, 2)
    .join('') || '?';

export const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

/** Date d'aujourd'hui AAAA-MM-JJ à Madagascar (décalage fixe UTC+3). */
export const todayYmd = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);

/** « AAAA-MM-JJ » + « HH:MM » (heure de Madagascar) → instant en ms. */
export const localToMs = (date: string, time: string) => Date.parse(`${date}T${time}:00Z`) - TZ_OFFSET_MIN * 60_000;
/** Instant → { date: 'AAAA-MM-JJ', time: 'HH:MM' } à Madagascar. */
export const msToLocal = (ms: number) => {
  const iso = new Date(ms + TZ_OFFSET_MIN * 60_000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
};

/** Quantité de stock : jusqu'à 5 décimales utiles (0,00375), sans zéros inutiles. */
export const fmtQty = (n: number | null | undefined) => (n == null ? '—' : new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 5 }).format(n));
