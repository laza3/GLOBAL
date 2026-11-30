import { getDb } from '../../db/connection';
import { businessDate } from '@shared/time';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { dayCutoffHour, getSetting } from '../settings/service';

export type Stream = 'billiard' | 'drink' | 'food' | 'other' | 'discount';
export type LineKind = 'billiard' | 'product' | 'tournament' | 'discount' | 'custom';

export interface InvoiceRow {
  id: number;
  number: string;
  kind: 'session' | 'order' | 'tournament' | 'manual';
  session_id: number | null;
  table_id: number | null;
  lounge_table_id: number | null;
  customer_id: number | null;
  customer_name: string | null;
  status: 'open' | 'paid' | 'void';
  subtotal: number;
  discount_total: number;
  total: number;
  paid_amount: number;
  points_earned: number;
  note: string | null;
  issued_at: number;
  closed_at: number | null;
  void_reason: string | null;
}

export const today = (now = Date.now()) => businessDate(now, dayCutoffHour());

/** Hooks appelés après tout recalcul de facture (fidélité, etc.) — évite les dépendances circulaires entre modules. */
const invoiceHooks: Array<(invoiceId: number) => void> = [];
export const onInvoiceChanged = (fn: (invoiceId: number) => void) => invoiceHooks.push(fn);

export function nextInvoiceNumber(now = Date.now()): string {
  const day = today(now);
  const row = getDb()
    .prepare(`INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value`)
    .get(`invoice:${day}`) as { value: number };
  return `TF-${day.slice(2).replace(/-/g, '')}-${String(row.value).padStart(4, '0')}`;
}

export function getInvoice(id: number): InvoiceRow {
  const inv = getDb().prepare('SELECT * FROM invoices WHERE id = ?').get(id) as InvoiceRow | undefined;
  if (!inv) throw notFound('Facture introuvable.');
  return inv;
}

export function createInvoice(a: { kind: InvoiceRow['kind']; sessionId?: number | null; tableId?: number | null; loungeTableId?: number | null; customerId?: number | null; customerName?: string | null; userId: number | null; note?: string | null }): number {
  const now = Date.now();
  const r = getDb()
    .prepare(
      `INSERT INTO invoices (number, kind, session_id, table_id, lounge_table_id, customer_id, customer_name, status, issued_at, created_by, note)
       VALUES (?,?,?,?,?,?,?, 'open', ?,?,?)`,
    )
    .run(nextInvoiceNumber(now), a.kind, a.sessionId ?? null, a.tableId ?? null, a.loungeTableId ?? null, a.customerId ?? null, a.customerName ?? null, now, a.userId, a.note ?? null);
  return Number(r.lastInsertRowid);
}

/** Une seule facture par session : créée à la demande, réutilisée ensuite (index unique sur session_id). */
export function getOrCreateSessionInvoice(sessionId: number, userId: number | null): number {
  const db = getDb();
  const ex = db.prepare('SELECT id FROM invoices WHERE session_id = ?').get(sessionId) as { id: number } | undefined;
  if (ex) return ex.id;
  const s = db.prepare('SELECT table_id, customer_id, customer_name FROM sessions WHERE id = ?').get(sessionId) as { table_id: number; customer_id: number | null; customer_name: string | null } | undefined;
  if (!s) throw notFound('Session introuvable.');
  const id = createInvoice({ kind: 'session', sessionId, tableId: s.table_id, customerId: s.customer_id, customerName: s.customer_name, userId });
  db.prepare('UPDATE sessions SET invoice_id = ? WHERE id = ?').run(id, sessionId);
  return id;
}

export interface NewLine {
  invoiceId: number;
  kind: LineKind;
  stream: Stream;
  label: string;
  qty?: number;
  unitPrice: number;
  unitCost?: number;
  productId?: number | null;
  orderId?: number | null;
  orderItemId?: number | null;
  promotionId?: number | null;
  rewardId?: number | null;
  userId: number | null;
}

