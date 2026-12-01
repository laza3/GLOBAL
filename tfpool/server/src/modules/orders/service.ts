import { getDb } from '../../db/connection';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { formatAr } from '@shared/money';
import { businessDate } from '@shared/time';
import { addLine, createInvoice, getInvoice, getOrCreateSessionInvoice, recalcInvoice, type Stream } from '../cash/service';
import { getOrCreateTab } from '../lounge/service';
import { applyStock, getComponents, getProduct, roundQty, stockNeeds, unitCost, type ProductRow } from '../stock/service';
import { dayCutoffHour, getSetting } from '../settings/service';

export type OrderStatus = 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled';
export type BillingMode = 'session' | 'tab' | 'separate';

export interface OrderRow {
  id: number;
  number: string;
  status: OrderStatus;
  table_id: number | null;
  lounge_table_id: number | null;
  session_id: number | null;
  customer_id: number | null;
  customer_name: string | null;
  invoice_id: number | null;
  billing_mode: BillingMode;
  note: string | null;
  total: number;
  created_by: number | null;
  created_at: number;
  updated_at: number;
  served_at: number | null;
  cancelled_at: number | null;
  cancel_reason: string | null;
}

export const NEXT: Record<OrderStatus, OrderStatus[]> = {
  pending: ['preparing', 'ready', 'served'],
  preparing: ['ready', 'served'],
  ready: ['served'],
  served: [],
  cancelled: [],
};

export interface OrderDto {
  id: number;
  number: string;
  status: OrderStatus;
  tableId: number | null;
  tableName: string | null;
  loungeTableId: number | null;
  loungeTableName: string | null;
  sessionId: number | null;
  customerId: number | null;
  customerName: string | null;
  invoiceId: number | null;
  invoiceNumber: string | null;
  invoiceStatus: string | null;
  billingMode: BillingMode;
  note: string | null;
  total: number;
  createdAt: number;
  updatedAt: number;
  servedAt: number | null;
  cancelledAt: number | null;
  cancelReason: string | null;
  createdBy: string | null;
  items: { id: number; productId: number; name: string; qty: number; unitPrice: number; lineTotal: number; note: string | null; voided: boolean; stream: 'drink' | 'food' | 'other' }[];
}

export function orderDtos(rows: OrderRow[]): OrderDto[] {
  if (!rows.length) return [];
  const db = getDb();
  const ids = rows.map((r) => r.id);
  const ph = ids.map(() => '?').join(',');
  const items = db.prepare(`SELECT oi.*, COALESCE(c.kind, 'other') AS stream FROM order_items oi LEFT JOIN products p ON p.id = oi.product_id LEFT JOIN product_categories c ON c.id = p.category_id WHERE oi.order_id IN (${ph}) ORDER BY oi.id`).all(...ids) as Record<string, any>[];
  const invs = new Map((db.prepare(`SELECT id, number, status FROM invoices WHERE id IN (${rows.map((r) => r.invoice_id ?? 0).join(',') || '0'})`).all() as { id: number; number: string; status: string }[]).map((i) => [i.id, i]));
  const bt = new Map((db.prepare('SELECT id, name FROM billiard_tables').all() as { id: number; name: string }[]).map((t) => [t.id, t.name]));
  const lt = new Map((db.prepare('SELECT id, name FROM lounge_tables').all() as { id: number; name: string }[]).map((t) => [t.id, t.name]));
  const un = new Map((db.prepare('SELECT id, display_name FROM users').all() as { id: number; display_name: string }[]).map((u) => [u.id, u.display_name]));
  return rows.map((o) => ({
    id: o.id, number: o.number, status: o.status,
    tableId: o.table_id, tableName: o.table_id ? (bt.get(o.table_id) ?? null) : null,
    loungeTableId: o.lounge_table_id, loungeTableName: o.lounge_table_id ? (lt.get(o.lounge_table_id) ?? null) : null,
    sessionId: o.session_id, customerId: o.customer_id, customerName: o.customer_name,
    invoiceId: o.invoice_id, invoiceNumber: o.invoice_id ? (invs.get(o.invoice_id)?.number ?? null) : null, invoiceStatus: o.invoice_id ? (invs.get(o.invoice_id)?.status ?? null) : null,
    billingMode: o.billing_mode, note: o.note, total: o.total, createdAt: o.created_at, updatedAt: o.updated_at, servedAt: o.served_at, cancelledAt: o.cancelled_at, cancelReason: o.cancel_reason,
    createdBy: o.created_by ? (un.get(o.created_by) ?? null) : null,
    items: items.filter((i) => i.order_id === o.id).map((i) => ({ id: i.id, productId: i.product_id, name: i.name, qty: i.qty, unitPrice: i.unit_price, lineTotal: i.line_total, note: i.note, voided: !!i.voided, stream: i.stream })),
  }));
}

