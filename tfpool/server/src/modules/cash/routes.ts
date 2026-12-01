import { Router } from 'express';
import { getDb, tx } from '../../db/connection';
import { AppError, badRequest, conflict, notFound } from '../../lib/errors';
import { body, intParam, query, z, zDate, zOpt, zPosAmount, zReason, zReq } from '../../lib/validate';
import { logActivity } from '../../lib/activity';
import { clientIp } from '../../auth/sessions';
import { requirePerm } from '../../auth/middleware';
import { emitChange } from '../../lib/realtime';
import { formatAr, roundTo } from '@shared/money';
import { addDays, businessDayStart } from '@shared/time';
import { dayCutoffHour, getAllSettings, getSetting } from '../settings/service';
import {
  addLine, assertPayable, createInvoice, getInvoice, getOpenRegister, recalcInvoice, registerTotals, remainingDue, requireRegisterIfNeeded, today, type InvoiceRow, type RegisterRow,
} from './service';
import { getPromotion, promoApplicableAt } from '../tariffs/routes';
import { addLedger } from '../loyalty/service';

export const cashRouter = Router(); // /api/cash
export const invoicesRouter = Router(); // /api/invoices
export const paymentsRouter = Router(); // /api/payments
export const methodsRouter = Router(); // /api/payment-methods

const money = formatAr;

// ═══════════════ Moyens de paiement ═══════════════
const rowMethod = (m: Record<string, any>) => ({ id: m.id, key: m.key, name: m.name, kind: m.kind, requiresReference: !!m.requires_reference, isActive: !!m.is_active, position: m.position });

methodsRouter.get('/', requirePerm('payments.create', 'cash.view', 'settings.view', 'finance.view', 'expenses.manage'), (_req, res) => {
  res.json({ methods: (getDb().prepare('SELECT * FROM payment_methods ORDER BY is_active DESC, position, id').all() as Record<string, any>[]).map(rowMethod) });
});

const methodSchema = z.object({ name: zReq(40), kind: z.enum(['cash', 'mobile', 'card', 'other']), requiresReference: z.boolean().default(false) });

methodsRouter.post('/', requirePerm('settings.manage'), (req, res) => {
  const b = body(req, methodSchema);
  const id = tx(() => {
    const db = getDb();
    if (db.prepare('SELECT 1 FROM payment_methods WHERE name = ? COLLATE NOCASE').get(b.name)) throw conflict('Ce moyen de paiement existe déjà.');
    const pos = ((db.prepare('SELECT COALESCE(MAX(position),0) AS m FROM payment_methods').get() as { m: number }).m ?? 0) + 1;
    const key = `custom_${Date.now().toString(36)}`;
    const r = db.prepare('INSERT INTO payment_methods (key, name, kind, requires_reference, position, created_at) VALUES (?,?,?,?,?,?)').run(key, b.name, b.kind, b.requiresReference ? 1 : 0, pos, Date.now());
    logActivity({ user: req.user!, action: 'settings.payment_method', entityType: 'payment_method', entityId: Number(r.lastInsertRowid), summary: `Moyen de paiement « ${b.name} » ajouté`, ip: clientIp(req) });
    return Number(r.lastInsertRowid);
  });
  emitChange('settings', 'activity');
  res.status(201).json({ id });
});

methodsRouter.patch('/:id', requirePerm('settings.manage'), (req, res) => {
  const id = intParam(req);
  const b = body(req, methodSchema.partial().extend({ isActive: z.boolean().optional() }));
  tx(() => {
    const db = getDb();
    const m = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!m) throw notFound('Moyen de paiement introuvable.');
    if (b.isActive === false && m.kind === 'cash' && (db.prepare("SELECT COUNT(*) AS n FROM payment_methods WHERE kind = 'cash' AND is_active = 1 AND id <> ?").get(id) as { n: number }).n === 0)
      throw conflict("Gardez au moins un moyen de paiement « espèces » actif (solde théorique de la caisse).");
    if (b.kind && b.kind !== m.kind && db.prepare('SELECT 1 FROM payments WHERE method_id = ?').get(id)) throw conflict('Le type ne peut plus changer : des paiements utilisent déjà ce moyen.');
    db.prepare('UPDATE payment_methods SET name = ?, kind = ?, requires_reference = ?, is_active = ? WHERE id = ?').run(b.name ?? m.name, b.kind ?? m.kind, b.requiresReference === undefined ? m.requires_reference : b.requiresReference ? 1 : 0, b.isActive === undefined ? m.is_active : b.isActive ? 1 : 0, id);
    logActivity({ user: req.user!, action: 'settings.payment_method', entityType: 'payment_method', entityId: id, summary: `Moyen de paiement « ${b.name ?? m.name} » modifié`, detail: b, ip: clientIp(req) });
  });
  emitChange('settings', 'activity');
  res.json({ ok: true });
});

