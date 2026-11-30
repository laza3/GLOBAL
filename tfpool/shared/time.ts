/**
 * Utilitaires de temps — partagés serveur/client.
 * Madagascar : Africa/Antananarivo = UTC+3 toute l'année (pas d'heure d'été). On utilise donc un décalage fixe,
 * ce qui rend les calculs de « jour comptable » déterministes, sans dépendre de l'ICU du serveur.
 */
export const TZ_NAME = 'Africa/Antananarivo';
export const TZ_OFFSET_MIN = 180;

/** Date locale AAAA-MM-JJ d'un instant, avec heure de début de journée comptable (0 = minuit). */
export function businessDate(ms: number, cutoffHour = 0, offsetMin = TZ_OFFSET_MIN): string {
  const shifted = new Date(ms + offsetMin * 60_000 - cutoffHour * 3_600_000);
  return shifted.toISOString().slice(0, 10);
}

/** Instant (ms UTC) correspondant au début d'un jour comptable AAAA-MM-JJ. */
export function businessDayStart(date: string, cutoffHour = 0, offsetMin = TZ_OFFSET_MIN): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d, cutoffHour, 0, 0) - offsetMin * 60_000;
}

export function addDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Lundi de la semaine contenant `date`. */
export function weekStart(date: string): string {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // lundi = 0
  return addDays(date, -dow);
}

export function monthStart(date: string): string {
  return date.slice(0, 8) + '01';
}

export function monthEnd(date: string): string {
  const [y, m] = date.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** 0 = lundi … 6 = dimanche, pour un instant donné (heure locale Madagascar). */
export function localWeekday(ms: number, offsetMin = TZ_OFFSET_MIN): number {
  return (new Date(ms + offsetMin * 60_000).getUTCDay() + 6) % 7;
}

/** Minutes depuis minuit (heure locale Madagascar). */
export function localMinutesOfDay(ms: number, offsetMin = TZ_OFFSET_MIN): number {
  const d = new Date(ms + offsetMin * 60_000);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function parseHHMM(s: string | null | undefined): number | null {
  if (!s) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  return h < 24 && mi < 60 ? h * 60 + mi : null;
}

/** 'HH:MM' pour un instant (heure locale Madagascar). */
export function formatLocalTime(ms: number, offsetMin = TZ_OFFSET_MIN): string {
  const d = new Date(ms + offsetMin * 60_000);
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
}

/** Durée H:MM:SS pour un chronomètre. */
export function formatClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
}

/** Durée lisible « 1 h 05 » / « 45 min ». */
export function formatDuration(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const r = min % 60;
  return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
}
