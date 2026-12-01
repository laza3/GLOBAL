import type { DB } from './connection';
import { m001 } from './migrations/001_core';
import { m002 } from './migrations/002_operations';
import { m003 } from './migrations/003_catalog_stock_orders';
import { m004 } from './migrations/004_customers_reservations';
import { m005 } from './migrations/005_tournaments_finance';
import { m006 } from './migrations/006_tariff_repeat_grid';
import { m007 } from './migrations/007_open_time_reservations';

export interface Migration {
  id: number;
  name: string;
  sql: string;
}

export const MIGRATIONS: Migration[] = [m001, m002, m003, m004, m005, m006, m007];

export function migrate(db: DB): number[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    id INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at INTEGER NOT NULL)`);
  const done = new Set((db.prepare('SELECT id FROM schema_migrations').all() as { id: number }[]).map((r) => r.id));
  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    db.transaction(() => {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations (id, name, applied_at) VALUES (?,?,?)').run(m.id, m.name, Date.now());
    })();
    applied.push(m.id);
  }
  return applied;
}
