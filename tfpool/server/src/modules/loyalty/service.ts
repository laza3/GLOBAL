import { getDb } from '../../db/connection';
import { getSetting } from '../settings/service';
import { onInvoiceChanged, type InvoiceRow } from '../cash/service';

/**
 * Fidélité. Principe : les points d'une facture = ⌊total / spendPerPoint⌋ UNIQUEMENT quand la facture est soldée.
 * La fonction est idempotente et « auto-correctrice » : à chaque recalcul de facture on compare le nombre de points
 * qui devraient exister au nombre déjà crédité (invoices.points_earned) et on écrit la différence dans le registre.
 * Un paiement annulé / remboursé fait donc repasser la facture en « à payer » et retire les points (« reversal »).
 */
export function addLedger(customerId: number, points: number, kind: 'earn' | 'redeem' | 'adjust' | 'reversal', opts: { invoiceId?: number | null; rewardId?: number | null; note?: string | null; userId?: number | null }) {
  const db = getDb();
  const c = db.prepare('SELECT loyalty_points FROM customers WHERE id = ?').get(customerId) as { loyalty_points: number } | undefined;
  if (!c) return;
  const balance = c.loyalty_points + points;
  db.prepare('UPDATE customers SET loyalty_points = ?, updated_at = ? WHERE id = ?').run(balance, Date.now(), customerId);
  db.prepare('INSERT INTO loyalty_ledger (customer_id, points, kind, invoice_id, reward_id, balance_after, note, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)').run(
    customerId, points, kind, opts.invoiceId ?? null, opts.rewardId ?? null, balance, opts.note ?? null, opts.userId ?? null, Date.now(),
  );
}

export function syncInvoicePoints(invoiceId: number) {
  const s = getSetting('loyalty');
  const db = getDb();
  const inv = db.prepare('SELECT * FROM invoices WHERE id = ?').get(invoiceId) as InvoiceRow | undefined;
  if (!inv || !inv.customer_id) return;
  const target = s.enabled && inv.status === 'paid' ? Math.floor(inv.total / s.spendPerPoint) : 0;
  // Si le programme est désactivé, on ne crédite rien de nouveau mais on retire proprement les points d'une facture qui n'est plus soldée.
  const delta = s.enabled ? target - inv.points_earned : inv.status === 'paid' ? 0 : -inv.points_earned;
  if (delta === 0) return;
  db.prepare('UPDATE invoices SET points_earned = ? WHERE id = ?').run(inv.points_earned + delta, invoiceId);
  addLedger(inv.customer_id, delta, delta > 0 ? 'earn' : 'reversal', { invoiceId, note: delta > 0 ? `Facture ${inv.number}` : `Facture ${inv.number} : paiement annulé ou remboursé` });
}

onInvoiceChanged(syncInvoicePoints);