// ═══════════════ Factures ═══════════════
const lineDto = (l: Record<string, any>) => ({ id: l.id, kind: l.kind, stream: l.stream, label: l.label, qty: l.qty, unitPrice: l.unit_price, total: l.total, voided: !!l.voided, voidReason: l.void_reason, orderId: l.order_id, productId: l.product_id, createdAt: l.created_at });

const paymentDto = (p: Record<string, any>) => ({
  id: p.id, invoiceId: p.invoice_id, invoiceNumber: p.invoice_number, kind: p.kind, amount: p.amount, status: p.status, method: p.method_name, methodId: p.method_id, methodKind: p.method_kind,
  tendered: p.tendered, changeGiven: p.change_given, reference: p.reference, reason: p.reason, refundOf: p.refund_of, customerName: p.customer_name,
  at: p.created_at, user: p.user_name, userId: p.created_by, voidedAt: p.voided_at, voidedBy: p.voided_user, voidReason: p.void_reason, cashSessionId: p.cash_session_id, businessDate: p.business_date,
});

const PAY_SELECT = `SELECT p.*, m.name AS method_name, m.kind AS method_kind, u.display_name AS user_name, vu.display_name AS voided_user, i.number AS invoice_number, i.customer_name AS customer_name
  FROM payments p JOIN payment_methods m ON m.id = p.method_id JOIN users u ON u.id = p.created_by LEFT JOIN users vu ON vu.id = p.voided_by JOIN invoices i ON i.id = p.invoice_id`;

export function invoiceDto(inv: InvoiceRow) {
  const db = getDb();
  const lines = db.prepare('SELECT * FROM invoice_lines WHERE invoice_id = ? ORDER BY id').all(inv.id) as Record<string, any>[];
  const pays = db.prepare(`${PAY_SELECT} WHERE p.invoice_id = ? ORDER BY p.created_at, p.id`).all(inv.id) as Record<string, any>[];
  const sess = inv.session_id
    ? (db.prepare('SELECT s.id, s.needs_review, s.started_at, s.ended_at, s.status, t.name AS table_name FROM sessions s JOIN billiard_tables t ON t.id = s.table_id WHERE s.id = ?').get(inv.session_id) as Record<string, any> | undefined)
    : undefined;
  const table = inv.table_id ? (db.prepare('SELECT name FROM billiard_tables WHERE id = ?').get(inv.table_id) as { name: string } | undefined) : undefined;
  return {
    id: inv.id, number: inv.number, kind: inv.kind, status: inv.status, customerId: inv.customer_id, customerName: inv.customer_name, tableId: inv.table_id, tableName: sess?.table_name ?? table?.name ?? null,
    subtotal: inv.subtotal, discountTotal: inv.discount_total, total: inv.total, paidAmount: inv.paid_amount, remaining: inv.status === 'void' ? 0 : remainingDue(inv),
    issuedAt: inv.issued_at, closedAt: inv.closed_at, voidReason: inv.void_reason, note: inv.note, sessionId: inv.session_id,
    needsReview: !!sess?.needs_review, pointsEarned: inv.points_earned,
    lines: lines.map(lineDto), payments: pays.map(paymentDto),
  };
}

const invoiceListQuery = z.object({
  status: z.enum(['open', 'paid', 'void', 'unpaid']).optional(),
  q: z.string().trim().max(80).optional(),
  customerId: z.coerce.number().int().optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(30),
  offset: z.coerce.number().int().min(0).default(0),
});

