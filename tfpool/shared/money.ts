/** Ariary : monnaie sans décimales. Tous les montants circulent en entiers. */

/** Arrondit à un multiple de `step` (0/1 = entier le plus proche). */
export function roundTo(amount: number, step = 1, mode: 'nearest' | 'up' | 'down' = 'nearest'): number {
  if (!Number.isFinite(amount)) return 0;
  if (step <= 1) return Math.round(amount);
  const q = amount / step;
  return (mode === 'up' ? Math.ceil(q) : mode === 'down' ? Math.floor(q) : Math.round(q)) * step;
}

/** « 12 500 Ar » (espace insécable fine entre milliers, comme en français). */
export function formatAr(amount: number, withUnit = true): string {
  const n = Math.round(amount);
  const sign = n < 0 ? '-' : '';
  const s = Math.abs(n)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${sign}${s}${withUnit ? ' Ar' : ''}`;
}