export function getOrder(id: number): OrderRow {
  const o = getDb().prepare('SELECT * FROM orders WHERE id = ?').get(id) as OrderRow | undefined;
  if (!o) throw notFound('Commande introuvable.');
  return o;
}

export function nextOrderNumber(now = Date.now()): string {
  const day = businessDate(now, dayCutoffHour());
  const row = getDb().prepare('INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1 RETURNING value').get(`order:${day}`) as { value: number };
  return `C-${day.slice(2).replace(/-/g, '')}-${String(row.value).padStart(3, '0')}`;
}

export interface ItemInput {
  productId: number;
  qty: number;
  note?: string | null;
}

/** Vérifie la disponibilité (produits suivis + ingrédients des recettes) pour l'ensemble des articles demandés. */
function assertStock(items: { p: ProductRow; qty: number }[]) {
  const need = new Map<number, { name: string; qty: number; available: number; unit: string }>();
  for (const { p, qty } of items) {
    for (const n of stockNeeds(p, qty)) {
      const cur = need.get(n.productId);
      need.set(n.productId, { name: n.name, unit: n.unit, available: n.available, qty: roundQty((cur?.qty ?? 0) + n.qty) });
    }
  }
  const short = [...need.entries()].filter(([, v]) => v.qty > v.available + 1e-9);
  if (short.length) {
    const msg = short.map(([, v]) => `${v.name} (disponible : ${roundQty(v.available)} ${v.unit}, demandé : ${v.qty})`).join(' ; ');
    throw new AppError(409, 'insufficient_stock', `Stock insuffisant : ${msg}.`, { shortages: short.map(([id, v]) => ({ productId: id, ...v })) });
  }
}

/** Ajoute des articles à une commande : lignes de facture, consommation de stock (produit et/ou ingrédients). À appeler dans une transaction. */
export function addItems(order: OrderRow, items: ItemInput[], userId: number | null): number {
  const db = getDb();
  if (!order.invoice_id) throw new AppError(500, 'no_invoice', 'Commande sans facture.');
  const resolved = items.map((it) => {
    const p = getProduct(it.productId);
    if (!p.is_active) throw conflict(`« ${p.name} » n'est plus au catalogue.`);
    if (p.kind !== 'item' || p.sale_price <= 0) throw badRequest(`« ${p.name} » ne peut pas être commandé.`);
    return { p, qty: it.qty, note: it.note ?? null };
  });
  const block = getSetting('orders').blockOutOfStock;
  if (block) assertStock(resolved);
  const cats = new Map((db.prepare('SELECT id, kind FROM product_categories').all() as { id: number; kind: Stream }[]).map((c) => [c.id, c.kind]));
  let total = 0;
  for (const { p, qty, note } of resolved) {
    const cost = unitCost(p);
    const lineTotal = p.sale_price * qty;
    const r = db.prepare('INSERT INTO order_items (order_id, product_id, name, qty, unit_price, unit_cost, line_total, note) VALUES (?,?,?,?,?,?,?,?)').run(order.id, p.id, p.name, qty, p.sale_price, cost, lineTotal, note);
    const itemId = Number(r.lastInsertRowid);
    addLine({ invoiceId: order.invoice_id, kind: 'product', stream: p.category_id ? (cats.get(p.category_id) ?? 'other') : 'other', label: p.name, qty, unitPrice: p.sale_price, unitCost: cost, productId: p.id, orderId: order.id, orderItemId: itemId, userId });
    if (p.track_stock) applyStock({ productId: p.id, delta: -qty, type: 'sale', unitCost: p.purchase_price, refType: 'order_item', refId: itemId, note: order.number, userId, allowNegative: !block });
    for (const c of getComponents(p.id)) applyStock({ productId: c.componentId, delta: -roundQty(c.qty * qty), type: 'sale', unitCost: c.purchasePrice, refType: 'order_item', refId: itemId, note: `${order.number} — ${p.name}`, userId, allowNegative: !block });
    total += lineTotal;
  }
  db.prepare('UPDATE orders SET total = total + ?, updated_at = ? WHERE id = ?').run(total, Date.now(), order.id);
  recalcInvoice(order.invoice_id);
  return total;
}