invoicesRouter.get('/', requirePerm('cash.view', 'payments.create'), (req, res) => {
  const q = query(req, invoiceListQuery);
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.status === 'unpaid') where.push("i.status = 'open' AND i.total > i.paid_amount");
  else if (q.status) { where.push('i.status = ?'); args.push(q.status); }
  if (q.q) { where.push('(i.number LIKE ? OR i.customer_name LIKE ?)'); args.push(`%${q.q}%`, `%${q.q}%`); }
  if (q.customerId) { where.push('i.customer_id = ?'); args.push(q.customerId); }
  if (q.from) { where.push('i.issued_at >= ?'); args.push(businessDayStart(q.from, dayCutoffHour())); }
  if (q.to) { where.push('i.issued_at < ?'); args.push(businessDayStart(addDays(q.to, 1), dayCutoffHour())); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM invoices i ${w}`).get(...args) as { n: number }).n;
  const rows = db
    .prepare(`SELECT i.*, t.name AS table_name, (SELECT needs_review FROM sessions s WHERE s.id = i.session_id) AS needs_review FROM invoices i LEFT JOIN billiard_tables t ON t.id = i.table_id ${w} ORDER BY i.issued_at DESC, i.id DESC LIMIT ? OFFSET ?`)
    .all(...args, q.limit, q.offset) as (InvoiceRow & { table_name: string | null; needs_review: number | null })[];
  res.json({
    total,
    items: rows.map((i) => ({
      id: i.id, number: i.number, kind: i.kind, status: i.status, customerName: i.customer_name, tableName: i.table_name, total: i.total, paidAmount: i.paid_amount,
      remaining: i.status === 'void' ? 0 : remainingDue(i), issuedAt: i.issued_at, needsReview: !!i.needs_review,
    })),
  });
});

invoicesRouter.get('/:id', requirePerm('cash.view', 'payments.create'), (req, res) => {
  res.json({ invoice: invoiceDto(getInvoice(intParam(req))) });
});

/** Données du ticket de paiement (le client l'imprime : 58/80 mm via CSS d'impression). */
invoicesRouter.get('/:id/ticket', requirePerm('cash.view', 'payments.create', 'orders.manage'), (req, res) => {
  const inv = invoiceDto(getInvoice(intParam(req)));
  const s = getAllSettings();
  res.json({
    business: { name: s.business.name, tagline: s.business.tagline, address: s.business.address, phone: s.business.phone },
    ticket: s.ticket,
    logoFile: s.appearance.logoFile,
    invoice: { ...inv, lines: inv.lines.filter((l) => !l.voided), payments: inv.payments.filter((p) => p.status === 'valid') },
    printedAt: Date.now(),
  });
});

// Facture manuelle (prestation libre saisie en caisse)
const manualSchema = z.object({
  customerId: z.number().int().positive().nullable().optional(),
  customerName: zOpt(80),
  note: zOpt(300),
  lines: z.array(z.object({ label: zReq(120), qty: z.number().int().min(1).max(999).default(1), unitPrice: zPosAmount, stream: z.enum(['other', 'drink', 'food']).default('other') })).min(1).max(30),
});

invoicesRouter.post('/', requirePerm('payments.create'), (req, res) => {
  const b = body(req, manualSchema);
  const id = tx(() => {
    const db = getDb();
    let name = b.customerName?.trim() || null;
    if (b.customerId) {
      const c = db.prepare('SELECT name FROM customers WHERE id = ?').get(b.customerId) as { name: string } | undefined;
      if (!c) throw badRequest('Client introuvable.');
      name = c.name;
    }
    const iid = createInvoice({ kind: 'manual', customerId: b.customerId ?? null, customerName: name, userId: req.user!.id, note: b.note ?? null });
    for (const l of b.lines) addLine({ invoiceId: iid, kind: 'custom', stream: l.stream, label: l.label, qty: l.qty, unitPrice: l.unitPrice, userId: req.user!.id });
    const inv = recalcInvoice(iid);
    logActivity({ user: req.user!, action: 'invoice.create', entityType: 'invoice', entityId: iid, summary: `Facture ${inv.number} créée en caisse : ${money(inv.total)}`, ip: clientIp(req) });
    return iid;
  });
  emitChange('invoices', 'cash', 'dashboard', 'activity');
  res.status(201).json({ id, invoice: invoiceDto(getInvoice(id)) });
});

// Remise / promotion
const discountSchema = z.object({
  promotionId: z.number().int().positive().optional(),
  kind: z.enum(['percent', 'fixed']).optional(),
  value: z.number().int().min(1).max(1_000_000_000).optional(),
  scope: z.enum(['all', 'billiard', 'products']).default('all'),
  reason: zOpt(300),
});

invoicesRouter.post('/:id/discount', requirePerm('discounts.apply'), (req, res) => {
  const id = intParam(req);
  const b = body(req, discountSchema);
  tx(() => {
    const db = getDb();
    const inv = getInvoice(id);
    if (inv.status !== 'open') throw conflict('Une remise ne peut être appliquée que sur une facture ouverte.');
    let kind = b.kind, value = b.value, scope = b.scope, label: string, promoId: number | null = null;
    if (b.promotionId) {
      const p = getPromotion(b.promotionId);
      if (!p.isActive) throw conflict('Cette promotion est désactivée.');
      if (!promoApplicableAt(p)) throw conflict('Cette promotion n’est pas applicable à cette date / à cette heure.');
      kind = p.discountKind; value = p.value; scope = p.scope; label = `Remise — ${p.name}`; promoId = p.id;
      if (inv.subtotal < p.minAmount) throw conflict(`Montant minimum de ${money(p.minAmount)} non atteint.`);
    } else {
      if (!kind || !value) throw badRequest('Indiquez le type et la valeur de la remise.');
      if (kind === 'percent' && value > 100) throw badRequest('Un pourcentage ne peut pas dépasser 100.');
      if (!b.reason || b.reason.trim().length < 3) throw badRequest('Un motif est obligatoire pour une remise manuelle.');
      label = `Remise — ${b.reason.trim()}`;
    }
    const base = (
      db
        .prepare(`SELECT COALESCE(SUM(total),0) AS s FROM invoice_lines WHERE invoice_id = ? AND voided = 0 AND kind <> 'discount' AND (? = 'all' OR (? = 'billiard' AND kind = 'billiard') OR (? = 'products' AND kind <> 'billiard'))`)
        .get(id, scope, scope, scope) as { s: number }
    ).s;
    const alreadyDiscounted = -inv.discount_total;
    const room = Math.max(0, inv.subtotal - alreadyDiscounted);
    let amount = kind === 'percent' ? roundTo((base * value!) / 100, getSetting('cash').discountRounding) : value!;
    amount = Math.min(amount, base, room);
    if (amount <= 0) throw badRequest('Cette remise ne s’applique à aucun montant de la facture.');
    if (inv.paid_amount > inv.total - amount) throw conflict('Des paiements dépassent déjà le nouveau total : remboursez d’abord.');
    addLine({ invoiceId: id, kind: 'discount', stream: 'discount', label, unitPrice: -amount, promotionId: promoId, userId: req.user!.id });
    recalcInvoice(id);
    logActivity({ user: req.user!, action: 'invoice.discount', entityType: 'invoice', entityId: id, summary: `Remise de ${money(amount)} sur ${inv.number} (${label})`, detail: { kind, value, scope, reason: b.reason }, ip: clientIp(req) });
  });
  emitChange('invoices', 'cash', 'dashboard', 'activity');
  res.json({ invoice: invoiceDto(getInvoice(id)) });
});

invoicesRouter.delete('/:id/lines/:lineId', requirePerm('discounts.apply'), (req, res) => {
  const id = intParam(req);
  const lineId = intParam(req, 'lineId');
  const reason = z.string().trim().min(3).max(300).parse(req.query.reason ?? 'Remise retirée');
  tx(() => {
    const db = getDb();
    const inv = getInvoice(id);
    const l = db.prepare('SELECT * FROM invoice_lines WHERE id = ? AND invoice_id = ?').get(lineId, id) as Record<string, any> | undefined;
    if (!l || l.voided) throw notFound('Ligne introuvable.');
    if (l.kind !== 'discount') throw conflict('Seules les remises peuvent être retirées ici.');
    if (inv.status === 'void') throw conflict('Facture annulée.');
    db.prepare('UPDATE invoice_lines SET voided = 1, void_reason = ? WHERE id = ?').run(reason, lineId);
    if (l.reward_id && inv.customer_id) {
      const rw = db.prepare('SELECT points_cost, name FROM loyalty_rewards WHERE id = ?').get(l.reward_id) as { points_cost: number; name: string } | undefined;
      if (rw) addLedger(inv.customer_id, rw.points_cost, 'adjust', { invoiceId: id, rewardId: l.reward_id, note: `Récompense « ${rw.name} » retirée de ${inv.number} : points restitués`, userId: req.user!.id });
    }
    recalcInvoice(id);
    logActivity({ user: req.user!, action: 'invoice.discount_removed', entityType: 'invoice', entityId: id, summary: `Remise retirée de ${inv.number} (${reason})`, ip: clientIp(req) });
  });
  emitChange('invoices', 'cash', 'dashboard', 'activity');
  res.json({ invoice: invoiceDto(getInvoice(id)) });
});

invoicesRouter.post('/:id/void', requirePerm('payments.void'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ reason: zReason }));
  tx(() => {
    const db = getDb();
    const inv = getInvoice(id);
    if (inv.status === 'void') throw conflict('Cette facture est déjà annulée.');
    if (db.prepare("SELECT 1 FROM payments WHERE invoice_id = ? AND status = 'valid'").get(id) && inv.paid_amount !== 0) throw conflict('Des encaissements existent : annulez-les ou remboursez avant d’annuler la facture.');
    if (inv.session_id) throw conflict('La facture d’une session ne peut pas être annulée : corrigez le montant de la session.');
    db.prepare("UPDATE invoices SET status = 'void', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ?").run(b.reason, req.user!.id, Date.now(), id);
    logActivity({ user: req.user!, action: 'invoice.void', entityType: 'invoice', entityId: id, summary: `Facture ${inv.number} annulée : ${b.reason}`, ip: clientIp(req) });
  });
  emitChange('invoices', 'cash', 'dashboard', 'activity');
  res.json({ invoice: invoiceDto(getInvoice(id)) });
});

// ═══════════════ Paiements ═══════════════
const paySchema = z.object({
  invoiceId: z.number().int().positive(),
  methodId: z.number().int().positive(),
  amount: zPosAmount,
  tendered: z.number().int().min(0).max(1_000_000_000).optional(),
  reference: zOpt(80),
  /** Clé unique générée par le client à l'ouverture du formulaire : un double clic / un renvoi réseau ne crée jamais deux paiements. */
  idempotencyKey: z.string().min(8).max(80),
});

paymentsRouter.post('/', requirePerm('payments.create'), (req, res) => {
  const b = body(req, paySchema);
  const result = tx(() => {
    const db = getDb();
    const dup = db.prepare(`${PAY_SELECT} WHERE p.idempotency_key = ?`).get(b.idempotencyKey) as Record<string, any> | undefined;
    if (dup) {
      if (dup.invoice_id !== b.invoiceId || dup.amount !== b.amount) throw conflict('Cette clé de paiement a déjà été utilisée pour une autre opération.');
      return { payment: paymentDto(dup), duplicate: true };
    }
    const inv = getInvoice(b.invoiceId);
    assertPayable(inv);
    if (inv.status === 'paid') throw conflict('Cette facture est déjà soldée.');
    const due = remainingDue(inv);
    if (due <= 0) throw conflict('Rien à payer sur cette facture.');
    if (b.amount > due) throw conflict(`Le montant dépasse le reste dû (${money(due)}).`);
    if (b.amount < due && !getSetting('cash').allowPartialPayment) throw conflict('Le paiement partiel n’est pas autorisé : réglez la totalité (' + money(due) + ').');
    const m = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(b.methodId) as Record<string, any> | undefined;
    if (!m || !m.is_active) throw badRequest('Moyen de paiement indisponible.');
    if (m.requires_reference && !(b.reference && b.reference.trim().length >= 3)) throw badRequest(`Saisissez la référence de la transaction ${m.name}.`);
    const registerId = requireRegisterIfNeeded();
    let tendered: number | null = null, change: number | null = null;
    if (m.kind === 'cash' && b.tendered !== undefined) {
      if (b.tendered < b.amount) throw badRequest('Le montant remis est inférieur au montant à encaisser.');
      tendered = b.tendered;
      change = b.tendered - b.amount;
    }
    const now = Date.now();
    const r = db
      .prepare(`INSERT INTO payments (invoice_id, cash_session_id, method_id, kind, amount, tendered, change_given, reference, idempotency_key, business_date, created_at, created_by) VALUES (?,?,?,'payment',?,?,?,?,?,?,?,?)`)
      .run(b.invoiceId, registerId, b.methodId, b.amount, tendered, change, b.reference?.trim() || null, b.idempotencyKey, today(now), now, req.user!.id);
    const after = recalcInvoice(b.invoiceId);
    const pid = Number(r.lastInsertRowid);
    logActivity({
      user: req.user!, action: 'payment.create', entityType: 'payment', entityId: pid,
      summary: `Paiement de ${money(b.amount)} (${m.name}) sur ${inv.number}${after.status === 'paid' ? ' — facture soldée' : ` — reste ${money(remainingDue(after))}`}`,
      detail: { invoice: inv.number, method: m.name, reference: b.reference ?? null }, ip: clientIp(req),
    });
    return { payment: paymentDto(db.prepare(`${PAY_SELECT} WHERE p.id = ?`).get(pid) as Record<string, any>), duplicate: false };
  });
  emitChange('cash', 'invoices', 'dashboard', 'activity', 'customers', 'finance');
  res.status(result.duplicate ? 200 : 201).json({ ...result, invoice: invoiceDto(getInvoice(result.payment.invoiceId)) });
});

paymentsRouter.post('/:id/void', requirePerm('payments.void'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ reason: zReason }));
  const invoiceId = tx(() => {
    const db = getDb();
    const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!p) throw notFound('Paiement introuvable.');
    if (p.kind !== 'payment') throw conflict('Un remboursement ne peut pas être annulé.');
    if (p.status !== 'valid') throw conflict('Ce paiement est déjà annulé.');
    const open = getOpenRegister();
    if (p.cash_session_id && (!open || open.id !== p.cash_session_id))
      throw new AppError(409, 'register_closed_for_void', 'Le poste de caisse de ce paiement est clôturé : enregistrez un remboursement à la place (le poste clôturé reste figé).');
    if (db.prepare("SELECT 1 FROM payments WHERE refund_of = ? AND status = 'valid'").get(id)) throw conflict('Ce paiement a déjà été remboursé en partie : il ne peut plus être annulé.');
    db.prepare("UPDATE payments SET status = 'voided', voided_at = ?, voided_by = ?, void_reason = ? WHERE id = ?").run(Date.now(), req.user!.id, b.reason, id);
    const inv = recalcInvoice(p.invoice_id);
    logActivity({ user: req.user!, action: 'payment.void', entityType: 'payment', entityId: id, summary: `Paiement de ${money(p.amount)} annulé sur ${inv.number} : ${b.reason}`, detail: { reason: b.reason }, ip: clientIp(req) });
    return p.invoice_id as number;
  });
  emitChange('cash', 'invoices', 'dashboard', 'activity', 'customers', 'finance');
  res.json({ invoice: invoiceDto(getInvoice(invoiceId)) });
});

paymentsRouter.post('/:id/refund', requirePerm('payments.refund'), (req, res) => {
  const id = intParam(req);
  const b = body(req, z.object({ amount: zPosAmount, methodId: z.number().int().positive().optional(), reason: zReason, idempotencyKey: z.string().min(8).max(80).optional() }));
  const invoiceId = tx(() => {
    const db = getDb();
    if (b.idempotencyKey) {
      const dup = db.prepare('SELECT invoice_id FROM payments WHERE idempotency_key = ?').get(b.idempotencyKey) as { invoice_id: number } | undefined;
      if (dup) return dup.invoice_id;
    }
    const p = db.prepare('SELECT * FROM payments WHERE id = ?').get(id) as Record<string, any> | undefined;
    if (!p) throw notFound('Paiement introuvable.');
    if (p.kind !== 'payment' || p.status !== 'valid') throw conflict('Seul un paiement valide peut être remboursé.');
    const refunded = (db.prepare("SELECT COALESCE(SUM(amount),0) AS n FROM payments WHERE refund_of = ? AND status = 'valid'").get(id) as { n: number }).n;
    const room = p.amount - refunded;
    if (b.amount > room) throw conflict(`Le remboursement dépasse le montant remboursable (${money(room)}).`);
    const methodId = b.methodId ?? p.method_id;
    const m = db.prepare('SELECT * FROM payment_methods WHERE id = ?').get(methodId) as Record<string, any> | undefined;
    if (!m) throw badRequest('Moyen de paiement inconnu.');
    const registerId = requireRegisterIfNeeded();
    const now = Date.now();
    const r = db
      .prepare(`INSERT INTO payments (invoice_id, cash_session_id, method_id, kind, amount, reason, refund_of, idempotency_key, business_date, created_at, created_by) VALUES (?,?,?,'refund',?,?,?,?,?,?,?)`)
      .run(p.invoice_id, registerId, methodId, b.amount, b.reason, id, b.idempotencyKey ?? null, today(now), now, req.user!.id);
    const inv = recalcInvoice(p.invoice_id);
    logActivity({ user: req.user!, action: 'payment.refund', entityType: 'payment', entityId: Number(r.lastInsertRowid), summary: `Remboursement de ${money(b.amount)} (${m.name}) sur ${inv.number} : ${b.reason}`, detail: { originalPayment: id, reason: b.reason }, ip: clientIp(req) });
    return p.invoice_id as number;
  });
  emitChange('cash', 'invoices', 'dashboard', 'activity', 'customers', 'finance');
  res.json({ invoice: invoiceDto(getInvoice(invoiceId)) });
});

const payListQuery = z.object({
  from: zDate.optional(),
  to: zDate.optional(),
  methodId: z.coerce.number().int().optional(),
  kind: z.enum(['payment', 'refund']).optional(),
  status: z.enum(['valid', 'voided']).optional(),
  userId: z.coerce.number().int().optional(),
  cashSessionId: z.coerce.number().int().optional(),
  q: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(40),
  offset: z.coerce.number().int().min(0).default(0),
});

paymentsRouter.get('/', requirePerm('cash.view'), (req, res) => {
  const q = query(req, payListQuery);
  const where: string[] = [];
  const args: unknown[] = [];
  if (q.from) { where.push('p.business_date >= ?'); args.push(q.from); }
  if (q.to) { where.push('p.business_date <= ?'); args.push(q.to); }
  if (q.methodId) { where.push('p.method_id = ?'); args.push(q.methodId); }
  if (q.kind) { where.push('p.kind = ?'); args.push(q.kind); }
  if (q.status) { where.push('p.status = ?'); args.push(q.status); }
  if (q.userId) { where.push('p.created_by = ?'); args.push(q.userId); }
  if (q.cashSessionId) { where.push('p.cash_session_id = ?'); args.push(q.cashSessionId); }
  if (q.q) { where.push('(i.number LIKE ? OR i.customer_name LIKE ? OR p.reference LIKE ?)'); args.push(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`); }
  const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const db = getDb();
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM payments p JOIN invoices i ON i.id = p.invoice_id ${w}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`${PAY_SELECT} ${w} ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`).all(...args, q.limit, q.offset) as Record<string, any>[];
  res.json({ total, items: rows.map(paymentDto) });
});

