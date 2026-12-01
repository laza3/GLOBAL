import { getDb } from '../../db/connection';
import { getSetting } from '../settings/service';

export type TableStatus = 'available' | 'occupied' | 'reserved' | 'maintenance';

export interface TableRow {
  id: number;
  name: string;
  position: number;
  maintenance: boolean;
  maintenanceNote: string | null;
  defaultPlanId: number | null;
  status: TableStatus;
  /** Réservation imminente ou en cours sur cette table (si statut « reserved » ou à venir). */
  nextReservation: { id: number; customerName: string; startAt: number; endAt: number; status: string; openEnded: boolean } | null;
}

/**
 * Statut d'une table (une seule source de vérité, utilisée par le tableau de bord, les tables et les réservations) :
 * maintenance > occupée (session active/en pause) > réservée (réservation confirmée/en attente dans la fenêtre de rétention) > disponible.
 */
export function computeTables(now = Date.now(), includeInactive = false): TableRow[] {
  const db = getDb();
  const hold = getSetting('reservations').holdMinutes * 60_000;
  const tables = db
    .prepare(`SELECT id, name, position, maintenance, maintenance_note, default_plan_id FROM billiard_tables ${includeInactive ? '' : 'WHERE is_active = 1'} ORDER BY position, id`)
    .all() as { id: number; name: string; position: number; maintenance: number; maintenance_note: string | null; default_plan_id: number | null }[];
  const openTableIds = new Set(
    (db.prepare("SELECT table_id FROM sessions WHERE status IN ('active','paused')").all() as { table_id: number }[]).map((r) => r.table_id),
  );
  const resv = db
    .prepare(
      `SELECT id, table_id, customer_name, start_at, end_at, status, open_ended FROM reservations
       WHERE status IN ('pending','confirmed','in_progress') AND end_at > ? ORDER BY start_at`,
    )
    .all(now) as { id: number; table_id: number; customer_name: string; start_at: number; end_at: number; status: string; open_ended: number }[];

  return tables.map((t) => {
    const next = resv.find((r) => r.table_id === t.id);
    let status: TableStatus = 'available';
    if (t.maintenance) status = 'maintenance';
    else if (openTableIds.has(t.id)) status = 'occupied';
    else if (next && next.start_at - hold <= now) status = 'reserved';
    return {
      id: t.id,
      name: t.name,
      position: t.position,
      maintenance: !!t.maintenance,
      maintenanceNote: t.maintenance_note,
      defaultPlanId: t.default_plan_id,
      status,
      nextReservation: next ? { id: next.id, customerName: next.customer_name, startAt: next.start_at, endAt: next.end_at, status: next.status, openEnded: !!next.open_ended } : null,
    };
  });
}