export function addLine(l: NewLine): number {
  const now = Date.now();
  const qty = l.qty ?? 1;
  const r = getDb()
    .prepare(
      `INSERT INTO invoice_lines (invoice_id, kind, stream, product_id, order_id, order_item_id, promotion_id, reward_id, label, qty, unit_price, total, unit_cost, business_date, created_at, created_by)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(l.invoiceId, l.kind, l.stream, l.productId ?? null, l.orderId ?? null, l.orderItemId ?? null, l.promotionId ?? null, l.rewardId ?? null, l.label, qty, l.unitPrice, l.unitPrice * qty, l.unitCost ?? 0, today(now), now, l.userId);
  return Number(r.lastInsertRowid);
}

/** Recalcule totaux, encaissements nets et statut d'une facture à partir de ses lignes et paiements (source de vérité unique). */
export function recalcInvoice(invoiceId: number) {
  const db = getDb();
  const inv = getInvoice(invoiceId);
  if (inv.status === 'void') return inv;
  const sums = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN kind <> 'discount' THEN total ELSE 0 END),0) AS sub,
              COALESCE(SUM(CASE WHEN kind = 'discount' THEN total ELSE 0 END),0) AS disc,
              COUNT(*) AS n
       FROM invoice_lines WHERE invoice_id = ? AND voided = 0`,
    )
    .get(invoiceId) as { sub: number; disc: number; n: number };
  const total = Math.max(0, sums.sub + sums.disc);
  const paid = (
    db
      .prepare(`SELECT COALESCE(SUM(CASE kind WHEN 'payment' THEN amount ELSE -amount END),0) AS p FROM payments WHERE invoice_id = ? AND status = 'valid'`)
      .get(invoiceId) as { p: number }
  ).p;
  const settled = sums.n > 0 && paid >= total; // total = 0 (remise de 100 %) ⇒ soldée ; facture vide ⇒ reste ouverte
  const status = settled ? 'paid' : 'open';
  db.prepare('UPDATE invoices SET subtotal = ?, discount_total = ?, total = ?, paid_amount = ?, status = ?, closed_at = ? WHERE id = ?').run(
    sums.sub,
    sums.disc,
    total,
    paid,
    status,
    status === 'paid' ? (inv.closed_at ?? Date.now()) : null,
    invoiceId,
  );
  for (const h of invoiceHooks) h(invoiceId);
  return getInvoice(invoiceId);
}

// ───────────── Caisse ─────────────
export interface RegisterRow {
  id: number;
  status: 'open' | 'closed';
  opened_at: number;
  opened_by: number;
  opening_float: number;
  opening_note: string | null;
  closed_at: number | null;
  closed_by: number | null;
  expected_cash: number | null;
  counted_cash: number | null;
  difference: number | null;
  closing_note: string | null;
  closing_detail: string | null;
}

export const getOpenRegister = () => getDb().prepare("SELECT * FROM cash_sessions WHERE status = 'open'").get() as RegisterRow | undefined;

export interface MethodTotal {
  methodId: number;
  name: string;
  kind: string;
  payments: number;
  refunds: number;
  net: number;
  count: number;
}

/** Totaux d'un poste de caisse : par moyen de paiement + solde théorique des espèces. */
export function registerTotals(registerId: number) {
  const db = getDb();
  const reg = db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(registerId) as RegisterRow | undefined;
  if (!reg) throw notFound('Poste de caisse introuvable.');
  const rows = db
    .prepare(
      `SELECT m.id AS methodId, m.name, m.kind,
              COALESCE(SUM(CASE WHEN p.kind = 'payment' THEN p.amount ELSE 0 END),0) AS payments,
              COALESCE(SUM(CASE WHEN p.kind = 'refund' THEN p.amount ELSE 0 END),0) AS refunds,
              COUNT(p.id) AS count
       FROM payment_methods m LEFT JOIN payments p ON p.method_id = m.id AND p.cash_session_id = ? AND p.status = 'valid'
       GROUP BY m.id ORDER BY m.position, m.id`,
    )
    .all(registerId) as { methodId: number; name: string; kind: string; payments: number; refunds: number; count: number }[];
  const byMethod: MethodTotal[] = rows.filter((r) => r.count > 0 || r.kind === 'cash').map((r) => ({ ...r, net: r.payments - r.refunds }));
  const cashNet = byMethod.filter((m) => m.kind === 'cash').reduce((a, m) => a + m.net, 0);
  const mv = db
    .prepare(`SELECT COALESCE(SUM(CASE WHEN kind='in' THEN amount ELSE 0 END),0) AS inn, COALESCE(SUM(CASE WHEN kind='out' THEN amount ELSE 0 END),0) AS out FROM cash_movements WHERE cash_session_id = ?`)
    .get(registerId) as { inn: number; out: number };
  const expectedCash = reg.opening_float + cashNet + mv.inn - mv.out;
  const totalCollected = byMethod.reduce((a, m) => a + m.net, 0);
  return { byMethod, cashNet, movementsIn: mv.inn, movementsOut: mv.out, expectedCash, totalCollected, openingFloat: reg.opening_float };
}

export function requireRegisterIfNeeded(): number | null {
  const reg = getOpenRegister();
  if (!reg && getSetting('cash').requireOpenRegister) throw new AppError(409, 'register_closed', "La caisse est fermée : ouvrez la caisse avant d'enregistrer un paiement.");
  return reg?.id ?? null;
}

export function remainingDue(inv: InvoiceRow) {
  return Math.max(0, inv.total - inv.paid_amount);
}

/** Facture non payable tant que le montant d'une session au-delà de la grille n'a pas été validé. */
export function assertPayable(inv: InvoiceRow) {
  if (inv.status === 'void') throw conflict('Cette facture est annulée.');
  if (inv.session_id) {
    const s = getDb().prepare('SELECT needs_review FROM sessions WHERE id = ?').get(inv.session_id) as { needs_review: number } | undefined;
    if (s?.needs_review) throw new AppError(409, 'amount_review_required', 'Le montant de cette session dépasse la grille tarifaire : il doit être validé par un responsable avant encaissement.');
  }
}

export function assertPositiveInt(n: unknown, what: string) {
  if (!Number.isInteger(n) || (n as number) <= 0) throw badRequest(`${what} invalide.`);
}