// ═══════════════ Caisse (poste ouvert / fermé) ═══════════════
const registerDto = (r: RegisterRow) => {
  const db = getDb();
  const names = new Map((db.prepare('SELECT id, display_name FROM users').all() as { id: number; display_name: string }[]).map((u) => [u.id, u.display_name]));
  return {
    id: r.id, status: r.status, openedAt: r.opened_at, openedBy: names.get(r.opened_by) ?? null, openingFloat: r.opening_float, openingNote: r.opening_note,
    closedAt: r.closed_at, closedBy: r.closed_by ? (names.get(r.closed_by) ?? null) : null, expectedCash: r.expected_cash, countedCash: r.counted_cash, difference: r.difference,
    closingNote: r.closing_note, closingDetail: r.closing_detail ? JSON.parse(r.closing_detail) : null,
  };
};

cashRouter.get('/register', requirePerm('cash.view', 'payments.create', 'cash.register'), (_req, res) => {
  const db = getDb();
  const open = getOpenRegister();
  const last = db.prepare("SELECT * FROM cash_sessions WHERE status = 'closed' ORDER BY closed_at DESC, id DESC LIMIT 1").get() as RegisterRow | undefined;
  const base: Record<string, unknown> = { open: null, defaultFloat: getSetting('cash').defaultFloat, lastClosed: last ? registerDto(last) : null, requireOpenRegister: getSetting('cash').requireOpenRegister };
  if (open) {
    const movements = db
      .prepare('SELECT m.id, m.kind, m.amount, m.reason, m.created_at, u.display_name AS user FROM cash_movements m JOIN users u ON u.id = m.created_by WHERE m.cash_session_id = ? ORDER BY m.created_at DESC, m.id DESC')
      .all(open.id) as Record<string, any>[];
    base.open = { ...registerDto(open), totals: registerTotals(open.id), movements: movements.map((m) => ({ id: m.id, kind: m.kind, amount: m.amount, reason: m.reason, at: m.created_at, user: m.user })) };
  }
  res.json(base);
});

