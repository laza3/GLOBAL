import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, query, z, zDate, zOpt, zReason } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { formatAr } from '@shared/money';
import { addDays, businessDayStart } from '@shared/time';
import { dayCutoffHour, getAllSettings, getSetting } from '../settings/service';
import { recalcInvoice } from '../cash/service';
import {
  NEXT, addItems, assertNotPaidOver, getOrder, nextOrderNumber, orderDtos, resolveInvoiceFor, settleEmptyInvoice, voidItems, type BillingMode, type OrderRow, type OrderStatus,
} from './service';

export const ordersRouter = Router(); // /api/orders

const TOPICS = ['orders', 'lounge', 'tables', 'stock', 'catalog', 'invoices', 'cash', 'dashboard', 'activity', 'finance'] as const;
const itemSchema = z.object({ productId: z.number().int().positive(), qty: z.number().int().min(1).max(99), note: zOpt(120) });

const createSchema = z.object({
  items: z.array(itemSchema).min(1).max(50),
  note: zOpt(300),
  /** Table client (salon) où la commande est servie. */
  loungeTableId: z.number().int().positive().nullable().optional(),
  /** Table de billard où la commande est servie (session en cours). */
  tableId: z.number().int().positive().nullable().optional(),
  customerId: z.number().int().positive().nullable().optional(),
  customerName: zOpt(80),
  billingMode: z.enum(['session', 'tab', 'separate']).optional(),
});

ordersRouter.post('/', requirePerm('orders.manage'), (req, res) => {
  const b = body(req, createSchema);
  const id = tx(() => {
    const db = getDb();
    if (b.loungeTableId && b.tableId) throw badRequest('Choisissez une seule table : table client OU billard.');
    let sessionId: number | null = null;
    let place = 'Comptoir';
    let sessionCustomer: { id: number | null; name: string | null } | null = null;
    if (b.tableId) {
      const t = db.prepare('SELECT name FROM billiard_tables WHERE id = ? AND is_active = 1').get(b.tableId) as { name: string } | undefined;
      if (!t) throw notFound('Billard introuvable.');
      place = t.name;
      const s = db.prepare("SELECT id, customer_id, customer_name FROM sessions WHERE table_id = ? AND status IN ('active','paused')").get(b.tableId) as { id: number; customer_id: number | null; customer_name: string | null } | undefined;
      sessionId = s?.id ?? null;
      sessionCustomer = s ? { id: s.customer_id, name: s.customer_name } : null;
    }
    if (b.loungeTableId) {
      const t = db.prepare('SELECT name FROM lounge_tables WHERE id = ? AND is_active = 1').get(b.loungeTableId) as { name: string } | undefined;
      if (!t) throw notFound('Table client introuvable.');
      place = t.name;
    }
    const mode: BillingMode = b.billingMode ?? (b.loungeTableId ? 'tab' : sessionId ? 'session' : 'separate');
    if (mode === 'tab' && !b.loungeTableId) throw badRequest("L'addition de table nécessite une table client.");
    if (mode === 'session' && !sessionId) throw conflict("Aucune session en cours sur ce billard : encaissez la commande séparément.");

    let customerId = b.customerId ?? sessionCustomer?.id ?? null;
    let customerName = b.customerName?.trim() || sessionCustomer?.name || null;
    if (b.customerId) {
      const c = db.prepare('SELECT name FROM customers WHERE id = ? AND is_active = 1').get(b.customerId) as { name: string } | undefined;
      if (!c) throw badRequest('Client introuvable.');
      customerName = c.name;
      customerId = b.customerId;
    }

    const now = Date.now();
    const invoiceId = resolveInvoiceFor(mode, { sessionId, loungeTableId: b.loungeTableId ?? null, tableId: b.tableId ?? null, customerId, customerName }, req.user!.id);
    const number = nextOrderNumber(now);
    const r = db
      .prepare(`INSERT INTO orders (number, status, table_id, lounge_table_id, session_id, customer_id, customer_name, invoice_id, billing_mode, note, created_by, created_at, updated_at) VALUES (?, 'pending', ?,?,?,?,?,?,?,?,?,?,?)`)
      .run(number, b.tableId ?? null, b.loungeTableId ?? null, sessionId, customerId, customerName, invoiceId, mode, b.note || null, req.user!.id, now, now);
    const oid = Number(r.lastInsertRowid);
    const order = getOrder(oid);
    const total = addItems(order, b.items, req.user!.id);
    db.prepare("INSERT INTO order_events (order_id, status, at, user_id) VALUES (?, 'pending', ?, ?)").run(oid, now, req.user!.id);
    const count = b.items.reduce((a, i) => a + i.qty, 0);
    logActivity({
      user: req.user!, action: 'order.create', entityType: 'order', entityId: oid,
      summary: `Commande ${number} — ${place} : ${count} article${count > 1 ? 's' : ''}, ${formatAr(total)} (${mode === 'session' ? 'ajoutée à la session' : mode === 'tab' ? 'addition de la table' : 'encaissement séparé'})`,
      detail: { items: b.items, mode }, ip: clientIp(req),
    });
    return oid;
  });
  emitChange(...TOPICS);
  res.status(201).json({ id, order: orderDtos([getOrder(id)])[0] });
});

