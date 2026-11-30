import { getDb } from '../../db/connection';
import { notFound } from '../../lib/errors';
import { createInvoice, type InvoiceRow } from '../cash/service';

/**
 * Tables clients (salon). Chaque table a au plus UNE addition ouverte à la fois : les commandes successives
 * s'y cumulent jusqu'au paiement (facture de type « order » rattachée à la table).
 */
export interface LoungeTableDto {
  id: number;
  name: string;
  seats: number;
  position: number;
  status: 'free' | 'occupied';
  /** Addition ouverte (cumul des commandes non annulées). */
  tab: { invoiceId: number; number: string; total: number; paid: number; remaining: number; since: number; customerName: string | null } | null;
  ordersActive: number;
  ordersReady: number;
  oldestActiveOrderAt: number | null;
}

export function currentTab(loungeTableId: number): InvoiceRow | undefined {
  return getDb()
    .prepare("SELECT * FROM invoices WHERE lounge_table_id = ? AND kind = 'order' AND status = 'open' ORDER BY id DESC LIMIT 1")
    .get(loungeTableId) as InvoiceRow | undefined;
}

/** Addition ouverte de la table client (créée au besoin). À appeler dans une transaction (verrou d'écriture déjà pris). */
export function getOrCreateTab(loungeTableId: number, userId: number | null, customerId?: number | null, customerName?: string | null): number {
  const t = getDb().prepare('SELECT id, is_active FROM lounge_tables WHERE id = ?').get(loungeTableId) as { id: number; is_active: number } | undefined;
  if (!t || !t.is_active) throw notFound('Table client introuvable.');
  const ex = currentTab(loungeTableId);
  if (ex) {
    if (!ex.customer_id && !ex.customer_name && (customerId || customerName)) getDb().prepare('UPDATE invoices SET customer_id = ?, customer_name = ? WHERE id = ?').run(customerId ?? null, customerName ?? null, ex.id);
    return ex.id;
  }
  return createInvoice({ kind: 'order', loungeTableId, customerId: customerId ?? null, customerName: customerName ?? null, userId });
}

export function loungeStatuses(includeInactive = false): LoungeTableDto[] {
  const db = getDb();
  const tables = db.prepare(`SELECT id, name, seats, position FROM lounge_tables ${includeInactive ? '' : 'WHERE is_active = 1'} ORDER BY position, id`).all() as { id: number; name: string; seats: number; position: number }[];
  const tabs = db
    .prepare("SELECT i.id, i.number, i.lounge_table_id AS lid, i.total, i.paid_amount, i.issued_at, i.customer_name FROM invoices i WHERE i.lounge_table_id IS NOT NULL AND i.kind = 'order' AND i.status = 'open' ORDER BY i.id")
    .all() as { id: number; number: string; lid: number; total: number; paid_amount: number; issued_at: number; customer_name: string | null }[];
  const active = db
    .prepare("SELECT lounge_table_id AS lid, status, MIN(created_at) AS oldest, COUNT(*) AS n FROM orders WHERE lounge_table_id IS NOT NULL AND status IN ('pending','preparing','ready') GROUP BY lounge_table_id, status")
    .all() as { lid: number; status: string; oldest: number; n: number }[];
  return tables.map((t) => {
    const tab = [...tabs].reverse().find((x) => x.lid === t.id) ?? null;
    const act = active.filter((a) => a.lid === t.id);
    const n = act.reduce((s, a) => s + a.n, 0);
    return {
      id: t.id,
      name: t.name,
      seats: t.seats,
      position: t.position,
      status: tab || n > 0 ? 'occupied' : 'free',
      tab: tab ? { invoiceId: tab.id, number: tab.number, total: tab.total, paid: tab.paid_amount, remaining: Math.max(0, tab.total - tab.paid_amount), since: tab.issued_at, customerName: tab.customer_name } : null,
      ordersActive: n,
      ordersReady: act.find((a) => a.status === 'ready')?.n ?? 0,
      oldestActiveOrderAt: act.length ? Math.min(...act.map((a) => a.oldest)) : null,
    };
  });
}

export function loungeSummary() {
  const l = loungeStatuses();
  return { total: l.length, occupied: l.filter((t) => t.status === 'occupied').length };
}