/** Annule les articles : lignes de facture annulées (jamais supprimées) et stock restitué à l'identique des mouvements d'origine. */
export function voidItems(order: OrderRow, itemIds: number[], reason: string, userId: number | null) {
  const db = getDb();
  let removed = 0;
  for (const id of itemIds) {
    const it = db.prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?').get(id, order.id) as Record<string, any> | undefined;
    if (!it || it.voided) continue;
    db.prepare('UPDATE order_items SET voided = 1 WHERE id = ?').run(id);
    db.prepare('UPDATE invoice_lines SET voided = 1, void_reason = ? WHERE order_item_id = ? AND voided = 0').run(reason, id);
    const mv = db.prepare("SELECT product_id, SUM(qty) AS q FROM stock_movements WHERE ref_type = 'order_item' AND ref_id = ? AND type = 'sale' GROUP BY product_id").all(id) as { product_id: number; q: number }[];
    for (const m of mv) if (m.q < 0) applyStock({ productId: m.product_id, delta: -m.q, type: 'sale_cancel', refType: 'order_item', refId: id, note: `${order.number} — ${reason}`, userId, allowNegative: true });
    removed += it.line_total;
  }
  db.prepare('UPDATE orders SET total = MAX(0, total - ?), updated_at = ? WHERE id = ?').run(removed, Date.now(), order.id);
  return removed;
}

/** Après une annulation : une facture « commande » sans aucune ligne active ni paiement est annulée (addition vide). */
export function settleEmptyInvoice(invoiceId: number, reason: string, userId: number | null) {
  const db = getDb();
  const inv = getInvoice(invoiceId);
  if (inv.kind !== 'order' || inv.status === 'void') return;
  const n = (db.prepare('SELECT COUNT(*) AS n FROM invoice_lines WHERE invoice_id = ? AND voided = 0').get(invoiceId) as { n: number }).n;
  if (n === 0 && inv.paid_amount === 0) db.prepare("UPDATE invoices SET status = 'void', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ?").run(reason, userId, Date.now(), invoiceId);
}

/** Refuse d'annuler des lignes déjà couvertes par des paiements (il faut d'abord rembourser). */
export function assertNotPaidOver(invoiceId: number, removedAmount: number) {
  const inv = getInvoice(invoiceId);
  if (inv.paid_amount > Math.max(0, inv.total - removedAmount)) throw conflict(`Cette commande est déjà couverte par des paiements (${formatAr(inv.paid_amount)} encaissés) : remboursez d'abord le client.`);
}

export function resolveInvoiceFor(mode: BillingMode, ctx: { sessionId: number | null; loungeTableId: number | null; tableId: number | null; customerId: number | null; customerName: string | null }, userId: number | null): number {
  if (mode === 'session') {
    if (!ctx.sessionId) throw conflict("Aucune session en cours sur ce billard : encaissez la commande séparément.");
    return getOrCreateSessionInvoice(ctx.sessionId, userId);
  }
  if (mode === 'tab') {
    if (!ctx.loungeTableId) throw badRequest("Choisissez une table client pour l'addition.");
    return getOrCreateTab(ctx.loungeTableId, userId, ctx.customerId, ctx.customerName);
  }
  return createInvoice({ kind: 'order', tableId: ctx.tableId, customerId: ctx.customerId, customerName: ctx.customerName, userId });
}