const listQuery = z.object({
  status: z.enum(['active', 'all', 'pending', 'preparing', 'ready', 'served', 'cancelled']).default('active'),
  loungeTableId: z.coerce.number().int().optional(),
  tableId: z.coerce.number().int().optional(),
  sessionId: z.coerce.number().int().optional(),
  invoiceId: z.coerce.number().int().optional(),
  customerId: z.coerce.number().int().optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

ordersRouter.get('/', requirePerm('orders.view'), (req, res) => {
  const q = query(req, listQuery);
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.status === 'active') where.push("o.status IN ('pending','preparing','ready')");
  else if (q.status !== 'all') { where.push('o.status = ?'); args.push(q.status); }
  if (q.loungeTableId) { where.push('o.lounge_table_id = ?'); args.push(q.loungeTableId); }
  if (q.tableId) { where.push('o.table_id = ?'); args.push(q.tableId); }
  if (q.sessionId) { where.push('o.session_id = ?'); args.push(q.sessionId); }
  if (q.invoiceId) { where.push('o.invoice_id = ?'); args.push(q.invoiceId); }
  if (q.customerId) { where.push('o.customer_id = ?'); args.push(q.customerId); }
  if (q.from) { where.push('o.created_at >= ?'); args.push(businessDayStart(q.from, dayCutoffHour())); }
  if (q.to) { where.push('o.created_at < ?'); args.push(businessDayStart(addDays(q.to, 1), dayCutoffHour())); }
  if (q.q) { where.push('(o.number LIKE ? OR o.customer_name LIKE ?)'); args.push(`%${q.q}%`, `%${q.q}%`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM orders o ${w}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`SELECT o.* FROM orders o ${w} ORDER BY ${q.status === 'active' ? 'o.created_at ASC' : 'o.created_at DESC'}, o.id LIMIT ? OFFSET ?`).all(...args, q.limit, q.offset) as OrderRow[];
  res.json({ total, items: orderDtos(rows) });
});

ordersRouter.get('/:id', requirePerm('orders.view'), (req, res) => {
  res.json({ order: orderDtos([getOrder(intParam(req))])[0] });
});

/**
 * Ticket pour la CUISINE : seulement les plats (catégories de type « restauration »), sans les prix, en gros caractères.
 * Le personnel l'imprime avec un bouton après avoir enregistré la commande, puis le remet à la cuisine.
 */
ordersRouter.get('/:id/kitchen-ticket', requirePerm('orders.view'), (req, res) => {
  const o = orderDtos([getOrder(intParam(req))])[0]!;
  if (o.status === 'cancelled') throw conflict('Cette commande est annulée.');
  const only = typeof req.query.items === 'string' && req.query.items ? new Set(req.query.items.split(',').map(Number)) : null; // articles ajoutés après coup : seulement ceux-là
  const food = o.items.filter((i) => !i.voided && i.stream === 'food' && (!only || only.has(i.id)));
  if (!food.length) throw new AppError(409, 'no_food', 'Cette commande ne contient aucun plat à envoyer en cuisine.');
  const s = getAllSettings();
  logActivity({ user: req.user!, action: 'order.kitchen_ticket', entityType: 'order', entityId: o.id, summary: `Ticket cuisine imprimé pour ${o.number} (${food.length} plat(s))`, ip: clientIp(req) });
  res.json({
    business: { name: s.business.name },
    ticket: { paperWidth: s.ticket.paperWidth },
    order: { id: o.id, number: o.number, place: o.loungeTableName ?? (o.tableName ? `Billard · ${o.tableName}` : 'Comptoir'), customerName: o.customerName, createdAt: o.createdAt, note: o.note, createdBy: o.createdBy },
    items: food.map((i) => ({ name: i.name, qty: i.qty, note: i.note })),
    printedAt: Date.now(),
  });
});

ordersRouter.post('/:id/status', requirePerm('orders.manage'), (req, res) => {
  const id = intParam(req);
  const { status } = body(req, z.object({ status: z.enum(['preparing', 'ready', 'served']) }));
  tx(() => {
    const o = getOrder(id);
    if (!NEXT[o.status].includes(status)) throw conflict(o.status === 'cancelled' ? 'Cette commande est annulée.' : o.status === 'served' ? 'Cette commande est déjà servie.' : `Passage « ${o.status} » → « ${status} » impossible.`);
    const now = Date.now();
    getDb().prepare('UPDATE orders SET status = ?, updated_at = ?, served_at = CASE WHEN ? = \'served\' THEN ? ELSE served_at END WHERE id = ?').run(status, now, status, now, id);
    getDb().prepare('INSERT INTO order_events (order_id, status, at, user_id) VALUES (?,?,?,?)').run(id, status, now, req.user!.id);
    logActivity({ user: req.user!, action: 'order.status', entityType: 'order', entityId: id, summary: `Commande ${o.number} : ${{ preparing: 'en préparation', ready: 'prête', served: 'servie' }[status]}`, ip: clientIp(req) });
  });
  emitChange('orders', 'lounge', 'dashboard', 'activity');
  res.json({ order: orderDtos([getOrder(id)])[0] });
});

ordersRouter.post('/:id/items', requirePerm('orders.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ items: z.array(itemSchema).min(1).max(50) }));
  tx(() => {
    const o = getOrder(id);
    if (o.status === 'cancelled' || o.status === 'served') throw conflict('Cette commande est terminée : créez une nouvelle commande.');
    const total = addItems(o, b.items, req.user!.id);
    logActivity({ user: req.user!, action: 'order.add_items', entityType: 'order', entityId: id, summary: `Commande ${o.number} : articles ajoutés (+${formatAr(total)})`, detail: b.items, ip: clientIp(req) });
  });
  emitChange(...TOPICS);
  res.json({ order: orderDtos([getOrder(id)])[0] });
});

ordersRouter.post('/:id/items/:itemId/remove', requirePerm('orders.manage'), (req, res) => {
  const id = intParam(req);
  const itemId = intParam(req, 'itemId');
  const b = body(req, z.object({ reason: zReason }));
  tx(() => {
    const db = getDb();
    const o = getOrder(id);
    if (o.status !== 'pending' && o.status !== 'preparing') throw conflict('Un article ne peut être retiré que tant que la commande n’est pas prête.');
    const items = db.prepare('SELECT id, line_total, voided FROM order_items WHERE order_id = ?').all(id) as { id: number; line_total: number; voided: number }[];
    const it = items.find((x) => x.id === itemId && !x.voided);
    if (!it) throw notFound('Article introuvable.');
    if (items.filter((x) => !x.voided).length <= 1) throw conflict('Dernier article : utilisez « Annuler la commande ».');
    assertNotPaidOver(o.invoice_id!, it.line_total);
    voidItems(o, [itemId], b.reason, req.user!.id);
    recalcInvoice(o.invoice_id!);
    logActivity({ user: req.user!, action: 'order.remove_item', entityType: 'order', entityId: id, summary: `Commande ${o.number} : article retiré (${b.reason})`, ip: clientIp(req) });
  });
  emitChange(...TOPICS);
  res.json({ order: orderDtos([getOrder(id)])[0] });
});

ordersRouter.post('/:id/cancel', requirePerm('orders.cancel'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ reason: zReason }));
  tx(() => {
    const db = getDb();
    const o = getOrder(id);
    if (o.status === 'cancelled') throw conflict('Cette commande est déjà annulée.');
    const items = db.prepare('SELECT id, line_total FROM order_items WHERE order_id = ? AND voided = 0').all(id) as { id: number; line_total: number }[];
    const amount = items.reduce((a, i) => a + i.line_total, 0);
    assertNotPaidOver(o.invoice_id!, amount);
    voidItems(o, items.map((i) => i.id), b.reason, req.user!.id);
    const now = Date.now();
    db.prepare("UPDATE orders SET status = 'cancelled', cancelled_at = ?, cancelled_by = ?, cancel_reason = ?, updated_at = ? WHERE id = ?").run(now, req.user!.id, b.reason, now, id);
    db.prepare("INSERT INTO order_events (order_id, status, at, user_id) VALUES (?, 'cancelled', ?, ?)").run(id, now, req.user!.id);
    recalcInvoice(o.invoice_id!);
    settleEmptyInvoice(o.invoice_id!, `Commande ${o.number} annulée`, req.user!.id);
    logActivity({ user: req.user!, action: 'order.cancel', entityType: 'order', entityId: id, summary: `Commande ${o.number} annulée (${formatAr(amount)}) : ${b.reason}`, ip: clientIp(req) });
  });
  emitChange(...TOPICS);
  res.json({ order: orderDtos([getOrder(id)])[0] });
});

void getSetting;
