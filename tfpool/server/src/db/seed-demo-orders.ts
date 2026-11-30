import type { DB } from './connection';

/** Commandes de démonstration : ajoutées en phase 3 (produits, stock, commandes). */
export interface DemoCtx {
  db: DB;
  date: string;
  dayStart: number;
  regId: number;
  cashier: number;
  staff: number;
  cash: number;
  mobile: number[];
  isToday: boolean;
  now: number;
  rnd: () => number;
  pick: <T>(a: T[]) => T;
  customers: number[];
  busy: number;
  tag: () => string;
}

export function seedDemoOrders(_ctx: DemoCtx) {
  /* phase 3 */
}
