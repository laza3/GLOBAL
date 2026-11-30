import { addDays, businessDate, monthEnd, monthStart, weekStart } from '@shared/time';
import { dayCutoffHour } from '../modules/settings/service';

/** Jour comptable courant (tient compte de l'heure de début de journée configurée). */
export const todayBusinessDate = (now = Date.now()) => businessDate(now, dayCutoffHour());

export interface Range {
  from: string;
  to: string;
}

export function currentPeriods(now = Date.now()) {
  const today = todayBusinessDate(now);
  return {
    today,
    day: { from: today, to: today } as Range,
    week: { from: weekStart(today), to: addDays(weekStart(today), 6) } as Range,
    month: { from: monthStart(today), to: monthEnd(today) } as Range,
  };
}

/** Liste de toutes les dates entre from et to inclus. */
export function eachDate(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 800; d = addDays(d, 1)) out.push(d);
  return out;
}