cashRouter.post('/register/open', requirePerm('cash.register'), (req, res) => {
  const b = body(req, z.object({ openingFloat: z.number().int().min(0).max(1_000_000_000), note: zOpt(200) }));
  const id = tx(() => {
    if (getOpenRegister()) throw conflict('Une caisse est déjà ouverte.');
    const r = getDb().prepare("INSERT INTO cash_sessions (status, opened_at, opened_by, opening_float, opening_note) VALUES ('open', ?, ?, ?, ?)").run(Date.now(), req.user!.id, b.openingFloat, b.note ?? null);
    logActivity({ user: req.user!, action: 'cash.open', entityType: 'cash_session', entityId: Number(r.lastInsertRowid), summary: `Caisse ouverte avec un fond de ${money(b.openingFloat)}`, ip: clientIp(req) });
    return Number(r.lastInsertRowid);
  });
  emitChange('cash', 'dashboard', 'activity');
  res.status(201).json({ id });
});

cashRouter.post('/register/close', requirePerm('cash.register'), (req, res) => {
  const b = body(req, z.object({ countedCash: z.number().int().min(0).max(1_000_000_000), countedByMethod: z.record(z.string(), z.number().int().min(0).max(1_000_000_000)).optional(), note: zOpt(300) }));
  const summary = tx(() => {
    const db = getDb();
    const open = getOpenRegister();
    if (!open) throw conflict("Aucune caisse n'est ouverte.");
    const t = registerTotals(open.id);
    const difference = b.countedCash - t.expectedCash;
    if (difference !== 0 && !(b.note && b.note.trim().length >= 3)) throw badRequest(`Écart de ${money(difference)} : saisissez une explication avant de fermer la caisse.`);
    const detail = {
      byMethod: t.byMethod.map((m) => ({ methodId: m.methodId, name: m.name, kind: m.kind, payments: m.payments, refunds: m.refunds, net: m.net, count: m.count, counted: b.countedByMethod?.[String(m.methodId)] ?? null })),
      movementsIn: t.movementsIn, movementsOut: t.movementsOut, totalCollected: t.totalCollected,
    };
    db.prepare("UPDATE cash_sessions SET status = 'closed', closed_at = ?, closed_by = ?, expected_cash = ?, counted_cash = ?, difference = ?, closing_note = ?, closing_detail = ? WHERE id = ?").run(
      Date.now(), req.user!.id, t.expectedCash, b.countedCash, difference, b.note ?? null, JSON.stringify(detail), open.id,
    );
    const warnings = {
      openSessions: (db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE status IN ('active','paused')").get() as { n: number }).n,
      unpaidInvoices: (db.prepare("SELECT COUNT(*) AS n FROM invoices WHERE status = 'open' AND total > paid_amount").get() as { n: number }).n,
    };
    logActivity({
      user: req.user!, action: 'cash.close', entityType: 'cash_session', entityId: open.id,
      summary: `Caisse fermée : attendu ${money(t.expectedCash)}, compté ${money(b.countedCash)}, écart ${difference > 0 ? '+' : ''}${money(difference)}`, detail: { difference, note: b.note ?? null }, ip: clientIp(req),
    });
    return { id: open.id, expectedCash: t.expectedCash, countedCash: b.countedCash, difference, warnings };
  });
  emitChange('cash', 'dashboard', 'activity', 'finance');
  res.json(summary);
});

cashRouter.post('/movements', requirePerm('cash.register'), (req, res) => {
  const b = body(req, z.object({ kind: z.enum(['in', 'out']), amount: zPosAmount, reason: zReason }));
  tx(() => {
    const open = getOpenRegister();
    if (!open) throw conflict('Ouvrez la caisse avant d’enregistrer un mouvement.');
    if (b.kind === 'out') {
      const t = registerTotals(open.id);
      if (b.amount > t.expectedCash) throw conflict(`Le tiroir ne contient que ${money(t.expectedCash)} en théorie.`);
    }
    const r = getDb().prepare('INSERT INTO cash_movements (cash_session_id, kind, amount, reason, created_by, created_at) VALUES (?,?,?,?,?,?)').run(open.id, b.kind, b.amount, b.reason, req.user!.id, Date.now());
    logActivity({ user: req.user!, action: 'cash.movement', entityType: 'cash_movement', entityId: Number(r.lastInsertRowid), summary: `${b.kind === 'in' ? 'Entrée' : 'Sortie'} de caisse de ${money(b.amount)} : ${b.reason}`, ip: clientIp(req) });
  });
  emitChange('cash', 'activity');
  res.status(201).json({ ok: true });
});

cashRouter.get('/registers', requirePerm('cash.history'), (req, res) => {
  const q = query(req, z.object({ limit: z.coerce.number().int().min(1).max(100).default(30), offset: z.coerce.number().int().min(0).default(0) }));
  const db = getDb();
  const total = (db.prepare('SELECT COUNT(*) AS n FROM cash_sessions').get() as { n: number }).n;
  const rows = db.prepare('SELECT * FROM cash_sessions ORDER BY opened_at DESC, id DESC LIMIT ? OFFSET ?').all(q.limit, q.offset) as RegisterRow[];
  res.json({ total, items: rows.map((r) => ({ ...registerDto(r), totalCollected: registerTotals(r.id).totalCollected })) });
});

cashRouter.get('/registers/:id', requirePerm('cash.history'), (req, res) => {
  const id = intParam(req);
  const db = getDb();
  const r = db.prepare('SELECT * FROM cash_sessions WHERE id = ?').get(id) as RegisterRow | undefined;
  if (!r) throw notFound('Poste de caisse introuvable.');
  const movements = db.prepare('SELECT m.id, m.kind, m.amount, m.reason, m.created_at, u.display_name AS user FROM cash_movements m JOIN users u ON u.id = m.created_by WHERE m.cash_session_id = ? ORDER BY m.created_at').all(id) as Record<string, any>[];
  const pays = db.prepare(`${PAY_SELECT} WHERE p.cash_session_id = ? ORDER BY p.created_at, p.id`).all(id) as Record<string, any>[];
  res.json({ register: registerDto(r), totals: registerTotals(id), movements: movements.map((m) => ({ id: m.id, kind: m.kind, amount: m.amount, reason: m.reason, at: m.created_at, user: m.user })), payments: pays.map(paymentDto) });
});
